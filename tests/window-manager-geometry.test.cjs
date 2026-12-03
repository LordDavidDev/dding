/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

class Variant {
    constructor(typeOrValue, value) {
        this.value = arguments.length === 2 ? value : typeOrValue;
        this.unpackCount = 0;
    }

    equal(other) {
        const contents = value => JSON.stringify(value, (key, entry) =>
            key === 'unpackCount' ? undefined : entry);
        return contents(this.value) === contents(other.value);
    }

    get_child_value(index) {
        return {get_variant: () => this.value[index]};
    }

    recursiveUnpack() {
        this.unpackCount++;
        return Array.isArray(this.value) ? this.value : [this.value];
    }
}

function fixture() {
    const source = fs.readFileSync(path.join(__dirname, '..', 'app/windowManager.js'), 'utf8');
    const Manager = vm.runInNewContext(`${source.slice(source.indexOf('const WindowManager = class'))}\nWindowManager`, {
        GLib: {Variant},
    });
    const manager = Object.create(Manager.prototype);
    // Existing queue tests use symbolic geometry A/B. Structured transport
    // tests below exercise the production decoder instead.
    manager._decodeDesktopUpdate = update => update.value?.[0] instanceof Variant
        ? Manager.prototype._decodeDesktopUpdate.call(manager, update)
        : {geometry: update, monitorMembers: {}};
    manager._pendingGridWindowsUpdate = null;
    manager._gridWindowsUpdatePromise = null;
    manager._lastAppliedGeometry = null;
    manager._desktopManager = {
        runSerializedDesktopMutation: callback => Promise.resolve().then(callback),
        layoutManager: {updateMonitorConfiguration() {}},
    };
    const applied = [];
    manager._applyGridWindowsUpdate = data => Promise.resolve(applied.push(...data));
    return {manager, applied};
}

test('equal received variants skip unpacking and applying', async () => {
    const {manager, applied} = fixture();
    await manager.updateGridWindows(new Variant('A'));
    const duplicate = new Variant('A');
    await manager.updateGridWindows(duplicate);
    assert.equal(duplicate.unpackCount, 0);
    assert.deepEqual(applied, ['A']);
});

test('a return to the prior geometry while another update runs is applied', async () => {
    const {manager, applied} = fixture();
    await manager.updateGridWindows(new Variant('A'));
    let finish;
    let started;
    const running = new Promise(resolve => {
        started = resolve;
    });
    manager._applyGridWindowsUpdate = async data => {
        applied.push(...data);
        if (data[0] === 'B') {
            started();
            await new Promise(resolve => {
                finish = resolve;
            });
        }
    };
    const b = manager.updateGridWindows(new Variant('B'));
    await running;
    const a = manager.updateGridWindows(new Variant('A'));
    finish();
    await Promise.all([a, b]);
    assert.deepEqual(applied, ['A', 'B', 'A']);
});

test('failed updates clear cached geometry and can be retried', async () => {
    const {manager, applied} = fixture();
    await manager.updateGridWindows(new Variant('A'));
    manager._applyGridWindowsUpdate = () => Promise.reject(new Error('apply failed'));
    await assert.rejects(manager.updateGridWindows(new Variant('B')), /apply failed/);
    assert.equal(manager._lastAppliedGeometry, null);
    manager._applyGridWindowsUpdate = data => Promise.resolve(applied.push(...data));
    await manager.updateGridWindows(new Variant('A'));
    assert.deepEqual(applied, ['A', 'A']);
});

test('different variants are applied and replace the cached geometry', async () => {
    const {manager, applied} = fixture();
    await manager.updateGridWindows(new Variant('A'));
    const b = new Variant('B');
    await manager.updateGridWindows(b);
    assert.equal(manager._lastAppliedGeometry, b);
    assert.equal(b.unpackCount, 1);
    await manager.updateGridWindows(new Variant('A'));
    assert.deepEqual(applied, ['A', 'B', 'A']);
});

function realApplyFixture() {
    const {manager} = fixture();
    const source = fs.readFileSync(path.join(__dirname, '..', 'app/desktopManager.js'), 'utf8');
    const start = source.indexOf('const DesktopManager = class');
    const Desktop = vm.runInNewContext(`${source.slice(start)}\nDesktopManager`);
    Object.setPrototypeOf(manager._desktopManager, Desktop.prototype);
    manager._desktopManager.windowManager = manager;
    delete manager._applyGridWindowsUpdate;
    const area = {
        x: 0, y: 0, width: 1920, height: 1080, zoom: 1,
        scaleFactor: 1, mutterLayoutMode: 1, monitorIndex: 0, primaryMonitor: 0,
        marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
    };
    manager._desktopList = [area];
    manager._primaryIndex = 0;
    manager._primaryMonitorIndex = 0;
    manager._priorLayoutMode = 1;
    manager._geometryNeedsRecovery = false;
    return {manager, area};
}

test('identical geometry rebuilds after a partial apply failure and retries failed recovery', async () => {
    const {manager, area} = realApplyFixture();
    const geometry = new Variant({...area, width: 1280});
    manager._handleRedisplay = () => {
        throw new Error('partial apply');
    };
    await assert.rejects(manager.updateGridWindows(geometry), /partial apply/);
    assert.equal(manager._desktopList[0].width, 1280);

    const calls = [];
    manager._desktopManager.clearAllLayersFromGrids = () => calls.push('clear');
    manager.createGridWindows = () => calls.push('rebuild');
    manager.queue_draw = () => calls.push('draw');
    manager._desktopManager.applyDesktopLayoutChange = () => {
        throw new Error('recovery failed');
    };
    await assert.rejects(manager.updateGridWindows(geometry), /recovery failed/);
    assert.equal(manager._geometryNeedsRecovery, true);
    assert.equal(manager._lastAppliedGeometry, null);

    calls.length = 0;
    manager._desktopManager.applyDesktopLayoutChange = layoutRequest => {
        assert.equal(layoutRequest.operationFlags.redisplay, true);
        assert.equal(layoutRequest.operationFlags.monitorschanged, true);
        assert.equal(layoutRequest.operationFlags.gridschanged, true);
        calls.push('layout');
    };
    await manager.updateGridWindows(geometry);
    assert.deepEqual(calls, ['clear', 'rebuild', 'layout', 'draw']);
    assert.equal(manager._geometryNeedsRecovery, false);
    assert.equal(manager._lastReceivedDesktopUpdate, geometry);
});

function snapshot(geometry, members = {}) {
    return new Variant([new Variant(geometry), {
        recursiveUnpack: () => members,
        value: members,
    }]);
}

test('identity-only updates refresh membership without relayout', async () => {
    const {manager, applied} = fixture();
    const geometry = [{monitorIndex: 0, width: 1920, height: 1080}];
    await manager.updateGridWindows(snapshot(geometry));
    const members = {0: [{connector: 'DP-1', vendor: 'vendor', product: 'product', serial: 'serial'}]};
    const update = snapshot(geometry, members);
    await manager.updateGridWindows(update);
    assert.equal(applied.length, 1);
    assert.equal(manager.monitorMembers, members);
    assert.equal(update.value[0].unpackCount, 1);
    assert.equal('monitorMembers' in applied[0], false);
    const duplicate = snapshot(geometry, members);
    await manager.updateGridWindows(duplicate);
    assert.equal(duplicate.value[0].unpackCount, 0);
});

test('geometry changes apply independently of monitor membership', async () => {
    const {manager, applied} = fixture();
    await manager.updateGridWindows(snapshot([{width: 1920, monitorIndex: 0}]));
    await manager.updateGridWindows(snapshot([{width: 1280, monitorIndex: 0}]));
    assert.equal(applied.length, 2);
    assert.deepEqual(manager.monitorMembers, {});
});

test('membership-only changes cannot suppress recovery after a geometry failure', async () => {
    const {manager} = fixture();
    const geometry = [{monitorIndex: 0, width: 1920}];
    await manager.updateGridWindows(snapshot(geometry));
    manager._applyGridWindowsUpdate = () => {
        throw new Error('partial apply');
    };
    await assert.rejects(manager.updateGridWindows(snapshot([{monitorIndex: 0, width: 1280}])));
    let recovered = false;
    manager._applyGridWindowsUpdate = () => {
        recovered = manager._geometryNeedsRecovery;
    };
    await manager.updateGridWindows(snapshot(geometry, {0: [{connector: 'DP-1'}]}));
    assert.equal(recovered, true);
});

test('successful pending recovery resolves the shared drain after an earlier failure', async () => {
    const {manager} = fixture();
    let pending;
    manager._applyGridWindowsUpdate = data => {
        if (data[0] === 'A') {
            pending = manager.updateGridWindows(new Variant('B'));
            throw new Error('first update failed');
        }
        assert.equal(manager._geometryNeedsRecovery, true);
    };
    await manager.updateGridWindows(new Variant('A'));
    await pending;
    assert.equal(manager._lastAppliedGeometry.value, 'B');
    assert.equal(manager._geometryNeedsRecovery, false);
});

test('updates without monitors keep the current geometry and membership', async () => {
    const {manager, applied} = fixture();
    let configured = 0;
    manager._desktopManager.layoutManager.updateMonitorConfiguration = () => {
        configured++;
    };
    const members = {0: [{connector: 'DP-1'}]};
    await manager.updateGridWindows(snapshot([{monitorIndex: 0, width: 1920}], members));
    const geometry = manager._lastAppliedGeometry;
    await manager.updateGridWindows(snapshot([]));
    assert.equal(applied.length, 1);
    assert.equal(configured, 1);
    assert.equal(manager._lastAppliedGeometry, geometry);
    assert.equal(manager.monitorMembers, members);
});
