'use strict';
// Review 5 (moves/review4/verdict.md F5): the served VidRift record carries the app engine's limits.
const test = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');
const { providerList, publicRecord } = require('../lib/providers/clientDoc');

test('F5: served vidrift carries record-level limits 15 s budget and 5 s steps for the app engine', () => {
    const v = providerList().find((p) => p.id === 'vidrift');
    assert.ok(v.source, 'vidrift serves its source');
    assert.deepEqual(v.limits, { budgetMs: 15000, stepTimeoutMs: 5000 });
    assert.equal(v.source.budgetMs, undefined, 'not inside source (engine 1 key)');
    assert.deepEqual(v.client, { race: true, muxedTs: false }, 'the opt-in flag is not served');
});

test('F5: the server keeps its own vidrift limits', () => {
    assert.deepEqual(records.runLimits(records.get('vidrift')), { budgetMs: 15000, stepTimeoutMs: 5000 });
});

test('F5: limits are served only with client.engineLimits and a served source', () => {
    const vidout = providerList().find((p) => p.id === 'vidout');
    assert.equal(vidout.limits, undefined, 'vidout unchanged: no opt-in');
    const base = records.get('vidrift');
    const server = publicRecord({ ...base, resolveOn: 'server' });
    assert.equal(server.limits, undefined, 'no source served, no limits');
    const off = publicRecord({ ...base, client: { race: true, muxedTs: false } });
    assert.equal(off.limits, undefined);
});

// App loss E (2026-12-29): app 1.2.112 gave CastleTV 25 s (CASTLE_BUDGET_MS) with 12 s steps. The served record
// carried no limits, so the app engine ran 12 s / 10 s. client.engineLimits as an object serves the app engine its
// own limits; this server keeps record.limits (20 s).
test('E: castletv serves the app engine 25 s and 12 s steps; the server keeps 20 s', () => {
    const c = providerList().find((p) => p.id === 'castletv');
    assert.deepEqual(c.limits, { budgetMs: 25000, stepTimeoutMs: 12000 });
    assert.deepEqual(c.client, { race: true, muxedTs: true, audioHalf: true }, 'the opt-in is not served');
    assert.deepEqual(records.runLimits(records.get('castletv')), { budgetMs: 20000, stepTimeoutMs: 12000 });
    const bad = publicRecord({ ...records.get('castletv'), client: { race: true, muxedTs: true, engineLimits: { budgetMs: 'x' } } });
    assert.equal(bad.limits, undefined, 'only numbers are served');
});

// App 1.2.115 (2026-12-29): app 1.2.112 gave VidBolt (multimovies) and ShowSST 15 s each (MULTIMOVIES_BUDGET_MS,
// SHOWSST_BUDGET_MS). The served records carried no limits, so the app engine ran 12 s. client.engineLimits serves
// the app engine 15 s; this server keeps record.limits.
test('A: multimovies and showsst serve the app engine 15 s; the server keeps its limits', () => {
    const want = { multimovies: { budgetMs: 15000, stepTimeoutMs: 12000 }, showsst: { budgetMs: 15000, stepTimeoutMs: 10000 } };
    for (const [id, lim] of Object.entries(want)) {
        const p = providerList().find((x) => x.id === id);
        assert.deepEqual(p.limits, lim, id);
        assert.equal(p.client.engineLimits, undefined, `${id}: the opt-in is not served`);
        assert.deepEqual(records.runLimits(records.get(id)), { budgetMs: 15000, stepTimeoutMs: 12000 }, `${id}: server limits`);
    }
});
