/* SPDX-License-Identifier: GPL-3.0-or-later */
/* eslint-disable no-await-in-loop -- Fingerprint one change at a time. */
// The backend consent fingerprint covers the backend's code (entry file and
// the helpers it may import) but not data files, symlinks or locations.
import {Gio, GLib} from '../dependencies/gi.js';
import {WidgetRegistry} from '../app/widgetRegistry.js';

const [root] = ARGV;
// Only the fingerprint methods are needed, not the registry's scan.
const registry = Object.create(WidgetRegistry.prototype);

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

function write(path, text, mode = 0o644) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    GLib.file_set_contents(path, text);
    chmod(path, mode);
}

function chmod(path, mode) {
    Gio.File.new_for_path(path).set_attribute_uint32(
        'unix::mode', mode, Gio.FileQueryInfoFlags.NONE, null);
}

const outside = GLib.build_filenamev([root, 'outside']);
write(`${outside}/shared.js`, 'export const shared = 1;\n');

function makeWidget(dir, backend) {
    write(`${dir}/backend.js`, "import './lib/helper.mjs';\n");
    write(`${dir}/lib/helper.mjs`, 'export const helper = 1;\n');
    write(`${dir}/lib/deep/util.py`, 'VALUE = 1\n');
    write(`${dir}/tool`, '#!/bin/sh\necho 1\n', 0o755);
    write(`${dir}/main`, 'print(1)\n');
    write(`${dir}/state.json`, '{"count": 1}\n');
    write(`${dir}/notes.txt`, 'notes\n');
    write(`${dir}/cache/data.db`, 'rows\n');
    write(`${dir}/lib/__pycache__/util.cpython-313.pyc`, 'bytecode\n');
    Gio.File.new_for_path(`${dir}/linked.js`)
        .make_symbolic_link(`${outside}/shared.js`, null);
    Gio.File.new_for_path(`${dir}/linkeddir`)
        .make_symbolic_link(outside, null);
    return {id: 'Clock', dir: Gio.File.new_for_path(dir), backend};
}

const gjsBackend = {command: 'gjs', args: ['-m', 'backend.js']};
const widgetDir = GLib.build_filenamev([root, 'one', 'Clock']);
const desc = makeWidget(widgetDir, gjsBackend);
const fingerprint = () => registry.computeBackendFingerprint(desc);

const original = await fingerprint();
assert(/^[0-9a-f]{64}$/.test(original), `bad fingerprint ${original}`);
assert(await fingerprint() === original, 'fingerprint must be repeatable');

// The same widget in another folder (another user or install) matches.
const elsewhere = makeWidget(
    GLib.build_filenamev([root, 'two', 'nested', 'Clock']), gjsBackend);
assert(await registry.computeBackendFingerprint(elsewhere) === original,
    'fingerprint must not depend on the absolute path');

async function expectSame(label, change) {
    change();
    assert(await fingerprint() === original, `${label} changed the fingerprint`);
}

async function expectChanged(label, change, undo) {
    change();
    assert(await fingerprint() !== original, `${label} kept the fingerprint`);
    undo();
    assert(await fingerprint() === original, `undoing ${label} did not restore it`);
}

await expectSame('rewriting a data file',
    () => write(`${widgetDir}/state.json`, '{"count": 2}\n'));
await expectSame('a new data file', () => {
    write(`${widgetDir}/cache/more.db`, 'rows\n');
    write(`${widgetDir}/log.txt`, 'log\n');
});
await expectSame('Python bytecode',
    () => write(`${widgetDir}/lib/__pycache__/util.cpython-313.pyc`, 'other\n'));
await expectSame('rewriting code with the same contents',
    () => write(`${widgetDir}/lib/helper.mjs`, 'export const helper = 1;\n'));
await expectSame('a symlink target outside the widget', () => {
    write(`${outside}/shared.js`, 'export const shared = 2;\n');
    write(`${outside}/new.py`, 'NEW = 1\n');
});

await expectChanged('an imported helper module',
    () => write(`${widgetDir}/lib/helper.mjs`, 'export const helper = 2;\n'),
    () => write(`${widgetDir}/lib/helper.mjs`, 'export const helper = 1;\n'));
await expectChanged('a nested helper',
    () => write(`${widgetDir}/lib/deep/util.py`, 'VALUE = 2\n'),
    () => write(`${widgetDir}/lib/deep/util.py`, 'VALUE = 1\n'));
await expectChanged('the entry file',
    () => write(`${widgetDir}/backend.js`, "import './lib/other.mjs';\n"),
    () => write(`${widgetDir}/backend.js`, "import './lib/helper.mjs';\n"));
await expectChanged('an executable without a code extension',
    () => write(`${widgetDir}/tool`, '#!/bin/sh\necho 2\n', 0o755),
    () => write(`${widgetDir}/tool`, '#!/bin/sh\necho 1\n', 0o755));
await expectChanged('an executable bit on a data file',
    () => chmod(`${widgetDir}/state.json`, 0o755),
    () => chmod(`${widgetDir}/state.json`, 0o644));
await expectChanged('a new helper module',
    () => write(`${widgetDir}/lib/extra.ts`, 'export {};\n'),
    () => GLib.unlink(`${widgetDir}/lib/extra.ts`));
await expectChanged('renaming a helper module', () => {
    GLib.rename(`${widgetDir}/lib/deep/util.py`, `${widgetDir}/lib/deep/util2.py`);
}, () => {
    GLib.rename(`${widgetDir}/lib/deep/util2.py`, `${widgetDir}/lib/deep/util.py`);
});
await expectChanged('the manifest command',
    () => (desc.backend = {command: 'gjs', args: ['backend.js']}),
    () => (desc.backend = gjsBackend));

// An entry file without a code extension or executable bit is still hashed.
desc.backend = {command: 'python3', args: ['main']};
const plainEntry = await fingerprint();
write(`${widgetDir}/main`, 'print(2)\n');
assert(await fingerprint() !== plainEntry,
    'a non-code entry file must still be hashed');

// Non-UTF-8 entries in a widget folder must neither abort enumeration of
// sibling code files nor escape fingerprinting themselves.
const rawDir = Gio.File.new_for_path(GLib.build_filenamev([root, 'non-utf8', 'Clock']));
const rawDesc = {id: 'Clock', dir: rawDir, backend: gjsBackend};
const rawCollected = new Map();
await registry._collectBackendCodeFiles(rawDir, '', rawCollected);
assert(rawCollected.size === 28,
    `expected 28 code files across non-UTF-8 siblings, got ${rawCollected.size}`);

const rawBase = await registry.computeBackendFingerprint(rawDesc);
const rawUri = rawDir.get_uri();
const rawData = Gio.File.new_for_uri(`${rawUri}/bad%E9.txt`);
rawData.replace_contents('data2\n', null, false, Gio.FileCreateFlags.NONE, null);
assert(await registry.computeBackendFingerprint(rawDesc) === rawBase,
    'mutating a non-UTF-8 data file must not change the fingerprint');

const rawHelper = Gio.File.new_for_uri(`${rawUri}/helper%E9.js`);
rawHelper.replace_contents('export const h = 2;\n', null, false, Gio.FileCreateFlags.NONE, null);
assert(await registry.computeBackendFingerprint(rawDesc) !== rawBase,
    'mutating a non-UTF-8 code file must change the fingerprint');
rawHelper.replace_contents('export const h = 1;\n', null, false, Gio.FileCreateFlags.NONE, null);
assert(await registry.computeBackendFingerprint(rawDesc) === rawBase,
    'restoring a non-UTF-8 code file must restore the fingerprint');

const rawNested = Gio.File.new_for_uri(`${rawUri}/sub%E9/nested.py`);
rawNested.replace_contents('X = 2\n', null, false, Gio.FileCreateFlags.NONE, null);
assert(await registry.computeBackendFingerprint(rawDesc) !== rawBase,
    'mutating a helper inside a non-UTF-8 subfolder must change the fingerprint');

print('backend-fingerprint checks passed');
