/* eslint-env node */
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {test} = require('node:test');

test('WebKit and Soup load only on first use, and only once', t => {
    const available = spawnSync('gjs', ['--version']);
    if (available.error?.code === 'ENOENT') {
        t.skip('GJS is not installed');
        return;
    }
    const result = spawnSync('gjs', ['-m', path.join(__dirname, 'lazy-webkit.gjs.js')], {
        encoding: 'utf8', timeout: 30000,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ''}`);
    assert.match(result.stdout, /lazy-webkit checks passed/);
});
