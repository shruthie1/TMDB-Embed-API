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
