// Run: gjs -m tests/layout-stacking.gjs.js
import {LayoutManager} from './load-layout-manager.gjs.js';
import {SortOrder} from '../app/enums.js';

const manager = Object.create(LayoutManager.prototype);
const files = [
    {id: 'b', labelText: 'b', attributeContentType: 'text'},
    {id: 'special', labelText: 'Home', isSpecial: true},
    {id: 'directory', labelText: 'Folder', isDirectory: true},
    {id: 'launcher', labelText: 'App', _isValidDesktopFile: true},
    {id: 'a', labelText: 'a', attributeContentType: 'text'},
    {id: 'unique', labelText: 'unique', attributeContentType: 'image'},
];
const groups = manager.groupFilesForStacking(files);
if (groups.stackedFiles.map(file => file.id).sort().join() !== 'a,b' ||
    groups.otherFiles.find(file => file.id === 'unique').stackUnique !== true ||
    groups.specialFiles[0].id !== 'special' ||
    groups.directoryFiles[0].id !== 'directory' ||
    groups.validDesktopFiles[0].id !== 'launcher')
    throw new Error('Stack membership included excluded types or lost members');

const markers = [{
    id: 'text-stack', labelText: 'text',
    attributeContentType: 'text', isStackMarker: true,
},
groups.otherFiles.find(file => file.id === 'unique')];
for (const expanded of [false, true]) {
    const visible = manager.orderStackedFiles(groups, [...markers],
        expanded ? ['text'] : [], SortOrder.KIND, SortOrder);
    const ids = visible.map(file => file.id);
    if (ids.slice(0, 3).join() !== 'special,launcher,directory' ||
        !ids.includes('text-stack') || !ids.includes('unique') ||
        ids.includes('a') !== expanded || ids.includes('b') !== expanded ||
        new Set(ids).size !== ids.length)
        throw new Error('Stack presentation lost or duplicated icons');
}
print('Stack membership, excluded types and expanded presentation passed');
