'use strict';
// A byteCheck that ran out of time is not a refusal. insertunit segments take
// about 3 s against the 2.5 s attempt cap (review 2026-12-20), and the server
// sank every such row as if it were dead. Only a refusal (403/404/410, same
// rule as lib/selfheal/classify segmentVerdict), disguised segments, or bytes
// proven not to be media sink a row.
process.env.SEGMENT_VERIFY_ATTEMPT_MS = '200';
process.env.SEGMENT_VERIFY_BUDGET_MS = '1500';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const sv = require('../lib/media/segmentVerify');

test('provenDead: refusals, disguise and malformed bytes sink; slow and 5xx/429 do not', () => {
    const dead = ['http 403', 'segment http 404', 'variant http 410', 'disguised', 'html', 'segment short 72b',
        'text', 'no ftyp', 'not-m3u8', 'empty-playlist', 'empty-master', 'variant html', 'segment html'];
    for (const reason of dead) assert.equal(sv.provenDead({ ok: false, reason }), true, reason);
    const notDead = ['timeout', 'network fetch failed', 'unreachable', 'error boom', 'http 500', 'segment http 524',
        'http 429', 'segment http 503'];
    for (const reason of notDead) assert.equal(sv.provenDead({ ok: false, reason }), false, reason);
    assert.equal(sv.provenDead({ ok: true }), false);
    assert.equal(sv.provenDead(null), false);
    assert.equal(sv.provenDead(undefined), false);
    assert.equal(sv.provenDead({ ok: false }), true, 'a bare ok:false (no reason) stays a sink, as before');
});

// Route level: real sortStreamsCanonically. The first Telugu row hangs (byte
// check times out), the second is live. Arrival order must hold: a slow row
// is not sunk below a live one. Nothing is removed.
test('/api/streams keeps a byteCheck timeout row in place; it is not sunk as refused', async () => {
    const stub = (rel, exports) => {
        const id = require.resolve(path.join(__dirname, '..', rel));
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const mk = (provider, lang, url) => ({ provider, name: provider, title: `${provider} ${lang}`, quality: '1080p',
        url, container: 'mp4', languages: [lang] });
    const fake = {
        castletv: { name: 'castletv', enabled: true,
            fetch: async () => [mk('Slow', 'Telugu', 'https://slow.example/a.mp4'),
                mk('Live', 'Telugu', 'https://live.example/b.mp4')] },
    };
    stub('providers/registry.js', {
        listProviders: () => Object.keys(fake).map((name) => ({ name, enabled: true })),
        getProvider: (n) => fake[String(n).toLowerCase()] || null,
        getCookieStats: () => ({}),
        PROVIDER_DEADLINE_MS: 20000,
    });
    process.env.PRIMARY_PROVIDERS = 'castletv';
    process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
    const realTmdb = require('../utils/tmdb');
    stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000002' });

    const mp4 = Buffer.alloc(4096, 0);
    mp4.writeUInt32BE(32, 0); mp4.write('ftyp', 4, 'latin1'); mp4.write('isom', 8, 'latin1');
    const realFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        const u = String(url);
        if (u.startsWith('http://127.0.0.1')) return realFetch(url, init);
        if (u.startsWith('https://slow.example/')) {
            return new Promise((res, rej) => {
                const t = setTimeout(() => res(new Response(mp4, { status: 206 })), 3000);
                if (init && init.signal) init.signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.name = 'AbortError'; rej(e); });
            });
        }
        if (u.startsWith('https://live.example/')) return Promise.resolve(new Response(mp4, { status: 206, headers: { 'content-type': 'video/mp4' } }));
        return Promise.resolve(new Response('', { status: 404 }));
    };
    const app = require('../apiServer');
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((r) => server.once('listening', r));
        const r = await realFetch(`http://127.0.0.1:${server.address().port}/api/streams/movie/4243`);
        const d = await r.json();
        assert.equal(d.count, 2, 'nothing removed');
        const slow = d.streams.find((x) => x.provider === 'Slow');
        assert.deepEqual(slow.byteCheck, { ok: false, reason: 'timeout' }, 'the verdict is still reported');
        assert.deepEqual(d.streams.map((x) => x.provider), ['Slow', 'Live'], 'a timeout does not sink the row');
    } finally {
        server.close();
        globalThis.fetch = realFetch;
    }
});
