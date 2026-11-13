// Run from repository root: gjs -m tests/layout-item-placement.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Preserve original renderer methods as a behavioral oracle for extraction.
const originalMethods = {
    _addFileItemToGrid(fileItem, column, row, coordinatesAction) {
        if (this._destroying)
            return;

        let [localX, localY] = this._getLocalCoordinatesForGrid(column, row);

        localX += this.elementSpacing;
        localY += this.elementSpacing;

        const [X, Y] = this.coordinatesLocalToGlobal(localX, localY);

        fileItem.setCoordinates(
            X,
            Y,
            this._elementWidth - 2 * this.elementSpacing,
            this._elementHeight - 2 * this.elementSpacing,
            this.elementSpacing,
            this
        );

        this._container.put(fileItem.container, localX, localY);
        this._setGridUse(column, row, fileItem);

        fileItem.column = column;
        fileItem.row = row;

        this._fileItems.set(fileItem, [localX, localY]);

        /* If this file is new in the Desktop and hasn't yet
         * fixed coordinates, store the new position to ensure
         * that the next time it will be shown in the same position.
         * Also store the new position if it has been moved by the user,
         * and not triggered by a screen change.
         */
        if ((fileItem.savedCoordinates === null) ||
            (coordinatesAction === this.Enums.StoredCoordinates.OVERWRITE)) {
            const [normalizedX, normalizedY] =
                this.getNormalizedCoordinates(localX, localY);

            const array = [X, Y, normalizedX, normalizedY, this._monitor];

            fileItem.writeSavedCoordinates(array);
        }
    },
    _placeIntoPosition(
        fileItem,
        X, Y,
        x, y,
        emptycolumn,
        emptyrow,
        coordinatesAction
    ) {
        // For sanpping to grid
        if (fileItem.savedCoordinates == null ||
            (fileItem.savedCoordinates[0] === 0 &&
            fileItem.savedCoordinates[1] === 0) ||
            !this.Prefs.freePositionIcons ||
            this.Prefs.keepArranged ||
            this.Prefs.keepStacked
        ) {
            this._addFileItemToGrid(
                fileItem,
                emptycolumn,
                emptyrow,
                coordinatesAction
            );

            return;
        }

        if (this._destroying)
            return;

        // For free placement

        // Make sure the icon lands inside the grid and does not protrude out
        const [currentColumn, currentRow] = this._getColumnRowFromLocal(x, y);
        let translocated = false;

        if (currentColumn === this._maxColumns - 1 &&
            x + this._elementWidth > this._width
        ) {
            x = this._width - this._elementWidth;
            translocated = true;
        }

        if (currentRow === this._maxRows - 1 &&
            y + this._elementHeight > this._height
        ) {
            y = this._height - this._elementHeight;
            translocated = true;
        }

        if (x < 0) {
            x = 0;
            translocated = true;
        }

        if (y < 0) {
            y = 0;
            translocated = true;
        }

        // Recompute global coordinates after translocation.
        if (translocated)
            [X, Y] = this.coordinatesLocalToGlobal(x, y);

        fileItem.setCoordinates(X,
            Y,
            this._elementWidth - 2 * this.elementSpacing,
            this._elementHeight - 2 * this.elementSpacing,
            this.elementSpacing,
            this);

        this._container.put(fileItem.container, x, y);
        this._fileItems.set(fileItem, [x, y]);

        // set column row being used for all four vertices
        this._setUseColumnRowOverlappingThis(
            fileItem,
            currentColumn,
            currentRow,
            X, Y
        );

        /* If this file is new in the Desktop and hasn't yet
         * fixed coordinates, store the new position to ensure
         * that the next time it will be shown in the same position.
         * Also store the new position if it has been moved by the user,
         * and not triggered by a screen change.
         */
        if ((fileItem.savedCoordinates === null) ||
            (coordinatesAction === this.Enums.StoredCoordinates.OVERWRITE)
        ) {
            const [normalizedX, normalizedY] =
                this.getNormalizedCoordinates(x, y);

            const array = [X, Y, normalizedX, normalizedY, this._monitor];

            fileItem.writeSavedCoordinates(array);
            fileItem.column = null;
            fileItem.row = null;
        }
    }
};

const [, sourceBytes] = Gio.File.new_for_path('app/desktopGrid.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const methodSource = ['applyIconPlacement'].map(name => {
    const start = source.indexOf(`    ${name}(`);
    const end = source.indexOf('\n    }', start) + '\n    }'.length;
    return source.slice(start, end);
}).join(',\n');
const migratedMethods = new Function(`return ({${methodSource}});`)();
const manager = Object.create(LayoutManager.prototype);
manager._gridGeometries = new Map([[0, {
    width: 301, height: 203, columnCount: 3, rowCount: 2,
    cellWidth: 100, cellHeight: 101,
}]]);

function exercise(methods, options) {
    const operations = [];
    const item = {
        column: 8, row: 9, container: {},
        setCoordinates: (...args) => operations.push(['coordinates',
            ...args.slice(0, -1)]),
        writeSavedCoordinates: position =>
            operations.push(['saved', position]),
        set savedCoordinates(position) {
            operations.push(['saved', position]);
        },
        get savedCoordinates() {return options.savedCoordinates;},
    };
    const grid = {
        ...methods,
        _desktopManager: {layoutManager: manager}, _desktopIndex: 0,
        _width: 301, _height: 203, _maxColumns: 3, _maxRows: 2,
        _elementWidth: 100, _elementHeight: 101, elementSpacing: 2,
        _monitor: 5, _destroying: options.destroying,
        _fileItems: new Map(),
        Prefs: {
            freePositionIcons: options.freePositionIcons,
            keepArranged: options.keepArranged,
            keepStacked: options.keepStacked,
        },
        Enums: {StoredCoordinates: {OVERWRITE: 1}},
        _getLocalCoordinatesForGrid: (column, row) =>
            manager.getCellLocalPosition(0, column, row),
        _getColumnRowFromLocal: (x, y) =>
            manager.getCellAtPosition(0, x, y),
        coordinatesLocalToGlobal: (x, y) => {
            operations.push(['convert', x, y]);
            return [x + 500, y + 300];
        },
        getNormalizedCoordinates: (x, y) => [x / 301, y / 203],
        _container: {put: (_actor, x, y) => operations.push(['put', x, y])},
        _setGridUse: (column, row) =>
            operations.push(['occupy', column, row]),
        _setUseColumnRowOverlappingThis: (_item, column, row, x, y) =>
            operations.push(['overlap', column, row, x, y]),
    };
    if (methods === originalMethods) {
        grid._placeIntoPosition(item, options.x + 500, options.y + 300,
            options.x, options.y, 2, 1, options.coordinatesAction);
    } else if (!grid._destroying) {
        const placement = manager._calculateItemPlacement(0, {
            localX: options.x, localY: options.y, column: 2, row: 1,
            savedCoordinates: options.savedCoordinates,
            ...grid.Prefs, spacing: grid.elementSpacing,
        });
        let globalX = options.x + 500;
        let globalY = options.y + 300;

        if (placement.snappedToGrid || placement.positionAdjusted) {
            [globalX, globalY] = grid.coordinatesLocalToGlobal(
                placement.localX, placement.localY
            );
        }

        grid.applyIconPlacement(item, {
            ...placement, globalX, globalY,
            cell: placement.snappedToGrid
                ? {column: placement.column, row: placement.row} : null,
        });
    }
    // Occupancy is checked separately through LayoutManager's live pipeline.
    const renderingOperations = operations.filter(operation =>
        !['occupy', 'overlap'].includes(operation[0]));
    return JSON.stringify({operations: renderingOperations,
        column: item.column, row: item.row,
        rendered: grid._fileItems.get(item)});
}

let comparisons = 0;

for (const savedCoordinates of [null, [0, 0], [10, 20]]) {
    for (const freePositionIcons of [false, true]) {
        for (const keepArranged of [false, true]) {
            for (const keepStacked of [false, true]) {
                for (const destroying of [false, true]) {
                    for (const coordinatesAction of [0, 1, 2]) {
                        for (const [x, y] of [
                            [0, 0], [-20, -10], [30.5, 40.5], [99, 100],
                            [200, 101], [300, 202], [999, 999],
                        ]) {
                            const options = {
                                savedCoordinates, freePositionIcons,
                                keepArranged, keepStacked, destroying,
                                coordinatesAction, x, y,
                            };
                            const expected =
                                exercise(originalMethods, {
                                    ...options, coordinatesAction: 1,
                                });
                            const actual = exercise(migratedMethods, options);

                            if (actual !== expected)
                                throw new Error('Placement behavior changed');

                            comparisons++;
                        }
                    }
                }
            }
        }
    }
}
print(`${comparisons} placement, rendering and metadata sequences passed`);

// Exercise calculation -> application with shared occupancy between items.
manager._gridOccupancy = new Map();
const renderedPositions = new Map();
const desktop = {
    ...migratedMethods, index: 0, _desktopIndex: 0,
    _monitor: 5, elementSpacing: 2,
    _fileItems: new Map(), gridGlobalRectangle: {x: 500, y: 300},
    _container: {put(item, x, y) {renderedPositions.set(item, [x, y]);}},
    coordinatesGlobalToLocal: (x, y) => [x - 500, y - 300],
    coordinatesLocalToGlobal: (x, y) => [x + 500, y + 300],
    getNormalizedCoordinates: (x, y) => [x / 301, y / 203],
    coordinatesBelongToThisGridWindow: () => true,
    coordinatesBelongToThisGrid: () => true,
};
const preferences = {
    startCorner: [false, false], addVolumesOpposite: false,
    freePositionIcons: false, keepArranged: false, keepStacked: false,
};
const context = {desktops: [desktop], primaryMonitorIndex: desktop.monitorIndex, preferences};
const makeItem = (position = null, destination = null) => ({
    container: {}, _position: position, dropCoordinates: destination,
    get savedCoordinates() {return this._position;},
    set savedCoordinates(value) {this._position = value.slice(0, 2);},
    setCoordinates() {},
});
manager.resetGridOccupancy(0);
const firstItem = makeItem();
const secondItem = makeItem();
manager.placeFilesOnDesktop([firstItem, secondItem], context);
if (JSON.stringify(renderedPositions.get(firstItem.container)) !== '[2,2]' ||
    JSON.stringify(renderedPositions.get(secondItem.container)) !== '[2,103]')
    throw new Error('Sequential placement failed to reserve earlier results');
manager.resetGridOccupancy(0);
preferences.freePositionIcons = true;
const freeItem = makeItem([530, 340]);
manager.placeFilesOnDesktop([freeItem], context);
if (JSON.stringify(renderedPositions.get(freeItem.container)) !== '[30,40]' ||
    freeItem.column !== null || freeItem.row !== null)
    throw new Error('Freeform placement changed through the common renderer');
manager.resetGridOccupancy(0);
const droppedItem = makeItem(null, [710, 410]);
manager.placeFilesOnDesktop([droppedItem], context);
if (JSON.stringify(renderedPositions.get(droppedItem.container)) !==
    '[202,103]' ||
    droppedItem.dropCoordinates !== null)
    throw new Error('Drop destination was lost before placement calculation');
manager.resetGridOccupancy(0);
preferences.addVolumesOpposite = true;
const driveItem = makeItem();
driveItem.isDrive = true;
manager.placeFilesOnDesktop([driveItem], context);
if (JSON.stringify(renderedPositions.get(driveItem.container)) !== '[202,2]')
    throw new Error('Volume traversal preference was lost in placement input');
print('Sequential reservations, freeform, drops and volume direction passed');

// Rejected frames must not reserve cells, in either placement entry point.
manager.resetGridOccupancy(0);
const rejectedDesktop = {
    ...desktop,
    get _destroying() {
        throw new Error('LayoutManager inspected private grid lifecycle');
    },
    applyIconPlacement: () => false,
};
manager._placeIconOnDesktop(makeItem(), rejectedDesktop, 500, 300,
    preferences);
manager._restoreIconPlacement(makeItem(), rejectedDesktop, 20, 20);
if ([...manager._gridOccupancy.get(0).values()].some(items => items.size))
    throw new Error('Rejected application reserved cells');

// DesktopGrid itself rejects frames during destruction without rendering.
const destroyingDesktop = {...desktop, _destroying: true};
if (destroyingDesktop.applyIconPlacement(makeItem(), {}) !== false)
    throw new Error('Destroying grid accepted a frame');

// Removed grids are excluded without calculation or rendering.
manager.removeGridGeometry(0);
manager._placeIconOnDesktop(makeItem(), rejectedDesktop, 500, 300,
    preferences);
manager._restoreIconPlacement(makeItem(), rejectedDesktop, 20, 20);
if (manager._hasAvailableCell(0))
    throw new Error('Removed grid remained available');
print('Rejected frames and removed surfaces leave occupancy unchanged');

// Exercise rejection through saved, dropped and new-item orchestration.
const rejectionGeometry = {
    width: 301, height: 203, columnCount: 3, rowCount: 2,
    cellWidth: 100, cellHeight: 101,
};
manager._gridGeometries.set(0, rejectionGeometry);
manager._gridGeometries.set(1, rejectionGeometry);
manager._getDesktopDistance = surface => surface.index;
const acceptingDesktop = {
    ...desktop, index: 1, _fileItems: new Map(),
    coordinatesBelongToThisGrid: () => false,
    coordinatesBelongToThisGridWindow: () => false,
};
for (const kind of ['saved', 'drop', 'new']) {
    for (const acceptFallback of [false, true]) {
        manager.resetGridOccupancy(0);
        manager.resetGridOccupancy(1);
        const rejectedItem = makeItem(kind === 'saved' ? [530, 340] : null,
            kind === 'new' ? null : [710, 410]);
        let hidden = 0;
        rejectedItem.iconCannotBeShown = () => {hidden++;};
        const surfaces = acceptFallback
            ? [rejectedDesktop, acceptingDesktop] : [rejectedDesktop];
        manager.placeFilesOnDesktop([rejectedItem], {
            desktops: surfaces, primaryMonitorIndex: rejectedDesktop.monitorIndex, preferences,
        });
        const reserved = index => [...manager._gridOccupancy.get(index)
            .values()].some(items => items.has(rejectedItem));

        if (reserved(0))
            throw new Error('Rejected surface reserved the item');

        if (acceptFallback) {
            if (hidden || !reserved(1) ||
                rejectedItem.dropCoordinates !== null)
                throw new Error('Rejected placement did not reach fallback');
        } else {
            const expectedDrop = kind === 'new' ? null : [710, 410];

            const retainedDrop = JSON.stringify(rejectedItem.dropCoordinates);

            if (hidden !== 1 || retainedDrop !== JSON.stringify(expectedDrop))
                throw new Error('Rejected placement lost intent or hid twice');

        }
    }
}
print('Saved, dropped and new items handle rejection and fallback success');

// Returning to a known resolution must override transformed runtime positions
// and old cell annotations before the sequential algorithm places the icon.
manager._rememberedLayouts = new Map();
manager._profileTransition = {source: null, requiresTransformation: false};
manager._lastActiveProfileKeysByNamespace = {};
const returningItem = makeItem([502, 302]);
returningItem._monitorIndex = 5;
returningItem._normalCoordinates = [0, 0];
returningItem.column = returningItem.row = 0;
const returningDesktop = {
    ...desktop, monitorIndex: 5, normalizedHeight: 203,
    windowGlobalRectangle: {x: 500, y: 300},
    setNormalizedCoordinates(x, y) {
        return [x * this.normalizedWidth, y * this.normalizedHeight];
    },
};
const savedGeometry = new Map();
for (const width of [301, 501]) {
    const key = `resolution-${width}`;
    const monitor = {monitorIndex: 5, width, height: 203, members: []};
    savedGeometry.set(width, monitor);
    manager._rememberedLayouts.set(key, {
        key, snappedToGrid: true, monitors: {m0: {...monitor, usableWidth: width,
            usableHeight: 203, grid: {columnCount: Math.floor(width / 100),
                rowCount: 2}}},
        placements: {icons: {
            returning: {monitor: 'm0', x: width - 99, y: 103},
        }, widgets: {}},
    });
}
returningItem.uri = 'returning';
for (const width of [301, 501, 301]) {
    returningDesktop.normalizedWidth = width;
    manager._currentMonitorConfiguration = {
        key: `resolution-${width}`, monitors: [savedGeometry.get(width)],
    };
    manager._gridGeometries.set(0, {
        width, height: 203, columnCount: Math.floor(width / 100), rowCount: 2,
        cellWidth: 100, cellHeight: 101,
    });
    manager.resetGridOccupancy(0);
    manager.placeFilesOnDesktop([returningItem], {
        desktops: [returningDesktop], primaryMonitorIndex: returningDesktop.monitorIndex,
        preferences: {...preferences, freePositionIcons: false},
        ...manager.selectLayoutAdaptations({operationFlags: {
            redisplay: true, monitorschanged: true, gridschanged: true,
        }}, [returningDesktop], {...preferences, freePositionIcons: false}),
    });

    if (JSON.stringify(renderedPositions.get(returningItem.container)) !==
        JSON.stringify([width - 99, 103]))
        throw new Error('Resolution return did not restore remembered position');

}
print('Resolution A-B-A restores positions after geometry preparation');
