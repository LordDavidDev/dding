/* eslint-env node */
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

test('backend fingerprint covers helper modules and ignores data files', t => {
    const available = spawnSync('gjs', ['--version']);
    if (available.error?.code === 'ENOENT') {
        t.skip('GJS is not installed');
        return;
    }
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ding-backend-fingerprint-'));
    try {
        // Seed a widget folder with non-UTF-8 entries alongside >20 JS files so
        // directory enumeration spans multiple batches without aborting.
        const rawDir = path.join(directory, 'non-utf8', 'Clock');
        fs.mkdirSync(rawDir, {recursive: true});
        fs.writeFileSync(path.join(rawDir, 'backend.js'), 'export const entry = 1;\n');
        for (let i = 0; i < 25; i++) {
            fs.writeFileSync(
                path.join(rawDir, `mod_${String(i).padStart(2, '0')}.js`),
                `export const n = ${i};\n`
            );
        }
        const rawPath = (dir, ...parts) => Buffer.concat([
            Buffer.from(`${dir}/`),
            ...parts.map(p => typeof p === 'string' ? Buffer.from(p) : Buffer.from(p)),
        ]);
        fs.writeFileSync(rawPath(rawDir, 'bad', [0xe9], '.txt'), 'data\n');
        fs.writeFileSync(rawPath(rawDir, 'helper', [0xe9], '.js'), 'export const h = 1;\n');
        const rawSub = rawPath(rawDir, 'sub', [0xe9]);
        fs.mkdirSync(rawSub);
        fs.writeFileSync(Buffer.concat([rawSub, Buffer.from('/nested.py')]), 'X = 1\n');

        const result = spawnSync('gjs', ['-m', path.join(__dirname, 'backend-fingerprint.gjs.js'), directory], {
            encoding: 'utf8', timeout: 30000,
        });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ''}`);
        assert.match(result.stdout, /backend-fingerprint checks passed/);
    } finally {
        fs.rmSync(directory, {recursive: true, force: true});
    }
});
