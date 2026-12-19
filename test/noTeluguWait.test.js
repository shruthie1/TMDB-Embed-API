'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// 656908 (prod, 2026-12-19, request 5e8e32e5): PRIMARY_PROVIDERS was
// castletv,netmirror. Castle gave 0 rows at +1.0 s, NetMirror was skipped by
// its breaker, so the "primaries" were done and the rest got 1.5 s. The first
// answer left at +2.5 s with insertunit (Russian), vidout and vidrift (Hindi).
// MultiMovies' Telugu row came at +3.35 s, hubcloud's at +4.4 s.
//
// Now, with no Telugu row in hand, the answer waits for a Telugu row (then
// FIRST_ANSWER_GRACE_MS) or for every provider that can still bring one, up to
// the request budget. The wait set comes from measured data
// (lib/runtime/teluguWait.js), not only from the static list.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plan = {};
const stream = (provider, lang) => ({ provider, name: provider, title: `${provider} ${lang}`, quality: '1080p',
    url: `https://cdn.example/${provider}/${lang}.mp4`, container: 'mp4', languages: [lang] });
const NAMES = ['castletv', 'netmirror', 'insertunit', 'multimovies', 'hubcloud', 'gdmirror'];
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true,
    fetch: async (ctx) => {
        const f = plan[ctx.tmdbId] && plan[ctx.tmdbId][name];
        return f ? f() : [];
    },
}]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
process.env.PRIMARY_PROVIDERS = 'castletv,netmirror';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
process.env.REQUEST_BUDGET_MS = '6000';
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
    outbound.push(u);
    return Promise.reject(new Error(`outbound fetch blocked in test: ${u}`));
};
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

// Measured history before the first request (the plan is computed once and
// cached): insertunit 30 calls, never Telugu; multimovies Telugu at ~3 s;
// castletv mostly empty lately. The VM's 14 minutes of v8 data looked alike.
const { history } = require('../lib/metrics/history');
for (let i = 0; i < 30; i++) {
    history().recordCall({ provider: 'insertunit', outcome: 'ok', ms: 2400, streams: 1, telugu: 0 });
    history().recordCall({ provider: 'multimovies', outcome: 'ok', ms: 3000, streams: 2, telugu: i % 3 ? 1 : 0 });
    history().recordCall({ provider: 'castletv', outcome: i % 10 ? 'empty' : 'ok', ms: 1000, streams: i % 10 ? 0 : 1, telugu: i % 10 ? 0 : 1 });
}
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
async function get(id) {
    const t0 = Date.now();
    const r = await fetch(`${base}/api/streams/movie/${id}`);
    return { ms: Date.now() - t0, d: await r.json() };
}

test('656908 timings: a Telugu row at 3.3 s is in the first answer', async () => {
    plan[4001] = {
        castletv: async () => { await sleep(1000); return []; },
        netmirror: async () => [],
        insertunit: async () => { await sleep(2400); return [stream('InsertUnit', 'Russian')]; },
        multimovies: async () => { await sleep(3300); return [stream('MultiMovies', 'Telugu')]; },
        hubcloud: async () => { await sleep(4400); return [stream('HubCloud', 'Telugu')]; },
        gdmirror: async () => { await sleep(8000); return [stream('GDMirror', 'Telugu')]; },
    };
    const first = await get(4001);
    console.log(`[measure] late-telugu first answer ${first.ms}ms: ${first.d.streams.map((s) => `${s.provider}/${s.languages}`).join(' ')}`);
    assert.equal(first.d.streams[0].provider, 'MultiMovies', 'Telugu ranks first in the first answer');
    assert.ok(first.d.streams.some((s) => s.provider === 'InsertUnit'), 'the Russian row is kept, not dropped');
    assert.ok(first.ms >= 3300 && first.ms < 4300, `answered at ${first.ms}ms: Telugu + grace, not the budget`);
    assert.equal(first.d.partial, true);
});

test('no Telugu anywhere: answers once every provider that can bring one has settled', async () => {
    plan[4002] = {
        castletv: async () => { await sleep(500); return [stream('CastleTV', 'Hindi')]; },
        multimovies: async () => { await sleep(2000); return [stream('MultiMovies', 'Hindi')]; },
        gdmirror: async () => { await sleep(4000); return [stream('GDMirror', 'Tamil')]; },
    };
    const first = await get(4002);
    console.log(`[measure] no-telugu all-settled ${first.ms}ms`);
    assert.ok(first.ms >= 4000 && first.ms < 5000, `answered at ${first.ms}ms`);
    assert.deepEqual(first.d.streams.map((s) => s.provider).sort(), ['CastleTV', 'GDMirror', 'MultiMovies']);
});

test('no Telugu anywhere and a provider hangs: answers at the request budget', async () => {
    plan[4003] = {
        castletv: async () => { await sleep(300); return [stream('CastleTV', 'Hindi')]; },
        gdmirror: async () => { await sleep(9000); return [stream('GDMirror', 'Telugu')]; },
    };
    const first = await get(4003);
    console.log(`[measure] no-telugu budget ${first.ms}ms`);
    assert.ok(first.ms >= 5900 && first.ms < 6800, `answered at ${first.ms}ms (budget 6000)`);
    assert.deepEqual(first.d.streams.map((s) => s.provider), ['CastleTV']);
    assert.equal(first.d.partial, true);
});

test('a provider the data shows never returns Telugu is not waited for past SECONDARY_GRACE_MS', async () => {
    plan[4004] = {
        castletv: async () => { await sleep(300); return [stream('CastleTV', 'Hindi')]; },
        multimovies: async () => { await sleep(1500); return []; },
        insertunit: async () => { await sleep(5500); return [stream('InsertUnit', 'Russian')]; },
    };
    const first = await get(4004);
    console.log(`[measure] noTelugu cut ${first.ms}ms`);
    // Everyone else is done by 1.5 s; insertunit gets 1.5 s more.
    assert.ok(first.ms >= 2900 && first.ms < 4000, `answered at ${first.ms}ms`);
    assert.ok(!first.d.streams.some((s) => s.provider === 'InsertUnit'));
});

test('Telugu in hand: unchanged, answers at the 2.5 s floor without the slow rest', async () => {
    plan[4005] = {
        castletv: async () => { await sleep(300); return [stream('CastleTV', 'Telugu')]; },
        gdmirror: async () => { await sleep(5000); return [stream('GDMirror', 'Hindi')]; },
    };
    const first = await get(4005);
    console.log(`[measure] telugu-in-hand ${first.ms}ms`);
    assert.ok(first.ms >= 2400 && first.ms < 3200, `answered at ${first.ms}ms`);
    assert.deepEqual(first.d.streams.map((s) => s.provider), ['CastleTV']);
});

test('per-title memory: a provider that gave this title Telugu before answers without the floor', async () => {
    const { getStore } = require('../utils/store');
    getStore().lkgPut({ tmdbId: 4006, type: 'movie', season: 0, episode: 0, provider: 'hubcloud',
        mediaIdentity: 'cdn.example/HubCloud/Telugu.mp4', row: stream('HubCloud', 'Telugu'), expiresAt: Date.now() + 3600000 });
    plan[4006] = {
        castletv: async () => { await sleep(200); return []; },
        hubcloud: async () => { await sleep(300); return [stream('HubCloud', 'Telugu')]; },
        gdmirror: async () => { await sleep(5000); return [stream('GDMirror', 'Hindi')]; },
    };
    const first = await get(4006);
    console.log(`[measure] per-title hit ${first.ms}ms`);
    assert.ok(first.ms < 1500, `answered at ${first.ms}ms`);
    assert.equal(first.d.streams[0].provider, 'HubCloud');
});

test('makes no outbound network call', () => {
    assert.deepStrictEqual(outbound, []);
});
