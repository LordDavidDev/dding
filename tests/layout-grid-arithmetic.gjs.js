// Run from the repository root: gjs -m tests/layout-grid-arithmetic.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

function assertSameNumbers(actual, expected, description) {
    const identical = actual.length === expected.length &&
        actual.every((value, index) => Object.is(value, expected[index]));

    if (!identical)
        throw new Error(`${description}: ${actual} differs from ${expected}`);

}

// Preserve the pre-extraction formulas as the comparison oracle. Object.is
// checks NaN and infinity too; dimension edge cases remain unchanged.
function originalDimensions(width, height, desiredWidth, desiredHeight,
    spacing) {
    const columns = Math.floor(width / (desiredWidth + 4 * spacing));
    const rows = Math.floor(height / (desiredHeight + 4 * spacing));
    return [columns, rows, Math.floor(width / columns),
        Math.floor(height / rows)];
}

// Independent boundary scan: use the same actual origins as rendering.
function cellAtPosition(position, extent, count, roundedSize) {
    if (!(extent > 0 && count > 0 && Number.isFinite(count)) ||
        !Number.isFinite(position))
        return Math.max(Math.min(Math.floor(position / roundedSize),
            count - 1), 0);

    let cell = 0;
    for (let index = 1; index < count; index++) {
        if (Math.floor(extent * index / count) > position)
            break;
        cell = index;
    }
    return cell;
}

const layoutManager = Object.create(LayoutManager.prototype);
layoutManager._gridGeometries = new Map();
layoutManager._gridOccupancy = new Map();
const [, gridSourceBytes] = Gio.File.new_for_path('app/desktopGrid.js')
    .load_contents(null);
const gridSource = new TextDecoder().decode(gridSourceBytes);
const extractGridMethod = methodName => {
    const start = gridSource.indexOf(`    ${methodName}(`);
    const end = gridSource.indexOf('\n    }', start) + '\n    }'.length;
    return gridSource.slice(start, end);
};

const gridMethods = new Function(`return ({
    ${extractGridMethod('_createGrids')},
    ${extractGridMethod('_getColumnRowFromLocal')},
    ${extractGridMethod('_getLocalCoordinatesForGrid')},
    ${extractGridMethod('get _gridGeometry')},
    ${extractGridMethod('get _maxColumns')},
    ${extractGridMethod('get _maxRows')},
    ${extractGridMethod('get _elementWidth')},
    ${extractGridMethod('get _elementHeight')},
    ${extractGridMethod('destroy')}
});`)();

let comparisonCount = 0;

for (const [width, height] of [
    [1920, 1080], [1365, 767], [801.5, 600.5], [1, 1], [0, 0],
]) {
    for (const [desiredWidth, desiredHeight, spacing] of [
        [64, 80, 2], [96, 120, 3], [5000, 5000, 4], [0, 0, 0],
    ]) {
        layoutManager.updateGridGeometry(0, {
            width, height, desiredCellWidth: desiredWidth,
            desiredCellHeight: desiredHeight, spacing, scaleDivisor: 1,
            marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
        });

        const dimensions = layoutManager.getGridGeometry(0);

        assertSameNumbers([
            dimensions.columnCount, dimensions.rowCount,
            dimensions.cellWidth, dimensions.cellHeight,
        ], originalDimensions(Math.floor(width), Math.floor(height),
            desiredWidth, desiredHeight, spacing), 'Grid dimensions');
        comparisonCount++;

        for (const [localX, localY] of [
            [-20, -10], [0, 0], [30.5, 40.5], [width, height],
            [width + 100, height + 100],
        ]) {
            const expectedColumn = cellAtPosition(localX, dimensions.width,
                dimensions.columnCount, dimensions.cellWidth);
            const expectedRow = cellAtPosition(localY, dimensions.height,
                dimensions.rowCount, dimensions.cellHeight);

            assertSameNumbers(layoutManager.getCellAtPosition(
                0, localX, localY
            ), [expectedColumn, expectedRow], 'Cell lookup');
            comparisonCount++;
        }

        for (const [column, row] of [[0, 0], [1, 2], [-1, -1], [8, 5]]) {
            const cellPosition =
                layoutManager.getCellLocalPosition(0, column, row);

            assertSameNumbers(cellPosition, [
                Math.floor(
                    Math.floor(width) * column / dimensions.columnCount),
                Math.floor(
                    Math.floor(height) * row / dimensions.rowCount),
            ], 'Cell origin');
            comparisonCount++;
        }
    }
}

// Exercise DesktopGrid's real delegates, including its unchanged scaling and
// margin conversion, without constructing any GTK windows or actors.
for (const scale of [1, 1.25, 2]) {
    const desktopGrid = Object.assign(Object.create(gridMethods), {
        _desktopManager: {layoutManager},
        _desktopIndex: 0,
        _width: 1365, _height: 767, _sizer: scale,
        _marginTop: 11, _marginBottom: 21,
        _marginLeft: 13, _marginRight: 23,
        Prefs: {DesiredWidth: 64, DesiredHeight: 80},
        elementSpacing: 2,
    });

    const calculatedGrid = layoutManager._calculateGridDimensions({
        width: 1365, height: 767, scaleDivisor: scale,
        marginTop: 11, marginBottom: 21, marginLeft: 13, marginRight: 23,
        desiredCellWidth: 64, desiredCellHeight: 80, spacing: 2,
    });

    assertSameNumbers([
        calculatedGrid.width, calculatedGrid.height,
        calculatedGrid.marginTop, calculatedGrid.marginBottom,
        calculatedGrid.marginLeft, calculatedGrid.marginRight,
    ], [1365, 767, 11, 21, 13, 23].map(value => Math.floor(value / scale)),
    'LayoutManager scaling and margins');

    desktopGrid._createGrids();

    for (const cellField of [
        '_maxColumns', '_maxRows', '_elementWidth', '_elementHeight',
    ]) {

        if (Object.hasOwn(desktopGrid, cellField))
            throw new Error('DesktopGrid duplicated cell geometry');

    }

    const scaledWidth = Math.floor(1365 / scale);
    const scaledHeight = Math.floor(767 / scale);

    assertSameNumbers([
        desktopGrid._maxColumns, desktopGrid._maxRows,
        desktopGrid._elementWidth, desktopGrid._elementHeight,
    ], originalDimensions(scaledWidth, scaledHeight, 64, 80, 2),
    'DesktopGrid dimensions delegate');
    assertSameNumbers([
        desktopGrid._marginTop, desktopGrid._marginBottom,
        desktopGrid._marginLeft, desktopGrid._marginRight,
    ], [11, 21, 13, 23].map(margin => Math.floor(margin / scale)),
    'Unchanged margin scaling');
    assertSameNumbers(desktopGrid._getColumnRowFromLocal(-1, 9999),
        [0, desktopGrid._maxRows - 1], 'DesktopGrid lookup delegate');
    assertSameNumbers(desktopGrid._getLocalCoordinatesForGrid(3, 2), [
        Math.floor(scaledWidth * 3 / desktopGrid._maxColumns),
        Math.floor(scaledHeight * 2 / desktopGrid._maxRows),
    ], 'DesktopGrid origin delegate');
}

// Independent surfaces retain separate state; updates replace only one grid.
layoutManager.updateGridGeometry(1, {
    width: 1920, height: 1080, scaleDivisor: 1,
    marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
    desiredCellWidth: 64, desiredCellHeight: 80, spacing: 2,
});
const unchangedGeometry = layoutManager.getGridGeometry(0);
const separateGeometry = layoutManager.getGridGeometry(1);

if (unchangedGeometry === separateGeometry ||
    !Object.isFrozen(separateGeometry))
    throw new Error('Grid geometry is shared or mutable');

layoutManager.updateGridGeometry(1, {
    width: 1280, height: 720, scaleDivisor: 1,
    marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
    desiredCellWidth: 64, desiredCellHeight: 80, spacing: 2,
});

if (layoutManager.getGridGeometry(1).width !== 1280 ||
    separateGeometry.width !== 1920 ||
    layoutManager.getGridGeometry(0) !== unchangedGeometry)
    throw new Error('Updating one grid changed another grid or old geometry');

const retiringGrid = Object.assign(Object.create(gridMethods), {
    _desktopManager: {layoutManager},
    _desktopIndex: 1,
    _window: {destroy() {}},
});
retiringGrid.destroy();

if (layoutManager.getGridGeometry(1) !== undefined ||
    layoutManager.getGridGeometry(0) !== unchangedGeometry)
    throw new Error('Removing a grid affected another surface');

print(`${comparisonCount} arithmetic comparisons and grid delegates passed`);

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
        if (column > 0)
            assertSameNumbers(layoutManager.getCellAtPosition(2, x - 0.25, y),
                [column - 1, row], 'Fractional position before cell boundary');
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
