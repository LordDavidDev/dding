/* eslint-env node */
// npm test runs these native-runtime checks alongside the Node tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');

const repositoryRoot = path.resolve(__dirname, '..');
const gjsAvailable = spawnSync('gjs', ['--version']).status === 0;
const layoutScripts = fs.readdirSync(__dirname)
    .filter(name => /^layout-.*\.gjs\.js$/.test(name))
    .sort();

for (const script of [...layoutScripts, 'monitor-transport.gjs.js']) {
    test(`GJS: ${script}`, {
        skip: gjsAvailable ? false : 'Requires GJS',
    }, () => {
        // Monitor transport uses legacy imports; layout scripts are modules.
        const args = script === 'monitor-transport.gjs.js'
            ? [`tests/${script}`] : ['-m', `tests/${script}`];
        const result = spawnSync('gjs', args, {
            cwd: repositoryRoot,
            encoding: 'utf8',
            timeout: 30000,
        });

        assert.ifError(result.error);
        assert.equal(result.status, 0,
            `${script} failed\n${result.stdout}\n${result.stderr}`);
    });
}
