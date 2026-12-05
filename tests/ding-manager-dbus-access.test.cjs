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
const OWN_UID = 1000;
const EXT_PATH = '/ext';

class Variant {
    constructor(signature, value) {
        this.signature = signature;
        this.value = value;
    }

    deepUnpack() {
        return this.value;
    }
}

function defaultProcs() {
    return {
        5000: {
            uid: OWN_UID,
            exe: '/usr/bin/gjs-console',
            cmdline: ['gjs', '-m', `${EXT_PATH}/app/adw-ding.js`],
            cwd: EXT_PATH,
        },
        6000: {
            uid: OWN_UID,
            exe: '/usr/bin/python3',
            cmdline: ['python3', '/tmp/other.py'],
            cwd: '/tmp',
        },
    };
}

function fixture({
    desktopPid = DESKTOP_PID,
    testOwner = null,
    locked = false,
    procs = defaultProcs(),
    extPath = EXT_PATH,
} = {}) {
    const busCalls = [];
    // Connections on the bus and their process IDs
    const pids = {':1.10': DESKTOP_PID, ':1.20': 5000, ':1.30': 6000};
    const shown = [];
    const context = {
        appID,
        GnomeShellVersion: 51,
        TextDecoder,
        GLib: {
            PRIORITY_DEFAULT: 0,
            Variant,
            VariantType: class {},
            build_filenamev: parts => path.posix.join(...parts),
            path_get_basename: p => path.posix.basename(p),
            path_is_absolute: p => path.posix.isAbsolute(p),
            canonicalize_filename: (p, relativeTo) =>
                path.posix.isAbsolute(p)
                    ? path.posix.normalize(p)
                    : path.posix.resolve(relativeTo || '/', p),
        },
        Gio: {
            DBusCallFlags: {NONE: 0},
            FILE_ATTRIBUTE_UNIX_UID: 'unix::uid',
            FILE_ATTRIBUTE_STANDARD_SYMLINK_TARGET: 'standard::symlink-target',
            FileQueryInfoFlags: {NONE: 0, NOFOLLOW_SYMLINKS: 1},
            Credentials: class {
                get_unix_user() {
                    return OWN_UID;
                }
            },
            File: {
                new_for_path(filePath) {
                    const match = /^\/proc\/(\d+)(?:\/(exe|cmdline|cwd))?$/.exec(filePath);
                    const proc = match ? procs[Number(match[1])] : null;
                    const entry = match?.[2] ?? '';
                    return {
                        async query_info_async() {
                            if (!proc)
                                throw new Error('ENOENT');
                            if (entry === '')
                                return {get_attribute_uint32: () => proc.uid};
                            if (entry === 'exe')
                                return {get_symlink_target: () => proc.exe};
                            if (entry === 'cwd')
                                return {get_symlink_target: () => proc.cwd};
                            throw new Error('ENOENT');
                        },
                        async load_bytes_async() {
                            if (!proc || entry !== 'cmdline')
                                throw new Error('ENOENT');
                            const raw = Buffer.from(`${proc.cmdline.join('\0')}\0`);
                            return [{get_data: () => raw}];
                        },
                    };
                },
            },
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
    const manager = new loaded.DingManager({
        getSettings: () => ({}), metadata: {}, path: extPath,
    });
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

test('the verified test-mode adw-ding process may call every method', async () => {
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

test('a relative test-mode launch from the extension directory is accepted', async () => {
    const procs = defaultProcs();
    procs[5000].cmdline = ['gjs', '-m', './app/adw-ding.js'];
    procs[5000].cwd = EXT_PATH;
    const f = fixture({testOwner: ':1.20', procs});
    const result = await f.callAs(':1.20', 'showShellBackgroundMenu');
    assert.equal(result.error, undefined);
    assert.deepEqual(f.served, ['showShellBackgroundMenu']);
});

test('an arbitrary client claiming testAppID is refused every method', async () => {
    const spoofedCases = [
        ['non-gjs binary', {
            uid: OWN_UID, exe: '/usr/bin/python3',
            cmdline: ['gjs', '-m', `${EXT_PATH}/app/adw-ding.js`], cwd: EXT_PATH,
        }],
        ['rogue gjs script', {
            uid: OWN_UID, exe: '/usr/bin/gjs-console',
            cmdline: ['gjs', '-m', '/tmp/evil.js'], cwd: '/tmp',
        }],
        ['foreign UID', {
            uid: OWN_UID + 1, exe: '/usr/bin/gjs-console',
            cmdline: ['gjs', '-m', `${EXT_PATH}/app/adw-ding.js`], cwd: EXT_PATH,
        }],
        ['extension -E mode process', {
            uid: OWN_UID, exe: '/usr/bin/gjs-console',
            cmdline: ['gjs', '-m', `${EXT_PATH}/app/adw-ding.js`, '-E'], cwd: EXT_PATH,
        }],
    ];

    for (const [label, proc] of spoofedCases) {
        const f = fixture({testOwner: ':1.30', procs: {6000: proc}});
        for (const method of f.methods) {
            // eslint-disable-next-line no-await-in-loop
            const result = await f.callAs(':1.30', method);
            assert.equal(result.error?.name,
                'org.freedesktop.DBus.Error.AccessDenied', `${label}: ${method}`);
        }
        assert.deepEqual(f.served, [], label);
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
