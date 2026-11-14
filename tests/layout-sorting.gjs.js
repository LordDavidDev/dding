// Run: gjs -m tests/layout-sorting.gjs.js
import {SortOrder} from '../app/enums.js';
import {LayoutManager} from './load-layout-manager.gjs.js';

const manager = Object.create(LayoutManager.prototype);
const files = [
    {
        labelText: 'b', attributeContentType: 'text',
        fileSize: 10, _modifiedTime: 30,
    },
    {
        labelText: 'a', attributeContentType: 'image',
        fileSize: 30, _modifiedTime: 10,
    },
    {
        labelText: 'c', attributeContentType: 'image',
        fileSize: 20, _modifiedTime: 20,
    },
];
for (const [order, expected] of [
    [SortOrder.NAME, 'a,b,c'], [SortOrder.DESCENDINGNAME, 'c,b,a'],
    [SortOrder.KIND, 'a,c,b'], [SortOrder.SIZE, 'b,c,a'],
    [SortOrder.MODIFIEDTIME, 'a,c,b'],
]) {
    const actual = manager.orderFiles([...files], order, SortOrder);
    if (actual.map(file => file.labelText).join() !== expected)
        throw new Error(`Unexpected sorting result for ${order}`);
}
if (manager.orderFiles(files, SortOrder.ORDER, SortOrder) !== null)
    throw new Error('No-sort mode requested reassignment');
print('Name, kind, size, date and no-sort behavior passed');
