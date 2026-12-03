/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'dingManager.js'), 'utf8');
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
const appID = 'io.example.app';
const DESKTOP_PID = 4242;

class Variant {
    constructor(signature, value) {
        this.signature = signature;
        this.value = value;
    }

    deepUnpack() {
        return this.value;
    }
}

function fixture({desktopPid = DESKTOP_PID, testOwner = null, locked = false} = {}) {
    const busCalls = [];
    // Connections on the bus and their process IDs
    const pids = {':1.10': DESKTOP_PID, ':1.20': 5000, ':1.30': 6000};
    const shown = [];
    const context = {
        appID,
        GnomeShellVersion: 51,
        GLib: {Variant, VariantType: class {}},
        Gio: {
            DBusCallFlags: {NONE: 0},
            DBus: {
                session: {
                    // Only the promisified asynchronous call exists: any
                    // synchronous D-Bus call would throw.
                    call(name, objectPath, iface, method, params) {
                        const [arg] = params.value;
                        busCalls.push([method, arg]);
                        if (method === 'GetConnectionUnixProcessID') {
                            if (!(arg in pids))
                                return Promise.reject(new Error('NameHasNoOwner'));
                            return Promise.resolve(new Variant('(u)', [pids[arg]]));
                        }
                        assert.equal(method, 'GetNameOwner');
                        if (!testOwner)
                            return Promise.reject(new Error('NameHasNoOwner'));
                        return Promise.resolve(new Variant('(s)', [testOwner]));
                    },
                },
            },
        },
        Main: {sessionMode: {isLocked: locked}, layoutManager: {}},
        global: {get_pointer: () => [1, 2, 0]},
        SynthesizeHover: class {},
        console: {log() {}, warn() {}, error() {}},
    };
    const code = `${slice('const ifaceXml', 'export {DingManager};')}
${slice('const DingManager = class', 'var LaunchSubprocess')}
${slice('var DingExtensionService = class', '/** This class simulates a hover')}
({DingManager, DingExtensionService, testAppID, ifaceXml});`;
    const loaded = vm.runInNewContext(code, context);
    const manager = new loaded.DingManager({getSettings: () => ({}), metadata: {}, path: ''});
    manager.waylandClient = {query_pid_of_program: () => desktopPid};

    const served = [];
    manager.dingExtensionServiceImplementation = new Proxy({}, {
        get: (_target, method) => () => {
            served.push(method);
            if (method === 'getShellGlobalCoordinates')
                return [1, 2, 0];
            if (method === 'getDropTargetAppInfoDesktopFile')
                return 'null';
            return undefined;
        },
    });

    const handlers = manager._makeCheckedDBusHandlers();
    const methods = [...loaded.ifaceXml.matchAll(/<method name="(\w+)"/g)].map(m => m[1]);
    const params = {
        getDropTargetAppInfoDesktopFile: [[0, 0]],
        setDragCursor: ['default'],
        setWidgetLayerRaised: [true],
    };
    async function callAs(sender, method) {
        const result = {};
        await handlers[`${method}Async`](params[method] ?? [], {
            get_sender: () => sender,
            get_method_info: () => ({
                out_args: method === 'getShellGlobalCoordinates'
                    ? [{signature: 'ai'}]
                    : [{signature: 's'}],
            }),
            return_value: value => (result.value = value),
            return_dbus_error: (name, message) => (result.error = {name, message}),
        });
        return result;
    }
    return {manager, loaded, context, busCalls, served, shown, methods, callAs};
}

test('the six exported methods are all checked', () => {
    const f = fixture();
    assert.deepEqual(f.methods, [
        'updateDesktopGeometry',
        'getDropTargetAppInfoDesktopFile',
        'getShellGlobalCoordinates',
        'setDragCursor',
        'showShellBackgroundMenu',
        'setWidgetLayerRaised',
    ]);
    assert.deepEqual(Object.keys(f.manager._makeCheckedDBusHandlers()),
        f.methods.map(method => `${method}Async`));
    assert.equal(f.loaded.testAppID, `${appID}test`);
});

test('other session clients are refused every method', async () => {
    for (const testOwner of [null, ':1.20']) {
        const f = fixture({testOwner});
        for (const method of f.methods) {
            // eslint-disable-next-line no-await-in-loop
            const result = await f.callAs(':1.30', method);
            assert.equal(result.error?.name,
                'org.freedesktop.DBus.Error.AccessDenied', method);
            assert.equal(result.value, undefined);
        }
        assert.deepEqual(f.served, []);
    }
});

test('the spawned desktop process may call every method', async () => {
    const f = fixture();
    for (const method of f.methods) {
        // eslint-disable-next-line no-await-in-loop
        const result = await f.callAs(':1.10', method);
        assert.equal(result.error, undefined, method);
        assert.ok(result.value instanceof Variant);
    }
    assert.deepEqual(f.served, f.methods);
    // The process ID is checked once per connection; the test name is not.
    assert.deepEqual(f.busCalls, [['GetConnectionUnixProcessID', ':1.10']]);
});

test('the owner of the test mode name may call every method', async () => {
    for (const desktopPid of [DESKTOP_PID, false]) {
        const f = fixture({desktopPid, testOwner: ':1.20'});
        for (const method of f.methods) {
            // eslint-disable-next-line no-await-in-loop
            const result = await f.callAs(':1.20', method);
            assert.equal(result.error, undefined, method);
        }
        assert.deepEqual(f.served, f.methods);
        assert.ok(f.busCalls.some(([method, name]) =>
            method === 'GetNameOwner' && name === `${appID}test`));
    }
});

test('a test mode that is not running grants nothing', async () => {
    const f = fixture({desktopPid: false});
    const result = await f.callAs(':1.20', 'setDragCursor');
    assert.equal(result.error?.name, 'org.freedesktop.DBus.Error.AccessDenied');
    assert.deepEqual(f.served, []);
});

test('the background menu still never opens over the lock screen', () => {
    const f = fixture({locked: true});
    const service = new f.loaded.DingExtensionService(() => {}, () => {});
    f.context.global.get_pointer = () => assert.fail('no menu when locked');
    assert.equal(service.showShellBackgroundMenu(), undefined);
});
