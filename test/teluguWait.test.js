'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const B = require('../lib/metrics/buckets');
const { createTeluguWait, computePlan } = require('../lib/runtime/teluguWait');

const T0 = 1797676000000;
const hist = (...ms) => { const h = B.emptyHist(); for (const v of ms) B.addSample(h, v); return h; };
// One v9 minute row.
const row = (provider, calls, teluguMs = []) => ({ ts_min: T0, provider, calls, telugu_rows: teluguMs.length,
    hist: hist(...teluguMs), telugu_calls: teluguMs.length, telugu_hist: hist(...teluguMs) });

test('the data picks multimovies when castletv has had no Telugu lately', () => {
    const p = computePlan([
        row('castletv', 20, []),
        row('multimovies', 20, Array(15).fill(3300)),
        row('hubcloud', 10, Array(5).fill(4400)),
        row('gdmirror', 10, Array(8).fill(8000)),
    ], { seed: ['castletv', 'netmirror'] });
    assert.equal(p.source, 'data');
    assert.deepEqual(p.fast, ['multimovies', 'hubcloud'], 'gdmirror is past the 6 s target, castletv has no Telugu');
    assert.ok(p.noTelugu.has('castletv'), 'castletv: 20 calls, 0 Telugu');
    const mm = p.profiles.find((x) => x.provider === 'multimovies');
    assert.equal(mm.rate, 0.75);
    assert.equal(mm.p50Ms, 5000);
});

test('cold start (too few calls) uses the env seed and cuts nothing', () => {
    const p = computePlan([row('multimovies', 3, [3300])], { seed: ['castletv', 'netmirror'] });
    assert.equal(p.source, 'seed');
    assert.deepEqual(p.fast, ['castletv', 'netmirror']);
    assert.equal(p.noTelugu.size, 0);
});

test('a pre-v9 minute counts as one Telugu call when it had Telugu rows', () => {
    const old = { ts_min: T0, provider: 'vidrift', calls: 25, telugu_rows: 2, hist: hist(1200, 1300), telugu_calls: 0, telugu_hist: null };
    const p = computePlan([old], {});
    assert.equal(p.profiles[0].teluguCalls, 1);
    assert.equal(p.noTelugu.has('vidrift'), false);
});

test('forRequest: breaker-open excluded, per-title memory added and never cut, plan cached', () => {
    let reads = 0;
    const tw = createTeluguWait({
        readRows: () => { reads++; return [row('castletv', 30, []), row('multimovies', 20, Array(15).fill(3300)), row('hubcloud', 10, Array(6).fill(2500))]; },
        lkgFor: (t) => (t.tmdbId === 656908 ? [{ provider: 'castletv' }] : []),
        seed: ['castletv', 'netmirror'],
        now: () => T0,
    });
    const r = tw.forRequest({ tmdbId: 656908, type: 'movie' }, { skip: (n) => n === 'hubcloud' });
    assert.deepEqual(r.order, ['castletv', 'multimovies'], 'memory first, breaker-open hubcloud out');
    assert.equal(r.noTelugu.has('castletv'), false, 'gave this title Telugu before: not cut');
    const other = tw.forRequest({ tmdbId: 1, type: 'movie' });
    assert.deepEqual(other.order, ['multimovies', 'hubcloud'], 'ranked by Telugu rate within 6 s');
    assert.ok(other.noTelugu.has('castletv'));
    assert.equal(reads, 1, 'one metrics read per TTL');
});
