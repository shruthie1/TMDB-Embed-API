'use strict';
// A partial VidBolt answer (one sub-server timed out or answered 429) is not
// a canary failure when the answer still carries playable Telugu. Prod
// 2026-12-12..19: mm:multimovies failed 100 of 100 runs on "partial RRR;
// partial Pushpa 2", so Vidbolt ranked lower all the time (ranking.js).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const store = require('../utils/store');
const state = require('../lib/mmhub/state');
const canary = require('../lib/mmhub/canary');

beforeEach(() => state._reset());

const te = (url) => ({ provider: 'multimovies', url, languages: ['Telugu'], audio: [{ language: 'Telugu' }] });
const ru = (url) => ({ provider: 'multimovies', url, languages: ['Russian'], audio: [{ language: 'Russian' }] });
const partial = (rows) => Object.assign(rows, { upstreamError: 'multimovies vidbolt server(s) not heard: orion(timeout)' });
const TITLES = [{ tmdbId: '579974', type: 'movie', label: 'RRR' }, { tmdbId: '857598', type: 'movie', label: 'Pushpa 2' }];

function mk(s, rowsFor, extra = {}) {
    const logs = [];
    let now = 2_000_000_000;
    const c = canary.createMmCanary({
        store: s, servers: () => [{ name: 'Vidbolt', extractor: 'multimovies' }], titles: () => TITLES,
        resolve: async (_e, t) => rowsFor(t), verify: async () => ({ ok: true }),
        rowSeconds: async () => 185 * 60, runtimeMinutes: async () => 187,
        now: () => now, log: (l) => logs.push(l), ...extra,
    });
    return { c, logs, advance: (ms) => { now += ms; } };
}

test('partial answer with Telugu rows that play is ok, and the partial is logged', async () => {
    const s = store.openStore(':memory:');
    const k = mk(s, (t) => partial([te(`https://x/${t.tmdbId}/te.m3u8`)]));
    await k.c.runDue();
    assert.strictEqual(s.canaryGet('mm:multimovies').state, 'ok', k.logs.join('\n'));
    assert.strictEqual(state.snapshot().servers.Vidbolt.state, 'ok');
    assert.ok(!state.degradedProviders().has('multimovies'));
    assert.ok(k.logs.some((l) => l.startsWith('[mm-canary] Vidbolt partial RRR')), k.logs.join('\n'));
    s.close();
});

test('partial answer with rows on a title without a Telugu baseline is ok', async () => {
    const s = store.openStore(':memory:');
    const k = mk(s, () => partial([ru('https://x/ru.m3u8')]));
    await k.c.runDue();
    assert.strictEqual(s.canaryGet('mm:multimovies').state, 'ok', k.logs.join('\n'));
    s.close();
});

test('real failures stay detectable: partial without Telugu on a Telugu title, empty partial, bad segment', async () => {
    const s = store.openStore(':memory:');
    let rows = (t) => [te(`https://x/${t.tmdbId}/te.m3u8`)];
    let verify = { ok: true };
    const k = mk(s, (t) => rows(t), { verify: async () => verify });
    await k.c.runDue();
    assert.strictEqual(s.canaryGet('mm:multimovies').state, 'ok');

    rows = () => partial([ru('https://x/ru.m3u8')]);
    k.advance(6 * 3600e3); await k.c.runDue();
    let r = s.canaryGet('mm:multimovies');
    assert.strictEqual(r.state, 'degraded');
    assert.match(r.last_error, /partial RRR/);
    // Telugu memory is kept: a partial cannot prove the language was removed.
    assert.strictEqual(s.canaryGet('mm:multimovies:579974').telugu_ok, 1);

    rows = () => partial([]);
    k.advance(6 * 3600e3); await k.c.runDue();
    r = s.canaryGet('mm:multimovies');
    assert.strictEqual(r.state, 'degraded');
    assert.match(r.last_error, /rows=0 on every canary title/);

    rows = (t) => partial([te(`https://x/${t.tmdbId}/te.m3u8`)]);
    verify = { ok: false, reason: 'segment html' };
    k.advance(6 * 3600e3); await k.c.runDue();
    r = s.canaryGet('mm:multimovies');
    assert.strictEqual(r.state, 'degraded');
    assert.match(r.last_error, /segment RRR/);

    verify = { ok: true };
    k.advance(6 * 3600e3); await k.c.runDue();
    assert.strictEqual(s.canaryGet('mm:multimovies').state, 'ok');
    assert.strictEqual(state.snapshot().servers.Vidbolt.state, 'ok');
    s.close();
});
