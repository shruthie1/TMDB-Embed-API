'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// Prod VM1 2026-12-23 19:56 to 12-24 04:56 UTC: 23 /api/streams lookups, 0
// memo hits, 15 of them repeats of a key already asked. 14 were blocked only
// by insertunit (page HTTP 422 on every title, breaker open) and 2 more by a
// 5 min cached partial (cineverse, gdmirror). A rebuild before that breaker
// reopens, or before that partial entry ends, gives the same answer, so the
// memo may keep it until then: short, and still marked in providerErrors.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plan = {};
const calls = {};
const stream = (provider, lang) => ({ provider, name: provider, title: `${provider} ${lang}`, quality: '1080p',
    url: `https://cdn.example/${provider}/${lang}.mp4`, container: 'mp4', languages: [lang] });
const NAMES = ['castletv', 'insertunit', 'gdmirror'];
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true,
    fetch: async (ctx) => {
        const k = `${name}:${ctx.tmdbId}`;
        calls[k] = (calls[k] || 0) + 1;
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
process.env.PRIMARY_PROVIDERS = 'castletv';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
process.env.REQUEST_BUDGET_MS = '6000';
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
    return Promise.reject(new Error(`outbound fetch blocked in test: ${u}`));
};
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
stub('utils/tmdb.js', { ...require('../utils/tmdb'), resolveImdbId: async () => 'tt0000001' });

const { metrics, recordProviderOutcome, BREAKER_THRESHOLD } = require('../lib/runtime/metrics');
const trip = (name, forMs = null) => {
    for (let i = 0; i < BREAKER_THRESHOLD; i++) recordProviderOutcome(name, 'error', 1, 0);
    assert.ok(metrics.providerHealth[name].trippedUntil, `precondition: ${name} breaker open`);
    if (forMs != null) metrics.providerHealth[name].trippedUntil = Date.now() + forMs;
};
const untrip = (name) => { if (!metrics.providerHealth[name]) return; metrics.providerHealth[name].trippedUntil = null; metrics.providerHealth[name].consecutiveMisses = 0; };
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
async function get(id, qs = '') {
    const r = await fetch(`${base}/api/streams/movie/${id}${qs}`);
    return { cc: r.headers.get('cache-control'), d: await r.json() };
}

test('breaker-open provider that can bring Telugu: memo kept short, still marked unknown', async () => {
    plan[6001] = { castletv: async () => [stream('CastleTV', 'Telugu')] };
    trip('insertunit');
    try {
        const a = await get(6001, '?full=1');
        assert.deepEqual(a.d.providerErrors, ['insertunit'], 'still named as unknown');
        assert.equal(a.cc, 'no-store');
        const b = await get(6001);
        assert.equal(b.d.cached, true, 'the repeat open is served from the memo');
        assert.deepEqual(b.d.providerErrors, ['insertunit'], 'a memo hit keeps the mark');
        assert.equal(b.cc, 'no-store', 'no browser cache past the breaker window');
    } finally { untrip('insertunit'); }
});

test('the memo ends when the breaker reopens: the provider is asked again', async () => {
    plan[6002] = { castletv: async () => [stream('CastleTV', 'Hindi')], insertunit: async () => [stream('insertunit', 'Telugu')] };
    trip('insertunit', 300);
    try {
        const a = await get(6002, '?full=1');
        assert.deepEqual(a.d.providerErrors, ['insertunit']);
        assert.equal((await get(6002)).d.cached, true, 'inside the window: memo');
        await sleep(400);
        const c = await get(6002);
        assert.equal(calls['insertunit:6002'], 1, 'after the window insertunit is asked');
        assert.ok(c.d.streams.some((s) => (s.languages || []).includes('Telugu')), 'its Telugu row is in the answer');
    } finally { untrip('insertunit'); }
});

test('a provider that threw without opening its breaker still blocks the memo', async () => {
    untrip('insertunit');
    plan[6003] = { castletv: async () => [stream('CastleTV', 'Telugu')], insertunit: async () => { throw new Error('HTTP 500'); } };
    await get(6003, '?full=1');
    const b = await get(6003, '?full=1');
    assert.notEqual(b.d.cached, true, 'rebuilt: insertunit may answer next time');
    assert.equal(calls['insertunit:6003'], 2);
    untrip('insertunit');
});

test('a cached partial provider: memo kept while its partial rows are what a rebuild would serve', async () => {
    plan[6004] = {
        castletv: async () => [stream('CastleTV', 'Hindi')],
        gdmirror: async () => Object.assign([stream('gdmirror', 'Telugu')], { upstreamError: 'one server not heard' }),
    };
    const a = await get(6004, '?full=1');
    assert.deepEqual(a.d.providerErrors, ['gdmirror']);
    const b = await get(6004);
    assert.equal(b.d.cached, true, 'served from the memo');
    assert.deepEqual(b.d.providerErrors, ['gdmirror'], 'still marked');
    assert.equal(calls['gdmirror:6004'], 1);
});

// Review 2026-12-24: a ?refresh=1 run that is not memoised itself (another
// provider failed) can cache a new partial entry, now with the Telugu row. The
// old short memo was built on the entry it replaced, so it must not be served.
test('a cached partial replaced by a newer one ends the memo built on the old one', async () => {
    let run = 0;
    plan[6005] = {
        castletv: async () => { if (run > 1) throw new Error('HTTP 500'); return [stream('CastleTV', 'Hindi')]; },
        gdmirror: async () => Object.assign([stream('gdmirror', run > 1 ? 'Telugu' : 'Hindi')], { upstreamError: 'one server not heard' }),
    };
    run = 1;
    await get(6005, '?full=1');
    assert.equal((await get(6005)).d.cached, true, 'precondition: short memo');
    run = 2;
    await sleep(5);
    await get(6005, '?refresh=1&full=1');
    const c = await get(6005, '?full=1');
    assert.ok(c.d.streams.some((s) => s.provider === 'gdmirror' && s.languages.includes('Telugu')), 'the newer Telugu row is served');
    untrip('castletv');
});
