'use strict';
// Audit 2026-12-19: the single-provider route /api/streams/:provider/... did
// not call languagesLater.apply, so file tags and late rows that landed after
// a provider answered reached the aggregate route only. Same semantics now:
// a provider-cache hit and a fresh answer both get the overlay and the extras.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

let calls = 0;
const ANCHOR = 'https://cdn-mm.example/anchor/master.m3u8';
const LATE = 'https://cdn-mm.example/late/master.m3u8';
const fake = {
    multimovies: { name: 'multimovies', enabled: true, fetch: async () => {
        calls++;
        return [{ provider: 'multimovies', name: 'multimovies', title: 'multimovies', quality: '1080p',
            url: ANCHOR, container: 'hls', languages: [] }];
    } },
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
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });
require('../lib/mmhub/hub')._setReader(async () => ({ servers: [] }));
const languagesLater = require('../lib/media/languagesLater');
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const has = (body, needle) => body.streams.some((s) => decodeURIComponent(s.url).includes(needle));

test('single-provider route applies late tags and late rows, on cache hit and on a fresh run', async () => {
    const first = await (await fetch(`${base}/api/streams/multimovies/movie/990001`)).json();
    assert.strictEqual(calls, 1);
    assert.strictEqual(first.count, 1);
    assert.ok(!has(first, '/late/'), 'no late row before it lands');

    // A late server answer and a file-tag probe land after the answer went out.
    languagesLater.rowsLater('multimovies', 990001, [ANCHOR], [{ provider: 'multimovies', name: 'multimovies',
        title: 'multimovies', quality: '720p', url: LATE, container: 'hls', languages: ['Telugu'] }], 60000);
    await languagesLater.later('multimovies', 990001, async () => [{ provider: 'multimovies', url: ANCHOR,
        quality: '1080p', container: 'hls', languages: ['Telugu'] }]);

    const hit = await (await fetch(`${base}/api/streams/multimovies/movie/990001`)).json();
    assert.strictEqual(calls, 1, 'served from the provider cache');
    assert.strictEqual(hit.count, 2, 'late row appended on a cache hit');
    assert.ok(has(hit, '/late/'));
    const anchor = hit.streams.find((s) => decodeURIComponent(s.url).includes('/anchor/'));
    assert.deepStrictEqual(anchor.languages, ['Telugu'], 'late file tag applied on a cache hit');

    const fresh = await (await fetch(`${base}/api/streams/multimovies/movie/990001?refresh=1`)).json();
    assert.strictEqual(calls, 2, '?refresh=1 runs the provider');
    assert.strictEqual(fresh.count, 2, 'late row appended on a fresh run');
    const a2 = fresh.streams.find((s) => decodeURIComponent(s.url).includes('/anchor/'));
    assert.deepStrictEqual(a2.languages, ['Telugu'], 'late file tag applied on a fresh run');
});
