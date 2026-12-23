'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// Prod 2026-12-21..23: Nexus' breaker was open for most requests, so 201 of
// 265 /api/streams answers were `no-store`, the streams memo had 0 hits in 264
// and the clients sent 131 `?full=1` follow-ups (p50 7.2 s). Nexus gave 0 Telugu rows
// in 73 calls. With Telugu in hand, such a provider must not block the memo.
//
// 1619638 (2026-12-22): ShowsSt answered "null on every source" 1 to 12 s after
// its 20 s deadline. The answer was thrown away, so every retry waited again.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plan = {};
const calls = {};
const stream = (provider, lang) => ({ provider, name: provider, title: `${provider} ${lang}`, quality: '1080p',
    url: `https://cdn.example/${provider}/${lang}.mp4`, container: 'mp4', languages: [lang] });
const NAMES = ['castletv', 'multimovies', 'nexus', 'showsst'];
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

const { history } = require('../lib/metrics/history');
for (let i = 0; i < 30; i++) {
    history().recordCall({ provider: 'nexus', outcome: 'ok', ms: 900, streams: 1, telugu: 0 });
    history().recordCall({ provider: 'castletv', outcome: 'ok', ms: 500, streams: 1, telugu: 1 });
    history().recordCall({ provider: 'multimovies', outcome: 'ok', ms: 900, streams: 1, telugu: 1 });
}
const { metrics, recordProviderOutcome, BREAKER_THRESHOLD } = require('../lib/runtime/metrics');
const trip = (name) => {
    for (let i = 0; i < BREAKER_THRESHOLD; i++) recordProviderOutcome(name, 'error', 1, 0);
    assert.ok(metrics.providerHealth[name].trippedUntil, `precondition: ${name} breaker open`);
};
const untrip = (name) => { metrics.providerHealth[name].trippedUntil = null; metrics.providerHealth[name].consecutiveMisses = 0; };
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

for (const qs of ['', '?full=1']) {
    test(`Telugu in hand, a never-Telugu provider breaker-open: complete answer ${qs || '(first answer)'}`, async () => {
        const id = qs ? 5002 : 5001;
        plan[id] = { castletv: async () => [stream('CastleTV', 'Telugu')] };
        trip('nexus');
        try {
            const { cc, d } = await get(id, qs);
            assert.equal(d.count, 1);
            assert.equal(d.providerErrors, undefined, 'the clients would send ?full=1 for it');
            assert.deepEqual(d.providersSkipped, ['nexus'], 'still named, not hidden');
            assert.match(cc, /max-age=\d+/);
            await get(id, qs);
            assert.equal(calls[`castletv:${id}`], 1, 'the second request is served from the memo');
        } finally { untrip('nexus'); }
    });
}

test('no Telugu in hand: the skipped provider still marks the answer unknown', async () => {
    plan[5003] = { castletv: async () => [stream('CastleTV', 'Hindi')] };
    trip('nexus');
    try {
        const { cc, d } = await get(5003);
        assert.deepEqual(d.providerErrors, ['nexus']);
        assert.equal(cc, 'no-store');
    } finally { untrip('nexus'); }
});

test('a skipped provider that can bring Telugu still marks the answer unknown', async () => {
    plan[5004] = { castletv: async () => [stream('CastleTV', 'Telugu')] };
    trip('multimovies');
    try {
        const { cc, d } = await get(5004);
        assert.deepEqual(d.providerErrors, ['multimovies']);
        assert.equal(cc, 'no-store');
    } finally { untrip('multimovies'); }
});

const timedOutThen = (settled) => async () => Object.assign([], { timedOut: true, settled });
const notListed = () => Object.assign([], { notListed: true });

test('"not in the catalogue" after the deadline is remembered for the title', async () => {
    plan[5005] = { showsst: timedOutThen(sleep(50).then(notListed)) };
    await get(5005);
    await sleep(150);
    await get(5005);
    assert.equal(calls['showsst:5005'], 1, 'the retry does not ask (and wait for) showsst again');
});

test('any other late end is not remembered: the title is asked again', async () => {
    const ends = { 5006: Promise.resolve([]), 5007: Promise.reject(new Error('down')), 5008: Promise.resolve([stream('ShowsSt', 'English')]) };
    for (const end of Object.values(ends)) end.catch(() => {});
    for (const [id, end] of Object.entries(ends)) {
        plan[id] = { showsst: timedOutThen(end) };
        await get(id);
        await sleep(50);
        await get(id);
        assert.equal(calls[`showsst:${id}`], 2, `title ${id}`);
    }
});
