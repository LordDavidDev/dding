// Run from the repository root: gjs -m tests/layout-storage.gjs.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {LayoutManager} from './load-layout-manager.gjs.js';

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
    ...sourceManager.activeProfile,
    placements: {iconA: {x: 20, y: 30}},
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
const activeKeyDuringRead = (manager.activeProfile?.key ?? null);
assert(writes.length === 0, 'Write started before loading completed');
delayedRead.resolve({version: 1, profiles: [savedProfile]});
await ready;
assert((manager.activeProfile?.key ?? null) === activeKeyDuringRead,
    'Loading changed active configuration');
assert(manager._profiles.size === 2, 'Startup configurations lost in merge');
assert(manager._profiles.get(savedProfile.key).placements.iconA.x === 20,
    'Startup snapshot overwrote saved positions');
configure(manager);
assert(manager.activeProfile === manager._profiles.get(savedProfile.key),
    'Returning configuration did not select the loaded profile');
assert(manager.activeProfile.placements.iconA.x === 20,
    'Active profile did not expose saved positions');
configure(manager, 1280);
const flushing = manager.savePendingProfiles();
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
assert(writes[1].profiles.find(profile => profile.key === savedProfile.key)
    .placements.iconA.x === 20, 'Write discarded saved positions');
const restartedManager = new LayoutManager(desktopUtilities({
    read: async () => JSON.parse(JSON.stringify(writes[1])),
    write: async () => { throw new Error('Unchanged load wrote data'); },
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
    await failedManager.savePendingProfiles();
} catch (error) {
    writeFailed = error.message === 'Disk full';
}

assert(writeFailed, 'Write failure was hidden');
await failedManager.savePendingProfiles();
assert(failingWrites === 2, 'Dirty state was lost after write failure');

for (const invalidState of [
    {version: 2, profiles: []},
    {version: 1, profiles: [{...savedProfile, key: 'incorrect'}]},
]) {
    let blockedManager;
    let writesAfterBadRead = 0;
    let rejected = false;

    try {
        blockedManager = new LayoutManager(desktopUtilities({
            read: async () => invalidState,
            write: async () => { writesAfterBadRead++; },
        }));
        await blockedManager._loadProfilesPromise;
    } catch (_error) {
        rejected = true;
    }

    configure(blockedManager);

    try {
        await blockedManager.savePendingProfiles();
    } catch (_error) {
        // Failed reads keep disk writes disabled.
    }

    assert(rejected && writesAfterBadRead === 0,
        'Invalid state was accepted or overwritten');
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
    await constructorLoadedManager.savePendingProfiles();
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
    await utilities.replaceFileContentsAsync(stateFile, 'null', null);
    let nullRejected = false;

    try {
        const nullManager = new LayoutManager({
            getLayoutsStateFile: () => stateFile,
            readJsonFile: (file, cancellable, strict) =>
                utilities.readJsonFile(file, cancellable, strict),
        });
        await nullManager._loadProfilesPromise;
    } catch (_error) {
        nullRejected = true;
    }

    assert(nullRejected, 'JSON null was treated as a missing file');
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
// Widget and layout shutdown remain synchronous, best-effort requests.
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
terminateProgram.call({
    layoutManager: {
        stopLayoutManager() {
            shutdownOrder.push('layout');
            LayoutManager.prototype.stopLayoutManager.call(this);
        },
        savePendingProfiles() {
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
    _displayList: [],
    _stopWidgetDisplay: () => shutdownOrder.push('widgets'),
});
assert(saveRequested, 'Layout shutdown did not request save');
assert(shutdownOrder.join(',') === 'layout,widgets,windows',
    'Shutdown order changed or waited for the pending save');
pendingShutdownSave.resolve();
await pendingShutdownSave.promise;
await Promise.resolve();
print('Async loading, merging, pending writes, failures and Gio I/O passed');
