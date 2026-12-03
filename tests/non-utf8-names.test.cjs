/* eslint-env node */
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

const repositoryRoot = path.resolve(__dirname, '..');
const gjsAvailable = spawnSync('gjs', ['--version']).status === 0;

// A file name from raw bytes, e.g. Latin-1 names from an old zip archive.
const rawName = (folder, ...parts) => Buffer.concat([
    Buffer.from(`${folder}/`),
    ...parts.map(part => typeof part === 'string'
        ? Buffer.from(part) : Buffer.from(part)),
]);

test('files with names that are not UTF-8 are shown and handled', {
    skip: gjsAvailable ? false : 'Requires GJS',
}, () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ding-names-'));
    try {
        const desktop = path.join(folder, 'desktop');
        fs.mkdirSync(desktop);
        fs.mkdirSync(path.join(folder, 'other'));
        const launcher = '[Desktop Entry]\nType=Application\n' +
            'Name=Test\nExec=true\n';

        fs.writeFileSync(rawName(desktop, 'caf', [0xe9], '.txt'), 'text');
        fs.writeFileSync(rawName(desktop, 'caf', [0xe8], '.txt'), 'text');
        fs.writeFileSync(rawName(desktop, '.caf', [0xe9]), 'hidden');
        fs.writeFileSync(path.join(desktop, 'normal.txt'), 'text');
        fs.writeFileSync(path.join(desktop, 'caf%E9.txt'), 'text');
        fs.writeFileSync(rawName(desktop, 'run', [0xe9]), '#!/bin/sh\n',
            {mode: 0o755});
        fs.writeFileSync(path.join(desktop, 'launcher.desktop'), launcher,
            {mode: 0o755});
        fs.writeFileSync(rawName(desktop, 'l', [0xe9], '.desktop'), launcher,
            {mode: 0o755});
        fs.writeFileSync(rawName(desktop, 'img', [0xe9], '.png'), Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9Q' +
            'DwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
        fs.symlinkSync(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78,
            0x74]), path.join(desktop, 'link'));

        const result = spawnSync('gjs', [
            '-m', 'tests/non-utf8-names.gjs.js', folder,
        ], {
            cwd: repositoryRoot,
            encoding: 'utf8',
            timeout: 30000,
            env: {...process.env, GIO_USE_VFS: 'local'},
        });

        assert.ifError(result.error);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, /non-UTF-8 name checks passed/);
    } finally {
        fs.rmSync(folder, {recursive: true, force: true});
    }
});
