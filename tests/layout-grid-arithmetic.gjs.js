// Run: gjs -m tests/layout-grid-arithmetic.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';

function assertSameNumbers(actual, expected, description) {
    const identical = actual.length === expected.length &&
        actual.every((value, index) => Object.is(value, expected[index]));

    if (!identical)
        throw new Error(`${description}: ${actual} differs from ${expected}`);
}

const layoutManager = Object.create(LayoutManager.prototype);
layoutManager._gridGeometries = new Map();
for (const [scaleDivisor, expected] of [
    [1, [1365, 767, 13, 5, 105, 153, 11, 17]],
    [2, [682, 383, 6, 2, 113, 191, 5, 8]],
]) {
    layoutManager.updateGridGeometry(0, {
        width: 1365, height: 767, scaleDivisor,
        marginTop: 11, marginBottom: 13, marginLeft: 17, marginRight: 19,
        desiredCellWidth: 96, desiredCellHeight: 120, spacing: 2,
    });
    const grid = layoutManager.getGridGeometry(0);
    assertSameNumbers([grid.width, grid.height, grid.columnCount, grid.rowCount,
        grid.cellWidth, grid.cellHeight, grid.marginTop, grid.marginLeft],
    expected, 'Scaled grid dimensions and margins');
}

// Remainders accumulate: rounded-size division can select the next cell.
layoutManager._gridGeometries.set(2, {
    width: 650, height: 337, columnCount: 31, rowCount: 17,
    cellWidth: 20, cellHeight: 19,
});
for (let column = 0; column < 31; column++) {
    for (let row = 0; row < 17; row++) {
        const [x, y] = layoutManager.getCellLocalPosition(2, column, row);
        for (const offset of [0, 0.25, 2]) {
            assertSameNumbers(layoutManager.getCellAtPosition(
                2, x + offset, y + offset
            ), [column, row], 'Rendered cell position changed cell on lookup');
        }
        if (column > 0) {
            assertSameNumbers(layoutManager.getCellAtPosition(2, x - 0.25, y),
                [column - 1, row], 'Fractional position before cell boundary');
        }
    }
}
print('Remainder-aware cell lookup retains every rendered cell and inset');

// At realistic cell sizes the far corner could falsely occupy a neighbour.
layoutManager._gridGeometries.set(2, {
    width: 2141, height: 1348, columnCount: 17, rowCount: 11,
    cellWidth: 125, cellHeight: 122,
});
for (let column = 0; column < 17; column++) {
    for (let row = 0; row < 11; row++) {
        const [x, y] = layoutManager.getCellLocalPosition(2, column, row);
        assertSameNumbers(layoutManager.getCellAtPosition(2,
            x + 124, y + 121), [column, row],
        'Icon far corner falsely occupied an adjacent cell');
    }
}

print('Grid dimensions, scaled margins and cell-boundary regressions passed');
