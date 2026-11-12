// Run from repository root: gjs -m tests/layout-desktop-placement.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Original placement oracle, with the deliberate established-monitor policy
// update in window transformation. New-item and arrangement preference remain.
const originalMethods = {
    _remapIconsToGridCells(fileList) {
        if (!fileList)
            fileList = this._displayList;

        fileList.forEach(fileItem => {
            if (fileItem.savedCoordinates === null)
                return;

            if (fileItem._monitorIndex == null)
                return;

            const column = fileItem.column;
            const row = fileItem.row;

            if (column == null || row == null)
                return;

            const index = fileItem._monitorIndex;
            const [desktop] = this._desktops.filter(d => {
                return d.monitorIndex === index;
            });

            if (!desktop)
                return;

            const [newGlobalX, newGlobalY] =
                desktop.recomputeGridPosition(column, row);

            fileItem.temporarySavedPosition = [newGlobalX + 2, newGlobalY + 2];
        });
    },

    _recomputeWindowPositions(fileList) {
        if (!fileList)
            fileList = this._displayList;

        if (!this._desktops.length)
            return;

        fileList.forEach(fileItem => {
            if (fileItem.savedCoordinates == null)
                return;
            if (fileItem._normalCoordinates == null) {
                fileItem.savedCoordinates = null;
                return;
            }
            if (fileItem._monitorIndex == null)
                return;

            // Policy update: retain an existing monitor before fallback.
            const itemMonitorIndex = fileItem._monitorIndex;
            let [desktop] = this._desktops.filter(d =>
                d.monitorIndex === itemMonitorIndex);

            // reassingn to new monitor, prior monitor not available
            if (!desktop)
                desktop = this.preferredDisplayDesktop;

            // if any error, leave unmapped to new monitor, placement algorithm
            //  will find placement from the old global position
            if (!desktop)
                return;

            fileItem.temporaryMonitorIndex = desktop.monitorIndex;

            // recompute coordinates for the new monitor
            const x = fileItem._normalCoordinates[0];
            const y = fileItem._normalCoordinates[1];
            const [newlocalX, newlocalY] =
                desktop.setNormalizedCoordinates(x, y);
            const [newGlobalX, newGlobalY] =
                desktop.coordinatesLocalToGlobal(newlocalX, newlocalY);
            fileItem.temporarySavedPosition = [newGlobalX, newGlobalY];
        });
    },

    _addFilesToDesktop(fileList, storeMode) {
        let preferredDesktop = this.preferredDisplayDesktop;
        if (!preferredDesktop)
            return;
        let outOfDesktops = [];
        let notAssignedYet = [];
        let droppedFiles = [];

        // First, add those icons that have saved coordinates
        // and fit in the current desktops
        for (let fileItem of fileList) {
            if (fileItem.savedCoordinates === null) {
                if (fileItem.dropCoordinates !== null)
                    droppedFiles.push(fileItem);
                else
                    notAssignedYet.push(fileItem);
                continue;
            }

            if (fileItem.dropCoordinates !== null)
                fileItem.dropCoordinates = null;

            let [itemX, itemY] = fileItem.savedCoordinates;
            let addedToDesktop = false;

            for (let desktop of this._desktops) {
                if (desktop
                    .coordinatesBelongToThisGridWindow(itemX, itemY) &&
                    desktop.isAvailable()) {
                    addedToDesktop = true;
                    desktop
                    .addFileItemCloseTo(fileItem, itemX, itemY, storeMode);
                    break;
                }
            }

            if (!addedToDesktop)
                outOfDesktops.push(fileItem);
        }

        // Now, assign icons that have landed in changed margins, belong to
        // monitor and the window, however no longer fit on the grid as
        // they overlap margins.

        if (outOfDesktops.length) {
            this._addFilesCloseToAssignedDesktop(
                outOfDesktops,
                storeMode,
                preferredDesktop
            );
        }

        outOfDesktops = [];

        // Now assign those icons that have dropped coordinates
        for (let fileItem of droppedFiles) {
            let [x, y] = fileItem.dropCoordinates;
            storeMode = this.Enums.StoredCoordinates.OVERWRITE;
            let addedToDesktop = false;

            for (let desktop of this._desktops) {
                if (desktop.coordinatesBelongToThisGrid(x, y) &&
                    desktop.isAvailable()) {
                    fileItem.dropCoordinates = null;
                    desktop.addFileItemCloseTo(fileItem, x, y, storeMode);
                    addedToDesktop = true;
                    break;
                }
            }

            if (!addedToDesktop)
                outOfDesktops.push(fileItem);
        }

        // Now, try again assign those icons that had dropped coordinates and
        // did not fit on dropped desktop, to the preferred or closest desktop
        if (outOfDesktops.length) {
            this._addFilesCloseToAssignedDesktop(
                outOfDesktops,
                storeMode,
                preferredDesktop
            );
            outOfDesktops = [];
        }

        // Finally, assign coordinates of preferred desktop to those new icons
        // that still don't have coordinates and place on preferred desktop or
        // the next closest one
        for (let fileItem of notAssignedYet) {
            let x = preferredDesktop.gridGlobalRectangle.x;
            let y = preferredDesktop.gridGlobalRectangle.y;
            storeMode = this.Enums.StoredCoordinates.ASSIGN;

            // try first in the designated desktop
            let assigned = false;
            if (preferredDesktop.coordinatesBelongToThisGrid(x, y) &&
                preferredDesktop.isAvailable()) {
                preferredDesktop.addFileItemCloseTo(fileItem, x, y, storeMode);
                assigned = true;
            }

            if (!assigned)
                outOfDesktops.push(fileItem);
        }

        // if there was no space in the preferred desktop, place on the
        // desktop closest to preferred
        if (outOfDesktops.length) {
            this._addFilesCloseToAssignedDesktop(
                outOfDesktops,
                storeMode,
                preferredDesktop
            );
        }
    },

    _addFilesCloseToAssignedDesktop(fileList, storeMode, preferredDesktop) {
        for (let fileItem of fileList) {
            let desktopX;
            let x = desktopX = preferredDesktop.gridGlobalRectangle.x;
            let desktopY = preferredDesktop.gridGlobalRectangle.y;

            if (fileItem.savedCoordinates) {
                x = fileItem.savedCoordinates[0];
                storeMode = this.Enums.StoredCoordinates.ASSIGN;
            } else if (fileItem.droppedCoordinates) {
                x = fileItem.droppedCoordinates[0];
                storeMode = this.Enums.StoredCoordinates.OVERWRITE;
            }

            // Find the closest desktop to given position, is null
            // if not available
            const newDesktop = this.windowManager.getClosestDesktop(x);

            if (newDesktop) {
                desktopX = newDesktop.gridGlobalRectangle.x;
                desktopY = newDesktop.gridGlobalRectangle.y;

                if (fileItem.droppedCoordinates)
                    fileItem.droppedCoordinates = null;

                newDesktop
                .addFileItemCloseTo(fileItem, desktopX, desktopY, storeMode);
            } else {
                // Logging is excluded from the placement oracle.
                fileItem.iconCannotBeShown();
            }
        }
    }


};

const [, sourceBytes] = Gio.File.new_for_path('app/desktopManager.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const methodNames = ['_addFilesToDesktop', '_getIconPlacementContext'];
const delegateSource = methodNames.map(name => {
    const start = source.indexOf(`    ${name}(`);
    const end = source.indexOf('\n    }', start) + '\n    }'.length;
    return source.slice(start, end);
}).join(',\n');
const migratedMethods = new Function(`return ({${delegateSource}});`)();
// Preserve the existing arithmetic oracle's direct grid-transform exercise.
migratedMethods._remapIconsToGridCells = function () {
    this.layoutManager._remapIconsToGridCells(
        this._displayList, this._desktops
    );
};
migratedMethods._recomputeWindowPositions = function () {
    this.layoutManager._recomputeWindowPositions(
        this._displayList, this._desktops, this.preferredDisplayDesktop
    );
};
const layoutManager = Object.create(LayoutManager.prototype);
layoutManager.applyRememberedIconPositions = () => {};
// These fixtures isolate ordering and capacity with controlled distances.
layoutManager._getDesktopDistance = desktop => desktop.monitorIndex;
// This fixture tests whole-list ordering, not per-icon calculation/rendering.
layoutManager._placeIconOnDesktop = (item, desktop, x, y) => {
    desktop.addFileItemCloseTo(item, x, y);
    item.dropCoordinates = null;
    return true;
};

function fixture(methods, capacity, monitorCount, secondary, primaryIndex) {
    const events = [];
    const items = [
        {id: 'saved', savedCoordinates: [20, 20], dropCoordinates: [3, 4],
            _normalCoordinates: [0.2, 0.3], _monitorIndex: 0,
            column: 1, row: 1},
        {id: 'secondary', savedCoordinates: [520, 20], dropCoordinates: null,
            _normalCoordinates: [0.4, 0.5], _monitorIndex: 1,
            column: 2, row: 1},
        {id: 'outside', savedCoordinates: [1500, 800], dropCoordinates: null,
            _normalCoordinates: [0.9, 0.9], _monitorIndex: 9,
            column: 20, row: 20},
        {id: 'drop', savedCoordinates: null, dropCoordinates: [550, 50]},
        {id: 'outside-drop', savedCoordinates: null,
            dropCoordinates: [1800, 500], droppedCoordinates: [1800, 500]},
        {id: 'legacy', savedCoordinates: [2, 3], dropCoordinates: null,
            _normalCoordinates: null, _monitorIndex: 0},
        {id: 'new', savedCoordinates: null, dropCoordinates: null},
    ];

    for (const item of items) {
        let savedPosition = item.savedCoordinates;
        let droppedPosition = item.dropCoordinates;
        Object.defineProperties(item, {
            savedCoordinates: {
                get: () => savedPosition,
                set: value => {
                    events.push(['saved', item.id, value]);
                    savedPosition = value;
                },
            },
            dropCoordinates: {
                get: () => droppedPosition,
                set: value => {
                    events.push(['drop', item.id, value]);
                    droppedPosition = value;
                },
            },
            temporarySavedPosition: {set: value => {
                events.push(['temporary', item.id, value]);
                savedPosition = value;
            }},
            temporaryMonitorIndex: {set: value => {
                events.push(['monitor', item.id, value]);
                item._monitorIndex = value;
            }},
        });
        item.iconCannotBeShown = () => events.push(['hidden', item.id]);
    }

    layoutManager._gridGeometries = new Map();
    const desktops = Array.from({length: monitorCount}, (_, monitorIndex) => {
        layoutManager._gridGeometries.set(monitorIndex, {
            width: 380, height: 280, columnCount: 4, rowCount: 3,
        });
        const origin = monitorIndex * 500;
        let available = capacity;
        return {
            monitorIndex, index: monitorIndex,
            windowGlobalRectangle: {x: origin, y: 0},
            gridGlobalRectangle: {x: origin + 10, y: 10},
            coordinatesBelongToThisGridWindow: (x, y) =>
                x >= origin && x < origin + 400 && y >= 0 && y < 300,
            coordinatesBelongToThisGrid: (x, y) =>
                x >= origin + 10 && x < origin + 390 && y >= 10 && y < 290,
            isAvailable: () => available > 0,
            getDistance: () => monitorIndex,
            addFileItemCloseTo: (item, x, y, mode) => {
                if (methods === migratedMethods) {

                    if (mode !== undefined)
                        throw new Error('Grid received a search-policy flag');

                }

                events.push(['place', item.id, monitorIndex, x, y, mode]);
                available--;
            },
            recomputeGridPosition: (column, row) => {
                if (column > 4 || row > 3)
                    return [origin, 0];

                return [origin + 10 + Math.floor(380 * column / 4),
                    10 + Math.floor(280 * row / 3)];
            },
            setNormalizedCoordinates: (x, y) => [x * 380, y * 280],
            coordinatesLocalToGlobal: (x, y) => [origin + 10 + x, 10 + y],
        };
    });
    layoutManager._hasAvailableCell = index =>
        desktops[index].isAvailable();
    const preferredDesktop = layoutManager.getPreferredDesktop(
        desktops, primaryIndex, secondary
    );
    return {
        ...methods, layoutManager, _desktops: desktops, _displayList: items,
        preferredDisplayDesktop: preferredDesktop,
        _priorPrimaryMonitorIndex: 0, _primaryMonitorIndex: primaryIndex,
        Prefs: {
            showOnSecondaryMonitor: secondary, StartCorner: [false, false],
        },
        Enums: {StoredCoordinates: {PRESERVE: 0, OVERWRITE: 1, ASSIGN: 2}},
        windowManager: {primaryMonitorIndex: primaryIndex,
            getClosestDesktop: x => {
            return desktops.find(desktop => desktop.isAvailable()) ?? null;
        }},
        events,
    };
}

let comparisons = 0;
// Exhausted-surface console messages are identical and are not the oracle.
{
    for (const capacity of [0, 1, 3, 10]) {
        for (const monitorCount of [0, 1, 2]) {
            for (const secondary of [false, true]) {
                for (const primaryIndex of [0, 1]) {
                    for (const mode of [0, 1, 2]) {
                        for (const transform of ['none', 'window', 'grid']) {
                            const original = fixture(originalMethods, capacity,
                                monitorCount, secondary, primaryIndex);
                            const migrated = fixture(migratedMethods, capacity,
                                monitorCount, secondary, primaryIndex);

                            for (const manager of [original, migrated]) {

                                if (transform === 'window')
                                    manager._recomputeWindowPositions();

                                if (transform === 'grid')
                                    manager._remapIconsToGridCells();

                                manager._addFilesToDesktop(
                                    manager._displayList, mode);
                            }

                            // Compare spatial decisions without storage modes.
                            const spatialEvents = events => events.filter(
                                event => event[0] !== 'drop'
                            ).map(event => event[0] === 'place'
                                ? event.slice(0, 5) : event);
                            const expected = JSON.stringify(
                                spatialEvents(original.events));
                            const actual = JSON.stringify(
                                spatialEvents(migrated.events));

                            if (expected !== actual)
                                throw new Error('Placement sequence changed');

                            comparisons++;
                        }
                    }
                }
            }
        }
    }
}
print(`${comparisons} desktop placement and transformation sequences passed`);

// Secondary preference affects unpositioned icons, not established monitors.
for (const secondary of [false, true]) {
    const manager = fixture(migratedMethods, 10, 2, secondary, 0);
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

    const arranged = fixture(migratedMethods, 10, 2, secondary, 0);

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

// An unseen target with a source keeps the existing transformation order.
for (const initialRead of [false, true]) {
    for (const redisplay of [false, true]) {
        for (const gridschanged of [false, true]) {
            for (const freePositionIcons of [false, true]) {
                const events = [];
                const preparationManager = Object.create(
                    LayoutManager.prototype
                );
                preparationManager._layoutTransition = {
                    source: {layout: {
                        monitors: {}, placements: {icons: {}},
                    }}, requiresTransformation: true,
                };
                preparationManager._currentMonitorConfiguration = {
                    key: 'new', monitors: [],
                };
                preparationManager._rememberedLayouts = new Map();
                preparationManager.applyRememberedIconPositions = () =>
                    events.push('profile');
                preparationManager._sortFilesByCurrentPosition = () =>
                    events.push('sort');
                preparationManager._recomputeWindowPositions = () =>
                    events.push('window');
                preparationManager._remapIconsToGridCells = () =>
                    events.push('grid');
                const context = {
                    desktops: [], primaryMonitorIndex: null,
                    geometryTransition: {},
                    preferences: {
                        freePositionIcons, startCorner: [false, false],
                    },
                };
                context.operationFlags = {initialRead, redisplay, gridschanged};
                preparationManager.placeFilesOnDesktop([], context);
                const expected = initialRead || redisplay
                    ? ['sort', 'window'] : [];

                if (gridschanged && !freePositionIcons)
                    expected.push('grid');

                if (initialRead || redisplay || gridschanged)
                    expected.push('profile');

                if (JSON.stringify(events) !== JSON.stringify(expected))
                    throw new Error('Transition preparation changed order');

                events.length = 0;
                context.operationFlags = {};
                context.geometryTransition = null;
                preparationManager.placeFilesOnDesktop([], context);

                if (events.length)
                    throw new Error('Ordinary placement prepared geometry');

            }
        }
    }
}
print('Transition preparation order and ordinary placement isolation passed');

// Profile selection gates entry; the transform itself need not restore targets.
const entryManager = Object.create(LayoutManager.prototype);
entryManager._currentMonitorConfiguration = {key: 'target'};
entryManager._rememberedLayouts = new Map();
entryManager.applyRememberedIconPositions = () => {};
let transformations = 0;
const selectedSourceLayout = {};
entryManager._transformLayout = (_files, sourceLayout) => {
    if (sourceLayout !== selectedSourceLayout)
        throw new Error('Transformation did not receive the selected source');

    transformations++;
};
const entryContext = {
    desktops: [], primaryMonitorIndex: null, preferences: {},
    operationFlags: {redisplay: true}, geometryTransition: {},
};
entryManager._layoutTransition = {requiresTransformation: false};
entryManager.placeFilesOnDesktop([], entryContext);
if (transformations)
    throw new Error('No-source initial placement entered transformation');
entryManager._layoutTransition = {
    source: {layout: selectedSourceLayout}, requiresTransformation: true,
};
entryManager.placeFilesOnDesktop([], entryContext);
if (transformations !== 1)
    throw new Error('Unseen geometry target did not enter transformation');
entryManager._rememberedLayouts.set('target', {});
entryManager.placeFilesOnDesktop([], entryContext);
if (transformations !== 1)
    throw new Error('Established target was transformed again');
entryManager._rememberedLayouts.clear();
entryContext.geometryTransition = null;
entryManager.placeFilesOnDesktop([], entryContext);
if (transformations !== 1)
    throw new Error('Ordinary redraw entered transformation');
entryContext.operationFlags = {initialRead: true};
entryManager.placeFilesOnDesktop([], entryContext);
if (transformations !== 2)
    throw new Error('Unseen startup target did not enter transformation');
print('Transformation entry follows source, destination and request selection');

// Margin changes adapt the current profile instead of restoring over it.
entryManager._rememberedLayouts.set('target', selectedSourceLayout);
entryContext.operationFlags = {redisplay: true, gridschanged: true};
entryContext.geometryTransition = {
    previous: {monitorsByIndex: {0: {reportedMargins: {left: 0}}}},
    current: {monitorsByIndex: {0: {reportedMargins: {left: 60}}}},
    changes: {profileChanged: false},
};
entryManager.applyRememberedIconPositions = () => {
    throw new Error('Margin transformation was overwritten by restoration');
};
entryManager.placeFilesOnDesktop([], entryContext);
if (transformations !== 3)
    throw new Error('Known profile prevented margin transformation');

const marginManager = Object.create(LayoutManager.prototype);
marginManager._resolveSourceMonitorIndices = () => new Map([['m0', 0]]);
marginManager._normalizeSourceIconCoordinates = () => {};
marginManager._sortFilesByCurrentPosition = () => {};
let translations = 0;
marginManager._recomputeWindowPositions = () => translations++;
marginManager._remapIconsToGridCells = () => {
    throw new Error('Margin translation must not reuse old grid cells');
};
let reflowSurfaces;
marginManager._refineAffineLayout = (_files, _source, desktops) => {
    reflowSurfaces = desktops;
};
const marginSource = {monitors: {m0: {usableWidth: 600, usableHeight: 400}}};
const marginDesktop = {
    monitorIndex: 0, normalizedWidth: 600, normalizedHeight: 400,
};
const marginContext = {
    desktops: [marginDesktop], preferences: {freePositionIcons: false},
    operationFlags: {gridschanged: true},
};
marginManager._transformLayout([], marginSource, marginContext,
    marginDesktop, true);
if (translations !== 1 || reflowSurfaces.length)
    throw new Error('Origin-only margin change should translate without reflow');
marginDesktop.normalizedWidth = 540;
marginManager._transformLayout([], marginSource, marginContext,
    marginDesktop, true);
if (translations !== 2 || reflowSurfaces[0] !== marginDesktop)
    throw new Error('Usable-size margin change should reflow the surface');
print('Margin changes translate or reflow without restoring old positions');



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
        m0: {width: 1920, height: 1080,
            usableWidth: 1800, usableHeight: 1000, members: [physicalMember('DP-1'), physicalMember('HDMI-1')]},
        m1: {width: 1920, height: 1080,
            usableWidth: 1800, usableHeight: 1000, members: [physicalMember('eDP-1')]},
    },
    placements: {icons: {a: {monitor: 'm0', x: 900, y: 250},
        b: {monitor: 'm1', x: 450, y: 500}}},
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

    if (scenario !== 'removed')
        currentMonitors.push({monitorIndex: 2,
            members: [...sourceLayout.monitors.m0.members].reverse()});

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
        files, sourceLayout, correspondenceContext, preferredDesktop
    );
    const expectedIndices = scenario === 'renumbered'
        ? [2, 7, null] : [7, 7, null];

    if (transformedIndices.length !== 2 || transformedIndices.some(indices =>
        JSON.stringify(indices) !== JSON.stringify(expectedIndices)))
        throw new Error('Transform used stale or ambiguous monitor indices');

}
print('Physical membership remaps indices before both transformations');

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
    set savedCoordinates(position) {this._monitorIndex = position?.[4] ?? null;},
}));
transformedIndices.length = 0;
correspondenceManager._transformLayout(
    duplicateFiles, duplicateSources, correspondenceContext, preferredDesktop
);
if (transformedIndices.some(indices => indices.some(index => index !== 7)))
    throw new Error('Source-side ambiguity did not use placement fallback');
print('Serial hierarchy, incomplete data, mirror groups and ambiguity passed');

// Saved local positions work without runtime state, including shifted origins.
const sourceMappingManager = Object.create(LayoutManager.prototype);
sourceMappingManager._gridGeometries = new Map();
sourceMappingManager._sortFilesByCurrentPosition = () => {};
sourceMappingManager._currentMonitorConfiguration = {monitors: [
    {monitorIndex: 2, members: sourceLayout.monitors.m0.members},
    {monitorIndex: 7, members: sourceLayout.monitors.m1.members},
]};
const mappingSurfaces = [
    {monitorIndex: 2,
        setNormalizedCoordinates: (x, y) => [x * 900, y * 600],
        coordinatesLocalToGlobal: (x, y) => [x - 480, y + 40]},
    {monitorIndex: 7,
        setNormalizedCoordinates: (x, y) => [x * 600, y * 400],
        coordinatesLocalToGlobal: (x, y) => [x + 1000, y + 100]},
];
const sourceBeforeMapping = JSON.stringify(sourceLayout);
for (const coldStartup of [false, true]) {
    const files = ['a', 'b', 'new'].map(uri => ({
        uri, column: null, row: null, dropCoordinates: [12, 34],
        _savedCoordinates: coldStartup ? null : [9999, 9999],
        _normalCoordinates: coldStartup ? null : [0.99, 0.99],
        _monitorIndex: coldStartup ? null : 99,
        get savedCoordinates() {return this._savedCoordinates;},
        set savedCoordinates(position) {
            this._savedCoordinates = position?.slice(0, 2) ?? null;
            this._normalCoordinates = position?.slice(2, 4) ?? null;
            this._monitorIndex = position?.[4] ?? null;
        },
        set temporarySavedPosition(position) {this._savedCoordinates = position;},
        set temporaryMonitorIndex(index) {this._monitorIndex = index;},
    }));
    sourceMappingManager._transformLayout(files, sourceLayout, {
        desktops: mappingSurfaces,
        preferences: {freePositionIcons: coldStartup},
        operationFlags: {initialRead: coldStartup,
            redisplay: !coldStartup, gridschanged: !coldStartup},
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
