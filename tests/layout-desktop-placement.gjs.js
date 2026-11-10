// Run from repository root: gjs -m tests/layout-desktop-placement.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Original placement oracle, with the deliberate established-monitor policy
// update in window transformation. New-item and arrangement preference remain.
const originalMethods = {
    _recomputeGridPositions(fileList) {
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
migratedMethods._recomputeGridPositions = function () {
    this.layoutManager._recomputeGridPositions(
        this._displayList, this._desktops
    );
};
migratedMethods._recomputeWindowPositions = function () {
    this.layoutManager._recomputeWindowPositions(
        this._displayList, this._getIconPlacementContext()
    );
};
const layoutManager = Object.create(LayoutManager.prototype);
// These fixtures isolate ordering and capacity with controlled distances.
layoutManager._getDesktopDistance = desktop => desktop.monitorIndex;
// This fixture tests whole-list ordering, not per-icon calculation/rendering.
layoutManager._placeIconOnDesktop = (item, desktop, x, y) => {
    desktop.addFileItemCloseTo(item, x, y);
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
    const preferredDesktop = desktops[secondary ? 1 : primaryIndex] ??
        desktops[0];
    return {
        ...methods, layoutManager, _desktops: desktops, _displayList: items,
        preferredDisplayDesktop: preferredDesktop,
        _priorPrimaryMonitorIndex: 0, _primaryMonitorIndex: primaryIndex,
        Prefs: {
            showOnSecondaryMonitor: secondary, StartCorner: [false, false],
        },
        Enums: {StoredCoordinates: {PRESERVE: 0, OVERWRITE: 1, ASSIGN: 2}},
        windowManager: {getClosestDesktop: x => {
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
                                    manager._recomputeGridPositions();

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

// Preparation uses existing transition flags, in the original order.
for (const initialRead of [false, true]) {
    for (const redisplay of [false, true]) {
        for (const gridschanged of [false, true]) {
            for (const freePositionIcons of [false, true]) {
                const events = [];
                const preparationManager = Object.create(
                    LayoutManager.prototype
                );
                preparationManager._sortFilesByCurrentPosition = () =>
                    events.push('sort');
                preparationManager._recomputeWindowPositions = () =>
                    events.push('window');
                preparationManager._recomputeGridPositions = () =>
                    events.push('grid');
                const context = {
                    desktops: [], preferredDesktop: null,
                    preferences: {
                        freePositionIcons, startCorner: [false, false],
                    },
                };
                preparationManager.placeFilesOnDesktop([], context,
                    {initialRead, redisplay, gridschanged});
                const expected = initialRead || redisplay
                    ? ['sort', 'window'] : [];

                if (gridschanged && !freePositionIcons)
                    expected.push('grid');

                if (JSON.stringify(events) !== JSON.stringify(expected))
                    throw new Error('Transition preparation changed order');

                events.length = 0;
                preparationManager.placeFilesOnDesktop([], context);

                if (events.length)
                    throw new Error('Ordinary placement prepared geometry');

            }
        }
    }
}
print('Transition preparation order and ordinary placement isolation passed');

// Stack originals accept transformed positions; new arrivals stay unpositioned.
const stackCoordinates = [
    {savedCoordinates: [10, 20], _normalCoordinates: [0.2, 0.3],
        _monitorIndex: 0},
    {savedCoordinates: [30, 40], _normalCoordinates: [0.4, 0.5],
        _monitorIndex: 9},
    {savedCoordinates: null, dropCoordinates: [50, 60]},
];
const stackSurface = {
    monitorIndex: 0,
    setNormalizedCoordinates: (x, y) => [x * 1000, y * 500],
    coordinatesLocalToGlobal: (x, y) => [x + 100, y + 200],
};
const stackContext = {
    desktops: [stackSurface], preferredDesktop: stackSurface,
};
const stackManager = Object.create(LayoutManager.prototype);
stackManager.transformStackCoordinates(stackCoordinates, stackContext);
if (JSON.stringify(stackCoordinates.map(position =>
    position.savedCoordinates)) !== '[[300,350],[500,450],null]' ||
    stackCoordinates[1].temporaryMonitorIndex !== 0 ||
    JSON.stringify(stackCoordinates[2].dropCoordinates) !== '[50,60]')
    throw new Error('Stack transformation changed originals or pending drops');
stackManager.transformStackCoordinates([], stackContext);
print('Stack originals transform without positioning pending arrivals');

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
        const actual = cellManager._recomputeGridPosition(
            cellSurface, column, row
        );

        if (JSON.stringify(actual) !== JSON.stringify(expected))
            throw new Error('Cell recomputation changed bounds or origin');

    }
}
print('Cell recomputation bounds, remainder pixels and fallback passed');
