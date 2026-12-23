'use strict';
// ShowsSt's inline playlist. Measured 2026-12-23, Srimathi 1737773: segments
// listed by source.url answered 403 everywhere; those in source.manifest play.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const manifests = require('../lib/media/showsstManifest');

const TS = Buffer.alloc(188 * 40, 0x47);
const list = (host) => `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nhttps://${host}/0.ts\n#EXTINF:10.0,\nhttps://${host}/1.ts\n#EXT-X-ENDLIST\n`;
const GOOD = list('good.example');
const realFetch = global.fetch;
let server; let base; let savedBase; let apiAsks;

beforeEach(async () => {
    manifests._clear();
    const app = express();
    manifests.registerShowsstManifestRoutes(app);
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
    savedBase = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = base;
    apiAsks = [];
});
afterEach(() => {
    global.fetch = realFetch;
    if (savedBase == null) delete process.env.PUBLIC_BASE_URL; else process.env.PUBLIC_BASE_URL = savedBase;
    server.close();
});

function provider(source) {
    global.fetch = async (url, opts) => {
        const u = new URL(url);
        if (u.origin === base) return realFetch(url, opts);
        if (u.hostname === 'q.vidgold.vip') {
            if (u.pathname.startsWith('/subtitles/')) return new Response('{"error":"no subtitles found"}', { status: 404 });
            apiAsks.push(u.search);
            return new Response(JSON.stringify({ subtitles: [], source }), { status: 200 });
        }
        if (u.hostname === 'old.example') return new Response(list('dead.example'), { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
        if (u.hostname === 'good.example') return new Response(TS, { status: 206, headers: { 'content-type': 'video/mp2t' } });
        return new Response('forbidden', { status: 403 });
    };
    delete require.cache[require.resolve('../providers/showsst')];
    const s = require('../providers/showsst');
    s._setVariants({ order: () => ['s1'], ok() {}, fail() {} });
    return s;
}

test('the row plays the inline playlist, not source.url, and keeps the player headers', async () => {
    const s = provider({ url: 'https://old.example/x.m3u8', manifest: GOOD, label: 'B' });
    const [row] = await s.getShowsstStreams('1737773', 'movie');
    assert.equal(row.url, `${base}/showsst/m/movie-1737773-s1.m3u8`);
    assert.equal(row.container, 'hls');
    assert.match(row.headers.Referer, /^https:/);
    const res = await realFetch(row.url);
    assert.equal(res.headers.get('content-type').split(';')[0], 'application/vnd.apple.mpegurl');
    assert.equal(await res.text(), GOOD);
});

test('after a restart the playlist is asked again, once, for the same episode and source', async () => {
    const s = provider({ url: 'https://old.example/x.m3u8', manifest: GOOD });
    const [row] = await s.getShowsstStreams('1399', 'tv', 1, 2);
    assert.equal(row.url, `${base}/showsst/m/tv-1399-1-2-s1.m3u8`);
    manifests._clear();
    apiAsks.length = 0;
    const got = await Promise.all([realFetch(row.url), realFetch(row.url)]);
    assert.deepEqual(await Promise.all(got.map((r) => r.text())), [GOOD, GOOD]);
    assert.deepEqual(apiAsks, ['?id=1399&season=1&episode=2&mode=json&sources=s1']);
});

test('a playlist with relative or plain http uris is not used: source.url stays', async () => {
    for (const bad of [GOOD.replace('https://good.example/1.ts', '1.ts'), GOOD.replace('https:', 'http:'),
        GOOD.replace('#EXTINF', '#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n#EXTINF'), '<html>', 7]) {
        const s = provider({ url: 'https://old.example/x.m3u8', manifest: bad });
        const [row] = await s.getShowsstStreams('1', 'movie');
        assert.equal(row.url, 'https://old.example/x.m3u8');
    }
});

test('a bad name is refused without asking upstream; an upstream failure is 502, no playlist is 404', async () => {
    provider({ url: 'https://old.example/x.m3u8' });
    for (const n of ['movie-1-2-3-s1', 'tv-1-s1', 'movie-x-s1', 'movie-1-s1%2F..']) {
        assert.equal((await realFetch(`${base}/showsst/m/${n}.m3u8`)).status, 400, n);
    }
    assert.equal(apiAsks.length, 0);
    assert.equal((await realFetch(`${base}/showsst/m/movie-1-s1.m3u8`)).status, 404);
    manifests._deps.refetch = async () => { throw new Error('down'); };
    try { assert.equal((await realFetch(`${base}/showsst/m/movie-1-s1.m3u8`)).status, 502); } finally { manifests._deps.refetch = null; }
});

test('the public route asks at most 8 titles upstream at once; the rest get 503', async () => {
    manifests._clear();
    let release; const gate = new Promise((r) => { release = r; }); let asked = 0;
    manifests._deps.refetch = async () => { asked++; await gate; return GOOD; };
    try {
        const all = Array.from({ length: 12 }, (_, i) => realFetch(`${base}/showsst/m/movie-${i + 100}-s1.m3u8`));
        while (asked < 8) await new Promise((r) => setTimeout(r, 5));
        await new Promise((r) => setTimeout(r, 100));
        release();
        const codes = (await Promise.all(all)).map((r) => r.status).sort();
        assert.equal(asked, 8);
        assert.deepEqual(codes, [...Array(8).fill(200), ...Array(4).fill(503)]);
    } finally { release(); manifests._deps.refetch = null; manifests._clear(); }
});
