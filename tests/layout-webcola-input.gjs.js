// Run: gjs -m tests/layout-webcola-input.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';
import {WebCola} from '../dependencies/webcola.js';
import Gio from 'gi://Gio';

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
    placements: {
        icons: {
            tl: {monitor: 'm0', x: 10, y: 12},
            tr: {monitor: 'm0', x: 874, y: 10},
            bl: {monitor: 'm0', x: 10, y: 594},
            br: {monitor: 'm0', x: 874, y: 594},
            a: {monitor: 'm0', x: 320, y: 300},
            b: {monitor: 'm0', x: 450, y: 300},
            elsewhere: {monitor: 'm1', x: 10, y: 10},
        },
    },
};
const files = Object.entries(sourceLayout.placements.icons).map(
    ([uri, position]) => ({
        uri,
        _monitorIndex: position.monitor === 'm0' ? 2 : 3,
        savedCoordinates: [position.x * 0.6 - 500,
            position.y * 400 / 700 + 200],
    })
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
    placements: {
        icons: {
            a: {monitor: 'm0', x: 320, y: 300},
            b: {monitor: 'm0', x: 320, y: 300},
        },
    },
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
        set temporarySavedPosition(position) {
            this.savedCoordinates = position;
        },
    }));
}
const acceptedFiles = affineFiles();
manager._refineAffineLayout(acceptedFiles, sourceLayout, [desktop],
    {freePositionIcons: true});
assert(Math.abs(acceptedFiles[0].savedCoordinates[0] - -490) < 0.05 &&
    Math.abs(acceptedFiles[0].savedCoordinates[1] - 212) < 0.05,
'Accepted solver output did not replace affine global coordinates');
assert(acceptedFiles.at(-1).savedCoordinates.join() === '0,0',
    'Solver changed an icon without source positions');

// Solver rejection and exceptions both retain every affine position.
const runSolver = manager._runWebColaLayout;
for (const solve of [() => null, () => {
    throw new Error('Test solver failure');
}]) {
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
    input => {
        input.nodes[0].x = NaN;
    },
    input => {
        input.nodes.pop();
    },
]) {
    const invalidInput = {
        ...validInput,
        nodes: validInput.nodes.map(node => ({
            x: node.x, y: node.y, width: node.width, height: node.height,
        })),
    };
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
        Array.from({length: 5}, (_unused, column) =>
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

// WebCoLa returns continuous positions; shared preparation handles snapping.
const originalSolver = manager._runWebColaLayout;
manager._runWebColaLayout = () => competingPositions;
const snappedFiles = affineFiles();
manager._refineAffineLayout(snappedFiles, sourceLayout, [desktop],
    {freePositionIcons: false});
assert(snappedFiles.find(file => file.uri === 'a').savedCoordinates[0] === -400 &&
    snappedFiles.find(file => file.uri === 'b').savedCoordinates[0] === -390,
'WebCoLa should leave grid assignment to shared preparation');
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
    set temporarySavedPosition(value) {
        this.savedCoordinates = value;
    },
}));
freeformFiles.push({
    uri: 'new', _monitorIndex: desktop.monitorIndex,
    savedCoordinates: null,
});
freeformFiles.push({
    uri: 'other', _monitorIndex: 99,
    savedCoordinates: [700, 800],
});
manager._snapFilePositionsToGrid(freeformFiles, [desktop]);
assert(freeformFiles[0].savedCoordinates.join() === '-498,202' &&
    freeformFiles[1].savedCoordinates.join() === '-378,202',
'Freeform snapping did not preserve local/global coordinate conversion');
assert(freeformFiles[2].savedCoordinates === null &&
    freeformFiles[3].savedCoordinates.join() === '700,800',
'Freeform snapping changed unpositioned items or another monitor');
print('Freeform-to-grid assignment preserves surfaces and new-item fallback');

// One shared grid-preparation entry for restored, transformed and toggled layouts.
const currentMonitor = {
    monitorIndex: desktop.monitorIndex,
    width: 600, height: 400, members: [],
};
manager._currentMonitorConfiguration = {
    key: 'target',
    monitors: [currentMonitor],
};
manager._rememberedLayouts = new Map([['target', {
    monitors: {
        m0: {
            ...currentMonitor,
            usableWidth: desktop.normalizedWidth,
            usableHeight: desktop.normalizedHeight,
        },
    },
}]]);
manager._profileTransition = {requiresTransformation: false};
manager._hasAvailableCell = () => true;
desktop.coordinatesBelongToThisGridWindow = () => true;
const placedCoordinates = [];
manager._placeIconOnDesktop = (file, _desktop, x, y) => {
    placedCoordinates.push([file.uri, x, y]);
    return true;
};
manager.applyRememberedIconPositions = () => {};
const originalAssignment = manager._assignPositionsToGrid;
let gridAssignments = 0;
manager._assignPositionsToGrid = (...args) => {
    gridAssignments++;
    return originalAssignment.call(manager, ...args);
};
let transformations = 0;
manager._transformLayout = () => transformations++;
manager._refineAffineLayout = () => {};
for (const request of [
    {operationFlags: {initialRead: true}},
    {operationFlags: {redisplay: true}, geometryTransition: {}},
    {operationFlags: {snapToGrid: true}},
    {operationFlags: {initialRead: true}, unseen: true},
    {operationFlags: {}},
    {operationFlags: {redisplay: true}, freePositionIcons: true},
    {operationFlags: {redisplay: true}, keepArranged: true},
    {operationFlags: {redisplay: true}, keepStacked: true},
]) {
    manager._rememberedLayouts = request.unseen
        ? new Map([['source', {monitors: {m0: currentMonitor}}]])
        : new Map([['target', {
            monitors: {
                m0: {
                    ...currentMonitor,
                    usableWidth: desktop.normalizedWidth,
                    usableHeight: desktop.normalizedHeight,
                },
            },
        }]]);
    manager._profileTransition = {
        requiresTransformation: Boolean(request.unseen),
        source: {profileKey: 'source', layout: {}},
    };
    const currentFiles = competingPositions.map(position => ({
        uri: position.id, _monitorIndex: desktop.monitorIndex,
        savedCoordinates: desktop.coordinatesLocalToGlobal(
            position.x, position.y),
        dropCoordinates: null,
        set temporarySavedPosition(value) {
            this.savedCoordinates = value;
        },
    }));
    const beforeAssignments = gridAssignments;
    const shouldPrepare = !request.freePositionIcons && !request.keepArranged &&
        Object.keys(request.operationFlags).length > 0;
    const preferences = {
        freePositionIcons: Boolean(request.freePositionIcons),
        keepArranged: Boolean(request.keepArranged),
        keepStacked: Boolean(request.keepStacked),
    };
    const selectedRequest = manager.selectLayoutAdaptations(request, [desktop],
        preferences);
    manager.placeFilesOnDesktop(currentFiles, {
        ...selectedRequest, desktops: [desktop], primaryMonitorIndex: desktop.monitorIndex,
        preferences: {
            freePositionIcons: Boolean(request.freePositionIcons),
            keepArranged: Boolean(request.keepArranged),
            keepStacked: Boolean(request.keepStacked),
        },
    });
    assert(gridAssignments - beforeAssignments === (shouldPrepare ? 1 : 0),
        'Grid preparation ran twice, skipped an entry, or ran on an excluded path');
    if (shouldPrepare) {
        assert(currentFiles[0].savedCoordinates[0] === -498 &&
            currentFiles[1].savedCoordinates[0] === -378,
        'Shared preparation did not pass assigned cells to placement');
    }
}
assert(transformations === 1,
    'Known profiles or ordinary placement unexpectedly transformed');
print('Shared Hungarian preparation covers restoration, transformation and toggle');

// Saved grid facts select work once, without scanning individual positions.
const selector = Object.create(LayoutManager.prototype);
selector._currentMonitorConfiguration = manager._currentMonitorConfiguration;
selector._gridGeometries = manager._gridGeometries;
selector._profileTransition = {requiresTransformation: false};
const exactProfile = {
    snappedToGrid: true,
    monitors: {
        m0: {
            ...currentMonitor,
            usableWidth: desktop.normalizedWidth,
            usableHeight: desktop.normalizedHeight,
            grid: {columnCount: 2, rowCount: 1},
        },
    },
    placements: {icons: {}, widgets: {}},
};
function stageFlags(profile, preferences, request) {
    selector._rememberedLayouts = new Map([['target', profile]]);
    const {operationFlags} = selector.selectLayoutAdaptations(request, [desktop],
        preferences);
    return [operationFlags.restorePositions, operationFlags.applyAffine,
        operationFlags.applyWebCola, operationFlags.applyHungarian];
}
assert(stageFlags(exactProfile, {freePositionIcons: false},
    {operationFlags: {initialRead: true}}).join() === 'true,false,false,false',
'Exact snapped profile should restore without recomputing assignments');
assert(stageFlags({...exactProfile, snappedToGrid: false},
    {freePositionIcons: false}, {operationFlags: {initialRead: true}}).join() ===
    'true,false,false,true', 'Freeform profile should request grid assignment');
const changedGrid = JSON.parse(JSON.stringify(exactProfile));
changedGrid.monitors.m0.grid.columnCount = 3;
assert(stageFlags(changedGrid, {freePositionIcons: false},
    {operationFlags: {initialRead: true}}).join() === 'true,false,true,true',
'Different cell counts should request WebCoLa then Hungarian');
assert(stageFlags(exactProfile, {freePositionIcons: true},
    {operationFlags: {iconSizeChanged: true}, iconSizeDirection: 'increased'}).join() === 'true,false,false,false',
'A return to reference geometry and grid should restore freeform positions');
assert(stageFlags(exactProfile, {freePositionIcons: false},
    {operationFlags: {iconSizeChanged: true}, iconSizeDirection: 'decreased'}).join() === 'true,false,false,false',
'A return to a snapped reference grid should restore positions');
assert(stageFlags(changedGrid, {freePositionIcons: false},
    {operationFlags: {iconSizeChanged: true}, iconSizeDirection: 'increased'}).join() === 'true,false,true,true',
'An icon-size change away from the reference grid should refine and assign');

const marginRequest = {
    operationFlags: {
        redisplay: true, gridschanged: true,
        marginsChanged: true,
    },
    geometryTransition: {
        previous: {monitorsByIndex: {2: {reportedMargins: {left: 10}}}},
        current: {monitorsByIndex: {2: {reportedMargins: {left: 20}}}},
        changes: {profileChanged: false},
    },
};
assert(stageFlags(exactProfile, {freePositionIcons: false}, marginRequest).join() ===
    'false,true,false,false',
'Same-size origin change should request affine translation only');
const changedArea = JSON.parse(JSON.stringify(exactProfile));
changedArea.monitors.m0.usableWidth += 60;
assert(stageFlags(changedArea, {freePositionIcons: false}, marginRequest).join() ===
    'false,true,false,false', 'Matching grid counts should map margins without refinement');
const changedAreaAndGrid = JSON.parse(JSON.stringify(changedArea));
changedAreaAndGrid.monitors.m0.grid.columnCount++;
assert(stageFlags(changedAreaAndGrid, {freePositionIcons: false}, marginRequest).join() ===
    'false,true,true,true', 'Changed grid counts should request refinement and assignment');
const changedAreaWithoutGrid = JSON.parse(JSON.stringify(changedArea));
delete changedAreaWithoutGrid.monitors.m0.grid;
assert(stageFlags(changedAreaWithoutGrid, {freePositionIcons: false}, marginRequest).join() ===
    'false,true,true,true', 'Missing grid facts should retain the refinement fallback');
const combinedGeometryRequest = {
    ...marginRequest,
    operationFlags: {...marginRequest.operationFlags, monitorschanged: true},
};
assert(stageFlags(changedArea, {freePositionIcons: false}, combinedGeometryRequest).join() ===
    'false,true,true,true', 'A simultaneous monitor change must retain large-change refinement');
print('Saved mode, grid counts, footprint and margin changes select stage flags');

// Check stage choices across simultaneous reasons, including restoration when
// an icon-size change returns to the reference grid.
for (let mask = 0; mask < 2048; mask++) {
    const bit = index => Boolean(mask & (1 << index));
    const hasReference = bit(0);
    const hasSource = bit(1);
    const marginsChanged = bit(2);
    const profileChanged = bit(3);
    const snapToGrid = bit(4);
    const iconSizeChanged = bit(5);
    const savedGridMatches = bit(6);
    const usableAreaMatches = bit(7);
    const freePositionIcons = bit(8);
    const snappedToGrid = bit(9);
    const layoutNeeded = bit(10);
    const unseen = !hasReference && hasSource;
    const reference = hasReference ? {snappedToGrid} : null;
    const operationFlags = {marginsChanged, snapToGrid, iconSizeChanged};
    const actual = selector._selectLayoutPipelineStages({
        operationFlags, preferences: {freePositionIcons},
        layoutChangeFacts: {
            marginsChanged, monitorProfileChanged: profileChanged,
            iconSizeChanged, destinationNeedsSourceAdaptation: unseen,
            referenceUsableAreaMatches: usableAreaMatches,
            referenceGridCountsMatch: savedGridMatches,
        },
        layoutRequested: true, layoutNeeded, sourceLayout: hasSource ? {} : null,
        currentProfileLayout: reference,
        savedLayoutMatchesTargetGrid: savedGridMatches,
    });
    const expectedAffine = layoutNeeded && hasSource && (unseen ||
        marginsChanged && hasReference && !profileChanged ||
        hasReference && !snapToGrid && !savedGridMatches && !usableAreaMatches);
    const restoresReferenceGrid = iconSizeChanged && hasReference &&
        savedGridMatches && usableAreaMatches && !profileChanged;
    const expectedCola = layoutNeeded && hasSource &&
        (unseen || iconSizeChanged && !restoresReferenceGrid || !savedGridMatches);
    const expectedHungarian = layoutNeeded && !freePositionIcons &&
        (snapToGrid || iconSizeChanged && !restoresReferenceGrid ||
            !reference?.snappedToGrid || !savedGridMatches);
    assert(actual.applyAffine === Boolean(expectedAffine) &&
        actual.applyWebCola === Boolean(expectedCola) &&
        actual.applyHungarian === Boolean(expectedHungarian) &&
        actual.restorePositions === (!expectedAffine && !snapToGrid),
    `Unexpected stage selection for combination ${mask}`);
}
print('Transition cases select stages for combined changes');

// The flag is only a pipeline decision; reconciliation does not use it yet.
selector._rememberedLayouts = new Map([['target', exactProfile]]);
const rewriteFlag = (request, prefs = {freePositionIcons: true}) =>
    selector.selectLayoutAdaptations(request, [desktop], prefs)
        .operationFlags.skipAutomaticReferenceRewrite;
assert(rewriteFlag(marginRequest) && rewriteFlag({
    operationFlags: {iconSizeChanged: true}, iconSizeDirection: 'decreased',
}), 'Automatic adaptations should identify an existing reference to preserve');
assert(!rewriteFlag({operationFlags: {initialRead: true}}) &&
    !rewriteFlag({operationFlags: {snapToGrid: true}}, {freePositionIcons: false}) &&
    !rewriteFlag(marginRequest, {keepArranged: true}),
'Ordinary restores and explicit arrangement paths should not skip reference writes');
selector._rememberedLayouts = new Map([['source', exactProfile]]);
selector._profileTransition = {
    requiresTransformation: true, source: {profileKey: 'source'},
};
assert(!rewriteFlag({operationFlags: {initialRead: true}}),
    'An unseen destination must be allowed to establish its reference');
selector._profileTransition = {requiresTransformation: false};
print('Pipeline identifies automatic reference rewrites without changing reconciliation');

// Named facts describe changes without changing the existing stage selection.
selector._rememberedLayouts = new Map([['target', changedArea]]);
let described = selector.selectLayoutAdaptations(marginRequest, [desktop],
    {freePositionIcons: true}).layoutChangeFacts;
assert(described.marginsChanged && described.gridGeometryChanged &&
    !described.monitorGeometryChanged && described.destinationProfileIsRemembered &&
    !described.monitorProfileChanged && described.iconsUseFreePositions &&
    described.referenceUsableAreaMatches === false &&
    described.referenceGridCountsMatch === true,
'A margin resize must distinguish usable-area changes from matching grid counts');

selector._rememberedLayouts = new Map([['target', changedGrid]]);
described = selector.selectLayoutAdaptations({
    operationFlags: {iconSizeChanged: true, monitorschanged: true},
    iconSizeDirection: 'increased',
    geometryTransition: {changes: {profileChanged: true}},
}, [desktop], {keepStacked: true}).layoutChangeFacts;
assert(described.iconSizeChanged && described.monitorGeometryChanged &&
    described.monitorProfileChanged && described.keepIconsStacked &&
    described.iconSizeDirection === 'increased' &&
    described.referenceGridCountsMatch === false &&
    described.referenceUsableAreaMatches === true,
'Combined reasons and changed grid counts must remain independently visible');

const preferencesFile = Gio.File.new_for_uri(import.meta.url)
    .get_parent().get_parent().get_child('app/preferences.js');
const [, preferencesBytes] = preferencesFile.load_contents(null);
const preferencesSource = new TextDecoder().decode(preferencesBytes);
const classifyMethod = preferencesSource.match(
    / {4}_classifyIconSizeChange\([\s\S]*?(?=\n {4}\/\/ Monitoring)/
)[0].trim().replace('_classifyIconSizeChange', 'function');
const classifyIconSizeChange = new Function(`return (${classifyMethod});`)()
    .bind({_Enums: {ICON_SIZE: {tiny: 36, small: 48, standard: 64, large: 96}}});

for (const previous of [36, 48, 64, 96]) {
    for (const current of [36, 48, 64, 96]) {
        const direction = classifyIconSizeChange(previous, current);
        if (previous === current) {
            assert(direction === null, 'Repeated icon size should not request a layout');
            continue;
        }
        const request = {
            operationFlags: {iconSizeChanged: true}, iconSizeDirection: direction,
        };
        const selected = selector.selectLayoutAdaptations(request, [desktop], {});
        assert(direction === (current > previous ? 'increased' : 'decreased') &&
            selected.layoutChangeFacts.iconSizeDirection === direction &&
            selected.operationFlags.applyWebCola,
        'Each icon-size transition must preserve its direction and stage selection');
    }
}
described = selector.selectLayoutAdaptations({
    operationFlags: {}, iconSizeDirection: 'increased',
}, [desktop], {}).layoutChangeFacts;
assert(described.iconSizeDirection === null,
    'An icon-size direction must not be reported without a size-change request');
for (const invalid of [undefined, null, 0, 37, NaN]) {
    let threw = false;
    try {
        classifyIconSizeChange(64, invalid);
    } catch (_) {
        threw = true;
    }
    assert(threw, 'Invalid icon sizes must be rejected at the settings boundary');
}
for (const direction of [undefined, 'unknown', 'unchanged']) {
    let threw = false;
    try {
        selector.selectLayoutAdaptations({
            operationFlags: {iconSizeChanged: true}, iconSizeDirection: direction,
        }, [desktop], {});
    } catch (_) {
        threw = true;
    }
    assert(threw, 'A size change must have a valid direction');
}

const unknownGrid = JSON.parse(JSON.stringify(exactProfile));
delete unknownGrid.monitors.m0.grid;
selector._rememberedLayouts = new Map([['target', unknownGrid]]);
described = selector.selectLayoutAdaptations({operationFlags: {initialRead: true}},
    [desktop], {}).layoutChangeFacts;
assert(described.initialRead && described.referenceGridCountsMatch === null,
    'A missing saved grid must be reported as unknown');
selector._rememberedLayouts = new Map();
described = selector.selectLayoutAdaptations({operationFlags: {initialRead: true}},
    [desktop], {}).layoutChangeFacts;
assert(!described.destinationProfileIsRemembered &&
    described.referenceGridCountsMatch === null &&
    described.referenceUsableAreaMatches === null,
'A missing reference must not claim a geometry match or change');
print('Named change facts distinguish request reasons and reference geometry');

assert(stageFlags(exactProfile, {freePositionIcons: false},
    {operationFlags: {unstack: true}}).join() === 'true,false,false,false',
'Unstacking an exact grid layout should restore without reassignment');
assert(stageFlags({...exactProfile, snappedToGrid: false},
    {freePositionIcons: false}, {operationFlags: {unstack: true}}).join() ===
    'true,false,false,true',
'Unstacking a freeform layout in grid mode should request Hungarian');
assert(stageFlags(exactProfile, {freePositionIcons: true},
    {operationFlags: {unstack: true}}).join() === 'true,false,false,false',
'Current freeform preference should skip Hungarian on unstack');
assert(stageFlags(exactProfile, {freePositionIcons: false, keepArranged: true},
    {operationFlags: {unstack: true}}).join() === 'true,false,false,false',
'Keep Arranged should retain its sort path on unstack');
print('Unstack preparation follows current preferences and saved grid facts');

for (const geometryTransition of [{}, marginRequest.geometryTransition]) {
    assert(stageFlags(exactProfile, {freePositionIcons: false},
        {geometryTransition}).join() === 'false,false,false,false',
    'Geometry data alone should not request layout work');
}
print('Geometry snapshots require explicit triggering flags');

// Adaptation sources resolve current memory rather than retained snapshots.
const oldSource = {revision: 'old'};
const latestSource = {
    revision: 'latest', monitors: {m0: currentMonitor},
};
selector._profileTransition = {
    requiresTransformation: true,
    source: {profileKey: 'source', layout: oldSource},
};
selector._rememberedLayouts = new Map([['source', latestSource]]);
assert(selector.selectLayoutAdaptations({operationFlags: {initialRead: true}},
    [], {freePositionIcons: true}).sourceLayout === latestSource,
'Unseen destination used a stale source snapshot');
selector._rememberedLayouts.set('target', exactProfile);
assert(selector.selectLayoutAdaptations({operationFlags: {initialRead: true}},
    [], {freePositionIcons: true}).sourceLayout === exactProfile,
'Existing destination did not select its current remembered layout');
print('Adaptation source selection resolves latest source or destination memory');

// Old profiles can have saved margins unlike today's target, even when the
// current transition reports only a profile switch (or startup/unstack).
for (const freePositionIcons of [false, true]) {
    for (const reason of ['startup', 'profile-return', 'unstack']) {
        const restoreManager = Object.create(LayoutManager.prototype);
        const savedProfile = {
            snappedToGrid: true,
            monitors: {
                m0: {
                    ...currentMonitor,
                    usableWidth: 540, usableHeight: 360,
                    grid: {columnCount: 2, rowCount: 1},
                },
            },
            placements: {
                icons: {
                    remembered: {monitor: 'm0', x: 270, y: 180},
                }, widgets: {},
            },
        };
        restoreManager._currentMonitorConfiguration = {
            key: 'target', monitors: [currentMonitor],
        };
        restoreManager._rememberedLayouts = new Map([['target', savedProfile]]);
        restoreManager._gridGeometries = manager._gridGeometries;
        restoreManager._profileTransition = {
            source: null, requiresTransformation: false,
        };
        const target = {
            ...desktop,
            setNormalizedCoordinates: (x, y) => [x * 600, y * 400],
        };
        const icon = {
            uri: 'remembered', dropCoordinates: null,
            get savedCoordinates() {
                return this._saved;
            },
            set savedCoordinates(value) {
                this._saved = value?.slice(0, 2) ?? null;
                this._normalCoordinates = value?.slice(2, 4) ?? null;
                this._monitorIndex = value?.[4] ?? null;
            },
            set temporarySavedPosition(value) {
                this._saved = value;
            },
        };
        icon.savedCoordinates = reason === 'startup'
            ? null : [9999, 9999, 0.9, 0.9, 99];
        restoreManager._sortFilesByCurrentPosition = () => {};
        const events = [];
        restoreManager._refineAffineLayout = (items, source) => {
            assert(source === savedProfile &&
                items[0].savedCoordinates.join() === '-200,400' &&
                items[0]._monitorIndex === target.monitorIndex,
            'WebCoLa did not receive mapped destination-profile positions');
            events.push('webcola');
        };
        restoreManager._snapFilePositionsToGrid = () => events.push('hungarian');
        restoreManager._hasAvailableCell = () => true;
        restoreManager._placeIconOnDesktop = () => {
            events.push('place');
            return true;
        };
        let operationFlags;

        if (reason === 'startup') {
            operationFlags = {initialRead: true};
        } else if (reason === 'unstack') {
            operationFlags = {unstack: true};
        } else {
            operationFlags = {
                redisplay: true, monitorschanged: true, gridschanged: true,
            };
        }
        const request = restoreManager.selectLayoutAdaptations({operationFlags},
            [target], {freePositionIcons});
        assert(request.operationFlags.applyAffine &&
            !request.operationFlags.restorePositions,
        'Old usable dimensions incorrectly selected exact restoration');
        restoreManager.placeFilesOnDesktop([icon], {
            ...request,
            desktops: [target], primaryMonitorIndex: target.monitorIndex,
            preferences: {freePositionIcons},
        });
        assert(events.join() === (freePositionIcons
            ? 'webcola,place' : 'webcola,hungarian,place'),
        'Known-profile adaptation stages ran in the wrong order');
        assert(savedProfile.placements.icons.remembered.x === 270,
            'Profile restoration mutated its saved source');
    }
}
print('Startup, profile return and unstack map old usable areas before refinement');
