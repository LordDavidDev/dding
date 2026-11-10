/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(
    path.join(__dirname, '../app/desktopIconItem.js'), 'utf8');
const extract = declaration => {
    const start = source.indexOf(`    ${declaration}`);
    const end = source.indexOf('\n    }', start) + 6;
    return source.slice(start, end);
};
const declarations = [
    '_parseSavedCoordinates(',
    '_parseDropCoordinates(', 'set savedCoordinates(', 'set dropCoordinates(',
];
const Icon = vm.runInNewContext(`(class {
    ${declarations.map(extract).join('\n')}
})`);

test('icon coordinates update runtime state without metadata services', () => {
    const icon = new Icon();
    icon.savedCoordinates = [10, 20, 0.1, 0.2, 3];
    icon.dropCoordinates = [30, 40];
    assert.deepEqual(Array.from(icon._savedCoordinates), [10, 20]);
    assert.deepEqual(Array.from(icon._normalCoordinates), [0.1, 0.2]);
    assert.equal(icon._monitorIndex, 3);
    assert.deepEqual(Array.from(icon._dropCoordinates), [30, 40]);
    icon.savedCoordinates = [10, 20, 0.3, 0.4, 9];
    assert.deepEqual(Array.from(icon._normalCoordinates), [0.3, 0.4]);
    assert.equal(icon._monitorIndex, 9);
    icon.savedCoordinates = null;
    icon.dropCoordinates = null;
    assert.equal(icon._savedCoordinates, null);
    assert.equal(icon._normalCoordinates, null);
    assert.equal(icon._monitorIndex, null);
    assert.equal(icon._dropCoordinates, null);
});

test('file icons no longer read or persist position metadata', () => {
    const fileSource = fs.readFileSync(
        path.join(__dirname, '../app/fileItemIcon.js'), 'utf8');
    assert.doesNotMatch(fileSource,
        /desktop-icon-position|nautilus-drop-position|CoordinatesCancellable/);
    assert.match(fileSource, /async setMetadataTrusted\(/);
});
