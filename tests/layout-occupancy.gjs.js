// Run from repository root: gjs -m tests/layout-occupancy.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const manager = Object.create(LayoutManager.prototype);
manager._gridGeometries = new Map();
manager._gridOccupancy = new Map();

for (const gridIndex of [0, 1]) {
    manager.updateGridGeometry(gridIndex, {
        width: 300, height: 200, scaleDivisor: 1,
        marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
        desiredCellWidth: 100, desiredCellHeight: 100, spacing: 0,
    });
    manager.resetGridOccupancy(gridIndex);
}

const [, sourceBytes] = Gio.File.new_for_path('app/desktopGrid.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const methodNames = [
    '_setGridStatus', '_fileAtColumnRow',
    '_isEmptyAt', '_gridInUse', 'removeItem',
];
const methodSource = methodNames.map(name => {
    const start = source.indexOf(`    ${name}(`);
    const end = source.indexOf('\n    }', start) + '\n    }'.length;
    return source.slice(start, end);
}).join(',\n');
const grid = new Function(`return ({${methodSource}});`)();
grid._desktopManager = {layoutManager: manager};
grid._desktopIndex = 0;
grid.Prefs = {freePositionIcons: false};
grid._elementWidth = 100;
grid._elementHeight = 100;
grid.coordinatesGlobalToLocal = (x, y) => [x - 500, y - 300];
grid._getColumnRowFromLocal = (x, y) => manager.getCellAtPosition(0, x, y);
grid._setGridStatus();
assert(!Object.hasOwn(grid, '_gridStatus'), 'Renderer retains occupancy map');
assert(manager._hasAvailableCell(0), 'Empty grid reported full');

const firstItem = {container: {}};
const secondItem = {container: {}};
manager._occupyCell(0, 0, 0, firstItem);
manager._occupyCell(0, 0, 0, firstItem);
manager._occupyCell(0, 0, 0, secondItem);
assert(grid._fileAtColumnRow(0, 0) === firstItem,
    'Cell hit testing changed insertion order');
manager.removeItemFromGrid(0, firstItem);
assert(grid._fileAtColumnRow(0, 0) === secondItem,
    'Removing one item removed other occupants');
grid.Prefs.freePositionIcons = true;
assert(grid._fileAtColumnRow(0, 0) === null,
    'Free-form hit testing stopped using actor picking');
assert(manager.isCellEmpty(1, 0, 0), 'One surface occupied another');

for (const [localX, localY] of [[0, 0], [50, 0], [0, 50], [50, 50]]) {
    grid._setGridStatus();
    manager._reserveIconPlacement(firstItem, {...grid, index: 0}, {
        column: 0, row: 0, globalX: localX + 500, globalY: localY + 300,
        snappedToGrid: false,
    });
    const lastColumn = Math.floor((localX + 98) / 100);
    const lastRow = Math.floor((localY + 98) / 100);
    const expectedCells = [[0, 0], [lastColumn, lastRow],
        [0, lastRow], [lastColumn, 0]];

    for (let row = 0; row < 2; row++) {
        for (let column = 0; column < 3; column++) {
            const expected = expectedCells.some(([x, y]) =>
                x === column && y === row);
            assert(!grid._isEmptyAt(column, row) === expected,
                'Free-form overlapping-cell bookkeeping changed');
        }
    }

    let removedActor = false;
    grid._fileItems.set(firstItem, [localX, localY]);
    grid._container = {
        remove: actor => {
            assert(actor === firstItem.container, 'Wrong actor removed');
            assert(manager.isCellEmpty(0, 0, 0),
                'Actor removed before occupancy was cleared');
            removedActor = true;
        },
    };
    grid.removeItem(firstItem);
    assert(removedActor && grid._fileItems.size === 0,
        'Renderer removal bookkeeping changed');
}

for (let row = 0; row < 2; row++) {
    for (let column = 0; column < 3; column++)
        manager._occupyCell(0, column, row, firstItem);
}

assert(!manager._hasAvailableCell(0), 'Full grid reported available');
manager.removeGridGeometry(0);
assert(!manager._gridOccupancy.has(0), 'Destroyed grid retained occupancy');
assert(!manager._hasAvailableCell(0), 'Removed grid reported available');
assert(manager._hasAvailableCell(1), 'Destroying one grid affected another');
print('Occupancy, overlap, hit testing, reset, removal and isolation passed');
