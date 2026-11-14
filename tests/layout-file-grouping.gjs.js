// Run: gjs -m tests/layout-file-grouping.gjs.js
import {SortOrder} from '../app/enums.js';
import {LayoutManager} from './load-layout-manager.gjs.js';

const manager = Object.create(LayoutManager.prototype);
const files = [
    {id: 'text', labelText: 'a', attributeContentType: 'text'},
    {id: 'directory', labelText: 'z', _isDirectory: true},
    {id: 'special', labelText: 'z', _isSpecial: true},
    {id: 'launcher', labelText: 'z', _isValidDesktopFile: true},
    {id: 'image', labelText: 'z', attributeContentType: 'image'},
];
const grouped = manager.orderFiles(files, SortOrder.KIND, SortOrder);
if (grouped.map(file => file.id).join() !==
    'special,launcher,directory,image,text')
    throw new Error('Kind grouping lost special/launcher/directory precedence');

// Cleanup preserves special positions unless the user includes them.
for (const sortSpecialFolders of [false, true]) {
    const items = [
        {id: 'later', x: 200, y: 0},
        {id: 'special', x: 100, y: 0, _isSpecial: true},
        {id: 'earlier', x: 0, y: 0},
    ].map(item => ({
        ...item, temporarySavedPosition: [item.x, item.y],
        dropCoordinates: [item.x, item.y],
    }));
    manager.placeFilesOnDesktop = () => {};
    const result = manager.cleanUpFilesOnDesktop(items, {
        preferences: {
            startCorner: [false, false], sortSpecialFolders,
        },
    });
    const expected = sortSpecialFolders
        ? 'earlier,special,later' : 'special,earlier,later';
    if (result.map(file => file.id).join() !== expected || result.some(file =>
        (sortSpecialFolders || !file._isSpecial) &&
        (file.temporarySavedPosition !== null ||
            file.dropCoordinates !== null)))
        throw new Error('Cleanup lost ordering or coordinate-reset policy');
    if (!sortSpecialFolders &&
        result[0].temporarySavedPosition.join() !== '100,0')
        throw new Error('Cleanup moved an excluded special icon');
}
print('Kind grouping and cleanup special-icon policy passed');
