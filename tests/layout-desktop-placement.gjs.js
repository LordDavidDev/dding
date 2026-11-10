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
const methodNames = ['_recomputeGridPositions', '_recomputeWindowPositions',
    '_addFilesToDesktop', '_getIconPlacementContext'];
const delegateSource = methodNames.map(name => {
    const start = source.indexOf(`    ${name}(`);
    const end = source.indexOf('\n    }', start) + '\n    }'.length;
    return source.slice(start, end);
}).join(',\n');
const migratedMethods = new Function(`return ({${delegateSource}});`)();
const layoutManager = Object.create(LayoutManager.prototype);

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

    const desktops = Array.from({length: monitorCount}, (_, monitorIndex) => {
        const origin = monitorIndex * 500;
        let available = capacity;
        return {
            monitorIndex,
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
            recomputeGridPosition: (column, row) =>
                [origin + column * 100, row * 100],
            setNormalizedCoordinates: (x, y) => [x * 380, y * 280],
            coordinatesLocalToGlobal: (x, y) => [origin + 10 + x, 10 + y],
        };
    });
    const preferredDesktop = desktops[secondary ? 1 : primaryIndex] ??
        desktops[0];
    return {
        ...methods, layoutManager, _desktops: desktops, _displayList: items,
        preferredDisplayDesktop: preferredDesktop,
        _priorPrimaryMonitorIndex: 0, _primaryMonitorIndex: primaryIndex,
        Prefs: {showOnSecondaryMonitor: secondary},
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
