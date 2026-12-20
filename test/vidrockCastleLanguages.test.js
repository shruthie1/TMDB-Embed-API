'use strict';
// vidrock 27205 (review 2026-12-20): Solara and Altair rows point at the same
// Castle CDN files (hscow/fcxmb) as Castle's Tamil rows, but carry
// languages: [] (no PMT tag read yet). Castle's row for the same file path
// knows the language. The merged answer copies it to the vidrock row that has
// none. A vidrock row with its own languages keeps them.
process.env.SEGMENT_VERIFY_ATTEMPT_MS = '100';
process.env.SEGMENT_VERIFY_BUDGET_MS = '500';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

test('/api/streams copies Castle languages to a vidrock row on the same file path', async () => {
    const stub = (rel, exports) => {
        const id = require.resolve(path.join(__dirname, '..', rel));
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const row = (provider, name, url, languages) => ({ provider, name, title: name, quality: '720p', url, container: 'hls', languages });
    const fake = {
        castletv: { name: 'castletv', enabled: true, fetch: async () => [
            row('CastleTV', 'CastleTV Tamil | 720p', 'https://img1.hscow.com/hls_mps/aaa/720/index.m3u8?sig=castle', ['Tamil']),
            row('CastleTV', 'CastleTV English | 720p', 'https://img1.fcxmb.com/hls_mps/eee/720/index.m3u8?sig=castle', ['English']),
        ] },
        vidrock: { name: 'vidrock', enabled: true, fetch: async () => [
            // Same file as Castle's Tamil row, other subdomain and query.
            row('vidrock', 'VidRock | 720p | Solara', 'https://img.hscow.com/hls_mps/aaa/720/index.m3u8?sig=vr', []),
            // Own languages: untouched.
            row('vidrock', 'VidRock | 720p | Altair', 'https://img1.fcxmb.com/hls_mps/eee/720/index.m3u8?sig=vr2', ['Hindi']),
            // A file Castle did not list: stays unknown.
            row('vidrock', 'VidRock | 720p | Nova', 'https://img1.hscow.com/hls_mps/zzz/720/index.m3u8', []),
        ] },
    };
    stub('providers/registry.js', {
        listProviders: () => Object.keys(fake).map((name) => ({ name, enabled: true })),
        getProvider: (n) => fake[String(n).toLowerCase()] || null,
        getCookieStats: () => ({}),
        PROVIDER_DEADLINE_MS: 20000,
    });
    process.env.PRIMARY_PROVIDERS = 'castletv,vidrock';
    process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
    const realTmdb = require('../utils/tmdb');
    stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000003' });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => (String(url).startsWith('http://127.0.0.1')
        ? realFetch(url, init) : Promise.resolve(new Response('', { status: 404 })));
    const app = require('../apiServer');
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((r) => server.once('listening', r));
        const r = await realFetch(`http://127.0.0.1:${server.address().port}/api/streams/movie/4244`);
        const d = await r.json();
        const by = (needle) => d.streams.find((x) => x.provider === 'vidrock' && String(x.name).includes(needle));
        assert.ok(by('Solara') && by('Altair') && by('Nova'), 'every vidrock row served');
        assert.deepEqual(by('Solara').languages, ['Tamil']);
        assert.deepEqual(by('Altair').languages, ['Hindi']);
        assert.deepEqual(by('Nova').languages, []);
    } finally {
        server.close();
        globalThis.fetch = realFetch;
    }
});
