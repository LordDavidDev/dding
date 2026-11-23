/* eslint-disable require-await -- Test doubles preserve asynchronous contracts. */
// Run: gjs -m tests/layout-stack-coordinates.gjs.js
// Profiles replace the former temporary stack-coordinate list.
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function gridMethod(name, path = 'app/desktopGrid.js') {
    const [, bytes] = Gio.File.new_for_path(path)
        .load_contents(null);
    const source = new TextDecoder().decode(bytes);
    const start = source.indexOf(`    ${name}(`);
    const end = source.indexOf('\n    }', start) + '\n    }'.length;
    return new Function(`return ({${source.slice(start, end)}});`)()[name];
}

const manager = new LayoutManager({
    getLayoutsStateFile: () => 'memory',
    readJsonFile: async () => null,
    writeJsonFile: async () => {},
});
await manager.waitForProfiles();
manager.setNamespace('file:///desktop');
const geometry = width => ({
    monitorIndex: 7, width, height: 600,
    scaleFactor: 1, zoom: 1,
});
const members = {7: [{connector: 'DP-1'}]};
manager.updateMonitorConfiguration([geometry(800)], members);
const desktop = {
    index: 0, monitorIndex: 7, _monitor: 7, elementSpacing: 2,
    normalizedWidth: 800, normalizedHeight: 600,
    _fileItems: new Map(), _container: {put() {}},
    windowGlobalRectangle: {x: 100, y: 40},
    gridGlobalRectangle: {x: 100, y: 40},
    coordinatesGlobalToLocal: (x, y) => [x - 100, y - 40],
    coordinatesLocalToGlobal: (x, y) => [x + 100, y + 40],
    getNormalizedCoordinates: (x, y) => [x / 800, y / 600],
    coordinatesBelongToThisGridWindow: () => true,
    coordinatesBelongToThisGrid: () => true,
    exportIconPlacements: gridMethod('exportIconPlacements'),
    applyIconPlacement: gridMethod('applyIconPlacement'),
};
manager.updateGridGeometry(0, {
    width: 800, height: 600, scaleDivisor: 1,
    marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
    desiredCellWidth: 90, desiredCellHeight: 90, spacing: 2,
});
const item = (uri, position = null) => ({
    uri, fileName: uri, _savedCoordinates: position, _monitorIndex: 7,
    dropCoordinates: null, pendingPlacementReason: null, container: {},
    get savedCoordinates() {
        return this._savedCoordinates;
    },
    set savedCoordinates(value) {
        this._savedCoordinates = value?.slice(0, 2) ?? null;

        if (value?.length === 5)
            this._monitorIndex = value[4];
    },
    setCoordinates() {},
});
const known = item('known', [110, 60]);
manager.reconcileLayout(manager.captureLayout([desktop], {}, [known]));
const keyA = manager.rememberedLayout.key;
const originalA = JSON.stringify(manager.rememberedLayout);
const automatic = item('automatic');
const firstDrop = item('first');
const secondDrop = item('second');
firstDrop.dropCoordinates = secondDrop.dropCoordinates = [320, 260];
firstDrop.pendingPlacementReason = secondDrop.pendingPlacementReason =
    'user-drop';
manager.recordDropPositions([firstDrop, secondDrop], [desktop]);
for (const dropped of [firstDrop, secondDrop]) {
    const saved = manager.rememberedLayout.placements.icons[dropped.uri];
    assert(saved.x === 220 && saved.y === 220 && saved.authority === 'user',
        'Pending destination was not recorded as profile-local user intent');
    assert(dropped.dropCoordinates === null,
        'Pending destination survived recording');
}
const originals = [known, firstDrop, secondDrop, automatic];
for (const file of originals)
    file.savedCoordinates = [800, 500];
const stacked = manager.captureLayout([desktop], {}, originals, true);
assert(stacked.placements.icons.known.x === 10 &&
    stacked.placements.icons.first.x === 220 &&
    !Object.hasOwn(stacked.placements.icons, 'automatic'),
'Stack display contaminated individual position memory');
known.savedCoordinates = [150, 100];
const edited = manager.captureLayout(
    [desktop], {}, originals, true, ['known']
);
manager.reconcileLayout(edited, ['known']);
assert(manager.rememberedLayout.placements.icons.known.x === 50 &&
    manager.rememberedLayout.placements.icons.first.x === 220,
'Special-icon edit did not preserve other profile positions');

// Unstack restores known positions, then the same sequential algorithm places
// colliding requests and automatic arrivals without another undo list.
for (const freePositionIcons of [false, true]) {
    for (const file of originals)
        file.savedCoordinates = null;

    manager.applyRememberedIconPositions(originals, [desktop]);
    manager.resetGridOccupancy(0);
    manager.placeFilesOnDesktop(originals, {
        desktops: [desktop], primaryMonitorIndex: desktop.monitorIndex,
        preferences: {
            startCorner: [false, false], addVolumesOpposite: false,
            freePositionIcons, keepArranged: false, keepStacked: false,
        },
    });
    assert(firstDrop.savedCoordinates.join() !==
        secondDrop.savedCoordinates.join(),
    'Sequential placement did not separate identical destinations');
}
manager.reconcileLayout(manager.captureLayout([desktop], {}, originals),
    ['first', 'second']);
assert(Object.hasOwn(manager.rememberedLayout.placements.icons, 'automatic'),
    'Unstack did not establish automatic arrival position');
const settledA = JSON.stringify(manager.rememberedLayout);

// Margin-only adaptations must not overwrite established profile positions.
desktop.normalizedWidth = 780;
manager.reconcileLayout(manager.captureLayout([desktop], {}, originals, true));
assert(JSON.stringify(manager.rememberedLayout) === settledA,
    'Changed margins replaced remembered individual positions');
desktop.normalizedWidth = 800;

assert(manager.updateMonitorConfiguration([geometry(600)], members),
    'Profile transition was not reported');
desktop.normalizedWidth = 600;
const unseen = manager.captureLayout([desktop], {}, originals, true);
assert(Object.keys(unseen.placements.icons).length === 0,
    'Unseen profile inherited stacked display positions');
manager.reconcileLayout(unseen);
assert(manager.rememberedLayout.key !== keyA,
    'Different geometry reused the old profile');
manager.updateMonitorConfiguration([geometry(800)], members);
desktop.normalizedWidth = 800;
assert(JSON.stringify(manager.rememberedLayout) === settledA,
    'Profile transition replaced the old arrangement');
const returned = manager.captureLayout([desktop], {}, originals, true);
assert(returned.placements.icons.first.x ===
    manager.rememberedLayout.placements.icons.first.x,
'Returning stacked profile did not recover original coordinates');
assert(originalA !== settledA, 'Edits did not update the active profile');
print('Profile-backed stacks, drops, edits, unstack and A-B-A passed');

// A pending destination remains in live coordinates when the reference uses
// a different usable width, including for stacked-position preparation.
desktop.normalizedWidth = 700;
const changedMarginDrop = item('changed-margin-drop');
changedMarginDrop.dropCoordinates = [450, 180];
manager.recordDropPositions([changedMarginDrop], [desktop]);
assert(manager.rememberedLayout.monitors.m0.usableWidth === 800 &&
    Math.abs(manager.rememberedLayout.placements.icons[changedMarginDrop.uri].x -
        350 / 700 * 800) < 1e-9,
'A pending drop should be recorded in the unchanged reference geometry');
manager.applyRememberedIconPositions([changedMarginDrop], [desktop]);
assert(Math.abs(changedMarginDrop.savedCoordinates[0] - 450) < 1e-9 &&
    Math.abs(changedMarginDrop.savedCoordinates[1] - 180) < 1e-9,
'A pending drop should return to its live destination under changed margins');
desktop.normalizedWidth = 800;
print('Pending drops preserve their live destination with a stable reference');

// Profile changes discard both queued arrivals and unconsumed item intent.
const [, desktopBytes] = Gio.File.new_for_path('app/desktopManager.js')
    .load_contents(null);
const desktopSource = new TextDecoder().decode(desktopBytes);
const discardStart = desktopSource.indexOf(
    '    discardPendingDropDestinations('
);
const discardEnd = desktopSource.indexOf('\n    }', discardStart) + 6;
const discard = new Function(
    `return ({${desktopSource.slice(discardStart, discardEnd)}});`
)().discardPendingDropDestinations;
const pending = item('pending');
pending.dropCoordinates = [300, 300];
pending.pendingPlacementReason = 'user-drop';
const recovery = item('recovery');
recovery.pendingPlacementReason = 'recovered';
const queued = {later: [10, 20]};
discard.call({
    positionsForNewFiles: queued,
    desktopMonitor: {fileList: [pending, recovery]},
    _displayList: [pending], _compositeStackList: null,
});
assert(Object.keys(queued).length === 0 && pending.dropCoordinates === null &&
    pending.pendingPlacementReason === null &&
    recovery.pendingPlacementReason === 'recovered',
'Profile change retained pending drop intent or changed recovery intent');

const registerCreation = gridMethod(
    '_registerNewFilePosition', 'app/desktopDropOperations.js'
);
const pendingCreation = {
    get _Prefs() {
        throw new Error('Presentation mode suppressed drop intent');
    },
    _positionsForNewFiles: {},
};
assert(registerCreation.call(pendingCreation, [30, 40],
    {get_basename: () => 'created'}),
'Created item did not register its destination');
assert(pendingCreation._positionsForNewFiles.created.join() === '30,40',
    'Creation destination changed');
