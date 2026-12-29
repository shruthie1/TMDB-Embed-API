'use strict';
// Review F2 (2026-12-29): VidBolt on the engine must ask the host a heal verify pins and the host the
// config bases list starts with, as the old code did (upstream.getBase). Each run is a child process:
// the helper stubs fetch and http globally and refuses every request, then prints the hosts asked.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const run = (mode) => JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'helpers/vidboltBaseFollow.js'), ROOT, mode], { encoding: 'utf8', env: { ...process.env, FIX_STARTHOST: '' } }).trim().split('\n').pop());

for (const mode of ['pin', 'config']) {
    test(`vidbolt engine follows the ${mode} host`, () => {
        const r = run(mode);
        assert.equal(r.type, 'engine');
        assert.ok(r.hosts['vidbolt.pro'] > 0, JSON.stringify(r.hosts));
        assert.equal(r.firstHost, 'vidbolt.pro', JSON.stringify(r));
        // A verify pin asks its host alone. The config order starts on its first host; with every request
        // refused the host walk (2026-12-29, app risk 6) then tries the other listed address.
        if (mode === 'pin') assert.equal(r.hosts['vidbolt.xyz'] || 0, 0, JSON.stringify(r.hosts));
    });
}

// Review F3 (2026-12-29): the engine record hard-codes the player and resolve paths (one record design, no
// path setting), so VidBolt offers no path heal and no admin path fields that would change nothing.
// Installed apps still read multimovies.resolvePath from the served config.
test('vidbolt offers no path heal or admin path field the engine ignores; apps keep resolvePath', () => {
    const records = require('../lib/providers/records');
    const { fieldsOf } = require('../lib/providers/configFields');
    const r = records.get('multimovies');
    assert.ok(!r.heal.auto.includes('path'), JSON.stringify(r.heal.auto));
    const keys = (fieldsOf('multimovies') || []).map((f) => f.key);
    assert.ok(!keys.includes('playerPath') && !keys.includes('resolvePath'), JSON.stringify(keys));
    const served = require('../web/public/resolve-config.json');
    const mm = JSON.stringify(served).includes('"resolvePath":"/api/resolve"');
    assert.ok(mm, 'resolvePath still served');
});
