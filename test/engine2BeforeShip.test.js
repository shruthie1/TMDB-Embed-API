'use strict';
// Engine 2 before-ship rules (docs/provider-engine-spec.md). Shared cases for
// both engines are in test/fixtures/engine-shared (records2.json, hooknames.json).
const test = require('node:test');
const assert = require('node:assert/strict');
const schema = require('../lib/providers/schema');
const { filmLengthVerdict } = require('../lib/selfheal/canary');

const input = (extra) => ({ id: 'capx', label: 'CapX', type: 'json-source', ...extra,
    source: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {},
        requestUrls: { movie: '{base}/m/{tmdb}' }, pick: { item: '', titleId: 'id' }, output: 'master', fields: { url: 'url' } } });

test('admin create: a capability block at record top level names source as its place', async () => {
    const r = await schema.validateCreate(input({ lengthProof: { runtime: true } }), { types: ['json-source'] });
    assert.equal(r.ok, false);
    const e = r.errors.find((x) => x.field === 'lengthProof');
    assert.ok(e && /inside source/.test(e.error), JSON.stringify(r.errors));
});

test('admin edit: a capability block at record top level names source as its place', async () => {
    const r = await schema.validateChanges({ id: 'capx', type: 'json-source' }, { hosts: { list: [] } });
    const e = (r.errors || []).find((x) => x.field === 'hosts');
    assert.ok(e && /inside source/.test(e.error), JSON.stringify(r.errors));
});

test('film length: two levels, the same numbers as the app (PlayPolicy.lengthVerdict)', () => {
    assert.equal(filmLengthVerdict(6407.4, 163), 'shorter'); // Leo 949229 Telugu copies, 0.66
    assert.equal(filmLengthVerdict(0.82 * 163 * 60, 163), 'ok');
    assert.equal(filmLengthVerdict(0.6 * 163 * 60 - 1, 163), 'mismatch');
    assert.equal(filmLengthVerdict(35 * 60, 60), 'mismatch'); // 0.58
    assert.equal(filmLengthVerdict(20 * 60, 30), 'shorter'); // a 30 min film: floor 0.6 x runtime
    assert.equal(filmLengthVerdict(null, 163), 'unknown');
    assert.equal(filmLengthVerdict(6000, null), 'unknown');
});
