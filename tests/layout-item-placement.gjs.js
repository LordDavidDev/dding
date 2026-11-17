// Run from repository root: gjs -m tests/layout-item-placement.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

const [, sourceBytes] = Gio.File.new_for_path('app/desktopGrid.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const methodSource = ['applyIconPlacement'].map(name => {
    const start = source.indexOf(`    ${name}(`);
    const end = source.indexOf('\n    }', start) + '\n    }'.length;
    return source.slice(start, end);
}).join(',\n');
const gridMethods = new Function(`return ({${methodSource}});`)();
const manager = Object.create(LayoutManager.prototype);
manager._gridGeometries = new Map([[0, {
    width: 301, height: 203, columnCount: 3, rowCount: 2,
    cellWidth: 100, cellHeight: 101,
}]]);

// Exercise calculation -> application with shared occupancy between items.
manager._gridOccupancy = new Map();
const renderedPositions = new Map();
const desktop = {
    ...gridMethods, index: 0, _desktopIndex: 0,
    _monitor: 5, elementSpacing: 2,
    _fileItems: new Map(), gridGlobalRectangle: {x: 500, y: 300},
    _container: {
        put(item, x, y) {
            renderedPositions.set(item, [x, y]);
        },
    },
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
    get savedCoordinates() {
        return this._position;
    },
    set savedCoordinates(value) {
        this._position = value.slice(0, 2);
    },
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
        rejectedItem.iconCannotBeShown = () => {
            hidden++;
        };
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
        key, snappedToGrid: true, monitors: {
            m0: {
                ...monitor, usableWidth: width,
                usableHeight: 203, grid: {
                    columnCount: Math.floor(width / 100),
                    rowCount: 2,
                },
            },
        },
        placements: {
            icons: {
                returning: {monitor: 'm0', x: width - 99, y: 103},
            }, widgets: {},
        },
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
        ...manager.selectLayoutAdaptations({
            operationFlags: {
                redisplay: true, monitorschanged: true, gridschanged: true,
            },
        }, [returningDesktop], {...preferences, freePositionIcons: false}),
    });

    if (JSON.stringify(renderedPositions.get(returningItem.container)) !==
        JSON.stringify([width - 99, 103]))
        throw new Error('Resolution return did not restore remembered position');
}
print('Resolution A-B-A restores positions after geometry preparation');
