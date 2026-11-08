// Run: gjs -m tests/layout-drag-snapping.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

const [, sourceBytes] = Gio.File.new_for_path('app/desktopGrid.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const start = source.indexOf('    receiveMotion(');
const end = source.indexOf('\n    }', start) + 6;
const gridMethods = new Function(
    `return ({${source.slice(start, end)}});`
)();
const layoutManager = Object.create(LayoutManager.prototype);
layoutManager._gridGeometries = new Map();
let comparisons = 0;

function assertCoordinates(actual, expected) {
    if (!actual.every((coordinate, index) =>
        Object.is(coordinate, expected[index])))
        throw new Error(`Drag snapping differs: ${actual} / ${expected}`);
}

for (const [cellWidth, cellHeight] of [
    [80, 100], [83, 97], [0, 0], [Infinity, NaN],
]) {
    layoutManager._gridGeometries.set(3, {cellWidth, cellHeight});

    for (const localX of [-101, -0.5, -0, 0, 79.9, 80, 5000]) {
        for (const localY of [-100, -0, 0, 97, 100.5, 8000]) {
            const expectedLocal = [
                cellWidth * Math.floor(localX / cellWidth),
                cellHeight * Math.floor(localY / cellHeight),
            ];
            assertCoordinates(layoutManager.snapDragPosition(
                3, localX, localY
            ), expectedLocal);

            for (const global of [false, true]) {
                const events = [];
                const grid = {
                    _desktopIndex: 3,
                    _desktopManager: {layoutManager},
                    coordinatesLocalToGlobal(x, y) {
                        events.push([x, y]);
                        return [x + 123, y - 456];
                    },
                    _dragManager: {
                        onDragMotion(x, y) { events.push([x, y]); },
                    },
                };
                gridMethods.receiveMotion.call(grid, localX, localY, global);

                if (global) {
                    // Preserve the original global-input branch verbatim:
                    // it forwards undefined values without a conversion.
                    if (events.length !== 1)
                        throw new Error('Global motion converted coordinates');

                    assertCoordinates(events[0], [undefined, undefined]);
                } else {
                    if (events.length !== 2)
                        throw new Error('Local motion lost its conversion');

                    assertCoordinates(events[0], expectedLocal);
                    assertCoordinates(events[1], [
                        expectedLocal[0] + 123, expectedLocal[1] - 456,
                    ]);
                }

                comparisons++;
            }
        }
    }
}

print(`Passed ${comparisons} drag snapping and forwarding comparisons`);
