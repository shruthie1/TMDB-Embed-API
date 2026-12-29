'use strict';
// App risk 6 (2026-12-29): the published app 1.2.112 found VidBolt on its second address (vidbolt.pro) when
// vidbolt.xyz was dead; the engine record had one base. Now the record walks both (source.hosts.walk), and each
// host's own session page gives its token and Referer (once per title and host).
// One child process: the helper stubs every request (no live request), xyz refused, pro a fake VidBolt site.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');

test('vidbolt: a dead first address moves the session and every ask to the second', () => {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'helpers/vidboltDeadFirst.js'), ROOT], { encoding: 'utf8', env: { ...process.env, VDF_URLS: '' } });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.equal(r.rows, 1, JSON.stringify(r));
    assert.ok(r.hosts['vidbolt.pro'] > 0, JSON.stringify(r.hosts));
    assert.equal(r.hosts['vidbolt.pro'], r.resolves.length + 1, `one page read on vidbolt.pro: ${JSON.stringify(r.hosts)}`);
    assert.ok(r.resolves.length >= 1);
    for (const a of r.resolves) {
        assert.equal(a.token, true, `token from vidbolt.pro: ${JSON.stringify(a)}`);
        assert.equal(a.refererHost, 'vidbolt.pro', JSON.stringify(a));
    }
    assert.deepEqual(r.rowRefererHosts, ['vidbolt.pro']);
    assert.equal(r.tokenInRows, false);
});

test("vidbolt: the first address's token is never sent to the second", () => {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'helpers/vidboltDeadFirst.js'), ROOT], { encoding: 'utf8', env: { ...process.env, VDF_URLS: '', VDF_FOREIGN: '1' } });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.ok(r.resolves.length >= 1, `the second address is asked: ${JSON.stringify(r)}`);
    assert.deepEqual(r.resolves.filter((a) => a.token), []);
});

test('vidbolt: the served record walks both addresses, the config section lists both, the version moved up', () => {
    const served = require('../web/public/resolve-config.json');
    const mm = served.providers.find((p) => p.id === 'multimovies');
    assert.deepEqual(mm.source.hosts.walk.list, ['https://vidbolt.xyz', 'https://vidbolt.pro']);
    assert.deepEqual(served.multimovies.bases, ['https://vidbolt.xyz', 'https://vidbolt.pro']);
    assert.ok(served.version >= 20, `version ${served.version}`);
});
