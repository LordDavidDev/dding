// Run from repository root: gjs -m tests/layout-monitor-policy.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Unmodified policies retained as the behavior oracle.
const originalMethods = {
    _getPreferredDisplayDesktop() {
        if (!this._desktops.length)
            return null;

        if (this._desktops.length === 1)
            return this._desktops[0];

        if (!this._Prefs.showOnSecondaryMonitor &&
            this._primaryMonitorIndex !== null) {
            return this._desktops.filter(d => {
                return d.monitorIndex === this._primaryMonitorIndex;
            })[0];
        }

        const tempDesktops = this._desktops.filter((desktop, index) =>
            index !== this._primaryMonitorIndex
        );

        if (this._desktops.length > 1) {
            if (tempDesktops.length === 1)
                return tempDesktops[0];

            // Positional algorithms here depending on new geomertry
            // of the placed monitors, -FIX ME- currently rudimentary
            // only going by position in the index, not by placement geometry.

            if (tempDesktops.length <= this._primaryMonitorIndex)
                return tempDesktops[0];
            else
                return tempDesktops[tempDesktops.length - 1];
        }

        // Catch All if everything fails
        return this._desktops[0];
    },

    getClosestDesktop(itempositionX) {
        let closestDesktop = null;
        let closestDistance = 100000000000;

        for (let desktop of this._desktops) {
            if (!desktop.isAvailable())
                continue;

            const distance = desktop.getDistance(itempositionX);

            if (distance < closestDistance) {
                closestDesktop = desktop;
                closestDistance = distance;
            }
        }

        return closestDesktop;
    }
};

const [, sourceBytes] = Gio.File.new_for_path('app/windowManager.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const delegateSource = ['_getPreferredDisplayDesktop']
    .map(name => {
        const start = source.indexOf(`    ${name}(`);
        const end = source.indexOf('\n    }', start) + '\n    }'.length;
        return source.slice(start, end);
    }).join(',\n');
const delegates = new Function(`return ({${delegateSource}});`)();
const layoutManager = Object.create(LayoutManager.prototype);
// Exercise selection policy with controlled distances; real geometry below.
layoutManager._getDesktopDistance = (desktop, x) => desktop.getDistance(x);
let comparisons = 0;

for (let monitorCount = 0; monitorCount <= 4; monitorCount++) {
    for (const reverseEnumeration of [false, true]) {
        for (let availabilityMask = 0;
            availabilityMask < 2 ** monitorCount; availabilityMask++) {
            for (const distanceMode of ['normal', 'tie', 'cap', 'invalid']) {
                for (const primaryIndex of [
                    null, undefined, -1, 0, 1, 2, 3, 9,
                ]) {
                    for (const secondary of [false, true]) {
                        layoutManager._hasAvailableCell = index =>
                            !!(availabilityMask & (1 << index));
                        const originalCalls = [];
                        const migratedCalls = [];
                        const surfaces = calls => Array.from(
                            {length: monitorCount}, (_, arrayIndex) => {
                                const monitorIndex = reverseEnumeration
                                    ? monitorCount - arrayIndex - 1
                                    : arrayIndex;
                                return {
                                    monitorIndex, index: arrayIndex,
                                    isAvailable: () => !!(availabilityMask &
                                        (1 << arrayIndex)),
                                    getDistance: x => {
                                        calls.push([monitorIndex, x]);

                                        if (distanceMode === 'tie')
                                            return 100;

                                        if (distanceMode === 'cap')
                                            return 100000000000;

                                        if (distanceMode === 'invalid')
                                            return arrayIndex % 2 ? Infinity
                                                : NaN;

                                        return Math.pow(x - monitorIndex * 500,
                                            2);
                                    },
                                };
                            }
                        );
                        const original = {
                            ...originalMethods,
                            _desktops: surfaces(originalCalls),
                            _primaryMonitorIndex: primaryIndex,
                            _Prefs: {showOnSecondaryMonitor: secondary},
                        };
                        const migrated = {
                            ...delegates,
                            _desktopManager: {layoutManager},
                            _desktops: surfaces(migratedCalls),
                            _primaryMonitorIndex: primaryIndex,
                            _Prefs: {showOnSecondaryMonitor: secondary},
                        };
                        const expected =
                            original._getPreferredDisplayDesktop();
                        const actual = migrated._getPreferredDisplayDesktop();

                        if (expected?.monitorIndex !== actual?.monitorIndex ||
                            (expected === null) !== (actual === null))
                            throw new Error('Preferred monitor changed');

                        comparisons++;

                        for (const x of [-20, 0, 500]) {
                            const expectedClosest =
                                original.getClosestDesktop(x);
                            const actualClosest =
                                layoutManager._getClosestDesktop(migrated._desktops, x);

                            if (expectedClosest?.monitorIndex !==
                                actualClosest?.monitorIndex ||
                                (expectedClosest === null) !==
                                (actualClosest === null))
                                throw new Error('Fallback monitor changed');

                            comparisons++;
                        }

                        if (JSON.stringify(originalCalls) !==
                            JSON.stringify(migratedCalls))
                            throw new Error('Distance query order changed');

                    }
                }
            }
        }
    }
}
print(`${comparisons} monitor preferences and fallback comparisons passed`);

// Geometry metric matches the former DesktopGrid calculation exactly.
const geometryManager = Object.create(LayoutManager.prototype);
for (const geometryScale of [1, 1.25, 1.5, 2]) {
    for (const origin of [-1920, 0, 2560]) {
        const width = Math.floor(1921 / geometryScale);
        const height = Math.floor(1081 / geometryScale);
        const surface = {
            geometryScale,
            windowGlobalRectangle: {x: origin, y: -300, width, height},
        };

        for (const positionX of [-2000, 0, 500, 3000]) {
            const centerX = origin + width * geometryScale / 2;
            const centerY = -300 + height * geometryScale / 2;
            const expected = Math.pow(positionX - centerX, 2) +
                Math.pow(positionX - centerY, 2);
            const actual = geometryManager._getDesktopDistance(
                surface, positionX
            );

            if (actual !== expected)
                throw new Error('Surface distance metric changed');

        }
    }
}
print('Surface distance preserves scaling, rounding and negative origins');
