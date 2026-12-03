/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const strip = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
.replace(/^import .*;\n/gm, '').replace(/^export .*;\n/gm, '');
const source = strip('app/utils/dbusUtils.js');
const DBusInterfaces = vm.runInNewContext(
    `${strip('app/utils/dbusInterfaces.js')}\nDBusInterfaces`
);

const flags = {
    NONE: 0,
    DO_NOT_LOAD_PROPERTIES: 1,
    DO_NOT_AUTO_START_AT_CONSTRUCTION: 16,
};
const callFlags = {NONE: 0, NO_AUTO_START: 1};

function addSignalMethods(proto) {
    proto.connect = function (name, callback) {
        this._handlers ??= [];
        this._handlers.push([name, callback]);
        return this._handlers.length;
    };
    proto.emit = function (name, ...args) {
        for (const [handlerName, callback] of this._handlers ?? []) {
            if (handlerName === name)
                callback(this, ...args);
        }
    };
}

function load(name, gio = {}) {
    const log = [];
    const context = {
        imports: {signals: {addSignalMethods}},
        _: text => text,
        DBusInterfaces: {DBusInterfaces},
        GLib: {
            PRIORITY_DEFAULT: 0,
            timeout_add: () => 1,
            source_remove() {},
            Variant: class {},
        },
        Gio: {
            DBusProxyFlags: flags,
            DBusCallFlags: callFlags,
            BusType: {SESSION: 'session', SYSTEM: 'system'},
            ...gio,
        },
        console: {log: (...args) => log.push(args.join(' ')), error() {}},
    };
    return {Class: vm.runInNewContext(`${source}\n${name}`, context), log};
}

const flush = () => new Promise(resolve => setImmediate(resolve));

function busFixture() {
    const events = [];
    const pendingBuses = {};
    const proxies = [];
    const sessionBus = {name: 'session'};
    const systemBus = {name: 'system'};
    const gio = {
        DBus: {
            session: sessionBus,
            get system() {
                events.push('sync system bus');
                return systemBus;
            },
        },
        bus_get(type, _cancellable, callback) {
            events.push(`bus_get ${type}`);
            pendingBuses[type] = () => callback(null, type);
        },
        bus_get_finish: type => type === 'session' ? sessionBus : systemBus,
        DBusProxy: {
            makeProxyWrapper(xml) {
                assert.ok(
                    !xml.includes('org.freedesktop.DBus.Introspectable'),
                    'never introspect'
                );
                return class {
                    constructor(bus, name, objectPath, callback, _cancellable, proxyFlags) {
                        assert.equal(typeof callback, 'function',
                            `${name} proxy is initialized asynchronously`);
                        this.bus = bus;
                        this.name = name;
                        this.flags = proxyFlags;
                        this.signals = [];
                        this.calls = [];
                        this.ready = (error = null) =>
                            callback(error ? null : this, error);
                        proxies.push(this);
                    }

                    connectSignal(signal, callback) {
                        events.push(`${this.bus.name} ${signal}`);
                        this.signals.push([signal, callback]);
                    }

                    ListNamesRemote(callback) {
                        events.push(`${this.bus.name} ListNames`);
                        this.calls.push(['ListNames', callback]);
                    }

                    ListActivatableNamesRemote(callback) {
                        events.push(`${this.bus.name} ListActivatableNames`);
                        this.calls.push(['ListActivatableNames', callback]);
                    }

                    NotifyRemote(...args) {
                        this.calls.push(['Notify', args[3], args[4]]);
                    }
                };
            },
        },
    };
    const {Class, log} = load('DBusManager', gio);
    const manager = new Class({get_application_id: () => 'test'});
    return {
        manager, events, pendingBuses, log, sessionBus, systemBus,
        busProxy: bus => proxies.find(p => p.name === 'org.freedesktop.DBus' && p.bus === bus),
        notifyProxy: () => proxies.find(p => p.name === 'org.freedesktop.Notifications'),
    };
}

test('the bus daemons are reached without introspection or blocking calls', async () => {
    const f = busFixture();
    assert.deepEqual(f.events, ['bus_get session', 'bus_get system']);
    assert.equal(f.busProxy(f.sessionBus), undefined);

    f.pendingBuses.session();
    const session = f.busProxy(f.sessionBus);
    assert.equal(session.flags, flags.DO_NOT_LOAD_PROPERTIES);
    session.ready();
    assert.deepEqual(session.signals.map(([name]) => name),
        ['NameOwnerChanged', 'ActivatableServicesChanged']);
    await flush();
    assert.ok(!f.events.some(e => e.endsWith('ListNames')),
        'wait for the signals of both buses');

    f.pendingBuses.system();
    f.busProxy(f.systemBus).ready();
    await flush();

    // Every subscription exists before the first availability check.
    const lastSignal = Math.max(...['session', 'system'].map(bus =>
        f.events.lastIndexOf(`${bus} ActivatableServicesChanged`)));
    const firstCheck = f.events.findIndex(e => e.endsWith('ListNames'));
    assert.ok(firstCheck > lastSignal);
    assert.ok(!f.events.includes('sync system bus'));

    let emitted = 0;
    f.manager.connect('changed-availability-local', () => emitted++);
    for (const proxy of [f.busProxy(f.sessionBus), f.busProxy(f.systemBus)]) {
        for (const [method, reply] of proxy.calls) {
            const names = proxy === f.busProxy(f.sessionBus)
                ? {ListNames: [':1.2', 'org.gnome.Nautilus'], ListActivatableNames: ['org.gnome.ArchiveManager1']}
                : {ListNames: ['org.freedesktop.DBus'], ListActivatableNames: []};
            reply([names[method]], null);
        }
    }
    await flush();
    assert.equal(emitted, 1);
    assert.ok(f.manager.checkIsAvailable('org.gnome.ArchiveManager1', false));
    assert.ok(f.manager.checkIsAvailable('org.gnome.Nautilus', false));
    assert.ok(!f.manager.checkIsAvailable(':1.2', false));
    assert.ok(f.manager.checkIsAvailable('org.freedesktop.DBus', true));
});

test('an unreachable bus leaves its services unavailable without failing', async () => {
    const f = busFixture();
    f.pendingBuses.session();
    f.busProxy(f.sessionBus).ready();
    f.pendingBuses.system();
    f.busProxy(f.systemBus).ready(new Error('no system bus'));
    await flush();
    const session = f.busProxy(f.sessionBus);
    assert.equal(session.calls.length, 2);
    for (const [, reply] of session.calls)
        reply([['org.gnome.Nautilus']], null);
    await flush();
    assert.ok(f.manager.checkIsAvailable('org.gnome.Nautilus', false));
    assert.ok(!f.manager.checkIsAvailable('org.freedesktop.DBus', true));
    assert.ok(f.log.some(line => line.includes('system bus daemon')));
});

test('notifications wait for their proxy and keep their order', () => {
    const f = busFixture();
    const proxy = f.notifyProxy();
    f.manager.doNotify('first', 'one');
    f.manager.doNotify('second', 'two');
    assert.deepEqual(proxy.calls, []);
    proxy.ready();
    f.manager.doNotify('third', 'three');
    assert.deepEqual(proxy.calls, [
        ['Notify', 'first', 'one'],
        ['Notify', 'second', 'two'],
        ['Notify', 'third', 'three'],
    ]);
});

test('notifications are logged when their proxy cannot be created', () => {
    const f = busFixture();
    f.manager.doNotify('queued', 'text');
    f.notifyProxy().ready(new Error('failed'));
    f.manager.doNotify('later', 'text');
    assert.ok(f.log.includes('queued: text'));
    assert.ok(f.log.includes('later: text'));
    assert.deepEqual(f.notifyProxy().calls, []);
});

test('service proxies never start their service at construction', () => {
    const made = [];
    const {Class} = load('ProxyManager', {
        DBus: {session: {}, system: {}},
        DBusProxy: {
            makeProxyWrapper: () => function (...args) {
                made.push(args);
            },
        },
    });
    const dbusManager = {
        connect() {},
        checkIsAvailable: () => true,
        getInterface: name => DBusInterfaces[name],
    };
    // switcheroo-control: only its cached properties are read.
    new Class(dbusManager, 'net.hadess.SwitcherooControl',
        '/net/hadess/SwitcherooControl', 'net.hadess.SwitcherooControl',
        true, 'Switcheroo control', true);
    assert.equal(made.length, 1);
    assert.equal(made[0][5], flags.DO_NOT_AUTO_START_AT_CONSTRUCTION);
});

test('another graphics card is offered only by a running switcheroo-control', () => {
    const {Class} = load('DBusUtils');
    const {get} = Object.getOwnPropertyDescriptor(Class.prototype, 'discreteGpuAvailable');
    const available = proxyNoCheck => get.call({SwitcherooControl: {proxyNoCheck}});
    assert.equal(available(null), false);
    assert.equal(available({g_name_owner: null, HasDualGpu: true}), false);
    assert.equal(available({g_name_owner: ':1.5', HasDualGpu: true}), true);
    assert.equal(available({g_name_owner: ':1.5', HasDualGpu: false}), false);
    // Older switcheroo-control without HasDualGpu
    assert.equal(available({g_name_owner: ':1.5', HasDualGpu: null}), true);
});

function archiveFixture({available = true, owner = null} = {}) {
    const {Class} = load('DbusOperationsManager');
    const handlers = {};
    const makeProxy = () => ({
        g_name_owner: owner,
        calls: [],
        GetSupportedTypesRemote(action, callback, callFlag) {
            this.calls.push({action, callback, callFlag});
        },
    });
    const archive = {
        isAvailable: available,
        proxyNoCheck: available ? makeProxy() : null,
        connect: (name, callback) => {
            handlers[name] = callback;
        },
        connectToProxy: (name, callback) => {
            handlers[name] = callback;
        },
    };
    const manager = new Class({}, archive);
    const answer = (proxy, types, error = null) =>
        proxy.calls.at(-1).callback(
            error ? null : [types.map(type => ({'mime-type': type, 'default-extension': '.x'}))],
            error
        );
    return {manager, archive, handlers, makeProxy, answer};
}

test('file-roller is not started at startup; its types are fetched once, when first needed', () => {
    const f = archiveFixture();
    const proxy = f.archive.proxyNoCheck;
    assert.equal(proxy.calls.length, 0);

    const types = f.manager.decompressibleTypes;
    assert.ok(types.includes('application/zip'), 'common types until the answer');
    assert.equal(proxy.calls.length, 1);
    assert.equal(proxy.calls[0].action, 'extract');
    assert.equal(proxy.calls[0].callFlag, callFlags.NONE, 'needed now: may start it');

    assert.ok(f.manager.decompressibleTypes.includes('application/zip'));
    assert.equal(proxy.calls.length, 1, 'one request at a time');

    f.answer(proxy, ['application/x-rar', 'application/zip']);
    assert.deepEqual([...f.manager.decompressibleTypes],
        ['application/x-rar', 'application/zip']);
    proxy.g_name_owner = ':1.9';
    f.handlers['notify::g-name-owner'](proxy);
    assert.ok(f.manager.decompressibleTypes.includes('application/x-rar'));
    assert.equal(proxy.calls.length, 1, 'cached');
});

test('a running file-roller is asked in the background without starting it', () => {
    const f = archiveFixture({owner: ':1.7'});
    const proxy = f.archive.proxyNoCheck;
    assert.equal(proxy.calls.length, 1);
    assert.equal(proxy.calls[0].callFlag, callFlags.NO_AUTO_START);
    f.answer(proxy, ['application/x-7z-compressed']);
    assert.deepEqual([...f.manager.decompressibleTypes], ['application/x-7z-compressed']);
    assert.equal(proxy.calls.length, 1);
});

test('file-roller started later is asked as soon as it runs', () => {
    const f = archiveFixture();
    const proxy = f.archive.proxyNoCheck;
    f.handlers['notify::g-name-owner'](proxy);
    assert.equal(proxy.calls.length, 0, 'not running: do not start it');
    proxy.g_name_owner = ':1.8';
    f.handlers['notify::g-name-owner'](proxy);
    assert.equal(proxy.calls.length, 1);
    assert.equal(proxy.calls[0].callFlag, callFlags.NO_AUTO_START);
});

test('without file-roller nothing is extractable and nothing is asked', () => {
    const f = archiveFixture({available: false});
    assert.deepEqual([...f.manager.decompressibleTypes], []);
});

test('failed requests are retried when needed; superseded answers are ignored', () => {
    const f = archiveFixture();
    const old = f.archive.proxyNoCheck;
    assert.equal(old.calls.length, 0);
    assert.ok(f.manager.decompressibleTypes.includes('application/zip'));
    f.answer(old, [], new Error('failed'));
    assert.ok(f.manager.decompressibleTypes.includes('application/zip'));
    assert.equal(old.calls.length, 2, 'retried on the next use');

    // File-roller is replaced while the request is pending.
    f.archive.proxyNoCheck = f.makeProxy();
    f.handlers['changed-status'](f.archive, true);
    f.answer(old, ['application/x-old']);
    assert.ok(!f.manager.decompressibleTypes.includes('application/x-old'));
    const current = f.archive.proxyNoCheck;
    assert.equal(current.calls.length, 1);
    f.answer(current, ['application/x-new']);
    assert.deepEqual([...f.manager.decompressibleTypes], ['application/x-new']);

    // Removing file-roller forgets its types.
    f.archive.isAvailable = false;
    f.archive.proxyNoCheck = null;
    f.handlers['changed-status'](f.archive, false);
    assert.deepEqual([...f.manager.decompressibleTypes], []);
});
