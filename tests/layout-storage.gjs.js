/* eslint-disable require-await -- Test doubles preserve asynchronous contracts. */
// Run from the repository root: gjs -m tests/layout-storage.gjs.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Inspect registry state without adding a production accessor for tests.
function getRegisteredProfile(manager) {
    return manager._profiles.get(manager._currentMonitorConfiguration?.key);
}

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((accept, decline) => {
        resolve = accept;
        reject = decline;
    });
    return {promise, resolve, reject};
}

function configure(manager, width = 1920) {
    manager.updateMonitorConfiguration([{
        monitorIndex: 0, width, height: 1080, zoom: 1, scaleFactor: 1,
    }], {0: [{connector: 'DP-1', vendor: '', product: '', serial: ''}]});
}

// Supply the same utility interface used by the application.
function desktopUtilities({read, write}) {
    return {
        getLayoutsStateFile: () => 'test-layouts.json',
        readJsonFile: read,
        writeJsonFile: (_file, state) => write(state),
    };
}

const sourceManager = new LayoutManager(desktopUtilities({
    read: async () => {
        throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND,
            'Missing file');
    },
    write: async () => {},
}));
sourceManager.setNamespace('file:///desktop');
configure(sourceManager);
const savedProfile = {
    ...getRegisteredProfile(sourceManager),
    monitors: {
        m0: {
            ...getRegisteredProfile(sourceManager).monitors[0],
            usableWidth: 1920, usableHeight: 1080,
        },
    },
    placements: {
        icons: {
            iconA: {
                monitor: 'm0', x: 20, y: 30,
                authority: 'baseline',
            },
        }, widgets: {},
    },
};
const delayedRead = deferred();
const delayedWrite = deferred();
const writes = [];
const manager = new LayoutManager(desktopUtilities({
    read: () => delayedRead.promise,
    write: async state => {
        writes.push(state);

        if (writes.length === 1)
            await delayedWrite.promise;
    },
}));
manager.setNamespace('file:///desktop');
const ready = manager._loadProfilesPromise;
configure(manager);
configure(manager, 1280);
const activeKeyDuringRead = getRegisteredProfile(manager)?.key ?? null;
assert(writes.length === 0, 'Write started before loading completed');
delayedRead.resolve({
    version: 2, lastActiveProfileKeysByNamespace: {},
    profiles: [savedProfile],
});
await ready;
assert((getRegisteredProfile(manager)?.key ?? null) === activeKeyDuringRead,
    'Loading changed active configuration');
assert(manager._profiles.size === 2, 'Startup configurations lost in merge');
assert(manager._profiles.get(savedProfile.key).placements.icons.iconA.x === 20,
    'Startup snapshot overwrote saved positions');
configure(manager);
assert(getRegisteredProfile(manager) === manager._profiles.get(savedProfile.key),
    'Returning configuration did not select the loaded profile');
assert(getRegisteredProfile(manager).placements.icons.iconA.x === 20,
    'Active profile did not expose saved positions');
configure(manager, 1280);
const flushing = manager._savePendingProfiles();
await Promise.resolve();
await Promise.resolve();
assert(writes.length === 1, 'Flush did not start a write');
configure(manager, 1600);
configure(manager, 1440);
assert(writes.length === 1, 'Concurrent write started');
delayedWrite.resolve();
await flushing;
assert(writes.length === 2 && writes[1].profiles.length === 4,
    'Writer did not drain the newest pending state');
assert(writes[0].profiles.length === 2, 'In-flight snapshot mutated');
assert(writes[1].version === 2, 'Writer did not use the layout schema');
const restartedManager = new LayoutManager(desktopUtilities({
    read: async () => JSON.parse(JSON.stringify(writes[1])),
    write: async () => {
        throw new Error('Unchanged load wrote data');
    },
}));
await restartedManager._loadProfilesPromise;
assert(restartedManager._profiles.size === 4, 'Restart round trip failed');

let failingWrites = 0;
const failedManager = new LayoutManager(desktopUtilities({
    read: async () => {
        throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND,
            'Missing file');
    },
    write: async () => {
        failingWrites++;

        if (failingWrites === 1)
            throw new Error('Disk full');
    },
}));
failedManager.setNamespace('file:///desktop');
configure(failedManager);
await failedManager._loadProfilesPromise;
let writeFailed = false;

try {
    await failedManager._savePendingProfiles();
} catch (error) {
    writeFailed = error.message === 'Disk full';
}

assert(writeFailed, 'Write failure was hidden');
await failedManager._savePendingProfiles();
assert(failingWrites === 2, 'Dirty state was lost after write failure');

for (const invalidState of [
    {version: 99, profiles: []},
    {
        version: 2, lastActiveProfileKeysByNamespace: {},
        profiles: [{...savedProfile, key: 'incorrect'}],
    },
]) {
    let writesAfterBadRead = 0;
    const freshManager = new LayoutManager(desktopUtilities({
        read: async () => invalidState,
        write: async () => {
            writesAfterBadRead++;
        },
    }));
    // eslint-disable-next-line no-await-in-loop -- Verify each settled state.
    await freshManager.waitForProfiles();
    freshManager.setNamespace('file:///desktop');
    configure(freshManager);
    // eslint-disable-next-line no-await-in-loop -- Verify each settled state.
    await freshManager._savePendingProfiles();
    assert(writesAfterBadRead === 1,
        'Failed read prevented fresh writes');
}

// Positions survive restart, including absent items and pinned coordinates.
const layoutSnapshot = {
    key: getRegisteredProfile(sourceManager).key,
    namespace: 'file:///desktop',
    monitors: {
        m0: {
            ...sourceManager._copyLayoutMonitor(getRegisteredProfile(sourceManager)
            .monitors[0]), usableWidth: 1920, usableHeight: 1040,
        },
    },
    placements: {
        icons: {known: {monitor: 'm0', x: 20, y: 30}},
        widgets: {
            pinned: {
                monitor: 'm0', x: -10, y: 40,
                width: 200, height: 150,
            },
        },
    },
};
await sourceManager.waitForProfiles();
assert(sourceManager._sourceLayout === null &&
    sourceManager.sourceMonitorIndices.size === 0,
'Missing JSON file did not initialize the first-use empty mapping');
sourceManager.reconcileLayout(layoutSnapshot, ['known']);
let savedLayoutState;
sourceManager._desktopUtilities.writeJsonFile = async (_file, state) => {
    savedLayoutState = JSON.parse(JSON.stringify(state));
};
await sourceManager._savePendingProfiles();
const positionRead = deferred();
const positionManager = new LayoutManager(desktopUtilities({
    read: () => positionRead.promise,
    write: async () => {},
}));
positionManager.setNamespace('file:///desktop');
configure(positionManager);
let positionsReady = false;
const positionsLoading = positionManager.waitForProfiles().then(() => {
    positionsReady = true;
});
await Promise.resolve();
assert(!positionsReady, 'Readiness resolved before disk read');
positionRead.resolve(savedLayoutState);
await positionsLoading;
assert(positionManager.rememberedLayout.placements.icons.known.x === 20 &&
    positionManager.rememberedLayout.placements.icons.known.authority === 'user',
'Icon position or authority lost on restart');
assert(positionManager.rememberedLayout.placements.widgets.pinned.x === -10,
    'Negative pinned position lost on restart');
positionManager.reconcileLayout({
    ...layoutSnapshot,
    placements: {icons: {}, widgets: {}},
});
assert(positionManager.rememberedLayout.placements.icons.known.x === 20,
    'Missing file was pruned during startup reconciliation');
for (const invalidProfile of [
    {...savedLayoutState.profiles[0], placements: {icons: [], widgets: {}}},
    {
        ...savedLayoutState.profiles[0], placements: {
            icons: {
                bad: {
                    monitor: 'unknown', x: 1, y: 2,
                    authority: 'baseline',
                },
            }, widgets: {},
        },
    },
]) {
    let rejected = false;

    try {
        positionManager._validateSavedState({
            version: 2,
            lastActiveProfileKeysByNamespace: {},
            profiles: [invalidProfile],
        });
    } catch (_error) {
        rejected = true;
    }

    assert(rejected, 'Invalid position data was accepted');
}

// Exercise the actual utility methods against temporary local files.
const utilityFile = Gio.File.new_for_path('app/utils/desktopIconsUtil.js');
const [, utilityBytes] = utilityFile.load_contents(null);
const utilitySource = new TextDecoder().decode(utilityBytes);
const extractMethod = name => {
    const marker = new RegExp(`    (?:async )?${name}\\(`);
    const start = utilitySource.search(marker);
    const end = utilitySource.indexOf('\n    }', start) + '\n    }'.length;
    return utilitySource.slice(start, end);
};
const utilities = new Function('Gio', 'GLib', `return ({
    ${extractMethod('readJsonFile')},
    ${extractMethod('writeJsonFile')},
    ${extractMethod('replaceFileContentsAsync')}
});`)(Gio, GLib);
Gio._promisify(Gio.File.prototype, 'load_contents_async');
const temporaryDirectory = GLib.dir_make_tmp('ding-layout-storage-XXXXXX');
const stateFile = Gio.File.new_for_path(`${temporaryDirectory}/layouts.json`);
utilities.FileUtils = {recursivelyMakeDir: async () => {}};

try {
    let missingFileReported = false;

    try {
        await utilities.readJsonFile(stateFile, null, true);
    } catch (error) {
        missingFileReported = error.matches(Gio.IOErrorEnum,
            Gio.IOErrorEnum.NOT_FOUND);
    }

    assert(missingFileReported, 'Strict reader hid missing file');
    await utilities.writeJsonFile(stateFile, writes[1]);
    const roundTrip = await utilities.readJsonFile(stateFile, null, true);
    assert(roundTrip.profiles.length === 4, 'Real Gio round trip failed');
    const constructorLoadedManager = new LayoutManager({
        getLayoutsStateFile: () => stateFile,
        readJsonFile: (file, cancellable, strict) =>
            utilities.readJsonFile(file, cancellable, strict),
        writeJsonFile: (file, state) => utilities.writeJsonFile(file, state),
    });
    // Flush immediately while constructor-started loading is still pending.
    await constructorLoadedManager._savePendingProfiles();
    assert(constructorLoadedManager._profiles.size === 4,
        'Constructor did not initialize storage with shared app utilities');
    await utilities.replaceFileContentsAsync(stateFile, '{invalid', null);
    let malformedRejected = false;

    try {
        await utilities.readJsonFile(stateFile, null, true);
    } catch (error) {
        malformedRejected = error instanceof SyntaxError;
    }

    assert(malformedRejected, 'Malformed JSON was treated as first use');

    // A corrupt primary file automatically recovers from its valid `~` backup
    // without overwriting that backup with the corrupt primary bytes.
    const backupFile = Gio.File.new_for_path(`${temporaryDirectory}/layouts.json~`);
    const recoveredManager = new LayoutManager({
        getLayoutsStateFile: () => stateFile,
        readJsonFile: (file, cancellable, strict) =>
            utilities.readJsonFile(file, cancellable, strict),
        writeJsonFile: (file, state, cancellable, makeBackup) =>
            utilities.writeJsonFile(file, state, cancellable, makeBackup),
    });
    await recoveredManager.waitForProfiles();
    assert(recoveredManager._profiles.size === 4,
        'Corrupt layouts.json did not recover from valid layouts.json~ backup');
    await recoveredManager._savePendingProfiles();
    const healedPrimary = await utilities.readJsonFile(stateFile, null, true);
    const preservedBackup = await utilities.readJsonFile(backupFile, null, true);
    assert(healedPrimary.profiles.length === 4 &&
        preservedBackup.profiles.length === 4,
    'Healing write failed or clobbered valid backup with corrupt primary');

    // A missing primary file also recovers from a valid `~` backup.
    stateFile.delete(null);
    const missingPrimaryManager = new LayoutManager({
        getLayoutsStateFile: () => stateFile,
        readJsonFile: (file, cancellable, strict) =>
            utilities.readJsonFile(file, cancellable, strict),
        writeJsonFile: (file, state, cancellable, makeBackup) =>
            utilities.writeJsonFile(file, state, cancellable, makeBackup),
    });
    await missingPrimaryManager.waitForProfiles();
    assert(missingPrimaryManager._profiles.size === 4,
        'Missing layouts.json did not recover from valid layouts.json~ backup');
    await missingPrimaryManager._savePendingProfiles();
    assert(stateFile.query_exists(null),
        'Missing layouts.json was not healed from backup');

    // When both primary and backup are invalid, start fresh without blindly
    // queueing an empty overwrite save.
    await utilities.replaceFileContentsAsync(stateFile, '{invalid', null);
    await utilities.replaceFileContentsAsync(stateFile, 'null', null);
    let nullRejected = false;
    let unexpectedWrite = false;

    try {
        const nullManager = new LayoutManager({
            getLayoutsStateFile: () => stateFile,
            readJsonFile: (file, cancellable, strict) =>
                utilities.readJsonFile(file, cancellable, strict),
            writeJsonFile: async () => {
                unexpectedWrite = true;
            },
        });
        await nullManager.waitForProfiles();
        nullRejected = nullManager._rememberedLayouts.size === 0 &&
            nullManager._pendingSave === null &&
            !unexpectedWrite;
    } catch (_error) {
        nullRejected = true;
    }

    assert(nullRejected, 'JSON null was treated as a missing file or queued an empty overwrite');
} finally {
    const directory = Gio.File.new_for_path(temporaryDirectory);
    const children = directory.enumerate_children('standard::name',
        Gio.FileQueryInfoFlags.NONE, null);
    let childInfo;

    while ((childInfo = children.next_file(null)))
        directory.get_child(childInfo.get_name()).delete(null);

    children.close(null);
    directory.delete(null);
}
// Shutdown requests the saves without blocking; the application is held
// until they settle.
const [, desktopManagerBytes] = Gio.File.new_for_path(
    'app/desktopManager.js').load_contents(null);
const desktopManagerSource = new TextDecoder().decode(desktopManagerBytes);
const terminationStart = desktopManagerSource.indexOf('    terminateProgram()');
const terminationEnd = desktopManagerSource.indexOf(
    '\n    }', terminationStart) + '\n    }'.length;
const terminateProgram = new Function(`return ({${
    desktopManagerSource.slice(terminationStart, terminationEnd)
}}).terminateProgram;`)();
const pendingShutdownSave = deferred();
const shutdownOrder = [];
let saveRequested = false;
let shutdownHeldUntil = null;
terminateProgram.call({
    layoutManager: {
        stopLayoutManager() {
            shutdownOrder.push('layout');
            return LayoutManager.prototype.stopLayoutManager.call(this);
        },
        _savePendingProfiles() {
            saveRequested = true;
            return pendingShutdownSave.promise;
        },
    },
    windowManager: {
        stopDragHandling() {},
        destroyDesktops: () => shutdownOrder.push('windows'),
    },
    clipboardManager: {destroy() {}},
    dragManager: {destroy() {}},
    dropOperations: {destroy() {}},
    desktopMonitor: {stopMonitoring() {}},
    Prefs: {},
    _holdUntilLayoutSaved: saved => {
        shutdownHeldUntil = saved;
    },
    _displayList: [],
    _stopWidgetDisplay: () => shutdownOrder.push('widgets'),
});
assert(saveRequested, 'Layout shutdown did not request save');
assert(shutdownOrder.join(',') === 'layout,widgets,windows',
    'Shutdown order changed or waited for the pending save');
let shutdownReleased = false;
shutdownHeldUntil.then(() => {
    shutdownReleased = true;
});
await Promise.resolve();
await Promise.resolve();
assert(!shutdownReleased, 'Shutdown released before the pending save');
pendingShutdownSave.resolve();
await pendingShutdownSave.promise;
await shutdownHeldUntil;
assert(shutdownReleased, 'Shutdown hold did not settle after the save');
print('Async loading, merging, pending writes, failures and Gio I/O passed');

// Edits made while a position snapshot is writing remain queued.
const positionWrite = deferred();
const positionWrites = [];
positionManager._desktopUtilities.writeJsonFile = async (_file, state) => {
    positionWrites.push(state);

    if (positionWrites.length === 1)
        await positionWrite.promise;
};
positionManager.reconcileLayout({
    ...layoutSnapshot, placements: {
        ...layoutSnapshot.placements,
        icons: {known: {monitor: 'm0', x: 50, y: 60}},
    },
}, ['known']);
const savingPositions = positionManager._savePendingProfiles();
await Promise.resolve();
await Promise.resolve();
positionManager.reconcileLayout({
    ...layoutSnapshot, placements: {
        ...layoutSnapshot.placements,
        icons: {known: {monitor: 'm0', x: 70, y: 80}},
    },
}, ['known']);
positionWrite.resolve();
await savingPositions;
assert(positionWrites.length === 2 &&
    positionWrites[0].profiles[0].placements.icons.known.x === 50 &&
    positionWrites[1].profiles[0].placements.icons.known.x === 70,
'Concurrent position edit was lost or changed the in-flight snapshot');
print('Position persistence, readiness, validation and concurrent edits passed');

// Identical accepted edits preserve memory identity and request no disk write.
let unchangedWrites = 0;
const unchangedManager = new LayoutManager(desktopUtilities({
    read: async () => null,
    write: async () => {
        unchangedWrites++;
    },
}));
await unchangedManager.waitForProfiles();
unchangedManager.setNamespace('file:///desktop');
configure(unchangedManager);
unchangedManager.reconcileLayout(layoutSnapshot, ['known'], ['pinned']);
await unchangedManager._savePendingProfiles();
const establishedLayout = unchangedManager.rememberedLayout;
const establishedWrites = unchangedWrites;
const reorderedSnapshot = {
    ...layoutSnapshot,
    monitors: {surface: layoutSnapshot.monitors.m0},
    placements: {
        icons: {
            known: {
                ...layoutSnapshot.placements.icons.known,
                monitor: 'surface',
            },
        },
        widgets: {
            pinned: {
                ...layoutSnapshot.placements.widgets.pinned,
                monitor: 'surface',
            },
        },
    },
};
unchangedManager.reconcileLayout(reorderedSnapshot, ['known'], ['pinned']);
assert(unchangedManager.rememberedLayout === establishedLayout &&
    unchangedManager._pendingSave === null,
'Identical edit replaced memory or queued a save');
await unchangedManager._savePendingProfiles();
assert(unchangedWrites === establishedWrites,
    'Identical accepted edit wrote the layout file');

const movedSnapshot = JSON.parse(JSON.stringify(reorderedSnapshot));
movedSnapshot.placements.icons.known.x++;
unchangedManager.reconcileLayout(movedSnapshot, ['known'], ['pinned']);
assert(unchangedManager.rememberedLayout !== establishedLayout,
    'Position edit did not replace memory');
await unchangedManager._savePendingProfiles();
assert(unchangedWrites === establishedWrites + 1,
    'Position edit did not persist');

unchangedManager.reconcileLayout(movedSnapshot, [], ['pinned'], 'established');
await unchangedManager._savePendingProfiles();
assert(unchangedWrites === establishedWrites + 2 &&
    unchangedManager.rememberedLayout.placements.widgets.pinned.authority ===
        'established', 'Authority-only edit was discarded');

for (const dimension of ['width', 'height']) {
    movedSnapshot.placements.widgets.pinned[dimension]++;
    unchangedManager.reconcileLayout(movedSnapshot, [], ['pinned'],
        'established');
    // eslint-disable-next-line no-await-in-loop -- Verify each settled state.
    await unchangedManager._savePendingProfiles();
}
assert(unchangedWrites === establishedWrites + 4,
    'Widget size edits did not persist');
const resizedLayout = unchangedManager.rememberedLayout;
unchangedManager.reconcileLayout(movedSnapshot, [], ['pinned'], 'established');
assert(unchangedManager.rememberedLayout === resizedLayout &&
    unchangedManager._pendingSave === null,
'Identical widget size edit queued another save');
print('Identical edits skip copies/writes; position, size and authority persist');

// Bursts share one timer; explicit flush cancels it and startup waits do not
// create more timers while the writer is already waiting for profile loading.
const scheduledTimers = new Map();
let scheduledCount = 0;
const schedulingRead = deferred();
let scheduledWrites = 0;
const [, schedulingBytes] = Gio.File.new_for_path('app/layoutManager.js')
    .load_contents(null);
const schedulingSource = new TextDecoder().decode(schedulingBytes)
    .replace(/^import .*;\n/gm, '')
    .replace('export class LayoutManager', 'class LayoutManager');
const SchedulingLayout = new Function('Gio', 'GLib',
    `return (${schedulingSource});`)(Gio, {
    PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
    timeout_add(_priority, delay, callback) {
        assert(delay === 500, 'Save delay changed');
        const id = ++scheduledCount;
        scheduledTimers.set(id, callback);
        return id;
    },
    source_remove(id) {
        assert(scheduledTimers.delete(id), 'Cancelled an inactive timer');
    },
});
const schedulingManager = new SchedulingLayout(desktopUtilities({
    read: () => schedulingRead.promise,
    write: async () => {
        scheduledWrites++;
    },
}));
schedulingManager.setNamespace('file:///desktop');
configure(schedulingManager);
schedulingManager._queueSave();
schedulingManager._queueSave();
assert(scheduledCount === 1 && scheduledTimers.size === 1,
    'Save burst scheduled duplicate timers');
const startupFlush = schedulingManager._savePendingProfiles();
schedulingManager._queueSave();
assert(scheduledTimers.size === 0 && scheduledCount === 1,
    'Explicit flush left a timer or startup wait scheduled another');
schedulingRead.resolve(null);
await startupFlush;
assert(scheduledWrites === 1, 'Startup burst did not write the latest state');
schedulingManager._queueSave();
schedulingManager._queueSave();
assert(scheduledCount === 2 && scheduledTimers.size === 1,
    'Later save burst did not share one new timer');
const [scheduledId, scheduledCallback] = [...scheduledTimers][0];
scheduledTimers.delete(scheduledId);
scheduledCallback();
await schedulingManager._savingProfiles;
assert(scheduledWrites === 2 && schedulingManager._saveTimeoutId === 0,
    'Scheduled save failed to write or release its timer');
print('Save bursts, explicit flush and startup waits share scheduled work');

// The last settled profile supplies startup adaptation, not file order.
assert(savedLayoutState.lastActiveProfileKeysByNamespace['file:///desktop'] ===
    layoutSnapshot.key, 'Last active profile was not persisted');
const unseenStartup = new LayoutManager(desktopUtilities({
    read: async () => savedLayoutState,
    write: async () => {},
}));
unseenStartup.setNamespace('file:///desktop');
configure(unseenStartup, 1600);
await unseenStartup.waitForProfiles();
assert(unseenStartup.profileTransition.source.profileKey === layoutSnapshot.key &&
    unseenStartup.profileTransition.destination.layout === null &&
    unseenStartup.profileTransition.requiresTransformation,
'Unseen startup target did not select the last settled source');
const lateGeometryStartup = new LayoutManager(desktopUtilities({
    read: async () => savedLayoutState,
    write: async () => {},
}));
await lateGeometryStartup.waitForProfiles();
lateGeometryStartup.setNamespace('file:///desktop');
configure(lateGeometryStartup, 1600);
assert(lateGeometryStartup.profileTransition.source.profileKey ===
    layoutSnapshot.key, 'Geometry after loading lost startup source');
configure(lateGeometryStartup);
assert(lateGeometryStartup.profileTransition.destination.layout !== null &&
    !lateGeometryStartup.profileTransition.requiresTransformation,
'Known target incorrectly requested transformation');
print('Last-active persistence and both startup arrival orders passed');

// Accept settled margin geometry and positions atomically, preserving authority.
const marginManager = Object.create(LayoutManager.prototype);
marginManager._namespace = layoutSnapshot.namespace;
marginManager._currentMonitorConfiguration = {key: layoutSnapshot.key};
marginManager._rememberedLayouts = new Map();
marginManager._lastActiveProfileKeysByNamespace = {};
let marginSaves = 0;
marginManager._queueSave = () => marginSaves++;
marginManager.reconcileLayout(layoutSnapshot, ['known']);
const beforeMargin = marginManager.rememberedLayout;
const adaptedSnapshot = JSON.parse(JSON.stringify(layoutSnapshot));
adaptedSnapshot.monitors = {
    m9: {
        ...adaptedSnapshot.monitors.m0, usableWidth: 1800, usableHeight: 1000,
    },
};
adaptedSnapshot.placements.icons.known = {monitor: 'm9', x: 50, y: 70};
adaptedSnapshot.placements.widgets.pinned = {
    ...adaptedSnapshot.placements.widgets.pinned,
    monitor: 'm9', x: -20, y: 60,
};

// Edits and new arrivals are mapped back without replacing reference geometry
// or accepting automatic movements of other known items.
const referenceManager = Object.create(LayoutManager.prototype);
referenceManager._namespace = layoutSnapshot.namespace;
referenceManager._currentMonitorConfiguration = {key: layoutSnapshot.key};
referenceManager._rememberedLayouts = new Map([[layoutSnapshot.key, beforeMargin]]);
referenceManager._lastActiveProfileKeysByNamespace = {};
referenceManager._queueSave = () => {};
const editedSnapshot = JSON.parse(JSON.stringify(adaptedSnapshot));
editedSnapshot.placements.icons.added = {monitor: 'm9', x: 90, y: 120};
referenceManager.reconcileLayout(editedSnapshot, ['known'], ['pinned']);
const mappedReference = referenceManager.rememberedLayout;
const referenceMonitor = beforeMargin.monitors.m0;
assert(mappedReference.monitors.m0.usableWidth === referenceMonitor.usableWidth &&
    mappedReference.monitors.m0.usableHeight === referenceMonitor.usableHeight &&
    Math.abs(mappedReference.placements.icons.known.x -
        50 * referenceMonitor.usableWidth / 1800) < 1e-9 &&
    Math.abs(mappedReference.placements.icons.known.y -
        70 * referenceMonitor.usableHeight / 1000) < 1e-9 &&
    Math.abs(mappedReference.placements.icons.added.x -
        90 * referenceMonitor.usableWidth / 1800) < 1e-9 &&
    mappedReference.placements.icons.added.authority === 'baseline' &&
    Math.abs(mappedReference.placements.widgets.pinned.x -
        -20 * referenceMonitor.usableWidth / 1800) < 1e-9 &&
    mappedReference.placements.widgets.pinned.width ===
        beforeMargin.placements.widgets.pinned.width,
'Edits in adapted geometry must map to the original reference area');
assert(beforeMargin.placements.icons.known.x === 20 &&
    !Object.hasOwn(beforeMargin.placements.icons, 'added'),
'Reconciling an adapted edit mutated the original reference');

// Pruning rides on a regular save and retains positions for hidden items.
const pruneSnapshot = JSON.parse(JSON.stringify(editedSnapshot));
delete pruneSnapshot.placements.icons.added;
delete pruneSnapshot.placements.widgets.pinned;
referenceManager.reconcileLayout({
    ...editedSnapshot,
    placements: {
        ...editedSnapshot.placements,
        widgets: {
            ...editedSnapshot.placements.widgets,
            hidden: {...editedSnapshot.placements.widgets.pinned, x: 15},
        },
    },
});
const beforePrune = referenceManager.rememberedLayout;
const currentItems = {icons: new Set(['known']), widgets: new Set(['hidden'])};
referenceManager.reconcileLayout(pruneSnapshot, [], [], 'user', currentItems);
assert(referenceManager.rememberedLayout === beforePrune,
    'Deletion alone changed the save policy');
pruneSnapshot.placements.icons.known.x = 75;
referenceManager.reconcileLayout(pruneSnapshot, ['known'], [], 'user', currentItems);
const pruned = referenceManager.rememberedLayout;
assert(pruned.key === beforePrune.key &&
    JSON.stringify(pruned.monitors) === JSON.stringify(beforePrune.monitors) &&
    pruned.placements.icons.known.x === 80 &&
    !Object.hasOwn(pruned.placements.icons, 'added') &&
    !Object.hasOwn(pruned.placements.widgets, 'pinned') &&
    pruned.placements.widgets.hidden.x === beforePrune.placements.widgets.hidden.x,
'A settled save did not prune only removed items in the current reference');

referenceManager._rememberedLayouts.set(pruned.key, beforePrune);
referenceManager.rememberAdaptedLayout(pruneSnapshot, currentItems);
const prunedAdaptation = referenceManager.rememberedLayout;
assert(prunedAdaptation.monitors.m0.usableWidth === 1800 &&
    prunedAdaptation.placements.icons.known.x === 75 &&
    !Object.hasOwn(prunedAdaptation.placements.icons, 'added') &&
    !Object.hasOwn(prunedAdaptation.placements.widgets, 'pinned'),
'An existing adaptation save did not prune removed items');

marginManager.rememberAdaptedLayout(adaptedSnapshot);
const afterMargin = marginManager.rememberedLayout;
assert(afterMargin.monitors.m0.usableWidth === 1800 &&
    afterMargin.monitors.m0.usableHeight === 1000 &&
    afterMargin.placements.icons.known.x === 50 &&
    afterMargin.placements.icons.known.monitor === 'm0' &&
    afterMargin.placements.icons.known.authority === 'user' &&
    afterMargin.placements.widgets.pinned.x === -20,
'Margin acceptance did not retain geometry and both placement kinds');
assert(beforeMargin.monitors.m0.usableWidth === 1920 &&
    beforeMargin.placements.icons.known.x === 20 &&
    adaptedSnapshot.placements.icons.known.monitor === 'm9' &&
    Object.isFrozen(afterMargin.monitors.m0),
'Margin acceptance mutated its source or retained mutable geometry');
const savesBeforeRepeat = marginSaves;
marginManager.rememberAdaptedLayout(adaptedSnapshot);
assert(marginSaves === savesBeforeRepeat,
    'Unchanged margin acceptance queued another write');
marginManager.reconcileLayout(adaptedSnapshot, ['known']);
assert(marginManager.rememberedLayout.placements.icons.known.x === 50,
    'Reconciliation failed after accepting the current usable dimensions');
print('Settled margin geometry, placements and subsequent edits accepted');

// Grid facts survive validation and accepted edits without changing the key.
const gridSnapshot = JSON.parse(JSON.stringify(adaptedSnapshot));
gridSnapshot.snappedToGrid = true;
gridSnapshot.monitors.m9.grid = {columnCount: 15, rowCount: 8};
marginManager.rememberAdaptedLayout(gridSnapshot);
const savedGridProfile = marginManager.rememberedLayout;
const validatedGrid = marginManager._validateSavedState({
    version: 2, profiles: [savedGridProfile],
    lastActiveProfileKeysByNamespace: {
        [savedGridProfile.namespace]: savedGridProfile.key,
    },
}).get(savedGridProfile.key);
assert(validatedGrid.snappedToGrid === true &&
    validatedGrid.monitors[0].grid.columnCount === 15 &&
    validatedGrid.monitors[0].grid.rowCount === 8,
'Saved grid mode or counts were discarded during loading');
for (const corrupt of [
    profile => {
        profile.snappedToGrid = 'true';
    },
    profile => {
        profile.monitors.m0.grid.rowCount = -1;
    },
]) {
    const invalidProfile = JSON.parse(JSON.stringify(savedGridProfile));
    corrupt(invalidProfile);
    let rejected = false;
    try {
        marginManager._validateLayout(invalidProfile);
    } catch {
        rejected = true;
    }
    assert(rejected, 'Invalid saved grid facts were accepted');
}
print('Saved grid mode and row/column counts retained and validated');

// An empty saved registration must not become a last-active source. Preserve
// other remembered arrangements and write a clean state for the next restart.
const emptyProfileKey = sourceManager._createProfileKey('file:///desktop', []);
const stateWithEmptySource = {
    ...savedLayoutState,
    profiles: [...savedLayoutState.profiles, {
        key: emptyProfileKey, namespace: 'file:///desktop', monitors: {},
        placements: {icons: {}, widgets: {}},
    }],
    lastActiveProfileKeysByNamespace: {'file:///desktop': emptyProfileKey},
};
let initializedState;
const initializedManager = new LayoutManager(desktopUtilities({
    read: () => Promise.resolve(stateWithEmptySource),
    write: state => {
        initializedState = state;
        return Promise.resolve();
    },
}));
initializedManager.setNamespace('file:///desktop');
configure(initializedManager, 1600);
await initializedManager.waitForProfiles();
assert(initializedManager._sourceLayout === null &&
    initializedManager.sourceMonitorIndices.size === 0,
'Empty saved registration was selected for adaptation');
assert(initializedManager._rememberedLayouts.has(layoutSnapshot.key) &&
    !initializedManager._rememberedLayouts.has(emptyProfileKey),
'Initialization discarded a valid layout or retained the empty arrangement');
assert(!Object.hasOwn(initializedManager._lastActiveProfileKeysByNamespace,
    'file:///desktop'), 'Empty source remained the last-active layout');
await initializedManager._savePendingProfiles();
initializedManager._validateSavedState(initializedState);
assert(!initializedState.profiles.find(profile =>
    profile.key === emptyProfileKey).placements,
'Writeback retained the empty arrangement');
print('Empty saved sources initialize like first use without losing layouts');
