// Run: gjs -m tests/layout-stacked-pipeline.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

function icon(uri) {
    return {
        uri, dropCoordinates: null, _savedCoordinates: [9999, 9999],
        get savedCoordinates() {
            return this._savedCoordinates;
        },
        set savedCoordinates(value) {
            this._savedCoordinates = value?.slice(0, 2) ?? null;
            this._normalCoordinates = value?.slice(2, 4) ?? null;
            this._monitorIndex = value?.[4] ?? null;
        },
        set temporarySavedPosition(value) {
            this._savedCoordinates = value;
        },
        set temporaryMonitorIndex(value) {
            this._monitorIndex = value;
        },
        get x() {
            return this._savedCoordinates?.[0] ?? 0;
        },
        get y() {
            return this._savedCoordinates?.[1] ?? 0;
        },
    };
}

const member = {
    connector: 'DP-1', vendor: 'Vendor', product: 'Panel',
    serial: 'panel-123',
};
const desktop = {
    index: 0, monitorIndex: 7, elementSpacing: 2,
    normalizedWidth: 800, normalizedHeight: 600,
    coordinatesLocalToGlobal: (x, y) => [x + 100, y + 40],
    coordinatesGlobalToLocal: (x, y) => [x - 100, y - 40],
    getNormalizedCoordinates: (x, y) => [x / 800, y / 600],
    setNormalizedCoordinates: (x, y) => [x * 800, y * 600],
    exportIconPlacements(records) {
        return Object.fromEntries(records.filter(record =>
            record.savedCoordinates !== null
        ).map(record => [record.uri, {
            x: record.savedCoordinates[0] - 100,
            y: record.savedCoordinates[1] - 40,
        }]));
    },
};

for (const unseen of [false, true]) {
    for (const freePositionIcons of [false, true]) {
        const manager = Object.create(LayoutManager.prototype);
        manager._namespace = 'desktop';
        manager._lastActiveProfileKeysByNamespace = {};
        manager._queueSave = () => {};
        manager._gridGeometries = new Map([[0, {
            width: 800, height: 600, cellWidth: 100, cellHeight: 100,
            columnCount: 8, rowCount: 6,
        }]]);
        const monitor = {
            members: [member], width: 1000, height: 800,
            usableWidth: 1000, usableHeight: 800,
            grid: {columnCount: 10, rowCount: 8},
        };
        const source = {
            key: 'old', namespace: 'desktop', snappedToGrid: true,
            monitors: {m0: monitor}, placements: {
                icons: {
                    a: {monitor: 'm0', x: 300, y: 300, authority: 'user'},
                    b: {monitor: 'm0', x: 400, y: 300, authority: 'baseline'},
                },
                widgets: {
                    w: {
                        monitor: 'm0', x: -100, y: 200,
                        width: 200, height: 100, authority: 'established',
                    },
                },
            },
        };
        const beforeSource = JSON.stringify(source);
        const key = unseen ? 'new' : 'old';
        manager._rememberedLayouts = new Map([['old', source]]);
        manager._currentMonitorConfiguration = {
            key,
            monitors: [{
                ...monitor, monitorIndex: 7,
                width: unseen ? 1600 : 1000,
            }],
        };
        manager._profileTransition = {
            requiresTransformation: unseen,
            source: {profileKey: 'old', layout: source},
        };
        const preferences = {
            keepStacked: true, keepArranged: false,
            freePositionIcons, startCorner: [false, false],
        };
        const request = {operationFlags: {redisplay: true}};
        const selected = manager.selectLayoutAdaptations(
            request, [desktop], preferences
        );
        const ordinary = manager.selectLayoutAdaptations(
            request, [desktop], {...preferences, keepStacked: false}
        );
        assert(JSON.stringify(selected.operationFlags) ===
            JSON.stringify(ordinary.operationFlags),
        'Stacked mode selected different adaptation stages');
        const stackedOverArranged = manager.selectLayoutAdaptations(
            request, [desktop], {...preferences, keepArranged: true}
        );
        assert(JSON.stringify(stackedOverArranged.operationFlags) ===
            JSON.stringify(selected.operationFlags),
        'Retained Keep Arranged preference disabled stacked adaptation');
        assert(selected.operationFlags.applyAffine &&
            selected.operationFlags.applyWebCola &&
            selected.operationFlags.applyHungarian === !freePositionIcons,
        'Changed/unseen surface skipped a required coordinate stage');
        const context = {
            ...selected, desktops: [desktop], preferences,
            primaryMonitorIndex: 7,
        };
        const ordinaryFiles = ['a', 'b', 'new-arrival'].map(icon);
        manager._adaptIconPositions(ordinaryFiles, context, desktop);
        const stackedFiles = ['a', 'b', 'new-arrival'].map(icon);
        const positions = manager.prepareStackedIconPositions(
            stackedFiles, context
        );
        const byUri = Object.fromEntries(positions.map(position =>
            [position.uri, position.savedCoordinates]));
        assert(positions.length === 2 &&
            stackedFiles.find(file => file.uri === 'new-arrival')
                .savedCoordinates === null,
        'Undropped arrival acquired an individual stack position');
        for (const file of ordinaryFiles.filter(item => item.uri !==
            'new-arrival')) {
            assert(JSON.stringify(byUri[file.uri]) ===
                JSON.stringify(file.savedCoordinates),
            'Hidden coordinates did not use the ordinary pipeline');
        }

        // Stack construction is free to replace runtime positions afterwards.
        for (const file of stackedFiles)
            file.temporarySavedPosition = [9999, 9999];
        const widgets = manager.createWidgetAffinePlacements(
            [desktop], selected.sourceLayout, selected.sourceMonitorIndices
        );
        const snapshot = manager.captureLayout(
            [desktop], widgets, positions, false, [], !freePositionIcons
        );
        manager.rememberAdaptedLayout(snapshot);
        const saved = manager.rememberedLayout;
        assert(saved.monitors.m0.usableWidth === 800 &&
            saved.placements.widgets.w.x === -80,
        'Stacked widget coordinates and geometry were not saved together');
        assert(saved.placements.icons.a.x === byUri.a[0] - 100 &&
            !Object.hasOwn(saved.placements.icons, 'new-arrival') &&
            JSON.stringify(source) === beforeSource,
        'Stack presentation or new arrivals corrupted profile memory');

        // An explicit widget move now reconciles against matching geometry.
        manager.reconcileLayout({
            ...snapshot, placements: {
                ...snapshot.placements,
                widgets: {w: {...snapshot.placements.widgets.w, x: -60}},
            },
        }, [], ['w']);
        assert(manager.rememberedLayout.placements.widgets.w.x === -60,
            'Explicit widget move failed after stacked adaptation');
        const unstack = manager.selectLayoutAdaptations(
            {operationFlags: {unstack: true}}, [desktop],
            {...preferences, keepStacked: false}
        );
        assert(unstack.operationFlags.restorePositions &&
            !unstack.operationFlags.applyAffine &&
            !unstack.operationFlags.applyWebCola &&
            !unstack.operationFlags.applyHungarian,
        'Unstack repeated adaptation of an already-current profile');

        // An explicit target drop overrides an older adaptation source.
        const dropSnapshot = {
            ...snapshot, placements: {
                ...snapshot.placements,
                icons: {dropped: {monitor: 'm0', x: 140, y: 160}},
            },
        };
        manager.reconcileLayout(dropSnapshot, ['dropped']);
        const dropped = icon('dropped');
        dropped.pendingPlacementReason = 'user-drop';
        const dropPositions = manager.prepareStackedIconPositions(
            [icon('a'), dropped, icon('new-arrival')], context
        );
        assert(JSON.stringify(dropPositions.find(position =>
            position.uri === 'dropped').savedCoordinates) === '[240,200]',
        'Source adaptation overwrote an explicit target drop');
    }
}
print('Stacked and ordinary stages agree; widget edits and unstack passed');
