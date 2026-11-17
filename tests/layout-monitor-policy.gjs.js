// Run: gjs -m tests/layout-monitor-policy.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';

const manager = Object.create(LayoutManager.prototype);
const desktops = [{index: 0, monitorIndex: 7}, {index: 1, monitorIndex: 2}];
if (manager.getPreferredDesktop([], 7, false) !== null ||
    manager.getPreferredDesktop([desktops[1]], 7, true) !== desktops[1] ||
    manager.getPreferredDesktop(desktops, 7, false) !== desktops[0])
    throw new Error('Preferred monitor ignored actual monitor indices');
manager._hasAvailableCell = index => index === 1;
manager._getDesktopDistance = desktop => desktop.index * 100;
if (manager._getClosestDesktop(desktops, 0) !== desktops[1])
    throw new Error('Fallback selected a full monitor');
manager._hasAvailableCell = () => false;
if (manager._getClosestDesktop(desktops, 0) !== null)
    throw new Error('Fallback selected a monitor without capacity');
print('Preferred monitor identity and available-surface fallback passed');
