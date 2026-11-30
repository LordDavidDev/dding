/* eslint-disable require-await -- Test doubles preserve asynchronous contracts. */
/* Run from the repository root: gjs tests/monitor-transport.gjs.js */
const {Gio, GLib} = imports.gi;
const read = path => new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]);
const assert = (value, message) => {
    if (!value)
        throw new Error(message);
};

// Inspect registry state without adding a production accessor for tests.
function getRegisteredProfile(manager) {
    return manager._profiles.get(manager._currentMonitorConfiguration?.key);
}

// Load production methods without starting Shell, GTK, or desktop windows.
const source = read('app/windowManager.js');
const profileErrors = [];
const Manager = new Function('GLib', 'console',
    `return (${source.slice(source.indexOf('const WindowManager = class'))
        .replace('const WindowManager = ', '').trim().replace(/;$/, '')});`)(
    GLib, {error: (...args) => profileErrors.push(args)}
);
const desktopSource = read('app/desktopManager.js');
const Desktop = new Function(
    `return (${desktopSource.slice(desktopSource.indexOf('const DesktopManager = class'))
        .replace('const DesktopManager = ', '').trim().replace(/;$/, '')});`
)();
const shellSource = read('dingManager.js');
const methodStart = shellSource.indexOf('    _getDesktopGeometry() {');
const methodEnd = shellSource.indexOf('\n    /**', methodStart);
const physical = connector => ({
    get_connector: () => connector,
    get_vendor: () => 'vendor',
    get_product: () => 'product',
    get_serial: () => connector === 'DP-1' ? 'serial' : null,
});
const logical = {
    get_number: () => 0,
    get_monitors: () => [physical('DP-1'), physical('HDMI-1')],
};
const producer = new Function('GLib', 'global', 'Main', 'St',
    `return ({${shellSource.slice(methodStart, methodEnd)}});`)(
    GLib,
    {
        backend: {get_monitor_manager: () => ({get_logical_monitors: () => [logical]})},
        workspace_manager: {get_workspace_by_index: () => ({})},
        stage: {},
    },
    {layoutManager: {monitors: [{}], primaryIndex: 0}},
    {ThemeContext: {get_for_stage: () => ({scaleFactor: 1})}}
);
producer.visibleArea = {
    getMonitorGeometry: () => ({
        x: 0, y: 0, width: 1920, height: 1080, scale: 1,
        marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
    }),
};

const manager = Object.create(Manager.prototype);
const Layout = eval(`(${read('app/layoutManager.js').replace(/^import .*;\n/gm, '').replace('export class LayoutManager', 'class LayoutManager')})`);
let finishStorageRead;
const storageRead = new Promise(resolve => {
    finishStorageRead = resolve;
});
let finishStorageWrite;
const storageWrite = new Promise(resolve => {
    finishStorageWrite = resolve;
});
let storageReadFinished = false;
const layoutManager = new Layout({
    getLayoutsStateFile: () => 'test-layouts.json',
    readJsonFile: async () => {
        const state = await storageRead;
        storageReadFinished = true;
        return state;
    },
    writeJsonFile: () => storageWrite,
});
const storageReady = layoutManager._loadProfilesPromise;
let discardedPending = 0;
let reappliedProfiles = 0;
manager._desktopManager = {
    discardPendingDropDestinations: () => {
        discardedPending++;
    },
    applyDesktopLayoutChange: async layoutRequest => {
        assert(layoutRequest.operationFlags.redisplay &&
            !layoutRequest.operationFlags.monitorschanged &&
            layoutRequest.geometryTransition === manager.geometryTransition &&
            layoutRequest.geometryTransition.changes.profileChanged,
        'Identity-only update lost its shared layoutRequest');
        reappliedProfiles++;
    },
    runSerializedDesktopMutation: callback => Promise.resolve().then(callback),
    layoutManager,
};
const applied = [];
manager._applyGridWindowsUpdate = async data => applied.push(data);
const snapshot = producer._getDesktopGeometry();
assert(snapshot.get_type_string() === 'av', 'outer envelope changed');
const decoded = manager._decodeDesktopUpdate(snapshot);
assert(decoded.monitorMembers[0].length === 2, 'mirrored members lost');
assert(decoded.monitorMembers[0][1].serial === '', 'missing specification not handled');
const desktopList = decoded.geometry.recursiveUnpack();
assert(!('monitorMembers' in desktopList[0]), 'identity leaked into geometry');

const withoutMembers = new GLib.Variant('av', [
    decoded.geometry, new GLib.Variant('a{iaa{sv}}', {}),
]);

// Verify the command-line sender emits the same two-child protocol.
const appSource = read('app/adw-ding.js');
const extractMethod = name => {
    const start = appSource.indexOf(`        ${name}(`);
    const end = appSource.indexOf('\n        }', start) + '\n        }'.length;
    return appSource.slice(start, end);
};
const commandProducer = new Function('GLib', `return ({
    ${extractMethod('_initializeDesktopOptions')},
    ${extractMethod('_onCommandLine')}
});`)(GLib);
let commandSnapshot;
commandProducer.newdesktops = [{...desktopList[0]}];
commandProducer.primaryIndex = 0;
commandProducer._parseOptions = () => {};
commandProducer.desktopManager = {
    windowManager: {
        updateGridWindows: data => {
            commandSnapshot = data;
            return Promise.resolve();
        },
    },
};
commandProducer._onCommandLine({}, {
    get_arguments: () => [], get_is_remote: () => true, set_exit_status: () => {},
});
const commandDecoded = manager._decodeDesktopUpdate(commandSnapshot);
assert(commandDecoded.geometry.recursiveUnpack()[0].width === 1920, 'command-line geometry lost');
assert(Object.keys(commandDecoded.monitorMembers).length === 0, 'command-line invented membership');

// Exercise actual GLib equality, decoding, coalescing, and recovery.
const loop = new GLib.MainLoop(null, false);
let failure = null;
(async () => {
    await manager.updateGridWindows(withoutMembers);
    await manager.updateGridWindows(snapshot);
    assert(applied.length === 1, 'identity-only update recomputed geometry');
    assert(discardedPending === 1,
        'Identity profile change kept pending drops');
    assert(reappliedProfiles === 1, 'Identity profile was not applied');
    assert(manager.monitorMembers[0].length === 2, 'identity-only update was discarded');
    assert(getRegisteredProfile(layoutManager).monitors[0].members.length === 2, 'layout manager missed identity-only update');
    assert(!storageReadFinished, 'Geometry waited for disk read');
    finishStorageRead({
        version: 1, profiles: [],
        lastActiveProfileKeysByNamespace: {},
    });
    await storageReady;
    const pendingWrite = layoutManager._savePendingProfiles();
    const changed = new GLib.Variant('av', [
        new GLib.Variant('av', [new GLib.Variant('a{sd}', {
            ...desktopList[0], width: 1280,
        })]),
        snapshot.get_child_value(1).get_variant(),
    ]);
    let release;
    let started;
    const running = new Promise(resolve => {
        started = resolve;
    });
    manager._applyGridWindowsUpdate = async data => {
        applied.push(data);
        if (data[0].width === 1280) {
            started();
            await new Promise(resolve => {
                release = resolve;
            });
        }
    };
    const b = manager.updateGridWindows(changed);
    await running;
    const a = manager.updateGridWindows(snapshot);
    release();
    await Promise.all([a, b]);
    assert(applied.length === 3 && applied[2][0].width === 1920, 'A-B-A update lost');
    assert(discardedPending === 3, 'A-B-A profile changes kept pending drops');
    assert(profileErrors.length === 0, 'Profile transition reported an error');
    manager._applyGridWindowsUpdate = async () => {
        throw new Error('partial apply');
    };
    try {
        await manager.updateGridWindows(changed);
        throw new Error('failure not propagated');
    } catch (error) {
        assert(error.message === 'partial apply', 'unexpected failure');
    }
    let recovered = false;
    manager._applyGridWindowsUpdate = async () => {
        recovered = manager._geometryNeedsRecovery;
    };
    await manager.updateGridWindows(snapshot);
    assert(recovered && !manager._geometryNeedsRecovery, 'failed geometry not recovered');
    const previousProfile = getRegisteredProfile(layoutManager);
    layoutManager.updateMonitorConfiguration = () => {
        throw new Error('profile failed');
    };
    let rendered = false;
    manager._applyGridWindowsUpdate = async () => {
        rendered = true;
    };
    await manager.updateGridWindows(changed);
    assert(rendered, 'profile failure blocked geometry');
    assert(profileErrors.some(args => args[0].message === 'profile failed'),
        'profile failure was not reported');
    assert(getRegisteredProfile(layoutManager) === previousProfile, 'profile failure discarded prior state');
    assert(!manager._geometryNeedsRecovery, 'profile failure triggered geometry recovery');
    // Lifecycle overrides travel with the same operation as its geometry.
    for (const scenario of ['first', 'resize', 'grid', 'margin', 'count',
        'count-timeout', 'count-failure', 'count-no-animation', 'recovery']) {
        const probe = Object.create(Manager.prototype);
        const nextGeometry = [{...desktopList[0], monitorIndex: 7}];
        const monitorCountChanged = scenario.startsWith('count');
        const rebuild = monitorCountChanged || scenario === 'recovery';
        const animations = scenario !== 'count-no-animation';
        const fade = monitorCountChanged && animations;
        const flags = {
            firstDesktop: scenario === 'first',
            monitorCountChanged,
            monitorschangedList: scenario === 'resize' ? [0] : [],
            gridschangedList: ['resize', 'grid', 'margin'].includes(scenario) ? [0] : [],
            marginsChanged: scenario === 'margin',
            monitorschanged: scenario === 'resize',
            gridschanged: ['grid', 'margin'].includes(scenario),
            redisplay: ['resize', 'grid', 'margin'].includes(scenario),
        };
        probe._desktopList = nextGeometry;
        probe._monitorMembers = {};
        probe._primaryIndex = 0;
        probe._geometryNeedsRecovery = scenario === 'recovery';
        probe._computeDesktopChangeInfo = () => flags;
        const events = [];
        const placementError = new Error('Test placement failed');
        let clearedOperation;
        let appliedOperation;
        probe._desktopManager = Object.assign(Object.create(Desktop.prototype), {
            windowManager: probe,
            Enums: {DESKTOP_FADE_OUT_DURATION_MS: 220},
            Prefs: {globalAnimations: animations},
            DesktopIconsUtil: {
                waitDelayMs(ms) {
                    assert(ms === 310, 'Rebuild ignored the fade-out duration');
                    return scenario === 'count-timeout'
                        ? Promise.resolve() : new Promise(() => {});
                },
            },
            clearAllLayersFromGrids(layoutRequest) {
                clearedOperation = layoutRequest;
            },
            async redisplayDesktop(layoutRequest) {
                this.clearAllLayersFromGrids(layoutRequest);
                probe.resizeExistingGrids(layoutRequest.geometryTransition.changes);
                await this.applyDesktopLayoutChange(layoutRequest);
            },
            async applyDesktopLayoutChange(layoutRequest) {
                appliedOperation = layoutRequest;
                if (fade)
                    events.push('place');
                if (scenario === 'count-failure')
                    throw placementError;
            },
        });
        probe._desktops = [{
            // Exercise renumbering: selection must use destination indices.
            monitorIndex: 0,
            updateGridDescription() {},
            resizeWindow() {
                events.push('window');
            },
            resizeGrid() {
                events.push('grid');
            },
            finishRelayoutGlide() {},
            finishWindowRelayoutAnimation() {},
            async fadeOutForMonitorChange() {
                events.push('fade-out');
                if (scenario === 'count-timeout')
                    await new Promise(() => {});
            },
            hideDesktopWhilePlacingItems() {
                events.push('hide-for-placement');
            },
            fadeInDesktop() {
                events.push('fade-in');
            },
            restoreLiveDesktop() {
                events.push('show-live');
            },
        }];
        probe.createGridWindows = async () => events.push('rebuild');
        probe.queue_draw = () => {};
        let rebuildError;
        try {
            // eslint-disable-next-line no-await-in-loop -- Verify each settled state.
            await probe._applyGridWindowsUpdate(nextGeometry);
        } catch (error) {
            rebuildError = error;
        }
        assert(rebuildError === (scenario === 'count-failure' ? placementError : undefined),
            'Rebuild changed the placement result');
        assert(clearedOperation.geometryTransition === probe.geometryTransition,
            'Clearing lost the layoutRequest geometry');
        assert(probe.geometryTransition.changes.windowsRebuilt ===
            (rebuild || scenario === 'first'), 'Incorrect rebuild fact');

        if (scenario === 'first') {
            assert(!appliedOperation, 'First geometry performed early placement');
            assert(events.join(',') === 'rebuild', 'Startup animated the rebuild');
            continue;
        }

        assert(appliedOperation === clearedOperation,
            'Clearing and placement received different operations');
        assert(appliedOperation.operationFlags.gridschanged ===
            (rebuild || scenario === 'grid' || scenario === 'margin'), 'Grid execution override lost');
        assert(appliedOperation.operationFlags.marginsChanged ===
            (scenario === 'margin'), 'Margin execution flag lost');
        assert(appliedOperation.operationFlags.monitorschanged ===
            (rebuild || scenario === 'resize'), 'Monitor override lost');
        let expectedEvents = 'grid';

        if (scenario === 'count-failure')
            expectedEvents = 'fade-out,rebuild,hide-for-placement,place,show-live';
        else if (fade)
            expectedEvents = 'fade-out,rebuild,hide-for-placement,place,fade-in';
        else if (rebuild)
            expectedEvents = 'rebuild';
        else if (scenario === 'resize')
            expectedEvents = 'window,grid';

        assert(events.join(',') === expectedEvents,
            'Lifecycle or renumbered resize changed');
    }
    finishStorageWrite();
    await pendingWrite;
})().catch(error => {
    failure = error;
}).finally(() => loop.quit());
loop.run();
if (failure)
    throw failure;
print('Monitor transport, identity-only deduplication, A-B-A, and recovery passed');

// WindowManager compares margins once; the geometry snapshot does not repeat flags.
const baselineGeometry = {
    monitorIndex: 0, primaryMonitor: 0, x: 0, y: 0,
    width: 1920, height: 1080, zoom: 1, scaleFactor: 1,
    marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
};
for (const [patch, expected] of [
    [{}, false], [{marginLeft: 40}, true],
    [{x: 100}, false], [{x: 100, marginLeft: 40}, true],
]) {
    const probe = Object.create(Manager.prototype);
    probe._desktopList = [baselineGeometry];
    probe._priorPrimaryMonitorIndex = 0;
    probe._primaryMonitorIndex = 0;
    probe._monitorMembers = [];
    probe._updatePrimaryStateAndZoomInfo = () => {};
    const current = [{...baselineGeometry, ...patch}];
    const changes = probe._computeDesktopChangeInfo(current);
    assert(changes.marginsChanged === expected,
        'WindowManager lost the margin-change comparison');
    assert(new Set(changes.gridschangedList).size ===
        changes.gridschangedList.length, 'Grid changes contain duplicate indices');
    probe._recordGeometryTransition(current, changes);
    assert(!Object.hasOwn(probe.geometryTransition.changes, 'marginsChanged'),
        'Geometry snapshot duplicated the margin operation flag');
}
print('Margin comparison is retained without duplicating operation flags');
