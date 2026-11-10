// Run from the repository root: gjs -m tests/layout-cell-selection.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Original sequential algorithm retained as a behavioral oracle.
const originalMethods = {
    originalSelection(x, y, coordinatesAction, reverseHorizontal) {
        // returns the column row of empty grid available at global X, Y
        let cornerInversion = this.Prefs.StartCorner;

        if (reverseHorizontal)
            cornerInversion[0] = !cornerInversion[0];

        const [placeX, placeY] = this._getColumnRowFromLocal(x, y);

        if (this._isEmptyAt(placeX, placeY) &&
            coordinatesAction !== this.Enums.StoredCoordinates.ASSIGN)
            return [placeX, placeY];

        let found = false;
        let resColumn = null;
        let resRow = null;
        let minDistance = Infinity;
        let column, row;

        for (let tmpColumn = 0; tmpColumn < this._maxColumns; tmpColumn++) {
            if (cornerInversion[0])
                column = this._maxColumns - tmpColumn - 1;
            else
                column = tmpColumn;

            for (let tmpRow = 0; tmpRow < this._maxRows; tmpRow++) {
                if (cornerInversion[1])
                    row = this._maxRows - tmpRow - 1;
                else
                    row = tmpRow;

                if (!this._isEmptyAt(column, row))
                    continue;

                let proposedX = column * this._elementWidth;
                let proposedY = row * this._elementHeight;
                if (coordinatesAction === this.Enums.StoredCoordinates.ASSIGN)
                    return [column, row];
                let distance =
                    this.DesktopIconsUtil.distanceBetweenPoints(
                        proposedX,
                        proposedY,
                        x, y
                    );

                if (distance < minDistance) {
                    found = true;
                    minDistance = distance;
                    resColumn = column;
                    resRow = row;
                }
            }
        }

        if (!found)
            throw new Error('No available space on the monitor');


        return [resColumn, resRow];
    }

};

const [, sourceBytes] = Gio.File.new_for_path('app/desktopGrid.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const methodStart = source.indexOf('    _getEmptyPlaceClosestTo(');
const methodEnd = source.indexOf('\n    }', methodStart) + '\n    }'.length;
const delegate = new Function(`return ({${
    source.slice(methodStart, methodEnd)
}})._getEmptyPlaceClosestTo;`)();

const layoutManager = Object.create(LayoutManager.prototype);
layoutManager._gridGeometries = new Map([[0, Object.freeze({
    width: 301, height: 203, columnCount: 3, rowCount: 2,
    cellWidth: 100, cellHeight: 101,
})]]);
layoutManager._gridOccupancy = new Map();
let comparisons = 0;

function outcome(operation) {
    try {
        return JSON.stringify(operation());
    } catch (error) {
        return error instanceof TypeError ? 'TypeError' : error.message;
    }
}

for (let occupancyMask = 0; occupancyMask < 64; occupancyMask++) {
    layoutManager.resetGridOccupancy(0);

    for (let cellIndex = 0; cellIndex < 6; cellIndex++) {

        if (occupancyMask & (1 << cellIndex))
            layoutManager.occupyCell(0, cellIndex % 3,
                Math.floor(cellIndex / 3), 'occupied');

    }

    for (const startCorner of [
        [false, false], [true, false], [false, true], [true, true],
    ]) {
        for (const reverseHorizontal of [false, true]) {
            for (const coordinatesAction of [0, 1, 2]) {
                for (const [localX, localY] of [
                    [0, 0], [50, 50.5], [100, 101], [300, 202],
                    [-30, -20], [999, 999], [NaN, NaN],
                ]) {
                    const originalQueries = [];
                    const migratedQueries = [];
                    const isEmpty = (queries, column, row) => {
                        queries.push([column, row]);

                        if (Number.isNaN(column) || Number.isNaN(row))
                            throw new TypeError('Invalid cell');

                        return !(occupancyMask & (1 << (row * 3 + column)));
                    };
                    const originalGrid = {
                        Prefs: {
                            get StartCorner() { return [...startCorner]; },
                        },
                        Enums: {StoredCoordinates: {ASSIGN: 2}},
                        _maxColumns: 3, _maxRows: 2,
                        _elementWidth: 100, _elementHeight: 101,
                        _getColumnRowFromLocal: (x, y) =>
                            layoutManager.getCellAtPosition(0, x, y),
                        _isEmptyAt: (column, row) =>
                            isEmpty(originalQueries, column, row),
                        DesktopIconsUtil: {
                            distanceBetweenPoints: (x, y, targetX, targetY) =>
                                Math.pow(x - targetX, 2) +
                                Math.pow(y - targetY, 2),
                        },
                    };
                    const migratedGrid = {
                        Prefs: originalGrid.Prefs,
                        Enums: originalGrid.Enums,
                        _desktopManager: {layoutManager},
                        _desktopIndex: 0,
                        _isEmptyAt: (column, row) =>
                            isEmpty(migratedQueries, column, row),
                    };
                    layoutManager.isCellEmpty = (gridIndex, column, row) => {
                        migratedQueries.push([column, row]);
                        return LayoutManager.prototype.isCellEmpty.call(
                            layoutManager, gridIndex, column, row
                        );
                    };
                    const expected = outcome(() =>
                        originalMethods.originalSelection.call(originalGrid,
                            localX, localY, coordinatesAction,
                            reverseHorizontal));
                    const fileItem = {
                        savedCoordinates: coordinatesAction === 0
                            ? [localX, localY] : null,
                        dropCoordinates: coordinatesAction === 1
                            ? [localX, localY] : null,
                    };
                    const actual = outcome(() => delegate.call(migratedGrid,
                        fileItem, localX, localY,
                        reverseHorizontal));

                    if (actual !== expected ||
                        JSON.stringify(originalQueries) !==
                        JSON.stringify(migratedQueries))
                        throw new Error('Cell selection/query mismatch');

                    comparisons++;
                }
            }
        }
    }
}
print(`${comparisons} cell selections and occupancy-query sequences passed`);
