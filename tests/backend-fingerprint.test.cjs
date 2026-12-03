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
        const result = spawnSync('gjs', ['-m', path.join(__dirname, 'backend-fingerprint.gjs.js'), directory], {
            encoding: 'utf8', timeout: 30000,
        });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ''}`);
        assert.match(result.stdout, /backend-fingerprint checks passed/);
    } finally {
        fs.rmSync(directory, {recursive: true, force: true});
    }
});
