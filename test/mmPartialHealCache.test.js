'use strict';
// A MultiMovies partial answer whose unheard VidBolt servers all answered in
// the background (lib/mmhub/partialHeal.js) reads full from the provider
// cache: the same 5 min entry, no partial label, no new MM run. A 0-row
// partial run (not cached) gets its late rows cached so the next request has
// them. A heal for a different answer (no shared anchor) changes nothing.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

let calls = 0;
const ANCHOR = 'https://cdn-mm.example/heal-anchor/master.m3u8';
const LATE = 'https://cdn-mm.example/heal-late/master.m3u8';
const row = (url, languages) => ({ provider: 'multimovies', name: 'multimovies', title: 'multimovies',
    quality: '1080p', url, container: 'hls', languages });
// tmdbId -> what the fake run returns.
const answers = {
    '700001': () => Object.assign([row(ANCHOR, ['Hindi'])], { upstreamError: 'multimovies vidbolt server(s) not heard: quantum(cut)' }),
    '700002': () => Object.assign([], { upstreamError: 'multimovies vidbolt server(s) not heard: quantum(cut)' }),
    '700003': () => Object.assign([row(ANCHOR, ['Hindi'])], { upstreamError: 'multimovies vidbolt server(s) not heard: quantum(cut)' }),
};
const fake = {
    multimovies: { name: 'multimovies', enabled: true, fetch: async (ctx) => { calls++; return answers[ctx.tmdbId](); } },
};
stub('providers/registry.js', {
    listProviders: () => Object.keys(fake).map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', {
    provenDead: require('../lib/media/segmentVerify').provenDead,
    verifyTopStreams: async (s) => s,
    verifyOne: async () => ({ ok: true, container: 'ts' }),
    cachedVerify: async () => ({ ok: true, container: 'ts' }),
});
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000002' });
require('../lib/mmhub/hub')._setReader(async () => ({ servers: [] }));
const partialHeal = require('../lib/mmhub/partialHeal');
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const single = async (id) => (await fetch(`${base}/api/streams/multimovies/movie/${id}`)).json();

test('a healed partial entry reads full, from the same cache entry', async () => {
    calls = 0;
    const first = await single('700001');
    assert.ok(first.providerError, 'first answer is partial');
    assert.strictEqual(calls, 1);
    const hit = await single('700001');
    assert.match(hit.providerError || '', /cached partial/, 'cached partial before the heal');

    partialHeal.healed({ provider: 'multimovies', tmdbId: '700001', type: 'movie', season: null, episode: null,
        anchors: [ANCHOR], rows: [] });
    const healed = await single('700001');
    assert.strictEqual(calls, 1, 'no new MM run');
    assert.strictEqual(healed.providerError, undefined, 'label cleared');
    assert.strictEqual(healed.count, 1);
});

test('a heal for another answer (no shared anchor) leaves the label', async () => {
    calls = 0;
    await single('700003');
    partialHeal.healed({ provider: 'multimovies', tmdbId: '700003', type: 'movie', season: null, episode: null,
        anchors: ['https://cdn-mm.example/other/master.m3u8'], rows: [] });
    const hit = await single('700003');
    assert.strictEqual(calls, 1);
    assert.match(hit.providerError || '', /cached partial/);
});

test('a healed 0-row partial run caches its late rows as a full answer', async () => {
    calls = 0;
    const first = await single('700002');
    assert.strictEqual(first.count, 0);
    assert.ok(first.providerError);
    partialHeal.healed({ provider: 'multimovies', tmdbId: '700002', type: 'movie', season: null, episode: null,
        anchors: [], rows: [row(LATE, ['Telugu'])] });
    const next = await single('700002');
    assert.strictEqual(calls, 1, 'served from cache, no new MM run');
    assert.strictEqual(next.providerError, undefined);
    assert.strictEqual(next.count, 1);
    assert.ok(next.streams[0].languages.includes('Telugu'), 'the late Telugu row is served');
});
