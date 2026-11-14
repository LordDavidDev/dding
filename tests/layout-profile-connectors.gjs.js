// Run from the repository root: gjs -m tests/layout-profile-connectors.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const emptyState = {
    version: 2, profiles: [], lastActiveProfileKeysByNamespace: {},
};
const laptop = {
    connector: 'eDP-1', vendor: 'SDC', product: 'Panel', serial: '0x00000000',
};
const samsung = {
    connector: 'DP-2', vendor: 'SAM', product: 'LS27A600U', serial: 'HCJTB13490',
};
let savedState = emptyState;
const utilities = {
    getLayoutsStateFile: () => 'memory-layouts.json',
    readJsonFile: () => Promise.resolve(savedState),
    writeJsonFile: (_file, state) => {
        savedState = state;
        return Promise.resolve();
    },
};

function configure(manager, connector = 'DP-2', width = 2560,
    serial = samsung.serial) {
    manager.setNamespace('file:///desktop');
    manager.updateMonitorConfiguration([
        {monitorIndex: 8, width: 1920, height: 1080, scaleFactor: 1},
        {monitorIndex: 2, width, height: 1440, scaleFactor: 1},
    ], {8: [laptop], 2: [{...samsung, connector, serial}]});
}

function desktops(width = 2560) {
    return [
        {monitorIndex: 8, normalizedWidth: 1920, normalizedHeight: 1080},
        {monitorIndex: 2, normalizedWidth: width, normalizedHeight: 1440},
    ].map(surface => ({
        ...surface,
        exportIconPlacements: () => ({
            [`file:///icon-${surface.monitorIndex}`]: {x: 100, y: 200},
        }),
    }));
}

function remember(manager, width = 2560) {
    const snapshot = manager.captureLayout(desktops(width), {
        widget: {monitorIndex: 2, x: 300, y: 400, width: 200, height: 100},
    });
    manager.rememberAdaptedLayout(snapshot);
    return manager.rememberedLayout;
}

const manager = new LayoutManager(utilities);
await manager.waitForProfiles();
configure(manager);
const displayPortLayout = remember(manager);

// The source is now laptop-only. Restoration must search saved configurations,
// rather than adapt the latest source when the same Samsung returns via HDMI.
manager.updateMonitorConfiguration([
    {monitorIndex: 8, width: 1920, height: 1080, scaleFactor: 1},
], {8: [laptop]});
manager.rememberAdaptedLayout(manager.captureLayout(desktops().slice(0, 1), {}));
const profileCount = manager._profiles.size;
configure(manager, 'HDMI-1');
assert(manager.rememberedLayout === displayPortLayout &&
    !manager.profileTransition.requiresTransformation,
'HDMI did not select the saved DisplayPort arrangement');
assert(manager._profiles.size === profileCount,
    'Connector change registered a duplicate profile');
assert(manager._currentMonitorConfiguration.monitors[1]
    .members[0].connector === 'HDMI-1',
'Profile selection replaced the live connector');
const plan = manager.createRestorePlan(desktops());
assert(plan.icons['file:///icon-2'].monitorIndex === 2 &&
    plan.widgets.widget.monitorIndex === 2,
'Connector-independent restoration lost icon or widget ownership');
assert(manager._savedLayoutMatchesTargetUsableArea(
    displayPortLayout, desktops()), 'Connector change invalidated usable area');

// Reordering and renumbering the logical monitors must preserve ownership.
manager.updateMonitorConfiguration([
    {monitorIndex: 4, width: 2560, height: 1440, scaleFactor: 1},
    {monitorIndex: 9, width: 1920, height: 1080, scaleFactor: 1},
], {4: [{...samsung, connector: 'HDMI-1'}], 9: [laptop]});
const renumberedDesktops = desktops().map(surface => ({
    ...surface, monitorIndex: surface.monitorIndex === 2 ? 4 : 9,
}));
const renumberedPlan = manager.createRestorePlan(renumberedDesktops);
assert(renumberedPlan.icons['file:///icon-2'].monitorIndex === 4 &&
    renumberedPlan.widgets.widget.monitorIndex === 4 &&
    renumberedPlan.icons['file:///icon-8'].monitorIndex === 9,
'Renumbering changed physical ownership after a connector swap');
const renumberedSnapshot = manager.captureLayout(renumberedDesktops, {});
for (const position of Object.values(renumberedSnapshot.placements.icons))
    position.authority = 'baseline';
manager._validateSavedState({
    version: 2, profiles: [renumberedSnapshot],
    lastActiveProfileKeysByNamespace: {},
});
configure(manager, 'HDMI-1');

// Capture, manual edits, adaptation acceptance and disk validation must all
// retain a coherent saved key, even though the live connector has changed.
const edited = manager.captureLayout(desktops(), {});
edited.placements.icons['file:///icon-2'].x = 450;
manager.reconcileLayout(edited, ['file:///icon-2']);
assert(manager.rememberedLayout.placements.icons['file:///icon-2'].x === 450,
    'HDMI edit failed to update the shared saved profile');
manager.rememberAdaptedLayout(manager.captureLayout(desktops(), {}));
await manager._savePendingProfiles();
manager._validateSavedState(savedState);

// Geometry can arrive before disk loading. Do not retain its provisional
// HDMI profile alongside the restored DisplayPort profile after readiness.
const restarted = new LayoutManager(utilities);
configure(restarted, 'HDMI-1');
await restarted.waitForProfiles();
assert(restarted.rememberedLayout.key === displayPortLayout.key &&
    restarted._profiles.size === profileCount,
'Startup did not resolve loaded connector-independent memory');
remember(restarted);
await restarted._savePendingProfiles();
restarted._validateSavedState(savedState);

configure(manager, 'HDMI-1', 2048);
assert(manager.rememberedLayout === null,
    'Different resolution reused the old profile');
const smallerLayout = remember(manager, 2048);
configure(manager, 'DP-2', 2048);
assert(manager.rememberedLayout === smallerLayout,
    'HDMI resolution was not remembered when returning via DisplayPort');
configure(manager, 'HDMI-1', 2560, 'different-serial');
assert(manager.rememberedLayout === null,
    'A conflicting serial selected another physical monitor');
configure(manager, 'HDMI-1', 2560, '0x00000000');
assert(manager.rememberedLayout === null,
    'Unknown serial guessed a cross-connector identity');

// Older files may contain separate DP/HDMI profiles for the same hardware.
// Prefer an exact saved key; a third connector must not choose between them.
const hdmiLayout = JSON.parse(JSON.stringify(displayPortLayout));
hdmiLayout.monitors.m1.members[0].connector = 'HDMI-1';
hdmiLayout.key = manager._createProfileKey(hdmiLayout.namespace,
    Object.values(hdmiLayout.monitors));
manager._rememberedLayouts.set(hdmiLayout.key, hdmiLayout);
configure(manager, 'HDMI-1');
assert(manager.rememberedLayout === hdmiLayout,
    'Physical fallback overrode exact profile memory');
configure(manager, 'HDMI-2');
assert(manager.rememberedLayout === null,
    'Ambiguous saved profiles were guessed');
manager.setNamespace('file:///other-desktop');
assert(manager.rememberedLayout === null,
    'Physical matching crossed desktop namespaces');
print('Connector-independent restoration, persistence and safe fallbacks passed');
