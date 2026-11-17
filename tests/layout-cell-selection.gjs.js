// Run: gjs -m tests/layout-cell-selection.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';

const manager = Object.create(LayoutManager.prototype);
manager._gridGeometries = new Map([[0, {
    width: 300, height: 200, columnCount: 3, rowCount: 2,
    cellWidth: 100, cellHeight: 100,
}]]);
manager._gridOccupancy = new Map();
const newItem = {savedCoordinates: null, dropCoordinates: null};
for (const [startCorner, expected] of [
    [[false, false], [0, 0]], [[true, false], [2, 0]],
    [[false, true], [0, 1]], [[true, true], [2, 1]],
]) {
    manager.resetGridOccupancy(0);
    const actual = manager._findAvailableCell(0, newItem, 150, 150, {
        startCorner, reverseHorizontal: false,
    });
    if (actual.join() !== expected.join())
        throw new Error('New icon ignored the configured start corner');
}
manager.resetGridOccupancy(0);
manager._occupyCell(0, 0, 0, 'occupied');
const saved = {savedCoordinates: [10, 10], dropCoordinates: null};
const nearest = manager._findAvailableCell(0, saved, 10, 10, {
    startCorner: [false, false], reverseHorizontal: false,
});
if (nearest.join() !== '0,1')
    throw new Error('Saved icon did not select the nearest free cell');
for (let row = 0; row < 2; row++) {
    for (let column = 0; column < 3; column++)
        manager._occupyCell(0, column, row, 'occupied');
}
let rejected = false;
try {
    manager._findAvailableCell(0, newItem, 0, 0, {
        startCorner: [false, false], reverseHorizontal: false,
    });
} catch (error) {
    rejected = error.message === 'No available space on the monitor';
}
if (!rejected)
    throw new Error('Exhausted grid did not refuse placement');
print('Start corners, nearest free cell and capacity refusal passed');
