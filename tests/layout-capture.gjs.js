/* eslint-disable require-await -- Test doubles preserve asynchronous contracts. */
// Run: gjs -m tests/layout-capture.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

function loadMethod(fileName, methodName) {
    const [, contents] = Gio.File.new_for_path(fileName).load_contents(null);
    const source = new TextDecoder().decode(contents);
    const declaration = new RegExp(`^    (?:async )?${methodName}\\(`, 'm');
    const start = source.search(declaration);
    const end = source.indexOf('\n    }', start) + 6;
    const methods = new Function('Gio', 'WIDGETS_STATE_SCHEMA_VERSION',
        'cloneWidgetConfig', `return ({${source.slice(start, end)}});`)(
        Gio, 5, value => JSON.parse(JSON.stringify(value))
    );
    const [accessor, property] = methodName.split(' ');
    return property
        ? Object.getOwnPropertyDescriptor(methods, property)[accessor]
        : methods[methodName];
}

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const exportIconPlacements = loadMethod(
    'app/desktopGrid.js', 'exportIconPlacements'
);
const exportPlacements = loadMethod(
    'app/widgetManager.js', 'exportPlacements'
);
const getInstanceFrame = loadMethod(
    'app/widgetManager.js', 'getInstanceFrame'
);
const getInstanceGlobalFrame = loadMethod(
    'app/widgetManager.js', 'getInstanceGlobalFrame'
);
const captureLayout = loadMethod('app/desktopManager.js', 'captureLayout');
const layoutManager = Object.create(LayoutManager.prototype);

const iconOnGrid = loadMethod('app/desktopIconItem.js', 'get isOnGrid');
const allIconsOnGrid = loadMethod('app/desktopManager.js', 'get allIconsOnGrid');
const waitingIcon = {
    _grid: null,
    get isOnGrid() {
        return iconOnGrid.call(this);
    },
    _resolveIconPlaced: loadMethod('app/desktopIconItem.js', '_resolveIconPlaced'),
};
waitingIcon.iconPlaced = new Promise(resolve => {
    waitingIcon.iconPlacedPromiseResolve = resolve;
});
loadMethod('app/desktopIconItem.js', 'iconCannotBeShown').call(waitingIcon);
await waitingIcon.iconPlaced;
const gridCheckManager = {
    Prefs: {keepArranged: true},
    _displayList: [waitingIcon],
    get allIconsOnGrid() {
        return allIconsOnGrid.call(this);
    },
    captureLayout() {
        throw new Error('Cannot capture before all displayed icons are on the grid');
    },
    reconcileLayout: loadMethod('app/desktopManager.js', 'reconcileLayout'),
};
assert(!gridCheckManager.reconcileLayout() && !gridCheckManager.allIconsOnGrid,
    'A resolved placement promise allowed an incomplete save');
loadMethod('app/desktopManager.js', '_rememberSettledDesktopLayout').call(
    gridCheckManager, {operationFlags: {}}
);
loadMethod('app/desktopManager.js', '_rememberArrangedLayout').call(
    gridCheckManager
);
waitingIcon._grid = {};
assert(gridCheckManager.allIconsOnGrid, 'Placed icons did not pass the grid check');

// Special-icon drags establish their originals in every presentation mode.
const moveIcons = loadMethod(
    'app/dragManager.js', '_doMoveWithDragAndDrop'
);

for (const keepArranged of [false, true]) {
    const movedIcon = {
        uri: 'special', fileName: 'special', isSpecial: true,
        isSelected: true, savedCoordinates: [10, 20],
        getCoordinates: () => [10, 20], removeFromGrid() {},
    };
    const moveManager = {
        layoutManager,
        _addFilesToDesktop(files) {
            files.forEach(item => {
                item.savedCoordinates = item.temporarySavedPosition;
            });
        },
        reconcileLayout(identities) {
            assert(identities.join(',') === 'special',
                'Drag must accept only moved icons');

            assert(movedIcon.savedCoordinates.join(',') === '15,27',
                'Reconciliation did not receive the settled move');
        },
    };
    moveIcons.call({
        _displayList: [movedIcon], _desktopManager: moveManager,
        _Enums: {StoredCoordinates: {OVERWRITE: 2}},
    }, 5, 7, keepArranged);
}

layoutManager._namespace = 'file:///desktop';
layoutManager._rememberedLayouts = new Map();
const firstMonitor = {
    monitorIndex: 7, width: 1000, height: 800,
    members: [{connector: 'DP-1', vendor: '', product: '', serial: ''}],
};
const mirroredMonitor = {
    monitorIndex: 2, width: 600, height: 400,
    members: [
        {connector: 'DP-2', vendor: '', product: '', serial: ''},
        {connector: 'HDMI-1', vendor: '', product: '', serial: ''},
    ],
};
layoutManager._clearDestinationMonitorIndices();
layoutManager._currentMonitorConfiguration = {
    key: 'observed-configuration', monitors: [firstMonitor, mirroredMonitor],
};
const makeDesktop = (monitorIndex, items) => ({
    monitorIndex,
    normalizedWidth: monitorIndex === 7 ? 1000 : 600,
    normalizedHeight: monitorIndex === 7 ? 760 : 360,
    _fileItems: new Map(items),
    exportIconPlacements,
});
const firstPosition = [0, 20];
const firstDesktop = makeDesktop(7, [
    [{uri: 'file:///desktop/a'}, firstPosition],
    [{uri: 'file:///desktop/b'}, [234.5, 678]],
    [{uri: 'stack-marker', isStackMarker: true}, [100, 100]],
]);
const secondDesktop = makeDesktop(2, [
    [{uri: 'file:///desktop/c'}, [500, 300]],
]);
const unknownDesktop = makeDesktop(99, [
    [{uri: 'unknown-monitor'}, [1, 2]],
]);
const makeSurface = (width, height) => ({
    grid: {
        coordinatesLocalToGlobal: (x, y) => [x - 1000, y + 40],
        coordinatesGlobalToLocal: (x, y) => [x + 1000, y - 40],
        coordinatesBelongToThisGridWindow: (x, y) =>
            x >= -1000 && x < -1000 + width && y >= 0 && y < height,
        normalizedWidth: width,
        normalizedHeight: height,
        setNormalizedCoordinates: (x, y) => [x * width, y * height],
    },
});
const instances = [
    {
        instanceId: 'first', monitorIndex: 7, normX: 0.25, normY: 0.5,
        width: 200, height: 100,
    },
    {
        instanceId: 'clamped', monitorIndex: 2, normX: 0.95, normY: -0.2,
        width: 150, height: 80,
    },
    {instanceId: 'control', monitorIndex: 7, _isAddButton: true},
    {instanceId: 'toggle', monitorIndex: 7, _isGridToggleButton: true},
    {
        instanceId: 'pinned', monitorIndex: 7, pinned: true,
        normX: 0.2, normY: 0.3, width: 100, height: 80,
        pinnedGlobalX: -900, pinnedGlobalY: 10,
    },
    {
        instanceId: 'fallback', monitorIndex: 7, pinned: true,
        normX: 0.2, normY: 0.3, width: 100, height: 80,
        pinnedGlobalX: null, pinnedGlobalY: null,
    },
    {instanceId: 'missing', monitorIndex: 99},
];
const widgetManager = {
    _instances: new Map(instances.map(instance =>
        [instance.instanceId, instance])),
    _surfaces: new Map([
        [7, makeSurface(1000, 800)], [2, makeSurface(600, 400)],
    ]),
    getInstanceFrame,
    getInstanceGlobalFrame,
    exportPlacements,
};
const manager = {
    Prefs: {keepArranged: false},
    layoutManager, widgetManager,
    _desktops: [secondDesktop, unknownDesktop, firstDesktop],
};

// Pinned positions outside any edge survive capture. Local-frame gathering
// still clamps independently, and unavailable global coordinates fall back.
const outsidePinned = instances[4];
const originalPinned = {...outsidePinned};

for (const [globalX, globalY] of [
    [-1100, 200], [100, 200], [-900, -100], [-900, 900],
]) {
    outsidePinned.pinnedGlobalX = globalX;
    outsidePinned.pinnedGlobalY = globalY;
    outsidePinned.normX = -0.2;
    outsidePinned.normY = 1.2;
    const globalFrame = widgetManager.getInstanceGlobalFrame('pinned');
    const localFrame = widgetManager.getInstanceFrame('pinned');
    const outsideCapture = widgetManager.exportPlacements().pinned;
    assert(globalFrame.x === globalX && globalFrame.y === globalY,
        'Outside pinned position fell back to the grid');
    assert(localFrame.x === 0 && localFrame.y === 720 && localFrame.clamped,
        'Pinned position change removed edit-layer clamping');
    assert(outsideCapture.x === globalX + 1000 &&
        outsideCapture.y === globalY - 40,
    'Capture lost an outside pinned position');
    assert(outsidePinned.normX === -0.2 &&
        outsidePinned.pinnedGlobalX === globalX,
    'Frame selection changed stored coordinates');
}

for (const invalidCoordinate of [null, NaN, Infinity]) {
    outsidePinned.pinnedGlobalX = invalidCoordinate;
    const fallbackFrame = widgetManager.getInstanceGlobalFrame('pinned');
    assert(fallbackFrame.x === -1000 && fallbackFrame.y === 760,
        'Unavailable pinned coordinates did not use the local fallback');
}

Object.assign(outsidePinned, originalPinned);
const snapshot = captureLayout.call(manager);
const {icons, widgets} = snapshot.placements;
assert(Object.keys(icons).length === 3, 'Eligible icons missing or extras');
assert(Object.keys(widgets).length === 4,
    'Widgets missing or exclusions failed');

for (const [uri, monitor, x, y] of [
    ['file:///desktop/a', firstMonitor, 0, 20],
    ['file:///desktop/b', firstMonitor, 234.5, 678],
    ['file:///desktop/c', mirroredMonitor, 500, 300],
]) {
    const position = icons[uri];
    assert(position.x === x && position.y === y, `Wrong position: ${uri}`);
    assert(snapshot.monitors[position.monitor].width === monitor.width &&
        JSON.stringify(snapshot.monitors[position.monitor].members) ===
        JSON.stringify(monitor.members), `Wrong monitor: ${uri}`);
    assert(!('monitorIndex' in snapshot.monitors[position.monitor]),
        'Runtime index retained');
}

for (const [instanceId, x, y, width, height, memberCount] of [
    ['first', 250, 400, 200, 100, 1],
    ['clamped', 450, 0, 150, 80, 2],
    ['pinned', 100, -30, 100, 80, 1],
    ['fallback', 200, 240, 100, 80, 1],
]) {
    const position = widgets[instanceId];
    assert(position.x === x && position.y === y &&
        position.width === width && position.height === height,
    `Wrong widget frame: ${instanceId}`);
    assert(snapshot.monitors[position.monitor].members.length === memberCount,
        `Wrong widget monitor: ${instanceId}`);
}

assert(Object.keys(snapshot.monitors).length === 2,
    'Monitor descriptions were not deduplicated');
assert(snapshot.monitors[icons['file:///desktop/a'].monitor]
    .usableHeight === 760, 'Usable dimensions lost margins');
assert(snapshot.key === 'observed-configuration' &&
    snapshot.namespace === 'file:///desktop', 'Wrong snapshot configuration');
assert(instances[1].normY === -0.2, 'Capture changed widget position');
icons['file:///desktop/a'].x = 99;
snapshot.monitors[widgets.first.monitor].members[0].connector = 'changed';
assert(firstPosition[0] === 0, 'Capture aliases live icon position');
assert(firstMonitor.members[0].connector === 'DP-1',
    'Capture aliases live monitor members');
assert(layoutManager._pendingSave === undefined &&
    layoutManager._profiles === undefined, 'Capture touched persistence');
// Undo the deliberate copy-isolation mutation before retaining the snapshot.
snapshot.monitors[widgets.first.monitor].members[0].connector = 'DP-1';
// Acceptance is explicit, copied, immutable and separate from disk profiles.
layoutManager._rememberedLayouts = new Map();
layoutManager._lastActiveProfileKeysByNamespace = {};
layoutManager._rememberLayout(snapshot);
const remembered = layoutManager.rememberedLayout;
assert(remembered.placements.icons['file:///desktop/b'].authority ===
    'baseline', 'Initial positions must not invent manual authority');
assert(Object.isFrozen(remembered.placements.widgets.first),
    'Remembered placements are mutable');
snapshot.placements.icons['file:///desktop/b'].x = 999;
assert(remembered.placements.icons['file:///desktop/b'].x === 234.5,
    'Memory aliases capture');
layoutManager._rememberLayout(snapshot);
assert(layoutManager.rememberedLayout === remembered,
    'Repeated capture replaced remembered arrangement');
layoutManager._clearDestinationMonitorIndices();
layoutManager._currentMonitorConfiguration = {
    ...layoutManager._currentMonitorConfiguration, key: 'other',
};
assert(layoutManager.rememberedLayout === null,
    'Another configuration selected the wrong memory');
let rejectedStaleCapture = false;
try {
    layoutManager._rememberLayout(snapshot);
} catch (error) {
    rejectedStaleCapture = true;
}
assert(rejectedStaleCapture, 'Stale capture was accepted');
layoutManager._clearDestinationMonitorIndices();
layoutManager._currentMonitorConfiguration = {
    ...layoutManager._currentMonitorConfiguration,
    key: 'observed-configuration',
};
assert(layoutManager.rememberedLayout === remembered,
    'Returning configuration lost its arrangement');
assert(layoutManager._pendingSave !== undefined,
    'Accepted layout did not queue persistence');
// Restore planning resolves renumbered monitors, not saved enumeration.
layoutManager._clearDestinationMonitorIndices();
layoutManager._currentMonitorConfiguration = {
    key: 'observed-configuration',
    monitors: [
        {...mirroredMonitor, monitorIndex: 42},
        {...firstMonitor, monitorIndex: 19},
    ],
};
const liveDesktops = [
    {...secondDesktop, monitorIndex: 42},
    {...firstDesktop, monitorIndex: 19},
];
const plan = layoutManager.createRestorePlan(liveDesktops);
assert(plan.icons['file:///desktop/b'].monitorIndex === 19 &&
    plan.icons['file:///desktop/b'].x === 234.5,
'Restore plan lost exact icon coordinates or correspondence');
assert(plan.widgets.pinned.monitorIndex === 19 &&
    plan.widgets.pinned.y === -30,
'Pinned restore plan lost negative position');
assert(plan.unresolvedMonitors.length === 0, 'Valid monitors unresolved');
// Widget affine mapping retains size and off-grid positions before acceptance.
const widgetTargetSurfaces = [
    liveDesktops[0], {
        ...liveDesktops[1],
        normalizedWidth: liveDesktops[1].normalizedWidth * 2,
        normalizedHeight: liveDesktops[1].normalizedHeight * 2,
    },
];
const sharedMonitorIndices = layoutManager._resolveSourceMonitorIndices(
    remembered
);
const resolveMonitorIndices = layoutManager._resolveSourceMonitorIndices;
layoutManager._resolveSourceMonitorIndices = () => {
    throw new Error('Widget placement repeated prepared monitor matching');
};
const affineWidgets = layoutManager.createWidgetAffinePlacements(
    widgetTargetSurfaces, remembered, sharedMonitorIndices
);
layoutManager._resolveSourceMonitorIndices = resolveMonitorIndices;
assert(affineWidgets.pinned.monitorIndex === 19 &&
    affineWidgets.pinned.y === -60 &&
    affineWidgets.pinned.width === plan.widgets.pinned.width &&
    affineWidgets.pinned.height === plan.widgets.pinned.height,
'Widget affine mapping lost monitor, off-grid position or fixed size');
assert(remembered.placements.widgets.pinned.y === -30,
    'Widget affine mapping mutated its saved source');
const changedAreaPlan = layoutManager.createRestorePlan([
    liveDesktops[0], {...liveDesktops[1], normalizedHeight: 700},
]);
assert(changedAreaPlan.unresolvedMonitors.length === 1 &&
    !changedAreaPlan.widgets.first,
'Changed usable area was treated as exact restoration');
layoutManager._clearDestinationMonitorIndices();
layoutManager._currentMonitorConfiguration = {
    ...layoutManager._currentMonitorConfiguration,
    monitors: [
        ...layoutManager._currentMonitorConfiguration.monitors,
        {...firstMonitor, monitorIndex: 20},
    ],
};
layoutManager._clearDestinationMonitorIndices();
const ambiguousPlan = layoutManager.createRestorePlan(liveDesktops);
assert(ambiguousPlan.unresolvedMonitors.length === 1 &&
    !ambiguousPlan.icons['file:///desktop/a'],
'Ambiguous correspondence silently selected a monitor');
assert(layoutManager.rememberedLayout === remembered,
    'Restore planning changed remembered positions');
manager._desktops = [];
widgetManager._instances.clear();
assert(JSON.stringify(captureLayout.call(manager).placements) ===
    '{"icons":{},"widgets":{}}', 'Empty capture failed');
layoutManager._clearDestinationMonitorIndices();
layoutManager._currentMonitorConfiguration = null;
assert(captureLayout.call(manager) === null, 'Unconfigured capture failed');
print('All eligible icon/widget positions, clamping and exclusions passed');

// The public restore operation applies both kinds in one serialized turn.
const restoreLayout = loadMethod('app/desktopManager.js', 'restoreLayout');
const restorationEvents = [];
const restorePlan = {
    icons: {'file:///icon': {monitorIndex: 8, x: 10, y: 20}},
    widgets: {
        widget: {
            monitorIndex: 8, x: -12, y: 50,
            width: 100, height: 80,
        },
    },
    unresolvedMonitors: [],
};
const restoreManager = {
    Prefs: {keepStacked: false},
    _compositeStackList: null,
    _displayList: [{
        uri: 'file:///icon', removeFromGrid() {
            restorationEvents.push('remove');
        },
    }],
    _desktops: [{
        monitorIndex: 8, restoreIconPlacement(item, x, y) {
            assert(x === 10 && y === 20, 'Icon restoration changed position');
            restorationEvents.push('icon');
        },
    }],
    layoutManager: {
        createRestorePlan: () => restorePlan,
        restoreIconPlacements: LayoutManager.prototype.restoreIconPlacements,
        _restoreIconPlacement(item, desktop, x, y) {
            desktop.restoreIconPlacement(item, x, y);
        },
    },
    widgetManager: {
        restorePlacements(placements) {
            assert(placements === restorePlan.widgets, 'Wrong widget plan');
            restorationEvents.push('widget');
        },
    },
    async runSerializedDesktopMutation(callback) {
        restorationEvents.push('start');
        callback();
        restorationEvents.push('end');
    },
};
await restoreLayout.call(restoreManager);
assert(restorationEvents.join(',') === 'start,remove,icon,widget,end',
    'Combined restoration did not share one serialized turn');

const newRestoreIcon = {
    uri: 'file:///new', removeFromGrid() {
        restorationEvents.push('remove-new');
    },
};
restoreManager._displayList.push(newRestoreIcon);
restoreManager.Enums = {StoredCoordinates: {OVERWRITE: 2}};
restoreManager._addFilesToDesktop = files => {
    assert(files.length === 1 && files[0] === newRestoreIcon,
        'Fallback must place only unknown icons');
    restorationEvents.push('fallback');
};
restoreManager.reconcileLayout = () => {
    restorationEvents.push('reconcile');
};
restorationEvents.length = 0;
await restoreLayout.call(restoreManager);
assert(restorationEvents.join(',') ===
    'start,remove,remove-new,icon,fallback,widget,reconcile,end',
'Fallback must follow known placement and precede reconciliation');
restoreManager.Prefs.keepStacked = true;
newRestoreIcon.fileName = 'new';
restoreManager._doStacks = () => {
    assert(newRestoreIcon.savedCoordinates === null &&
        newRestoreIcon.dropCoordinates == null,
    'Restore lost deferred original state or its drop destination');
    restorationEvents.push('stack');
};
restorationEvents.length = 0;
await restoreLayout.call(restoreManager);
assert(restorationEvents.join(',') ===
    'start,remove,remove-new,icon,stack,widget,reconcile,end',
'Stacked restore must defer fallback placement');
restoreManager.Prefs.keepStacked = false;
restoreManager._displayList.pop();
restorationEvents.length = 0;
restorePlan.unresolvedMonitors.push('m0');
let refusedRestore = false;
try {
    await restoreLayout.call(restoreManager);
} catch (error) {
    refusedRestore = true;
}
assert(refusedRestore && restorationEvents.join(',') === 'start',
    'Unresolved restoration changed actors');
print('Combined icon/widget restoration and preflight refusal passed');

// Capture stacked originals, not the marker or its displayed coordinates.
const stackedOriginals = [
    {
        uri: 'file:///one', fileName: 'one', savedCoordinates: [900, 600],
        _monitorIndex: 7,
    },
    {
        uri: 'file:///two', fileName: 'two', savedCoordinates: [800, 500],
        _monitorIndex: 7,
    },
];
firstDesktop.coordinatesGlobalToLocal = (x, y) => [x - 100, y - 40];
const stackedManager = {
    Prefs: {keepArranged: false}, layoutManager,
    _desktops: [firstDesktop], widgetManager: {exportPlacements: () => ({})},
    _compositeStackList: stackedOriginals,

};
layoutManager._clearDestinationMonitorIndices();
layoutManager._currentMonitorConfiguration = {
    key: 'stacked', monitors: [firstMonitor],
};
layoutManager._rememberedLayouts.set('stacked', {
    key: 'stacked', namespace: 'file:///desktop',
    monitors: {m0: {...firstMonitor, usableWidth: 1000, usableHeight: 760}},
    placements: {
        icons: {
            'file:///one': {monitor: 'm0', x: 10, y: 20},
            'file:///two': {monitor: 'm0', x: 30, y: 40},
        }, widgets: {},
    },
});
firstDesktop.coordinatesLocalToGlobal = (x, y) => [x + 100, y + 40];
layoutManager._sourceLayout = layoutManager.rememberedLayout;
const stackedCapture = captureLayout.call(stackedManager);
assert(Object.keys(stackedCapture.placements.icons).length === 2,
    'Stack capture omitted hidden originals');
assert(stackedCapture.placements.icons['file:///one'].x === 10 &&
    stackedCapture.placements.icons['file:///two'].y === 40,
'Stack capture used displayed positions instead of original positions');
stackedManager._compositeStackList = null;
stackedManager._displayList = stackedOriginals;
stackedManager.Prefs.keepArranged = true;
const arrangedCapture = captureLayout.call(stackedManager);
assert(arrangedCapture.placements.icons['file:///one'].x === 800,
    'Arranged capture ignored underlying saved coordinates');

// Mode application happens only after exact originals are restored.
restorePlan.unresolvedMonitors.length = 0;
restorationEvents.length = 0;
const originalIcon = restoreManager._displayList[0];
originalIcon.fileName = 'icon';
const marker = {
    isStackMarker: true, removeFromGrid() {
        restorationEvents.push('remove-marker');
    }, onDestroy() {
        restorationEvents.push('destroy-marker');
    },
};
restoreManager._compositeStackList = [originalIcon];
restoreManager._displayList = [marker];
restoreManager.Prefs.keepStacked = true;
restoreManager._desktops[0].restoreIconPlacement = (item, x, y) => {
    item.savedCoordinates = [x, y];
    restorationEvents.push('icon');
};
restoreManager._doStacks = () => {
    restoreManager._compositeStackList = restoreManager._displayList;
    restoreManager._displayList = [marker];
    restorationEvents.push('stack');
};
await restoreLayout.call(restoreManager);
assert(restorationEvents.indexOf('stack') >
    restorationEvents.indexOf('icon'),
'Stacking preceded original restoration');
assert(restorationEvents.includes('destroy-marker'),
    'Old marker not destroyed');
const unstack = loadMethod('app/desktopManager.js', '_unstack');
restoreManager.layoutManager.applyRememberedIconPositions = files => {
    files[0].savedCoordinates = [10, 20];
};
restoreManager.layoutManager.selectLayoutAdaptations = (request, _desktops, prefs) => {
    assert(request.operationFlags.unstack && !prefs.keepStacked &&
        restoreManager._compositeStackList,
    'Unstack request was not selected before changing the display');
    return {
        ...request, operationFlags: {
            ...request.operationFlags,
            restorePositions: true, applyHungarian: true,
        },
    };
};
restoreManager.layoutManager.captureLayout = () => ({placements: {icons: {}}});
restoreManager.layoutManager.rememberAdaptedLayout = () =>
    restorationEvents.push('remember-unstack');
restoreManager._placeAllFilesOnGrids = request => {
    assert(request.operationFlags.restorePositions &&
        request.operationFlags.applyHungarian,
    'Unstack did not pass selected flags to the shared pipeline');
    restoreManager.layoutManager.applyRememberedIconPositions(
        restoreManager._displayList
    );
    assert(restoreManager._displayList[0].savedCoordinates[0] === 10,
        'Unstacking lost restored original positions');
};
restoreManager.Enums = {StoredCoordinates: {OVERWRITE: 2}};
restoreManager._addFilesToDesktop = files => {
    assert(files[0].savedCoordinates[0] === 10,
        'Unstacking lost restored original positions');
};
restoreManager.Prefs.keepStacked = false;
restoreManager.allIconsOnGrid = true;
restoreManager._currentLayoutItems = () => null;
restoreManager._rememberSettledDesktopLayout = loadMethod(
    'app/desktopManager.js', '_rememberSettledDesktopLayout'
);
restoreManager.captureLayout = () => ({placements: {icons: {}}});
restoreManager.reconcileLayout = () => false;
unstack.call(restoreManager);
assert(restorationEvents.includes('remember-unstack'),
    'Adapted unstack positions were not accepted before reconciliation');
assert(restoreManager._displayList[0] === originalIcon &&
    restoreManager._compositeStackList === null,
'Unstack retained stack view');
restoreManager.Prefs.keepArranged = true;
restoreManager._doSorts = () => restorationEvents.push('arrange');
await restoreLayout.call(restoreManager);
assert(restorationEvents.includes('arrange'), 'Arrangement not reapplied');
print('Stacked/arranged capture, mode reapplication and unstack passed');

// The renderer updates the underlying coordinates without invoking GVfs writes.
const applyIconPlacement = loadMethod(
    'app/desktopGrid.js', 'applyIconPlacement'
);
const restoredFile = {
    setCoordinates() {},
    set savedCoordinates(value) {
        loadMethod('app/desktopIconItem.js', 'set savedCoordinates')
            .call(this, value);
    },
    _parseSavedCoordinates: loadMethod(
        'app/desktopIconItem.js', '_parseSavedCoordinates'
    ),
    writeSavedCoordinates() {
        throw new Error('Restoration wrote GVfs');
    },
};
const restoredGrid = {
    applyIconPlacement, index: 0,
    _desktopIndex: 0, _monitor: 7, elementSpacing: 2,
    _desktopManager: {layoutManager},
    _container: {put() {}}, _fileItems: new Map(),
    coordinatesLocalToGlobal: (x, y) => [x + 100, y + 40],
    getNormalizedCoordinates: (x, y) => [x / 1000, y / 760],
    coordinatesGlobalToLocal: (x, y) => [x - 100, y - 40],
};
layoutManager._gridGeometries = new Map([[0, {
    cellWidth: 80, cellHeight: 100, columnCount: 12, rowCount: 7,
}]]);
layoutManager._gridOccupancy = new Map();
layoutManager.resetGridOccupancy(0);
layoutManager._restoreIconPlacement(restoredFile, restoredGrid, 10, 20);
assert(restoredFile._savedCoordinates[0] === 110 &&
    restoredFile._savedCoordinates[1] === 60 &&
    restoredFile._monitorIndex === 7,
'Renderer did not update underlying saved coordinates');
assert(layoutManager.getItemAtCell(0, 0, 0) === restoredFile &&
    layoutManager.getItemAtCell(0, 1, 1) === restoredFile,
'Exact restoration did not reserve overlapping cells');
print('Restoration seeds stack coordinates without GVfs writes');

// Intentional edits replace only named items, remapping snapshot references.
const editManager = Object.create(LayoutManager.prototype);
editManager._namespace = 'desktop';
editManager._currentMonitorConfiguration = {key: 'edits'};
editManager._rememberedLayouts = new Map();
editManager._lastActiveProfileKeysByNamespace = {};
const baseline = {
    key: 'edits', namespace: 'desktop',
    monitors: {m0: {...firstMonitor, usableWidth: 1000, usableHeight: 760}},
    placements: {
        icons: {
            a: {monitor: 'm0', x: 10, y: 20},
            b: {monitor: 'm0', x: 30, y: 40},
        },
        widgets: {w: {monitor: 'm0', x: 50, y: 60, width: 100, height: 80}},
    },
};
editManager._rememberLayout(baseline);
const originalBaseline = editManager.rememberedLayout;
const edits = {
    key: 'edits', namespace: 'desktop',
    monitors: {m9: baseline.monitors.m0},
    placements: {
        icons: {
            a: {monitor: 'm9', x: 110, y: 120},
            b: {monitor: 'm9', x: 999, y: 999},
        },
        widgets: {w: {monitor: 'm9', x: 150, y: 160, width: 120, height: 90}},
    },
};
editManager.reconcileLayout(edits, ['a'], ['w']);
const edited = editManager.rememberedLayout;
assert(edited.placements.icons.a.x === 110 &&
    edited.placements.icons.a.authority === 'user' &&
    edited.placements.icons.a.monitor === 'm0', 'Icon edit not retained');
assert(edited.placements.widgets.w.x === 150 &&
    edited.placements.widgets.w.authority === 'user', 'Widget edit not retained');
assert(edited.placements.icons.b.x === 30 &&
    edited.placements.icons.b.authority === 'baseline',
'Unedited icon was overwritten by an observed position');
assert(originalBaseline.placements.icons.a.x === 10 &&
    edits.placements.icons.a.monitor === 'm9', 'Edit mutated input data');
assert(Object.isFrozen(edited.placements.icons.a), 'Edit is mutable');
assert(editManager._pendingSave !== undefined,
    'Accepted edit did not queue persistence');
print('Per-item intentional edits preserve baseline, references and immutability');

// Settled reads add new items, preserve absent ones and do not adopt adaptations.
const settledRead = JSON.parse(JSON.stringify(edits));
delete settledRead.placements.icons.a;
settledRead.placements.icons.b.x = 888;
settledRead.placements.icons.c = {monitor: 'm9', x: 70, y: 80};
editManager.reconcileLayout(settledRead);
const reconciled = editManager.rememberedLayout;
assert(reconciled.placements.icons.a.x === 110 &&
    reconciled.placements.icons.a.authority === 'user',
'Missing item lost its remembered intentional placement');
assert(reconciled.placements.icons.b.x === 30,
    'Read promoted automatic placement over an existing position');
assert(reconciled.placements.icons.c.x === 70 &&
    reconciled.placements.icons.c.authority === 'baseline' &&
    reconciled.placements.icons.c.monitor === 'm0',
'New item did not establish a baseline on the remembered monitor');
settledRead.placements.icons.a = {monitor: 'm9', x: 777, y: 777};
editManager.reconcileLayout(settledRead);
assert(editManager.rememberedLayout === reconciled,
    'Returning item or unchanged read replaced memory');
assert(editManager._pendingSave !== undefined,
    'New-file reconciliation did not queue saving');

// Drawing does not accept memory; its caller saves after display completes.
const drawDesktop = loadMethod('app/desktopManager.js', '_drawDesktop');
const readEvents = [];
const readItem = {
    uri: 'file:///new', iconPlaced: Promise.resolve(),
    async updateIcon() {
        readEvents.push('load-icon');
    },
};
const readManager = {
    allIconsOnGrid: true, _currentLayoutItems: () => null,
    Prefs: {keepStacked: false},
    layoutManager: {
        selectLayoutAdaptations: request => ({
            ...request, operationFlags: request.operationFlags ?? {},
        }), prepareDropPositions() {}, applyRememberedIconPositions() {
            readEvents.push('recover');
        },
    },
    getCurrentSelectionAsUri: () => null,
    _clearAllFilesFromGrids() {},
    _placeAllFilesOnGrids() {
        readEvents.push('place');
    },
    reconcileLayout() {
        readEvents.push('reconcile');
    },
    _refreshMenus() {},
};
await drawDesktop.call(readManager, [readItem], {operationFlags: {}});
assert(readEvents.join(',') === 'place,load-icon',
    'Drawing saved before its caller completed placement');

const stackDrawEvents = [];
const hiddenStackMember = {
    async updateIcon() {
        throw new Error('The redraw tried to load a collapsed stack member');
    },
};
const stackMarker = {
    async updateIcon() {
        stackDrawEvents.push('load-marker');
    },
    get iconPlaced() {
        return Promise.resolve().then(() => {
            stackDrawEvents.push('paint-marker');
        });
    },
};

await drawDesktop.call({
    ...readManager,
    Prefs: {keepStacked: true},
    _placeAllFilesOnGrids() {
        this._displayList = [stackMarker];
    },
    _refreshMenus() {
        stackDrawEvents.push('refresh-menus');
    },
}, [hiddenStackMember], {operationFlags: {}});
assert(stackDrawEvents.join(',') === 'load-marker,paint-marker,refresh-menus',
    'Redraw refreshed menus before the stack marker was ready');

const initialManager = Object.create(LayoutManager.prototype);
initialManager._namespace = 'desktop';
initialManager._currentMonitorConfiguration = {key: 'edits'};
initialManager._rememberedLayouts = new Map();
initialManager._lastActiveProfileKeysByNamespace = {};
initialManager.reconcileLayout(baseline);
assert(initialManager.rememberedLayout.placements.icons.a.authority ===
    'baseline', 'Startup reconciliation did not establish a baseline');
print('Settled reads reconcile new, absent and returning items before painting');

// Ordinary reads prefer layout memory, but never override pending destinations.
const recoveryManager = Object.create(LayoutManager.prototype);
recoveryManager._rememberedLayouts = editManager._rememberedLayouts;
recoveryManager._currentMonitorConfiguration = {
    key: 'edits', monitors: [firstMonitor],
};
recoveryManager._sourceLayout = recoveryManager.rememberedLayout;
recoveryManager._clearDestinationMonitorIndices();
const recoveryDesktop = {
    monitorIndex: 7, normalizedWidth: 1000, normalizedHeight: 760,
    coordinatesLocalToGlobal: (x, y) => [x - 1000, y + 40],
    getNormalizedCoordinates: (x, y) => [x / 1000, y / 760],
};
const returningFile = {
    uri: 'a', fileName: 'a', dropCoordinates: null,
    set savedCoordinates(value) {
        loadMethod('app/desktopIconItem.js', 'set savedCoordinates')
            .call(this, value);
    },
    _parseSavedCoordinates: restoredFile._parseSavedCoordinates,
    get savedCoordinates() {
        return this._savedCoordinates;
    },
};
const pendingFile = {
    uri: 'b', dropCoordinates: [300, 400],
    set savedCoordinates(value) {
        throw new Error('Memory replaced a pending destination');
    },
};
const newFile = {
    uri: 'new', dropCoordinates: null,
    set savedCoordinates(value) {
        throw new Error('Memory assigned an unknown item');
    },
};
recoveryManager.applyRememberedIconPositions(
    [returningFile, pendingFile, newFile], [recoveryDesktop]
);
assert(returningFile._savedCoordinates[0] === -890 &&
    returningFile._savedCoordinates[1] === 160 &&
    returningFile._monitorIndex === 7,
'Read did not recover local memory into current global coordinates');

const originalMemory = recoveryManager.rememberedLayout;
recoveryManager.applyRememberedIconPositions([], [recoveryDesktop]);
assert(recoveryManager.rememberedLayout === originalMemory,
    'Recovery changed remembered authority');
print('Read recovery preserves pending destinations and unknown items');

// Pending destinations carry intent through enumeration and final placement.
const consumePending = loadMethod(
    'app/desktopFolderMonitor.js', '_checkBasenameInPending'
);
const pendingMonitor = {
    _positionsForExistingFiles: {returned: [100, 200, 0.1, 0.2, 7]},
    _positionsForNewFiles: {incoming: [300, 400], 'copyCOPYEXPECTED': [500, 600]},
    DesktopIconsUtil: {getBasenameBeforeCopySuffix: () => 'copy'},
};
const incomingItem = {
    savedCoordinates: [999, 999],
    forgetSavedCoordinates() {
        this.savedCoordinates = null;
    },
};
consumePending.call(pendingMonitor, incomingItem, 'incoming');
assert(incomingItem.pendingPlacementReason === 'user-drop' &&
    incomingItem.dropCoordinates[0] === 300 &&
    incomingItem.savedCoordinates === null,
'Incoming placement lost its explicit destination reason');
const returningItem = {savedCoordinates: null};
consumePending.call(pendingMonitor, returningItem, 'returned');
assert(returningItem.pendingPlacementReason === 'recovered' &&
    returningItem.savedCoordinates[0] === 100,
'Undo recovery was confused with a new intentional destination');
const copiedItem = {forgetSavedCoordinates() {}};
consumePending.call(pendingMonitor, copiedItem, 'copy (copy)');
assert(copiedItem.pendingPlacementReason === 'user-drop' &&
    copiedItem.dropCoordinates[0] === 500, 'Copy collision lost drop intent');
readItem.pendingPlacementReason = 'user-drop';
readManager._placeAllFilesOnGrids = () => {
    readItem.dropCoordinates = null;
};
readManager.reconcileLayout = iconUris => {
    assert(iconUris.length === 1 && iconUris[0] === readItem.uri &&
        readItem.dropCoordinates === null,
    'Settled read lost intent when placement consumed drop coordinates');
    readManager.layoutManager.rememberedLayout = {
        placements: {icons: {[readItem.uri]: {x: 10, y: 20}}},
    };
    return true;
};
await drawDesktop.call(readManager, [readItem], {operationFlags: {}});
loadMethod('app/desktopManager.js', '_rememberSettledDesktopLayout').call(
    readManager, {operationFlags: {}}
);
assert(readItem.pendingPlacementReason === null,
    'Successful reconciliation left pending intent active');
print('Pending drop/copy intent and undo recovery survive settled placement');

// Widget lifecycle hooks observe settled instances, not each frame update.
const widgetEvents = [];
const lifecycleManager = {
    _desktopManager: {
        layoutManager: {createWidgetAffinePlacements: () => ({})},
        reconcileLayout(...args) {
            assert(args.length === 0, 'Presentation change claimed manual placement');
            widgetEvents.push('reconcile');
        },
    },
    _rebuildSurfacesFrom() {
        widgetEvents.push('surfaces');
    },
    _detachInstancesWithoutSurface() {},
    async _reattachAllInstances() {
        widgetEvents.push('attached');
    },
    _stopWebkitIfUnneeded() {},
    _loadStatePromise: null, _pendingLoadState: null,
    async _loadStateInner() {
        widgetEvents.push('loaded');
    },
    _removeActor() {
        widgetEvents.push('removed');
    },
    _stateChanged() {
        widgetEvents.push('widget-save');
    },
};
await loadMethod('app/widgetManager.js', 'applyLayoutChange').call(
    lifecycleManager, [], {operationFlags: {redisplay: true}}
);
assert(widgetEvents.join(',') === 'surfaces,attached',
    'Widget baseline was reconciled before attachment completed');
widgetEvents.length = 0;
await loadMethod('app/widgetManager.js', 'loadState').call(
    lifecycleManager, {instances: []}
);
assert(widgetEvents.join(',') === 'loaded',
    'Widget loading accepted memory before its caller finished');
widgetEvents.length = 0;
loadMethod('app/widgetManager.js', 'removeInstance').call(lifecycleManager, 'w');
assert(widgetEvents.join(',') === 'removed,widget-save,reconcile',
    'Widget removal was not reconciled after removal');
const pinnableInstance = {
    instanceId: 'w', pinnable: true, pinned: false,
    kind: 'native', actor: {}, monitorIndex: 7,
};
lifecycleManager._instances = new Map([['w', pinnableInstance]]);
lifecycleManager._surfaces = new Map();
lifecycleManager._pinnedWindowManager = {unpinInstance() {}};
lifecycleManager.getInstanceGlobalFrame = () => ({x: 10, y: 20});
lifecycleManager._attachInstanceToCorrectLayer = () => {};
const setPinned = loadMethod('app/widgetManager.js', 'setInstancePinned');
widgetEvents.length = 0;
setPinned.call(lifecycleManager, 'w', true);
setPinned.call(lifecycleManager, 'w', false);
assert(widgetEvents.filter(event => event === 'reconcile').length === 2,
    'Pin/unpin was not reconciled or claimed user-move authority');
print('Widget loading, attachment, removal and pin transitions reconcile');

// Pinned feedback reuses the existing state-save acceptance boundary.
const updatePinnedPosition = loadMethod(
    'app/widgetManager.js', 'updatePinnedWindowPosition'
);
const pinnedFeedback = [];
const feedbackInstance = {
    pinned: true, monitorIndex: 7,
    pinnedGlobalX: 100, pinnedGlobalY: 200,
};
const feedbackManager = {
    _instances: new Map([['pinned', feedbackInstance]]),
    _surfaces: new Map([[7, {
        monitorIndex: 7, grid: {
            coordinatesBelongToThisGridWindow: () => true,
            coordinatesGlobalToLocal: (x, y) => [x - 100, y - 40],
        },
    }]]),
    _suppressStateEvents: false,
    getInstanceFrame: () => ({x: 0, y: 160}),
    setInstanceFrame(instanceId, x, y) {
        pinnedFeedback.push(['frame', instanceId, x, y]);
    },
    _pinnedWindowManager: {refreshInstance() {}},
    _stateChanged() {
        pinnedFeedback.push('save');
    },
    _desktopManager: {
        reconcileLayout(iconUris, widgetIds, authority) {
            assert(authority === 'established',
                'Pinned feedback claimed manual intent');
            assert(iconUris.length === 0 && widgetIds[0] === 'pinned',
                'Pinned feedback reconciled unrelated positions');
            pinnedFeedback.push('reconcile');
        },
    },
};
updatePinnedPosition.call(feedbackManager, 'pinned', 130, 240);
assert(pinnedFeedback[0][2] === 30 && pinnedFeedback[0][3] === 200 &&
    pinnedFeedback.slice(1).join(',') === 'reconcile',
'Pinned feedback wrote settings or failed to reconcile its position');
pinnedFeedback.length = 0;
updatePinnedPosition.call(feedbackManager, 'pinned', 130, 240);
assert(pinnedFeedback.length === 0, 'Unchanged pinned position was reconciled');
feedbackManager.getInstanceFrame = () => ({x: 40, y: 210});
updatePinnedPosition.call(feedbackManager, 'pinned', 140, 250);
assert(pinnedFeedback.includes('reconcile') &&
    !pinnedFeedback.includes('save'),
'Accepted global position matching a local frame was not persisted');
pinnedFeedback.length = 0;
feedbackManager._suppressStateEvents = true;
updatePinnedPosition.call(feedbackManager, 'pinned', 150, 260);
assert(!pinnedFeedback.includes('reconcile'),
    'Suppressed positioning established user authority');
pinnedFeedback.length = 0;
feedbackManager._suppressStateEvents = false;
feedbackManager._surfaces.clear();
updatePinnedPosition.call(feedbackManager, 'pinned', 180, 300);
assert(pinnedFeedback.length === 0,
    'Missing surface established a remembered local position');
print('Pinned feedback reconciles accepted frames, skips unchanged/suppressed');

editManager.reconcileLayout(edits, [], ['w'], 'established');
assert(editManager.rememberedLayout.placements.widgets.w.authority ===
    'established', 'Accepted feedback did not retain established authority');
assert(editManager.rememberedLayout.placements.icons.a.authority === 'user',
    'Pinned feedback changed unrelated user authority');

// Explicit arrangement accepts rendered positions; special icons can be exempt.
editManager._currentMonitorConfiguration.monitors = [firstMonitor];
const arrangedItem = {
    uri: 'a', isSpecial: false,
    set savedCoordinates(value) {
        loadMethod('app/desktopIconItem.js', 'set savedCoordinates')
            .call(this, value);
    },
    _parseSavedCoordinates: restoredFile._parseSavedCoordinates,
};
const arrangedSpecial = {uri: 'b', isSpecial: true};
const arrangementManager = {
    allIconsOnGrid: true, _currentLayoutItems: () => null,
    Prefs: {keepStacked: false, sortSpecialFolders: false},
    _compositeStackList: null,
    _displayList: [arrangedItem, arrangedSpecial],
    _desktops: [{
        ...recoveryDesktop,
        exportIconPlacements: () => ({
            a: {x: 640, y: 300},
            b: {x: 999, y: 999},
        }),
    }],
    layoutManager: editManager,
    widgetManager: {exportPlacements: () => ({})},
};
const rememberArrangement = loadMethod(
    'app/desktopManager.js', '_rememberArrangedLayout'
);
rememberArrangement.call(arrangementManager);
assert(editManager.rememberedLayout.placements.icons.a.x === 640 &&
    editManager.rememberedLayout.placements.icons.a.authority === 'user',
'Explicit arrangement did not establish rendered coordinates');
assert(arrangedItem._savedCoordinates[0] === -360,
    'Arrangement did not update the underlying in-memory position');
assert(editManager.rememberedLayout.placements.icons.b.x === 30,
    'Arrangement replaced an exempt special icon');
const beforeStackedSort = editManager.rememberedLayout;
arrangementManager.Prefs.keepStacked = true;
rememberArrangement.call(arrangementManager);
assert(editManager.rememberedLayout === beforeStackedSort,
    'Stack presentation replaced original positions');

const cleanUp = loadMethod(
    'app/desktopManager.js', 'sortAllFilesFromGridsByPosition'
);
const commandEvents = [];
const cleanUpManager = {
    Prefs: {keepArranged: false},
    async runSerializedDesktopMutation(callback) {
        callback();
    },
    _sortAllFilesFromGridsByPosition() {
        commandEvents.push('place');
    },
    _rememberArrangedLayout() {
        commandEvents.push('remember');
    },
};
await cleanUp.call(cleanUpManager);
assert(commandEvents.join(',') === 'place,remember',
    'Manual cleanup did not accept the final arrangement');
const applySortOrder = loadMethod(
    'app/desktopManager.js', '_applySortOrderChange'
);
commandEvents.length = 0;
const sortCommandManager = {
    Prefs: {keepStacked: false},
    _doSorts() {
        commandEvents.push('sort');
    },
    _rememberArrangedLayout() {
        commandEvents.push('remember');
    },
};
applySortOrder.call(sortCommandManager);
assert(commandEvents.join(',') === 'sort,remember',
    'Requested sort did not accept its settled result');
print('Arrangement commands establish positions; stacked/automatic modes do not');

// Toggling the preference changes no live positions and invokes no cleanup.
const [, preferencesBytes] = Gio.File.new_for_path('app/preferences.js')
    .load_contents(null);
const preferencesSource = new TextDecoder().decode(preferencesBytes);
const settingsStart = preferencesSource.indexOf('    _monitorDesktopSettings(');
const settingsEnd = preferencesSource.indexOf('        // Gtk Settings',
    settingsStart);
// Run the desktop-settings registration without GTK/theme initialization.
const monitorSettings = new Function(
    `return ({${preferencesSource.slice(settingsStart, settingsEnd)} }});`
)()._monitorDesktopSettings;
let settingsCallback;
let secondaryPreference = false;
const policyPreferences = {
    _desktopManager: new Proxy({}, {
        get() {
            throw new Error('Preference toggle invoked desktop movement');
        },
    }),
    desktopSettings: {
        connect(signal, callback) {
            settingsCallback = callback;
        },
        get_boolean: () => secondaryPreference,
    },
};
monitorSettings.call(policyPreferences);
for (const value of [true, false, true]) {
    secondaryPreference = value;
    settingsCallback(null, 'show-second-monitor');
    assert(policyPreferences.showOnSecondaryMonitor === value,
        'Preference value was not updated');
}
print('Secondary-monitor toggle updates policy without moving icons');

// Startup waits for profiles before loading settings and attaching actors.
const startWidgets = loadMethod('app/widgetManager.js', 'startWidgetDisplay');
const startupWidgetEvents = [];
let releaseProfiles;
const startupProfileRead = new Promise(resolve => {
    releaseProfiles = resolve;
});
const startupWidgetState = {
    instances: [{
        instanceId: 'w', pinned: true,
        normX: 0, normY: 0, config: {keep: true},
    }],
};
const preparedStartupPlacements = {
    w: {
        monitorIndex: 7, x: -10, y: 20, width: 200, height: 150,
    },
};
const startupWidgets = {
    _preferences: {widgetState: startupWidgetState},
    _desktopManager: {
        layoutManager: {
            waitForProfiles: () => startupProfileRead,
            createWidgetAffinePlacements: () => ({
                w: {
                    monitorIndex: 7, x: -10, y: 20, width: 200, height: 150,
                },
            }),
        },
    },
    async loadState(state, placements) {
        assert(placements === preparedStartupPlacements,
            'Startup did not pass prepared placements to state loading');
        // Profile readiness is enforced inside the state-loading path.
        await this._desktopManager.layoutManager.waitForProfiles();
        const instance = state.instances[0];
        assert(state === startupWidgetState &&
            instance.config.keep && instance.pinned,
        'Startup replaced widget settings with position data');
        startupWidgetEvents.push('load');
    },
    async applyLayoutChange() {
        startupWidgetEvents.push('attach');
    },
};
const widgetsStarting = startWidgets.call(startupWidgets, [{
    monitorIndex: 7,
    getNormalizedCoordinates: (x, y) => [x / 100, y / 100],
    coordinatesLocalToGlobal: (x, y) => [x + 100, y + 200],
}], {
    operationFlags: {redisplay: true},
    widgetPlacements: preparedStartupPlacements,
});
await Promise.resolve();
assert(!startupWidgetEvents.length, 'Widget loaded before profile readiness');
releaseProfiles();
await widgetsStarting;
assert(startupWidgetEvents.join(',') === 'load,attach' &&
    startupWidgetState.instances[0].normX === 0,
'Widget startup order changed or persisted settings mutated');

// The first icon draw cannot pass the startup profile read.
const syncStartup = loadMethod('app/desktopManager.js', '_syncStartupDesktop');
let finishStartupProfiles;
const startupProfiles = new Promise(resolve => {
    finishStartupProfiles = resolve;
});

let startStartupWidgets;
const startupWidgetsStarted = new Promise(resolve => {
    startStartupWidgets = resolve;
});

let finishStartupWidgets;
const startupWidgetsPlaced = new Promise(resolve => {
    finishStartupWidgets = resolve;
});

const startupDrawEvents = [];
const startupDesktop = {
    Prefs: {globalAnimations: true},
    _desktops: [{
        Enums: {DESKTOP_FADE_IN_DURATION_MS: 400},
        _rootFixed: {setDrawingSuppressed() {}},
        fadeInDesktop: loadMethod('app/desktopGrid.js', 'fadeInDesktop'),
        hideDesktopWhilePlacingItems() {
            startupDrawEvents.push('hide');
        },
        _fadeDesktopOpacityTo(opacity, duration) {
            assert(opacity === 1 && duration === 400,
                'Startup did not use the shared fade-in duration');
            startupDrawEvents.push('fade-in');
        },
        restoreLiveDesktop() {
            startupDrawEvents.push('restore');
        },
    }],
    layoutManager: {
        waitForProfiles: () => startupProfiles,
        selectLayoutAdaptations: request => request,
        createWidgetAffinePlacements: () => ({}),
    },
    windowManager: {
        async createGridWindows() {
            startupDesktop.windowsPromiseResolve(true);
        },
        requestGeometryUpdate() {}, queue_draw() {},
    },
    async _performSanityChecks() {},
    desktopMonitor: {
        async getFileList() {
            return [];
        },
    },
    async runSerializedDesktopMutation(update) {
        await update();
    },
    async _drawDesktop() {
        assert(startupDesktop.windowsPromiseResolve === null,
            'First draw started before startup gate opened');
        startupDrawEvents.push('draw');
    },
    async _startWidgetDisplay() {
        startupDrawEvents.push('widgets');
        startStartupWidgets();
        await startupWidgetsPlaced;
        startupDrawEvents.push('widgets-ready');
    },
    _rememberSettledDesktopLayout() {
        startupDrawEvents.push('remember');
    },
};

for (const method of [
    '_displayStartupDesktop',
    '_placeStartupDesktop',
    '_hideDesktopsWhilePlacingItems',
    '_fadeInDesktops',
    '_restoreLiveDesktops',
])
    startupDesktop[method] = loadMethod('app/desktopManager.js', method);

const desktopStarting = syncStartup.call(startupDesktop);
await Promise.resolve();
await Promise.resolve();
assert(!startupDrawEvents.length, 'First draw raced profile loading');
finishStartupProfiles();
await startupWidgetsStarted;
assert(startupDrawEvents.join() === 'hide,draw,widgets',
    'Startup faded in before widget placement finished');

finishStartupWidgets();
await desktopStarting;

const placedStartupEvents = 'hide,draw,widgets,widgets-ready,remember,fade-in';
assert(startupDrawEvents.join() === placedStartupEvents,
    'Startup did not fade in the placed desktop');

startupDrawEvents.length = 0;
startupDesktop.Prefs.globalAnimations = false;
await startupDesktop._displayStartupDesktop([], {});
assert(startupDrawEvents.join() === 'draw,widgets,widgets-ready,remember',
    'Startup used the fade with animations disabled');

startupDrawEvents.length = 0;
const startupError = new Error('Test startup placement failed');
const failedStartupDesktop = {
    ...startupDesktop,
    Prefs: {globalAnimations: true},
    async _drawDesktop() {
        throw startupError;
    },
    async _startWidgetDisplay() {},
};

try {
    await failedStartupDesktop._displayStartupDesktop([], {});
    throw new Error('Startup placement should have failed');
} catch (error) {
    assert(error === startupError, 'Startup lost the placement error');
    assert(startupDrawEvents.join() === 'hide,restore',
        'Startup failure kept the desktop hidden');
}

startupDrawEvents.length = 0;
startupDesktop.desktopMonitor.getFileList = async () => null;
await syncStartup.call(startupDesktop);
assert(startupDrawEvents.join(',') === 'draw,widgets,widgets-ready',
    'An unavailable desktop listing reached layout persistence');

// Native and remote incoming files use the same pending in-memory placement.
const pendingIncoming = {
    _Prefs: {keepArranged: false, keepStacked: false},
    currentWorkingList: [{
        fileName: 'existing.txt', savedCoordinates: [10, 20],
        normalCoordinates: [0.1, 0.2], monitorIndex: 7,
    }],
};
for (const methodName of ['_resetPendingFilePositions',
    '_preserveExistingFilePositions', '_registerIncomingFilePosition']) {
    pendingIncoming[methodName] = loadMethod(
        'app/desktopDropOperations.js', methodName
    );
}
await loadMethod('app/desktopDropOperations.js',
    'prepareIncomingFilePlacement').call(pendingIncoming, [
    'file:///nonexistent/existing.txt', 'sftp://example.test/new.txt',
], [50, 60]);
assert(pendingIncoming._positionsForExistingFiles['existing.txt'].join(',') ===
    '10,20,0.1,0.2,7', 'Incoming operation lost existing icon recovery');
assert(pendingIncoming._positionsForNewFiles['existing.txtCOPYEXPECTED']
    .join(',') === '50,60' &&
    pendingIncoming._positionsForNewFiles['new.txt'].join(',') === '50,60',
'Incoming native/remote drop destinations were not retained in memory');

// Widget settings never supply frames, even if an old file contains them.
const widgetDesktop = {
    monitorIndex: 7, normalizedWidth: 1000, normalizedHeight: 800,
    getNormalizedCoordinates: (x, y) => [x / 1000, y / 800],
    coordinatesLocalToGlobal: (x, y) => [x - 1000, y + 40],
};
const widgetProfileFrame = {
    monitorIndex: 7, x: -30, y: 70,
    width: 300, height: 160,
};
let currentWidgetPlan = {widgets: {w: widgetProfileFrame}};
const settingsLoader = {
    _instances: new Map(), _surfaces: new Map(), _preferences: {},
    _desktopManager: {
        _desktops: [widgetDesktop], preferredDisplayDesktop: widgetDesktop,
        layoutManager: {
            async waitForProfiles() {},
            createWidgetAffinePlacements: () =>
                currentWidgetPlan?.widgets ?? {},
        },
    },
    _widgetRegistry: {
        async getDescriptor() {
            return {defaultWidth: 250, defaultHeight: 180};
        },
    },
    _normalizeChromePolicy: value => value ?? {},
    _getInitialWidgetPlacement: loadMethod(
        'app/widgetManager.js', '_getInitialWidgetPlacement'
    ),
    selectInstance() {},
};
const loadWidgetSettings = loadMethod(
    'app/widgetManager.js', '_loadStateInner'
);
const settingsInput = {
    version: 5, instances: [{
        instanceId: 'w', widgetId: 'clock', pinned: true, config: {color: 'blue'},
        monitorIndex: 99, normX: 0.9, normY: 0.9,
        pinnedGlobalX: 9000, pinnedGlobalY: 9000, width: 1, height: 1,
    }],
};
await loadWidgetSettings.call(settingsLoader, settingsInput);
// Prepared startup frames bypass monitor matching and affine recalculation.
const calculateWidgetPlacements = settingsLoader._desktopManager.layoutManager
    .createWidgetAffinePlacements;
settingsLoader._desktopManager.layoutManager.createWidgetAffinePlacements =
    () => {
        throw new Error('Prepared widget placements were recalculated');
    };
await loadWidgetSettings.call(
    settingsLoader, settingsInput, currentWidgetPlan.widgets
);
settingsLoader._desktopManager.layoutManager.createWidgetAffinePlacements =
    calculateWidgetPlacements;
const loadedWidget = settingsLoader._instances.get('w');
assert(loadedWidget.monitorIndex === 7 && loadedWidget.normX === -0.03 &&
    loadedWidget.normY === 0.0875 && loadedWidget.pinnedGlobalX === -1030 &&
    loadedWidget.width === 300 && loadedWidget.config.color === 'blue' &&
    loadedWidget.pinned, 'Widget settings replaced the profile frame');
loadedWidget.actor = {};
currentWidgetPlan = null;
await loadWidgetSettings.call(settingsLoader, settingsInput);
assert(loadedWidget.normX === -0.03 && loadedWidget.width === 300,
    'Settings reload reset an existing runtime placement');
const fallbackWidget = settingsLoader._getInitialWidgetPlacement(
    null, {defaultWidth: 250, defaultHeight: 180}
);
assert(fallbackWidget.monitorIndex === 7 && fallbackWidget.width === 250 &&
    fallbackWidget.normX === 0.375,
'Unknown widget did not use descriptor size and preferred surface');
const exportWidgetSettings = loadMethod('app/widgetManager.js', 'exportState');
settingsLoader._computeZIndexByInstanceId = () => new Map();
settingsLoader._sortedInstancesForExport = () => [loadedWidget];
const settingsOutput = exportWidgetSettings.call(settingsLoader);
const positionFields = ['monitorIndex', 'normX', 'normY', 'width', 'height',
    'pinnedGlobalX', 'pinnedGlobalY'];
assert(settingsOutput.version === 5 && positionFields.every(field =>
    !Object.hasOwn(settingsOutput.instances[0], field)),
'Widget settings export retained position fields');
assert(settingsOutput.instances[0].config.color === 'blue' &&
    settingsOutput.instances[0].pinned,
'Settings export lost widget configuration or pinning');
const migrateWidgetSettings = loadMethod(
    'app/widgetManager.js', '_migrateToCurrentVersion'
);
const migratedSettings = await migrateWidgetSettings.call(settingsLoader, {
    version: 4, instances: [{...settingsInput.instances[0]}],
});
assert(migratedSettings.version === 5 && positionFields.every(field =>
    !Object.hasOwn(migratedSettings.instances[0], field)),
'Widget settings migration retained old position fields');
print('Widget settings omit frames; profiles own placement and dimensions');

// Early settings and geometry updates must not build provisional widgets.
const deferredWidgetStartup = {
    _desktopManager: {
        windowsPromiseResolve() {},
        layoutManager: {async waitForProfiles() {}},
    },
    _rebuildSurfacesFrom() {
        throw new Error('Startup attached provisional widget surfaces');
    },
    _widgetRegistry: {
        getDescriptor() {
            throw new Error('Startup loaded widgets before window readiness');
        },
    },
};
await loadWidgetSettings.call(deferredWidgetStartup, settingsInput);
await loadMethod('app/widgetManager.js', 'applyLayoutChange').call(
    deferredWidgetStartup, [widgetDesktop], {operationFlags: {redisplay: true}}
);
// The normal ready pass still loads the remembered frame and instance data.
settingsLoader._desktopManager.windowsPromiseResolve = null;
currentWidgetPlan = {widgets: {w: widgetProfileFrame}};
await loadWidgetSettings.call(settingsLoader, settingsInput);
assert(settingsLoader._instances.get('w').pinnedGlobalX === -1030,
    'Ready startup pass did not restore the pinned profile frame');
print('Widget startup defers settings and attachment until windows are ready');

// Existing widgets receive destination-profile frames before reattachment.
const transitionWidget = {
    instanceId: 'transition', monitorIndex: 99, width: 100, height: 100,
    actor: {
        set_size_request(width, height) {
            assert(width === 240 && height === 160,
                'Profile size was not restored');
        },
    },
};
const transitionSurface = {
    monitorIndex: 7,
    getNormalizedCoordinates: (x, y) => [x / 1000, y / 800],
    coordinatesLocalToGlobal: (x, y) => [x + 100, y + 40],
};
const widgetTransition = {
    _desktopManager: {
        _desktops: [transitionSurface],
        layoutManager: {
            createWidgetAffinePlacements: () => ({
                transition: {
                    monitorIndex: 7, x: 200, y: 300,
                    width: 240, height: 160,
                },
            }),
        },
        reconcileLayout() {},
    },
    _instances: new Map([['transition', transitionWidget]]),
    _getInitialWidgetPlacement: loadMethod(
        'app/widgetManager.js', '_getInitialWidgetPlacement'
    ),
    _rebuildSurfacesFrom() {},
    _detachInstancesWithoutSurface() {
        assert(transitionWidget.monitorIndex === 7,
            'Old monitor association reached widget detachment');
    },
    async _reattachAllInstances() {
        assert(transitionWidget.normX === 0.2 &&
            transitionWidget.normY === 0.375 &&
            transitionWidget.pinnedGlobalX === 300 &&
            transitionWidget.pinnedGlobalY === 340,
        'Widget attached before destination-profile restoration');
    },
    _stopWebkitIfUnneeded() {},
};
await loadMethod('app/widgetManager.js', 'applyLayoutChange').call(
    widgetTransition, [transitionSurface], {operationFlags: {redisplay: true}}
);
print('Widget transition restores destination frames before attachment');

// Grid-only changes preserve pinned windows; monitor rebuilds recreate them.
const clearWidgetLayers = loadMethod('app/widgetManager.js', 'clearFromGrids');
for (const monitorschanged of [false, true]) {
    let destroyed = 0;
    let detached = 0;
    const widgetLayers = {
        _instances: new Map([['w', {
            instanceId: 'w', pinned: true,
            actor: {
                get_parent: () => ({
                    remove() {
                        detached++;
                    },
                }),
            },
        }]]),
        _surfaces: new Map(),
        _pinnedWindowManager: {
            hasInstance: () => true,
            destroyAllWindows() {
                destroyed++;
            },
        },
    };
    clearWidgetLayers.call(widgetLayers, {
        operationFlags: {gridschanged: true, monitorschanged},
    });
    assert(destroyed === Number(monitorschanged) &&
        detached === Number(monitorschanged),
    'Operation payload changed pinned-window preservation');
}
print('Shared operation flags preserve pinned-window lifecycle decisions');

// Icon-size changes capture the old scene after a replacement read succeeds.
const onIconSizeChanged = loadMethod('app/desktopManager.js', 'onIconSizeChanged');
const runDraw = loadMethod('app/desktopManager.js', '_runSerializedDrawDesktop');
const sizeEvents = [];
const rebuiltItems = [];
const sizeManager = {
    Prefs: {globalAnimations: true},
    dragManager: {},
    _runSerializedDrawDesktop: runDraw,
    _drawDesktopAfterIconSizeChange: loadMethod(
        'app/desktopManager.js', '_drawDesktopAfterIconSizeChange'
    ),
    _applyIconSizeChange() {
        sizeEvents.push('resize');
    },
    _finishRelayoutGlides() {},
    _finishWindowRelayoutAnimations() {
        sizeEvents.push('finish-window');
    },
    async _captureDesktopSnapshots() {
        sizeEvents.push('capture');
    },
    _startDesktopRelayoutAnimation(iconSizeChanged) {
        assert(iconSizeChanged, 'Icon-size change did not request a bounce');
        sizeEvents.push('bounce');
    },
    async runSerializedDesktopMutation(callback) {
        await callback();
    },
    desktopMonitor: {
        async getFileList() {
            sizeEvents.push('read');
            return rebuiltItems;
        },
    },
    async _drawAndRememberDesktop(items, request) {
        assert(items === rebuiltItems && request.operationFlags.initialRead &&
            request.operationFlags.iconSizeChanged &&
            request.iconSizeDirection === 'increased',
        'Icon-size draw lost rebuilt items or its triggering reason');
        sizeEvents.push('draw');
    },
};
await onIconSizeChanged.call(sizeManager, 'increased');
assert(sizeEvents.join() === 'read,finish-window,capture,resize,draw,bounce',
    'Icon-size flow did not await capture, resize and placement before bouncing');
sizeEvents.length = 0;
sizeManager.desktopMonitor.getFileList = async () => null;
await onIconSizeChanged.call(sizeManager, 'increased');
assert(!sizeEvents.length, 'A cancelled read touched the visible desktop');
await runDraw.call(sizeManager, rebuiltItems, {operationFlags: {initialRead: true}});
assert(sizeEvents.join() === 'finish-window,capture,resize,draw,bounce' &&
    sizeManager._pendingIconSizeDirection === null,
'The replacement directory read did not apply the pending icon size');
const getFileList = loadMethod('app/desktopFolderMonitor.js', 'getFileList');
const cancelledRead = {
    _fileList: rebuiltItems, async _doReadAsync() {
        return null;
    },
};
assert(await getFileList.call(cancelledRead) === null &&
    cancelledRead._fileList === rebuiltItems,
'Cancelled manual read replaced the current file list');
print('Icon-size redraws capture before resizing and bounce after placement');

// Capture widget affine input before icons can replace shared saved geometry.
const redisplayDesktop = loadMethod('app/desktopManager.js', 'redisplayDesktop');
const combinedEvents = [];
const widgetPlacements = {w: {x: 500, y: -60}};
let releaseIconDraw;
const widgetsAttached = new Promise(resolve => {
    releaseIconDraw = resolve;
});
const redisplayRequest = {
    operationFlags: {redisplay: true, marginsChanged: true},
    geometryTransition: {changes: {}},
};
const movedIcon = {uri: 'file:///moved', iconPlaced: Promise.resolve(true)};
const startBounds = {x: 600, y: 50, width: 80, height: 100};
const endBounds = {...startBounds, x: 400};
const midGlideBounds = {...startBounds, x: 480};
const capturedNode = {};
const newIconActor = {get_mapped: () => true};
const embeddedWidget = {instanceId: 'web-widget', actor: {}};
const widgetStart = {x: 45, y: 75, width: 160, height: 80};
const widgetEnd = {...widgetStart, x: 0};
const widgetMidGlide = {...widgetStart, x: 20};
let widgetDestination = widgetEnd;
let widgetGlides = [];
let hasPlacedIcons = true;
const widgetActors = new Map();
let destinationBoundsReady = false;
let destinationBounds = endBounds;
let glideIsRunning = false;
let transitions;
const desktop = {
    captureStartingSnapshots: loadMethod(
        'app/desktopGrid.js', 'captureStartingSnapshots'
    ),
    captureEndingPositions: loadMethod(
        'app/desktopGrid.js', 'captureEndingPositions'
    ),

    get _fileItems() {
        return {size: hasPlacedIcons ? 1 : 0};
    },
    _captureIconSnapshots({includeRenderNodes = false} = {}) {
        if (!hasPlacedIcons)
            return new Map();

        if (includeRenderNodes) {
            combinedEvents.push('capture-before');

            const bounds = glideIsRunning ? midGlideBounds : startBounds;

            return new Map([
                [movedIcon.uri, {bounds, node: capturedNode}],
                ['file:///unchanged', {bounds: startBounds, node: {}}],
                ['file:///unplaced', {bounds: startBounds, node: {}}],
            ]);
        }

        assert(destinationBoundsReady,
            'Destination capture did not wait for a fresh snapshot');
        combinedEvents.push('capture-after');

        return new Map([
            [movedIcon.uri, {bounds: destinationBounds}],
            ['file:///unchanged', {bounds: startBounds}],
            ['file:///new', {bounds: endBounds, actor: newIconActor}],
        ]);
    },
    _captureEmbeddedWidgetSnapshots({includeRenderNodes = false} = {}) {
        if (!widgetActors.size)
            return new Map();

        assert(includeRenderNodes || destinationBoundsReady,
            'Destination widget bounds were read before the snapshot');

        combinedEvents.push(
            includeRenderNodes ? 'widget-before' : 'widget-after'
        );

        let bounds = widgetDestination;

        if (includeRenderNodes)
            bounds = glideIsRunning ? widgetMidGlide : widgetStart;

        const node = includeRenderNodes ? capturedNode : null;

        return new Map([[embeddedWidget.instanceId, {bounds, node}]]);
    },
    _getEmbeddedWidgetActors() {
        return widgetActors;
    },
    finishRelayoutGlide() {
        glideIsRunning = false;
        combinedEvents.push('finish-glide');
    },
    finishWindowRelayoutAnimation() {
        combinedEvents.push('finish-window');
    },
    async displaySnapshot() {
        combinedEvents.push('capture-window');
    },
    requestAnimatedRelayout() {
        combinedEvents.push('animate-window');
    },
    showStartingSnapshots({icons: iconSnapshots, widgets: widgetSnapshots}) {
        const capturedIcon = iconSnapshots.find(
            ({id}) => id === movedIcon.uri
        );
        const capturedWidget = widgetSnapshots.find(
            ({id}) => id === embeddedWidget.instanceId
        );

        if (hasPlacedIcons) {
            assert(
                capturedIcon?.node === capturedNode && capturedIcon.from &&
                !('to' in capturedIcon),
                'Starting icon did not use only its captured position'
            );
        }
        if (widgetActors.size) {
            assert(
                capturedWidget?.node === capturedNode && capturedWidget.from &&
                !('to' in capturedWidget),
                'Starting widget did not use only its captured position'
            );
        }
        combinedEvents.push('show-starting-snapshots');
    },
    startRelayoutGlide({icons: iconItems, widgets: widgetItems}) {
        transitions = iconItems;
        widgetGlides = widgetItems;
        glideIsRunning = iconItems.some(({moves}) => moves) ||
            widgetItems.some(({moves}) => moves);
        combinedEvents.push('start-glide');
    },
    _drawArea: {
        async waitForNextSnapshot() {
            await Promise.resolve();
            combinedEvents.push('allocated-bounds');
            destinationBoundsReady = true;
            return true;
        },
    },
};
const redisplayManager = {
    _redisplayDesktopForMarginChange: loadMethod(
        'app/desktopManager.js', '_redisplayDesktopForMarginChange'
    ),
    _clearResizeAndPlaceDesktop: loadMethod(
        'app/desktopManager.js', '_clearResizeAndPlaceDesktop'
    ),
    _showStartingSnapshots: loadMethod(
        'app/desktopManager.js', '_showStartingSnapshots'
    ),
    _startRelayoutGlides: loadMethod(
        'app/desktopManager.js', '_startRelayoutGlides'
    ),
    _finishRelayoutGlides: loadMethod(
        'app/desktopManager.js', '_finishRelayoutGlides'
    ),
    _captureStartingSnapshots: loadMethod(
        'app/desktopManager.js', '_captureStartingSnapshots'
    ),
    _mergeRelayoutSnapshots: loadMethod(
        'app/desktopManager.js', '_mergeRelayoutSnapshots'
    ),
    _captureEndingPositions: loadMethod(
        'app/desktopManager.js', '_captureEndingPositions'
    ),
    _matchTransitions: loadMethod(
        'app/desktopManager.js', '_matchTransitions'
    ),
    _captureDesktopSnapshots: loadMethod(
        'app/desktopManager.js', '_captureDesktopSnapshots'
    ),
    _startDesktopRelayoutAnimation: loadMethod(
        'app/desktopManager.js', '_startDesktopRelayoutAnimation'
    ),
    _finishWindowRelayoutAnimations: loadMethod(
        'app/desktopManager.js', '_finishWindowRelayoutAnimations'
    ),
    applyDesktopLayoutChange: loadMethod(
        'app/desktopManager.js', 'applyDesktopLayoutChange'
    ),

    Prefs: {globalAnimations: true},
    dragManager: {},
    _desktops: [desktop],
    clearAllLayersFromGrids(request) {
        assert(request === redisplayRequest, 'Clearing lost the redisplay request');
        combinedEvents.push('clear');
    },
    windowManager: {
        resizeExistingGrids(changes) {
            assert(changes === redisplayRequest.geometryTransition.changes,
                'Resize lost the redisplay geometry');
            combinedEvents.push('resize');
        },
    },
    _performSanityChecks() {},
    layoutManager: {
        selectLayoutAdaptations: request => request,
        createWidgetAffinePlacements() {
            combinedEvents.push('affine');
            return widgetPlacements;
        },
    },
    async _reFrameDesktop(request) {
        assert(request.widgetPlacements === widgetPlacements,
            'Icon draw lost prepared widget positions');
        await movedIcon.iconPlaced;
        combinedEvents.push('icons');
        await widgetsAttached;
        combinedEvents.push('icons-complete');
    },
    widgetManager: {
        async applyLayoutChange(desktops, request) {
            await Promise.resolve();
            assert(request.widgetPlacements === widgetPlacements,
                'Widget update recalculated its source after icon placement');
            combinedEvents.push('widgets');
            releaseIconDraw();
        },
    },
    _rememberSettledDesktopLayout() {
        combinedEvents.push('remember');
    },
};

await redisplayDesktop.call(redisplayManager, redisplayRequest);

const expectedEvents = [
    'finish-window', 'capture-before', 'finish-glide',
    'show-starting-snapshots',
    'clear', 'resize', 'affine', 'icons', 'widgets', 'icons-complete',
    'remember', 'allocated-bounds', 'capture-after', 'start-glide',
];

assert(combinedEvents.join(',') === expectedEvents.join(','),
    'Margin redisplay ran its steps out of order');

const [moving, stationary, newIcon] = transitions;

assert(
    moving?.id === movedIcon.uri && moving.moves &&
    moving.desktop === desktop && moving.node === capturedNode &&
    moving.from === startBounds && moving.to === endBounds,
    'Margin redisplay did not match the reused icon to its destination'
);
assert(
    stationary?.id === 'file:///unchanged' &&
    !stationary.moves && stationary.from === startBounds &&
    stationary.to === startBounds,
    'Stationary icon did not stay in the overlay at its original position'
);
assert(
    transitions.length === 3 && newIcon?.id === 'file:///new' &&
    newIcon.actor === newIconActor && !newIcon.node && !newIcon.moves &&
    newIcon.from === endBounds && newIcon.to === endBounds,
    'The new icon lost its live actor or position in the ending order'
);

const collectGlideItems = loadMethod(
    'app/desktopGrid.js', '_collectGlideItems'
);
const newIconNode = {};
const captureNewIcon = {
    _captureRenderNode(actor, bounds) {
        assert(actor === newIconActor && bounds === endBounds,
            'The new capture did not use the ending actor and bounds');
        return newIconNode;
    },
};
const newIconItems = collectGlideItems.call(captureNewIcon, [newIcon]);

assert(newIconItems[0]?.node === newIconNode,
    'The overlay did not capture the new icon');
assert(collectGlideItems.call({_captureRenderNode: () => null}, [newIcon]) ===
    null, 'A missing actor render node did not stop overlay preparation');

print('Margin redisplay and widget affine placement order passed');

destinationBounds = startBounds;
destinationBoundsReady = false;
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);
const reversed = transitions.find(({id}) => id === movedIcon.uri);

assert(
    reversed?.moves && reversed.from === midGlideBounds &&
    reversed.to === startBounds,
    'Margin reversal did not reuse the last drawn position'
);

print('Margin reversal starts from the drawn icon position');

redisplayManager.Prefs.globalAnimations = false;
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);
assert(
    !combinedEvents.includes('capture-before') &&
    !combinedEvents.includes('capture-window') && transitions.length === 0,
    'A margin change with animations disabled captured a snapshot'
);

redisplayManager.Prefs.globalAnimations = true;
redisplayManager.dragManager.dragItem = movedIcon;
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);
assert(
    !combinedEvents.includes('capture-before') &&
    !combinedEvents.includes('capture-window') && transitions.length === 0,
    'A margin change during an icon drag captured a snapshot'
);

redisplayManager.dragManager.dragItem = null;
redisplayRequest.operationFlags.monitorschanged = true;
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);
assert(
    combinedEvents.includes('capture-window') &&
    combinedEvents.includes('animate-window') &&
    !combinedEvents.includes('capture-before'),
    'A combined monitor and margin change bypassed the window animation'
);

redisplayManager.Prefs.globalAnimations = false;
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);

assert(
    combinedEvents.includes('finish-window') &&
    combinedEvents.includes('resize') && combinedEvents.includes('remember') &&
    !combinedEvents.includes('capture-window') &&
    !combinedEvents.includes('animate-window'),
    'Disabled animations did not apply geometry directly'
);

redisplayManager.Prefs.globalAnimations = true;
const resizeError = new Error('Test resize placement failed');
const failedResizeManager = {
    ...redisplayManager,
    async _clearResizeAndPlaceDesktop() {
        throw resizeError;
    },
};

combinedEvents.length = 0;

try {
    await redisplayDesktop.call(failedResizeManager, redisplayRequest);
    throw new Error('Resize placement should have failed');
} catch (error) {
    assert(error === resizeError, 'Redisplay lost the resize placement error');

    assert(
        combinedEvents.join() === 'finish-glide,capture-window,finish-window',
        'Failed resize placement left the snapshot visible'
    );
}

print('Redisplay chooses the animation path from the request and drag state');

redisplayRequest.operationFlags.monitorschanged = false;
widgetActors.set(embeddedWidget.instanceId, embeddedWidget.actor);
hasPlacedIcons = false;
destinationBoundsReady = false;
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);

const widgetBounds = widgetGlides.find(
    ({id}) => id === embeddedWidget.instanceId
);

assert(widgetBounds?.from === widgetStart && widgetBounds.to === widgetEnd,
    'Embedded widget bounds did not match by instance ID');
assert(
    glideIsRunning && !transitions.length && widgetGlides[0]?.moves &&
    widgetGlides[0]?.node === capturedNode,
    'Widget-only redisplay did not start a glide with its captured node'
);
assert(
    combinedEvents.includes('widget-before') &&
    combinedEvents.includes('widget-after') &&
    combinedEvents.includes('allocated-bounds') &&
    !combinedEvents.includes('capture-before') &&
    !combinedEvents.includes('capture-after'),
    'Widget-only redisplay captured icons or skipped the snapshot wait'
);

hasPlacedIcons = true;
widgetDestination = widgetStart;
destinationBoundsReady = false;
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);
assert(
    combinedEvents.includes('capture-after') &&
    combinedEvents.includes('widget-after') &&
    combinedEvents.filter(event => event === 'allocated-bounds').length === 1,
    'Icons and widgets did not share one grid snapshot'
);
assert(
    widgetGlides[0]?.from === widgetMidGlide &&
    widgetGlides[0]?.to === widgetStart && transitions.length === 3,
    'The shared glide did not reverse the widget from its drawn position'
);

hasPlacedIcons = false;
widgetActors.clear();
combinedEvents.length = 0;
await redisplayDesktop.call(redisplayManager, redisplayRequest);
assert(!combinedEvents.includes('allocated-bounds'),
    'An empty grid waited for an animation snapshot');

print('Embedded widget and icon captures skip empty layers and share a frame');

const raisedActor = {get_next_sibling: () => null};
const menuActor = {get_next_sibling: () => raisedActor};
const lowerActor = {get_next_sibling: () => menuActor};
const raisedIcon = {uri: 'file:///raised', container: raisedActor};
const lowerIcon = {uri: 'file:///lower', container: lowerActor};
const captureIconsInOrder = loadMethod(
    'app/desktopGrid.js', '_captureIconSnapshots'
);

const stackingGrid = {
    _fileItems: new Map([[raisedIcon, []], [lowerIcon, []]]),
    _getIconActors: loadMethod('app/desktopGrid.js', '_getIconActors'),
    _captureLayerSnapshots: loadMethod(
        'app/desktopGrid.js', '_captureLayerSnapshots'
    ),
    _container: {get_first_child: () => lowerActor},
    _captureActorSnapshot(actor) {
        assert(actor !== menuActor, 'A menu entered the icon capture');
        return {bounds: startBounds, node: actor};
    },
};

const startingOrder = captureIconsInOrder.call(
    stackingGrid, {includeRenderNodes: true}
);

assert([...startingOrder.keys()].join(',') === 'file:///lower,file:///raised',
    'Icon capture did not use the live stacking order');

const drawnLowerIcon = {bounds: midGlideBounds, node: {}};

stackingGrid._relayoutOverlay = {
    captureDrawnSnapshots(layer) {
        assert(layer === 'icons', 'Icon capture used the wrong overlay layer');
        return new Map([[lowerIcon.uri, drawnLowerIcon]]);
    },
};

const interruptedOrder = captureIconsInOrder.call(
    stackingGrid, {includeRenderNodes: true}
);
const endingOrder = captureIconsInOrder.call(stackingGrid);
const interruptedUris = [...interruptedOrder.keys()].join(',');
const endingUris = [...endingOrder.keys()].join(',');

assert(
    interruptedUris === 'file:///raised,file:///lower' &&
    interruptedOrder.get(lowerIcon.uri) === drawnLowerIcon,
    'The outgoing overlay did not keep its icons above the live layer'
);
assert(
    endingUris === [...startingOrder.keys()].join(',') &&
    endingOrder.get(lowerIcon.uri)?.actor === lowerActor &&
    endingOrder.get(raisedIcon.uri)?.actor === raisedActor,
    'Destination capture did not use the placed stacking order'
);

stackingGrid._fileItems.clear();
stackingGrid._relayoutOverlay.captureDrawnSnapshots = () => {
    throw new Error('An iconless grid tried to capture its overlay');
};

const emptyIconSnapshots = captureIconsInOrder.call(
    stackingGrid, {includeRenderNodes: true}
);

assert(!emptyIconSnapshots.size, 'An iconless grid returned icon snapshots');

print('Icon captures retain live and outgoing overlay stacking order');

const frontWidget = {
    widgetInstanceId: 'front',
    get_name: () => 'ding-widget',
    get_next_sibling: () => null,
};
const widgetControl = {
    widgetInstanceId: 'add',
    get_name: () => 'ding-widget-add-button',
    get_next_sibling: () => frontWidget,
};
const backWidget = {
    widgetInstanceId: 'back',
    get_name: () => 'ding-widget',
    get_next_sibling: () => widgetControl,
};
const widgetStackingGrid = {
    Prefs: {showDesktopWidgets: true},
    isWidgetContainerOnTop: () => false,
    _widgetContainer: {get_first_child: () => backWidget},
    _getEmbeddedWidgetActors: loadMethod(
        'app/desktopGrid.js', '_getEmbeddedWidgetActors'
    ),
    _captureLayerSnapshots: loadMethod(
        'app/desktopGrid.js', '_captureLayerSnapshots'
    ),
    _captureActorSnapshot(widgetActor) {
        return {bounds: widgetStart, node: widgetActor};
    },
};
const captureWidgetStacking = loadMethod(
    'app/desktopGrid.js', '_captureEmbeddedWidgetSnapshots'
);
const widgetStacking = captureWidgetStacking.call(widgetStackingGrid);

assert([...widgetStacking.keys()].join(',') === 'back,front',
    'Widget capture did not preserve GTK order or captured a control');

widgetStackingGrid.isWidgetContainerOnTop = () => true;
assert(!captureWidgetStacking.call(widgetStackingGrid).size,
    'Widget capture included the edit layer where pinned actors can attach');

print('Widget captures use content children in the desktop stacking order');

// Standalone draws also save in their caller, after the awaited draw finishes.
const standaloneEvents = [];
const preparedDrawRequest = {operationFlags: {snapToGrid: true}};
await runDraw.call({
    runSerializedDesktopMutation: update => update(),
    _drawAndRememberDesktop: loadMethod(
        'app/desktopManager.js', '_drawAndRememberDesktop'
    ),
    layoutManager: {
        selectLayoutAdaptations: () => preparedDrawRequest,
    },
    _finishRelayoutGlides() {
        standaloneEvents.push('finish-glide');
    },
    async _drawDesktop(_files, request) {
        assert(request === preparedDrawRequest,
            'Drawing did not receive the prepared request');
        standaloneEvents.push('draw');
        await Promise.resolve();
        standaloneEvents.push('draw-complete');
    },
    _rememberSettledDesktopLayout(request) {
        assert(request === preparedDrawRequest,
            'Draw caller lost the selected adaptation stages');
        standaloneEvents.push('save');
    },
}, []);
assert(standaloneEvents.join(',') === 'finish-glide,draw,draw-complete,save',
    'Standalone draw did not finish the animation before replacing icons');

// Sort/stack construction renders presentation without accepting profile state.
const presentationEvents = [];
const presentFiles = [{uri: 'a', removeFromGrid() {}}];
const presentationManager = {
    Prefs: {sortOrder: 'name'}, Enums: {SortOrder: {}},
    _displayList: presentFiles,
    layoutManager: {
        orderFiles: files => files,
        reconcileLayout() {
            throw new Error('Stack construction saved memory');
        },
    },
    _rememberArrangedLayout() {
        throw new Error('Sort construction saved memory');
    },
    _reassignFilesToDesktop() {
        presentationEvents.push('place');
    },
    _sortAllFilesFromGridsByKindStacked() {
        presentationEvents.push('stack');
    },
};
loadMethod('app/desktopManager.js', '_doSorts').call(presentationManager);
loadMethod('app/desktopManager.js', '_doStacks').call(presentationManager);
assert(presentationEvents.join(',') === 'place,stack,place',
    'Presentation preparation skipped or duplicated sequential placement');

// The final stacked snapshot uses prepared originals and current widget frames.
const individualPositions = [{
    uri: 'a', savedCoordinates: [100, 200],
    _monitorIndex: 7,
}];
const stackedAcceptance = [];
loadMethod('app/desktopManager.js', '_rememberSettledDesktopLayout').call({
    allIconsOnGrid: true, _currentLayoutItems: () => null,
    Prefs: {keepStacked: true, freePositionIcons: false},
    _desktops: [], _displayList: [{uri: 'marker', isStackMarker: true}],
    widgetManager: {exportPlacements: () => ({w: {x: 20, y: 30}})},
    layoutManager: {
        captureLayout(_desktops, currentWidgets, originals, stacked) {
            assert(originals === individualPositions && !stacked &&
                currentWidgets.w.x === 20,
            'Final snapshot substituted stack-display coordinates');
            stackedAcceptance.push('capture');
            return {};
        },
        rememberAdaptedLayout() {
            stackedAcceptance.push('remember');
        },
    },
    reconcileLayout() {
        stackedAcceptance.push('reconcile');
    },
}, {individualIconPositions: individualPositions, operationFlags: {}});
assert(stackedAcceptance.join(',') === 'capture,remember,reconcile',
    'Combined stacked acceptance did not precede ordinary reconciliation');
print('Sort/stack presentation defers saving to combined acceptance');

// Automatic adaptations reconcile edits without replacing an existing reference.
for (const keepStacked of [false, true]) {
    const events = [];
    const target = {
        allIconsOnGrid: true,
        Prefs: {keepStacked, keepArranged: false, freePositionIcons: true},
        _desktops: [], _displayList: [{uri: 'moved', pendingPlacementReason: 'user-drop'}],
        widgetManager: {exportPlacements: () => ({})},
        layoutManager: {
            captureLayout: () => {
                throw new Error('A protected reference must not be captured for replacement');
            },
            rememberAdaptedLayout: () => {
                throw new Error('A protected reference must not be replaced');
            },
        },
        reconcileLayout(uris) {
            events.push(uris);
            return true;
        },
    };
    loadMethod('app/desktopManager.js', '_rememberSettledDesktopLayout').call(target, {
        individualIconPositions: keepStacked ? individualPositions : null,
        operationFlags: {applyAffine: true, skipAutomaticReferenceRewrite: true},
    });
    assert(events.length === 1 && (keepStacked || events[0][0] === 'moved'),
        'Reference protection must still reconcile settled intentional edits');
}
print('Automatic adaptations preserve references in normal and stacked modes');

const newProfileEvents = [];
loadMethod('app/desktopManager.js', '_rememberSettledDesktopLayout').call({
    allIconsOnGrid: true, _currentLayoutItems: () => null,
    Prefs: {keepStacked: false, keepArranged: false},
    _displayList: [],
    captureLayout: () => ({key: 'new-profile'}),
    layoutManager: {
        rememberAdaptedLayout(newSnapshot) {
            newProfileEvents.push(newSnapshot.key);
        },
    },
    reconcileLayout() {
        newProfileEvents.push('reconcile');
        return true;
    },
}, {operationFlags: {applyAffine: true, skipAutomaticReferenceRewrite: false}});
assert(newProfileEvents.join(',') === 'new-profile,reconcile',
    'A new profile must still establish and reconcile its initial reference');
print('New profiles establish their initial reference');
