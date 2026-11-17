// Run from repository root: gjs -m tests/layout-desktop-placement.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';

const layoutManager = Object.create(LayoutManager.prototype);
layoutManager.applyRememberedIconPositions = () => {};

function fixture(secondary) {
    const events = [];
    const desktops = [0, 1].map(index => ({
        index, monitorIndex: index,
        gridGlobalRectangle: {x: index * 500 + 10, y: 10},
        coordinatesBelongToThisGridWindow: x =>
            x >= index * 500 && x < index * 500 + 400,
        coordinatesBelongToThisGrid: x =>
            x >= index * 500 + 10 && x < index * 500 + 390,
        coordinatesLocalToGlobal: (x, y) => [index * 500 + x + 10, y + 10],
        setNormalizedCoordinates: (x, y) => [x * 380, y * 280],
    }));
    layoutManager._hasAvailableCell = () => true;
    layoutManager._placeIconOnDesktop = (item, desktop, x, y) => {
        events.push(['place', item.id, desktop.monitorIndex, x, y]);
        return true;
    };
    const preferred = layoutManager.getPreferredDesktop(desktops, 0, secondary);
    const items = [
        {
            id: 'saved', savedCoordinates: [20, 20], _monitorIndex: 0,
            _normalCoordinates: [0.2, 0.3],
        },
        {
            id: 'secondary', savedCoordinates: [520, 20], _monitorIndex: 1,
            _normalCoordinates: [0.4, 0.5],
        },
        {
            id: 'outside', savedCoordinates: [1500, 800], _monitorIndex: 9,
            _normalCoordinates: [0.9, 0.9],
        },
        {id: 'new', savedCoordinates: null},
    ].map(item => Object.defineProperties({...item, dropCoordinates: null}, {
        temporarySavedPosition: {
            set(value) {
                this.savedCoordinates = value;
            },
        },
        temporaryMonitorIndex: {
            set(value) {
                this._monitorIndex = value;
            },
        },
    }));
    return {
        _displayList: items, events,
        _recomputeWindowPositions() {
            layoutManager._recomputeWindowPositions(items, desktops, preferred);
        },
        _addFilesToDesktop(files) {
            layoutManager.placeFilesOnDesktop(files, {
                desktops, primaryMonitorIndex: 0,
                preferences: {showOnSecondaryMonitor: secondary},
            });
        },
    };
}

// Secondary preference affects unpositioned icons, not established monitors.
for (const secondary of [false, true]) {
    const manager = fixture(secondary);
    manager._recomputeWindowPositions();
    const existing = manager._displayList.find(item => item.id === 'saved');
    const other = manager._displayList.find(item => item.id === 'secondary');

    if (existing._monitorIndex !== 0 || other._monitorIndex !== 1)
        throw new Error('Preference transferred an established icon');

    const missing = manager._displayList.find(item => item.id === 'outside');

    if (missing._monitorIndex !== (secondary ? 1 : 0))
        throw new Error('Missing-monitor fallback ignored preferred monitor');

    manager._addFilesToDesktop(manager._displayList, 0);
    const newPlacement = manager.events.find(event =>
        event[0] === 'place' && event[1] === 'new');

    if (newPlacement[2] !== (secondary ? 1 : 0))
        throw new Error('New item ignored preferred monitor');

    const arranged = fixture(secondary);

    for (const item of arranged._displayList) {
        item.savedCoordinates = null;
        item.dropCoordinates = null;
    }

    arranged._addFilesToDesktop(arranged._displayList, 2);
    const firstPlacement = arranged.events.find(event => event[0] === 'place');

    if (firstPlacement[2] !== (secondary ? 1 : 0))
        throw new Error('Explicit arrangement ignored preferred monitor');
}
print('Established monitors retained; new/arranged items use preference');

// Stage selection happens before placement; stages run in a fixed order.
const stageManager = Object.create(LayoutManager.prototype);
stageManager._currentMonitorConfiguration = {key: 'target', monitors: []};
stageManager._rememberedLayouts = new Map([['source', {
    monitors: {m0: {width: 1920, height: 1080, members: []}},
    placements: {icons: {}},
}]]);
stageManager._profileTransition = {
    source: {
        profileKey: 'source',
        layout: stageManager._rememberedLayouts.get('source'),
    },
    requiresTransformation: true,
};
const stageEvents = [];
stageManager.applyRememberedIconPositions = () => stageEvents.push('restore');
stageManager._transformLayout = () => stageEvents.push('affine');
stageManager._refineAffineLayout = () => stageEvents.push('webcola');
stageManager._snapFilePositionsToGrid = () => stageEvents.push('hungarian');
const stagePreferences = {freePositionIcons: false};
const stageRequest = {operationFlags: {initialRead: true}};
const selectedRequest = stageManager.selectLayoutAdaptations(
    stageRequest, [], stagePreferences
);
stageManager.placeFilesOnDesktop([], {
    ...selectedRequest, desktops: [], preferences: stagePreferences,
});
if (stageEvents.join() !== 'affine,webcola,hungarian' ||
    Object.keys(stageRequest.operationFlags).join() !== 'initialRead')
    throw new Error('Stage order changed or preparation mutated its input');
const frozenFlags = Object.freeze({
    restorePositions: true, applyAffine: true, applyWebCola: true, applyHungarian: true,
});
stageEvents.length = 0;
stageManager.placeFilesOnDesktop([], {
    operationFlags: frozenFlags, desktops: [], preferences: stagePreferences,
});
if (stageEvents.join() !== 'restore,affine,webcola,hungarian')
    throw new Error('Placement did not follow the preset flags in order');
stageEvents.length = 0;
stageManager.placeFilesOnDesktop([], {
    desktops: [], preferences: stagePreferences,
});
if (stageEvents.length)
    throw new Error('Ordinary placement selected additional work');
print('Preset stages execute in order without changing the triggering request');

// Cell recomputation preserves bounds, remainder pixels and window fallback.
const cellManager = Object.create(LayoutManager.prototype);
cellManager._gridGeometries = new Map([[0, {
    width: 301, height: 203, columnCount: 3, rowCount: 2,
}]]);
const cellSurface = {
    index: 0, windowGlobalRectangle: {x: -500, y: 200},
    coordinatesLocalToGlobal: (x, y) => [x - 480, y + 230],
};
for (const column of [-1, 0, 2, 3, 4]) {
    for (const row of [-1, 0, 1, 2, 3]) {
        const expected = column > 3 || row > 2
            ? [-500, 200]
            : [Math.floor(301 * column / 3) - 480,
                Math.floor(203 * row / 2) + 230];
        const actual = cellManager._getGlobalPositionForGridCell(
            cellSurface, column, row
        );

        if (JSON.stringify(actual) !== JSON.stringify(expected))
            throw new Error('Cell recomputation changed bounds or origin');
    }
}
print('Cell recomputation bounds, remainder pixels and fallback passed');

// Correspondence follows physical membership across resolution and numbering.
const correspondenceManager = Object.create(LayoutManager.prototype);
const physicalMember = connector => ({
    connector, vendor: 'vendor', product: 'product', serial: connector,
});
const sourceLayout = {
    monitors: {
        m0: {
            width: 1920, height: 1080,
            usableWidth: 1800, usableHeight: 1000, members: [physicalMember('DP-1'), physicalMember('HDMI-1')],
        },
        m1: {
            width: 1920, height: 1080,
            usableWidth: 1800, usableHeight: 1000, members: [physicalMember('eDP-1')],
        },
    },
    placements: {
        icons: {
            a: {monitor: 'm0', x: 900, y: 250},
            b: {monitor: 'm1', x: 450, y: 500},
        },
    },
};
const preferredDesktop = {monitorIndex: 7};
const correspondenceContext = {
    desktops: [], preferences: {freePositionIcons: false},
    operationFlags: {redisplay: true, gridschanged: true},
};
const transformedIndices = [];
correspondenceManager._sortFilesByCurrentPosition = () => {};
correspondenceManager._recomputeWindowPositions = files =>
    transformedIndices.push(files.map(file => file._monitorIndex));
correspondenceManager._remapIconsToGridCells = files =>
    transformedIndices.push(files.map(file => file._monitorIndex));
for (const scenario of ['renumbered', 'removed', 'ambiguous']) {
    const currentMonitors = [
        {monitorIndex: 7, members: [physicalMember('eDP-1')]},
    ];

    if (scenario !== 'removed') {
        currentMonitors.push({
            monitorIndex: 2,
            members: [...sourceLayout.monitors.m0.members].reverse(),
        });
    }

    if (scenario === 'ambiguous')
        currentMonitors.push({...currentMonitors[1], monitorIndex: 9});

    correspondenceManager._currentMonitorConfiguration = {
        monitors: currentMonitors,
    };
    const files = ['a', 'b', 'new'].map(uri => ({
        uri, _monitorIndex: 0,
        set savedCoordinates(position) {
            this._monitorIndex = position?.[4] ?? null;
        },
    }));
    transformedIndices.length = 0;
    correspondenceManager._transformLayout(
        files, sourceLayout, {
            ...correspondenceContext,
            sourceMonitorIndices: correspondenceManager
                ._resolveSourceMonitorIndices(sourceLayout),
        }, preferredDesktop
    );
    const expectedIndices = scenario === 'renumbered'
        ? [2, 7, null] : [7, 7, null];

    if (transformedIndices.length !== 1 || transformedIndices.some(indices =>
        JSON.stringify(indices) !== JSON.stringify(expectedIndices)))
        throw new Error('Transform used stale or ambiguous monitor indices');
}
print('Physical membership remaps indices before affine transformation');

// Serial-first hierarchy: missing data is unknown, conflicts are not fuzzy.
const serialSource = {connector: 'DP-1', vendor: 'V', product: 'P', serial: '42'};
for (const [current, expectedScore] of [
    [{...serialSource}, 3],
    [{...serialSource, connector: 'HDMI-1'}, 2],
    [{...serialSource, vendor: '', product: ''}, 3],
    [{...serialSource, serial: ''}, 1],
    [{...serialSource, serial: '0x00000000'}, 1],
    [{...serialSource, serial: 'unknown'}, 1],
    [{...serialSource, serial: '43'}, 0],
    [{...serialSource, vendor: 'other'}, 0],
    [{...serialSource, product: 'other'}, 0],
    [{connector: '', vendor: 'V', product: 'P', serial: ''}, 0],
]) {
    if (correspondenceManager._getPhysicalMonitorMatchScore(
        serialSource, current) !== expectedScore)
        throw new Error('Physical monitor hierarchy accepted weak/conflicting data');
}
if (correspondenceManager._getMonitorMatchScore(
    {members: []}, {members: []}) !== 0)
    throw new Error('Empty membership established physical identity');
if (correspondenceManager._getMonitorMatchScore(sourceLayout.monitors.m0,
    {members: [physicalMember('DP-1')]}) !== 0)
    throw new Error('Changed mirror membership matched a partial group');

// Two indistinguishable sources cannot both claim the same destination.
const duplicateSources = {
    monitors: {m0: sourceLayout.monitors.m1, m1: sourceLayout.monitors.m1},
    placements: sourceLayout.placements,
};
correspondenceManager._currentMonitorConfiguration = {
    monitors: [{monitorIndex: 2, members: [physicalMember('eDP-1')]}],
};
const duplicateFiles = ['a', 'b'].map(uri => ({
    uri, _monitorIndex: 0,
    set savedCoordinates(position) {
        this._monitorIndex = position?.[4] ?? null;
    },
}));
transformedIndices.length = 0;
correspondenceManager._transformLayout(
    duplicateFiles, duplicateSources, {
        ...correspondenceContext,
        sourceMonitorIndices: correspondenceManager
            ._resolveSourceMonitorIndices(duplicateSources),
    }, preferredDesktop
);
if (transformedIndices.some(indices => indices.some(index => index !== 7)))
    throw new Error('Source-side ambiguity did not use placement fallback');
print('Serial hierarchy, incomplete data, mirror groups and ambiguity passed');

// Saved local positions work without runtime state, including shifted origins.
const sourceMappingManager = Object.create(LayoutManager.prototype);
sourceMappingManager._gridGeometries = new Map();
sourceMappingManager._sortFilesByCurrentPosition = () => {};
sourceMappingManager._currentMonitorConfiguration = {
    monitors: [
        {monitorIndex: 2, members: sourceLayout.monitors.m0.members},
        {monitorIndex: 7, members: sourceLayout.monitors.m1.members},
    ],
};
const mappingSurfaces = [
    {
        monitorIndex: 2,
        setNormalizedCoordinates: (x, y) => [x * 900, y * 600],
        coordinatesLocalToGlobal: (x, y) => [x - 480, y + 40],
    },
    {
        monitorIndex: 7,
        setNormalizedCoordinates: (x, y) => [x * 600, y * 400],
        coordinatesLocalToGlobal: (x, y) => [x + 1000, y + 100],
    },
];
const sourceBeforeMapping = JSON.stringify(sourceLayout);
for (const coldStartup of [false, true]) {
    const files = ['a', 'b', 'new'].map(uri => ({
        uri, column: null, row: null, dropCoordinates: [12, 34],
        _savedCoordinates: coldStartup ? null : [9999, 9999],
        _normalCoordinates: coldStartup ? null : [0.99, 0.99],
        _monitorIndex: coldStartup ? null : 99,
        get savedCoordinates() {
            return this._savedCoordinates;
        },
        set savedCoordinates(position) {
            this._savedCoordinates = position?.slice(0, 2) ?? null;
            this._normalCoordinates = position?.slice(2, 4) ?? null;
            this._monitorIndex = position?.[4] ?? null;
        },
        set temporarySavedPosition(position) {
            this._savedCoordinates = position;
        },
        set temporaryMonitorIndex(index) {
            this._monitorIndex = index;
        },
    }));
    sourceMappingManager._transformLayout(files, sourceLayout, {
        desktops: mappingSurfaces,
        sourceMonitorIndices:
            sourceMappingManager._resolveSourceMonitorIndices(sourceLayout),
        preferences: {freePositionIcons: coldStartup},
        operationFlags: {
            initialRead: coldStartup,
            redisplay: !coldStartup, gridschanged: !coldStartup,
        },
    }, mappingSurfaces[1]);

    if (JSON.stringify(files.map(file => file.savedCoordinates)) !==
        JSON.stringify([[-30, 190], [1150, 300], null]))
        throw new Error('Source mapping used stale runtime/global coordinates');

    if (files[2].dropCoordinates.join() !== '12,34')
        throw new Error('Unknown icon lost its pending drop');
}
if (JSON.stringify(sourceLayout) !== sourceBeforeMapping)
    throw new Error('Transformation mutated remembered source positions');
print('Source local coordinates map on startup and live changes without mutation');
