'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { computePriors, createProviderPrior } = require('../lib/runtime/providerPrior');
const { answerGraceMs } = require('../lib/runtime/teluguWait');

// Rows shaped like store.playbackSince (source_stats). Startups and outcomes
// are the VM copy of 2026-12-19, Telugu, 7 days.
const ok = (provider, startup_ms, audio_lang = 'Telugu') => ({ provider, played_ok_at: 1, play_fails: 0, startup_ms, audio_lang });
const fail = (provider, audio_lang = 'Telugu') => ({ provider, played_ok_at: null, play_fails: 1, startup_ms: null, audio_lang });
const VM = [
    ...[5313, 791, 6022, 487, 1607, 1021, 1673, 798, 1493, 2484, 2043, 3097, 2769, 5436, 4808, 4783].map((s) => ok('castletv', s)),
    ...Array.from({ length: 6 }, () => fail('castletv')),
    ...[3755, 13933, 9136, 7318, 4204, 6035, 5215, 7020].map((s) => ok('NetMirror', s)), fail('netmirror'),
    ...[2298, 8254, 4119, 3791].map((s) => ok('vidout', s)), fail('vidout'),
    ok('hubcloud', 3586), ok('hubcloud', 7468),
    ok('multimovies', 14436), ok('multimovies', 19908), fail('multimovies'),
    // Other languages never count toward the Telugu prior.
    ...Array.from({ length: 9 }, () => ok('insertunit', 900, 'Russian')),
];

test('prior: VM copy - castletv and vidout good, netmirror measured but slow, small samples have none', () => {
    const p = computePriors(VM, { minSamples: 5 });
    assert.deepEqual([...p.keys()].sort(), ['castletv', 'netmirror', 'vidout']);
    const c = p.get('castletv');
    assert.equal(c.ok, 16); assert.equal(c.fail, 6); assert.equal(c.p50Ms, 2264);
    assert.ok(Math.abs(c.reliability - 17 / 24) < 1e-9);
    assert.equal(c.good, true);
    assert.equal(p.get('vidout').p50Ms, 3955);
    assert.equal(p.get('vidout').good, true);
    assert.equal(p.get('netmirror').p50Ms, 6528);
    assert.equal(p.get('netmirror').good, false, 'p50 over 6000 ms');
    assert.equal(p.get('hubcloud'), undefined, '2 reports: no prior');
    assert.equal(p.get('insertunit'), undefined, 'Russian plays do not count');
    assert.ok(c.score > p.get('netmirror').score, 'faster startup outweighs fewer failures here');
});

test('prior: a failing provider scores below zero, a fast reliable one above', () => {
    const rows = [...Array.from({ length: 5 }, () => fail('bad')), ok('bad', 20000),
        ...Array.from({ length: 6 }, () => ok('fast', 1500))];
    const p = computePriors(rows);
    assert.ok(p.get('bad').score < 0);
    assert.equal(p.get('bad').good, false);
    assert.ok(p.get('fast').score > 0.8);
    assert.equal(p.get('fast').good, true);
});

test('prior: cached, read once per TTL, unknown provider scores 0', () => {
    let reads = 0;
    let t = 1000;
    const pr = createProviderPrior({ readRows: () => { reads += 1; return VM; }, now: () => t, ttlMs: 60000 });
    assert.equal(pr.good('CastleTV'), true);
    assert.equal(pr.score('hubcloud'), 0);
    assert.equal(pr.good('hubcloud'), false);
    t += 59000; pr.score('castletv');
    assert.equal(reads, 1);
    t += 2000; pr.score('castletv');
    assert.equal(reads, 2);
});

test('prior: a store read error gives no prior, never throws', () => {
    const pr = createProviderPrior({ readRows: () => { throw new Error('locked'); } });
    assert.equal(pr.score('castletv'), 0);
    assert.equal(pr.good('castletv'), false);
});

// Web run 2026-12-19: HubCloud Telugu at +1463 ms waited for the 2500 ms
// floor. With a good prior the answer goes at Telugu + 400 ms.
test('answer grace: floor kept without a prior, skipped with a good prior or a repeat hit', () => {
    const base = { teluguInHand: true, elapsedMs: 1463, graceMs: 400, floorMs: 2500, secondaryMs: 1500 };
    assert.equal(1463 + answerGraceMs(base), 2500, 'no prior: floor');
    assert.equal(1463 + answerGraceMs({ ...base, priorGood: true }), 1863, 'good prior: Telugu + grace');
    assert.equal(answerGraceMs({ ...base, repeatHit: true }), 400);
    assert.equal(answerGraceMs({ ...base, elapsedMs: 3785 }), 400, 'past the floor: grace only');
    assert.equal(answerGraceMs({ ...base, teluguInHand: false, priorGood: true }), 1500, 'no Telugu: unchanged');
});

test('prior: VM copy 2026-12-21 - the faster provider leads, reliability alone does not decide', () => {
    const rows = [
        ...Array.from({ length: 22 }, (_, i) => ok('castletv', i < 11 ? 2000 : 2499)), ...Array.from({ length: 8 }, () => fail('castletv')),
        ...Array.from({ length: 12 }, (_, i) => ok('netmirror', i < 6 ? 5000 : 5513)), fail('netmirror'),
    ];
    const p = computePriors(rows);
    assert.ok(p.get('castletv').score > p.get('netmirror').score,
        `castletv ${p.get('castletv').score} must outrank netmirror ${p.get('netmirror').score}`);
});

test('prior: speed spans 2-10 s', () => {
    const { speedOf } = require('../lib/runtime/providerPrior');
    assert.equal(speedOf(1500), 1);
    assert.equal(speedOf(2000), 1);
    assert.equal(speedOf(6000), 0.5);
    assert.equal(speedOf(10000), 0);
    assert.equal(speedOf(null), 0);
});
