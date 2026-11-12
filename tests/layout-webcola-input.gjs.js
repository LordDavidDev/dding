// Run: gjs -m tests/layout-webcola-input.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';
import {WebCola} from '../dependencies/webcola.js';

function assert(condition, message) {

    if (!condition)
        throw new Error(message);

}

const manager = Object.create(LayoutManager.prototype);
manager._gridGeometries = new Map([[0, {cellWidth: 120, cellHeight: 100}]]);
const desktop = {
    index: 0, monitorIndex: 2, elementSpacing: 2,
    normalizedWidth: 600, normalizedHeight: 400,
    coordinatesGlobalToLocal: (x, y) => [x + 500, y - 200],
};
const sourceLayout = {
    monitors: {
        m0: {usableWidth: 1000, usableHeight: 700},
        m1: {usableWidth: 1000, usableHeight: 700},
    },
    placements: {icons: {
        tl: {monitor: 'm0', x: 10, y: 12},
        tr: {monitor: 'm0', x: 874, y: 10},
        bl: {monitor: 'm0', x: 10, y: 594},
        br: {monitor: 'm0', x: 874, y: 594},
        a: {monitor: 'm0', x: 320, y: 300},
        b: {monitor: 'm0', x: 450, y: 300},
        elsewhere: {monitor: 'm1', x: 10, y: 10},
    }},
};
const files = Object.entries(sourceLayout.placements.icons).map(
    ([uri, position]) => ({uri,
        _monitorIndex: position.monitor === 'm0' ? 2 : 3,
        savedCoordinates: [position.x * 0.6 - 500,
            position.y * 400 / 700 + 200]})
);
files.push({uri: 'new', _monitorIndex: 2, savedCoordinates: [0, 0]});
const originalState = JSON.stringify({sourceLayout, files});

for (const freePositionIcons of [true, false]) {
    const input = manager._createWebColaInput(
        files, sourceLayout, desktop, {freePositionIcons}
    );
    const expectedWidth = freePositionIcons ? 116 : 120;
    const expectedHeight = freePositionIcons ? 96 : 100;
    assert(input.iconCount === 6 && input.nodes.length === 8,
        'Unknown or other-surface icons entered the solver');
    assert(input.nodes[0].x === 6 + expectedWidth / 2 &&
        Math.abs(input.nodes[0].y - (12 * 400 / 700 + expectedHeight / 2)) < 1e-9,
        'Global affine positions were not converted to local centres');
    assert(input.nodes[0].width === expectedWidth &&
        input.nodes[0].height === expectedHeight,
        'Freeform and grid footprints were mixed');
    assert(input.links.length === 1 && input.links[0].length === 130 &&
        input.nodes[input.links[0].source].id === 'a' &&
        input.nodes[input.links[0].target].id === 'b',
        'Source neighbours, pixel distances or pair deduplication changed');
    assert(input.constraints.length === 4 * input.iconCount,
        'Every rectangle must have all four bounds');
    assert(input.constraints[0].left === input.iconCount &&
        input.constraints[0].equality &&
        input.constraints[0].gap === expectedWidth / 2 + 10,
        'Left edge gap was not encoded relative to the boundary guide');
    assert(JSON.stringify({sourceLayout, files}) === originalState,
        'Input preparation changed profile or live icon state');

    // The exact prepared shape must work with unmodified WebCoLa.
    const {nodes, links, constraints, settings} = input;
    new WebCola.Layout().nodes(nodes).links(links)
        .linkDistance(link => link.length)
        .constraints(constraints).avoidOverlaps(true)
        .handleDisconnected(false).size([settings.width, settings.height])
        .start(0, 0, settings.maximumIterations, 0, false, false);
    const rectangles = nodes.slice(0, input.iconCount).map(node => ({
        x: node.x - node.width / 2, y: node.y - node.height / 2,
        width: node.width, height: node.height,
    }));
    for (const [index, rectangle] of rectangles.entries()) {
        assert(Number.isFinite(rectangle.x) && Number.isFinite(rectangle.y) &&
            rectangle.x >= -0.05 && rectangle.y >= -0.05 &&
            rectangle.x + rectangle.width <= settings.width + 0.05 &&
            rectangle.y + rectangle.height <= settings.height + 0.05,
            'Prepared bounds did not constrain the complete rectangle');
        for (const other of rectangles.slice(0, index)) {
            assert(rectangle.x + rectangle.width <= other.x + 0.05 ||
                other.x + other.width <= rectangle.x + 0.05 ||
                rectangle.y + rectangle.height <= other.y + 0.05 ||
                other.y + other.height <= rectangle.y + 0.05,
                'Prepared rectangles overlap after solving');
        }
    }
    assert(Math.abs(rectangles[0].x - 10) < 0.05 &&
        Math.abs(rectangles[0].y - 12) < 0.05,
        'Source top-left edge attachment was not preserved');
}
print('WebCoLa input, footprints, neighbours, bounds and source memory passed');

// Coincident requests must not give the solver a zero desired distance.
const coincidentSource = {
    monitors: sourceLayout.monitors,
    placements: {icons: {
        a: {monitor: 'm0', x: 320, y: 300},
        b: {monitor: 'm0', x: 320, y: 300},
    }},
};
const coincidentFiles = files.filter(file => ['a', 'b'].includes(file.uri));
const coincidentInput = manager._createWebColaInput(
    coincidentFiles, coincidentSource, desktop, {freePositionIcons: true}
);
assert(coincidentInput.links.length === 1 &&
    coincidentInput.links[0].length === 96,
    'Coincident source positions need a positive footprint-based distance');
assert(manager._runWebColaLayout(coincidentInput) !== null,
    'Coincident source positions should produce valid separated rectangles');

// Integration: affine coordinates are changed only after a valid full solve.
desktop.coordinatesLocalToGlobal = (x, y) => [x - 500, y + 200];
function affineFiles() {
    return files.map(file => ({
        uri: file.uri, _monitorIndex: file._monitorIndex,
        savedCoordinates: [...file.savedCoordinates],
        set temporarySavedPosition(position) {this.savedCoordinates = position;},
    }));
}
const acceptedFiles = affineFiles();
manager._refineAffineLayout(acceptedFiles, sourceLayout, [desktop],
    {freePositionIcons: true});
assert(Math.abs(acceptedFiles[0].savedCoordinates[0] - (-490)) < 0.05 &&
    Math.abs(acceptedFiles[0].savedCoordinates[1] - 212) < 0.05,
    'Accepted solver output did not replace affine global coordinates');
assert(acceptedFiles.at(-1).savedCoordinates.join() === '0,0',
    'Solver changed an icon without source positions');

// Solver rejection and exceptions both retain every affine position.
const runSolver = manager._runWebColaLayout;
for (const solve of [() => null, () => {throw new Error('Test solver failure');}]) {
    manager._runWebColaLayout = solve;
    const fallbackFiles = affineFiles();
    const before = JSON.stringify(fallbackFiles);
    manager._refineAffineLayout(fallbackFiles, sourceLayout, [desktop],
        {freePositionIcons: true});
    assert(JSON.stringify(fallbackFiles) === before,
        'Failed solver changed affine fallback positions');
}
manager._runWebColaLayout = runSolver;
const narrowDesktop = {...desktop, normalizedWidth: 200, normalizedHeight: 150};
const infeasibleFiles = affineFiles();
manager._refineAffineLayout(infeasibleFiles, sourceLayout, [narrowDesktop],
    {freePositionIcons: true});
assert(infeasibleFiles.every(file => file.savedCoordinates.every(
    coordinate => Number.isFinite(coordinate))),
    'Conflicting boundaries produced unusable placement coordinates');

// Combined fallback surfaces do not create links across unrelated local origins.
const combinedFiles = affineFiles();
combinedFiles.find(file => file.uri === 'elsewhere')._monitorIndex = 2;
const combinedInput = manager._createWebColaInput(combinedFiles, sourceLayout,
    desktop, {freePositionIcons: true});
assert(combinedInput.iconCount === 7 && combinedInput.links.every(link =>
    sourceLayout.placements.icons[combinedInput.nodes[link.source].id].monitor ===
    sourceLayout.placements.icons[combinedInput.nodes[link.target].id].monitor),
    'Fallback surfaces were omitted or linked across unrelated origins');

// Reject unusable results; sequential placement settles finite icon positions.
const validInput = manager._createWebColaInput(files, sourceLayout, desktop,
    {freePositionIcons: true});
assert(manager._runWebColaLayout(validInput), 'Valid solve unexpectedly failed');
for (const corrupt of [
    input => {input.nodes[0].x = NaN;},
    input => {input.nodes.pop();},
]) {
    const invalidInput = {...validInput,
        nodes: validInput.nodes.map(node => ({
            x: node.x, y: node.y, width: node.width, height: node.height,
        }))};
    corrupt(invalidInput);
    assert(!manager._isWebColaResultValid(invalidInput),
        'Invalid solver result passed validation');
}
validInput.nodes[validInput.iconCount].x = 2;
validInput.nodes[0].x = -100;
validInput.nodes[1].x = validInput.nodes[0].x;
validInput.nodes[1].y = validInput.nodes[0].y;
assert(manager._isWebColaResultValid(validInput),
    'Finite positions should be left for sequential placement to settle');
assert(JSON.stringify({sourceLayout, files}) === originalState,
    'Solver integration mutated source or original affine inputs');
print('Solver application, invalid results and affine fallbacks passed');

// Compare Hungarian assignment with exhaustive search on small rectangles.
function minimumAssignmentCost(costs, row = 0, used = new Set()) {
    if (row === costs.length)
        return 0;

    let minimum = Infinity;
    for (let column = 0; column < costs[0].length; column++) {
        if (used.has(column))
            continue;

        used.add(column);
        minimum = Math.min(minimum, costs[row][column] +
            minimumAssignmentCost(costs, row + 1, used));
        used.delete(column);
    }
    return minimum;
}
for (let seed = 0; seed < 30; seed++) {
    const costs = Array.from({length: 3}, (_, row) =>
        Array.from({length: 5}, (_, column) =>
            ((seed + 3) * (row + 7) * (column + 11)) % 37));
    const assignment = manager._findMinimumCostAssignment(costs);
    const cost = assignment.reduce((sum, column, row) =>
        sum + costs[row][column], 0);
    assert(new Set(assignment).size === costs.length &&
        cost === minimumAssignmentCost(costs),
        'Hungarian assignment was not a distinct minimum-cost assignment');
}
manager._gridGeometries.set(0, {
    width: 240, height: 100, columnCount: 2, rowCount: 1,
    cellWidth: 120, cellHeight: 100,
});
const competingPositions = [
    {id: 'a', x: 100, y: 2}, {id: 'b', x: 110, y: 2},
];
const assignedPositions = manager._assignPositionsToGrid(
    competingPositions, desktop
);
assert(assignedPositions[0].x === 2 && assignedPositions[1].x === 122 &&
    assignedPositions.every(position => position.y === 2),
    'Grid assignment lost cell origins, spacing or optimal placement');
assert(competingPositions[0].x === 100,
    'Grid assignment mutated WebCoLa output');
const overcrowdedPositions = [...competingPositions, {id: 'c', x: 0, y: 0}];
assert(manager._assignPositionsToGrid(overcrowdedPositions, desktop) ===
    overcrowdedPositions, 'Overcrowded surface lost sequential fallback');

// The snap preference controls integration after a successful solve.
const originalSolver = manager._runWebColaLayout;
manager._runWebColaLayout = () => competingPositions;
const snappedFiles = affineFiles();
manager._refineAffineLayout(snappedFiles, sourceLayout, [desktop],
    {freePositionIcons: false});
assert(snappedFiles.find(file => file.uri === 'a').savedCoordinates[0] === -498 &&
    snappedFiles.find(file => file.uri === 'b').savedCoordinates[0] === -378,
    'Snapped WebCoLa output did not pass through grid assignment');
const freeFiles = affineFiles();
manager._refineAffineLayout(freeFiles, sourceLayout, [desktop],
    {freePositionIcons: true});
assert(freeFiles.find(file => file.uri === 'a').savedCoordinates[0] === -400,
    'Freeform output unexpectedly passed through grid assignment');
manager._runWebColaLayout = originalSolver;
print('Hungarian optimality, grid spacing, capacity and preference passed');

// Switching from freeform uses the same assignment without running WebCoLa.
const freeformFiles = competingPositions.map(position => ({
    uri: position.id, _monitorIndex: desktop.monitorIndex,
    savedCoordinates: desktop.coordinatesLocalToGlobal(position.x, position.y),
    set temporarySavedPosition(value) {this.savedCoordinates = value;},
}));
freeformFiles.push({uri: 'new', _monitorIndex: desktop.monitorIndex,
    savedCoordinates: null});
freeformFiles.push({uri: 'other', _monitorIndex: 99,
    savedCoordinates: [700, 800]});
manager._snapFilePositionsToGrid(freeformFiles, [desktop]);
assert(freeformFiles[0].savedCoordinates.join() === '-498,202' &&
    freeformFiles[1].savedCoordinates.join() === '-378,202',
    'Freeform snapping did not preserve local/global coordinate conversion');
assert(freeformFiles[2].savedCoordinates === null &&
    freeformFiles[3].savedCoordinates.join() === '700,800',
    'Freeform snapping changed unpositioned items or another monitor');
print('Freeform-to-grid assignment preserves surfaces and new-item fallback');
