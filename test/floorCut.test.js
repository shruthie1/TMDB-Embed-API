'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// 2026-12-21 floor cut. Prod 2026-12-19..21: 71 of 169 Telugu first answers
// held the 2.5 s floor (EARLY_ANSWER_FLOOR_MS) although a Telugu row was in
// hand at p50 +26 ms (a cached gdmirror row: no prior). A good-prior
// provider's (castletv) Telugu row landing later still waited for the floor.
// Now it ends the floor FIRST_ANSWER_GRACE_MS after it lands.
//
// Harness copied from noTeluguWait.test.js:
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
// castletv: a measured good prior (6 Telugu plays, p50 1500 ms, 0 fails).
{
    const { getStore } = require('../utils/store');
    for (let i = 0; i < 6; i++) {
        getStore().recordPlayback({ tmdbId: 9100 + i, type: 'movie', season: 0, episode: 0, provider: 'castletv',
            mediaIdentity: `cdn.example/castletv/${i}.mp4`, ok: true, startupMs: 1500, audioLang: 'Telugu' });
    }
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

test('a good-prior Telugu row landing after an unmeasured one ends the floor', async () => {
    plan[4101] = {
        gdmirror: async () => { await sleep(50); return [stream('GDMirror', 'Telugu')]; },
        castletv: async () => { await sleep(700); return [stream('CastleTV', 'Telugu')]; },
        hubcloud: async () => { await sleep(5000); return [stream('HubCloud', 'Hindi')]; },
    };
    const first = await get(4101);
    console.log(`[measure] floor-cut ${first.ms}ms: ${first.d.streams.map((s) => s.provider).join(' ')}`);
    assert.ok(first.ms >= 1000 && first.ms < 1900, `answered at ${first.ms}ms: castletv +700 ms + 400 ms grace, not the 2.5 s floor`);
    assert.equal(first.d.streams[0].provider, 'CastleTV', 'the good-prior Telugu row leads');
    assert.ok(first.d.streams.some((s) => s.provider === 'GDMirror'), 'the other Telugu row is kept');
    assert.equal(first.d.partial, true, 'hubcloud follows in the full answer');
});

test('no good-prior Telugu row: the floor holds as before', async () => {
    plan[4102] = {
        gdmirror: async () => { await sleep(50); return [stream('GDMirror', 'Telugu')]; },
        castletv: async () => { await sleep(300); return [stream('CastleTV', 'Hindi')]; },
        hubcloud: async () => { await sleep(5000); return [stream('HubCloud', 'Hindi')]; },
    };
    const first = await get(4102);
    console.log(`[measure] floor-held ${first.ms}ms`);
    assert.ok(first.ms >= 2400 && first.ms < 3200, `answered at ${first.ms}ms`);
});

test('makes no outbound network call', () => {
    assert.deepStrictEqual(outbound, []);
});
