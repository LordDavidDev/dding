/* eslint-disable require-await -- Test doubles preserve asynchronous contracts. */
// Run from the repository root: gjs -m tests/layout-manager.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';

// Inspect registry state without adding a production accessor for tests.
function getRegisteredProfile(manager) {
    return manager._profiles.get(manager._currentMonitorConfiguration?.key);
}

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const memoryUtilities = {
    getLayoutsStateFile: () => 'memory-layouts.json',
    readJsonFile: async () => ({version: 1, profiles: []}),
    writeJsonFile: async () => {},
};

const layoutManager = new LayoutManager(memoryUtilities);
const monitorGeometry = (monitorIndex, width = 1920) => ({
    monitorIndex, width, height: 1080, zoom: 1, mutterLayoutMode: 1,
});

const displayPortMonitor = {
    connector: 'DP-1', vendor: 'Dell', product: 'Display', serial: '123',
};

const hdmiMonitor = {
    connector: 'HDMI-1', vendor: 'Dell', product: 'Display', serial: '456',
};

layoutManager.setNamespace('file:///desktop-A');
layoutManager.updateMonitorConfiguration([monitorGeometry(0)], {
    0: [displayPortMonitor, hdmiMonitor],
});
const mirroredProfile = getRegisteredProfile(layoutManager);

layoutManager.updateMonitorConfiguration([
    {
        ...monitorGeometry(7), x: -1920, y: 30, primaryMonitor: 7,
        marginLeft: 40, marginRight: 10, marginTop: 20, marginBottom: 50,
    },
], {7: [hdmiMonitor, displayPortMonitor]});
const reorderedMirroredProfile = getRegisteredProfile(layoutManager);
const mirroredConfiguration = layoutManager._currentMonitorConfiguration;

assert(reorderedMirroredProfile.key === mirroredProfile.key,
    'Member order, index, origins, margins, or primary affected key');
assert(mirroredConfiguration.monitors[0].monitorIndex === 7,
    'Live monitor index was changed');
assert(mirroredConfiguration.monitors[0].members[0].connector === 'HDMI-1',
    'Live physical member order was changed');

layoutManager.updateMonitorConfiguration([
    monitorGeometry(0), monitorGeometry(1, 2560),
], {0: [displayPortMonitor], 1: [hdmiMonitor]});
const extendedProfile = getRegisteredProfile(layoutManager);

layoutManager.updateMonitorConfiguration([
    {...monitorGeometry(8, 2560), x: 0, primaryMonitor: 8},
    {...monitorGeometry(3), x: 2560, primaryMonitor: 8},
], {3: [displayPortMonitor], 8: [hdmiMonitor]});
const reorderedExtendedProfile = getRegisteredProfile(layoutManager);

assert(reorderedExtendedProfile.key === extendedProfile.key,
    'Logical enumeration or spatial order affected key');
assert(layoutManager._currentMonitorConfiguration
    .monitors[0].monitorIndex === 8,
'Live logical monitor order was changed');
assert(extendedProfile.key !== mirroredProfile.key,
    'Extended and mirrored configurations share a key');

layoutManager.updateMonitorConfiguration([
    monitorGeometry(0), monitorGeometry(1),
], {0: [displayPortMonitor], 1: [hdmiMonitor]});
const equalSizeExtendedProfile = getRegisteredProfile(layoutManager);

assert(equalSizeExtendedProfile.key !== mirroredProfile.key,
    'Grouping is lost when extended monitors have identical dimensions');

layoutManager.updateMonitorConfiguration([monitorGeometry(0, 1280)],
    {0: [displayPortMonitor, hdmiMonitor]});
const resizedProfile = getRegisteredProfile(layoutManager);

assert(resizedProfile.key !== mirroredProfile.key,
    'Resolution change did not change key');

layoutManager.updateMonitorConfiguration([
    {...monitorGeometry(0), height: 1200},
], {0: [displayPortMonitor, hdmiMonitor]});
const tallerProfile = getRegisteredProfile(layoutManager);

assert(tallerProfile.key !== mirroredProfile.key,
    'Height change did not change key');

const specificationFields = ['connector', 'vendor', 'product', 'serial'];

for (const specificationField of specificationFields) {
    layoutManager.updateMonitorConfiguration([
        monitorGeometry(0),
    ], {
        0: [
            {...displayPortMonitor, [specificationField]: 'changed'}, hdmiMonitor,
        ],
    });
    const changedSpecificationProfile = getRegisteredProfile(layoutManager);

    assert(changedSpecificationProfile.key !== mirroredProfile.key,
        `${specificationField} change did not change key`);
}

layoutManager.updateMonitorConfiguration([
    {...monitorGeometry(0, 3840), height: 2160, zoom: 2, mutterLayoutMode: 2},
], {0: [displayPortMonitor, hdmiMonitor]});
const scaledProfile = getRegisteredProfile(layoutManager);

assert(scaledProfile.key === mirroredProfile.key,
    'DesktopGrid logical conversion changed');

layoutManager.updateMonitorConfiguration([
    {...monitorGeometry(0), zoom: 2},
], {0: [displayPortMonitor, hdmiMonitor]});
const logicalScaleProfile = getRegisteredProfile(layoutManager);

assert(logicalScaleProfile.key === mirroredProfile.key,
    'Already logical dimensions were divided by zoom');

layoutManager.setNamespace('file:///desktop-B');
assert(getRegisteredProfile(layoutManager).key !== mirroredProfile.key,
    'Namespace change left a stale key');
assert(mirroredProfile.namespace === 'file:///desktop-A',
    'Old profile was mutated');
layoutManager.setNamespace('file:///desktop-A');
assert(getRegisteredProfile(layoutManager).key === mirroredProfile.key,
    'Namespace reversal did not restore key');
assert(Object.isFrozen(mirroredProfile.monitors[0].members[0]),
    'Profile specifications are mutable');
assert(!Object.isFrozen(displayPortMonitor), 'Input object was frozen');

layoutManager.updateMonitorConfiguration([
    monitorGeometry(0),
], {0: [{}]});
const missingSpecificationProfile = getRegisteredProfile(layoutManager);

layoutManager.updateMonitorConfiguration([
    monitorGeometry(0),
], {0: [{connector: '', vendor: '', product: '', serial: ''}]});
const emptySpecificationProfile = getRegisteredProfile(layoutManager);

assert(missingSpecificationProfile.key === emptySpecificationProfile.key,
    'Missing specification fields were not normalized to empty strings');
layoutManager.updateMonitorConfiguration([], {});
assert(getRegisteredProfile(layoutManager).monitors.length === 0,
    'Empty snapshot failed');

const previousProfile = getRegisteredProfile(layoutManager);
let invalidDimensionsReported = false;

try {
    layoutManager.updateMonitorConfiguration(
        [monitorGeometry(0), monitorGeometry(1, 0)],
        {});
} catch (error) {
    invalidDimensionsReported =
        error.message === 'Invalid logical monitor dimensions';
}

assert(invalidDimensionsReported, 'Invalid dimensions were not reported');
assert(getRegisteredProfile(layoutManager) === previousProfile,
    'Invalid snapshot replaced valid profile');

const profileRegistry = new LayoutManager(memoryUtilities);
profileRegistry.setNamespace('file:///desktop-A');
assert(profileRegistry._profiles.size === 0,
    'Namespace alone registered a profile');
assert((getRegisteredProfile(profileRegistry)?.key ?? null) === null,
    'Namespace alone activated a profile');

profileRegistry.updateMonitorConfiguration([monitorGeometry(0)],
    {0: [displayPortMonitor]});
const originalProfile = getRegisteredProfile(profileRegistry);
assert(profileRegistry._profiles.get(originalProfile.key) === originalProfile,
    'First snapshot was not saved');
assert((getRegisteredProfile(profileRegistry)?.key ?? null) === originalProfile.key,
    'First snapshot was not activated');

profileRegistry.updateMonitorConfiguration([monitorGeometry(0, 1280)],
    {0: [displayPortMonitor]});
const alternateProfile = getRegisteredProfile(profileRegistry);
assert(profileRegistry._profiles.size === 2,
    'Different geometry did not register an independent profile');
assert((getRegisteredProfile(profileRegistry)?.key ?? null) === alternateProfile.key,
    'Different geometry did not activate its key');

profileRegistry.updateMonitorConfiguration([monitorGeometry(9)],
    {9: [displayPortMonitor]});
assert((getRegisteredProfile(profileRegistry)?.key ?? null) === originalProfile.key,
    'Return to original geometry did not activate its key');
assert(profileRegistry._profiles.get(originalProfile.key) === originalProfile,
    'Return to original geometry overwrote history');
assert(profileRegistry._currentMonitorConfiguration
    .monitors[0].monitorIndex === 9,
'Current snapshot restored a historical monitor index');
assert(profileRegistry._profiles.size === 2,
    'Renumbering registered a new profile');

profileRegistry.setNamespace('file:///desktop-B');
const alternateNamespaceKey = getRegisteredProfile(profileRegistry)?.key ?? null;
assert(alternateNamespaceKey !== originalProfile.key,
    'Namespace switch did not activate an independent key');
assert(profileRegistry._profiles.has(alternateNamespaceKey),
    'Namespace switch did not register its profile');
profileRegistry.setNamespace('file:///desktop-A');
assert((getRegisteredProfile(profileRegistry)?.key ?? null) === originalProfile.key,
    'Namespace return did not activate the original key');
assert(profileRegistry._profiles.get(originalProfile.key) === originalProfile,
    'Namespace return overwrote the original profile');

const profileCountBeforeFailure = profileRegistry._profiles.size;
const snapshotBeforeFailure = getRegisteredProfile(profileRegistry);

try {
    profileRegistry.updateMonitorConfiguration([monitorGeometry(0, 0)], {});
} catch (error) {
    assert(error.message === 'Invalid logical monitor dimensions',
        'Unexpected validation error');
}

assert(getRegisteredProfile(profileRegistry) === snapshotBeforeFailure,
    'Invalid snapshot replaced current state');
assert((getRegisteredProfile(profileRegistry)?.key ?? null) === originalProfile.key,
    'Invalid snapshot changed the active key');
assert(profileRegistry._profiles.size === profileCountBeforeFailure,
    'Invalid snapshot changed the registry');

assert(getRegisteredProfile(profileRegistry) ===
    profileRegistry._profiles.get(getRegisteredProfile(profileRegistry).key),
'Active profile must resolve to remembered profile data');

print('Deterministic profile keys, grouping, scaling, and namespaces passed');
