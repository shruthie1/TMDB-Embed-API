'use strict';
// Seek-bar thumbnails (docs/api/thumbnails.md): the optional row field, the
// WebVTT parser, and GET /api/thumbs/vtt|sprite, the pass-through for browsers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const thumbs = require('../lib/media/seekThumbs');

const VTT_URL = 'https://media.example/range/tok.css';
const SPRITE_URL = 'https://media.example/range/tok.html';
const HEADERS = { Referer: 'https://player.example/', Origin: 'https://player.example', 'User-Agent': 'UA' };
const vttText = (sprite = SPRITE_URL) => [
    'WEBVTT', '',
    '00:00:00.000 --> 00:01:00.000', `${sprite}#xywh=1,1,238,132`, '',
    '00:01:00.000 --> 00:02:00.000', `${sprite}#xywh=241,1,238,132`, '',
    '02:57:00.000 --> 02:57:02.443', `${sprite}#xywh=1681,2279,238,132`, '',
].join('\n');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);

test('parseVtt reads times, resolves relative sprite URLs and the xywh fragment', () => {
    const text = 'WEBVTT\n\n1\n00:00.000 --> 01:00.500\nsprite.jpg#xywh=1,1,238,132\n\n01:00.500 --> 02:00.000\n/abs/s2.jpg#xywh=241,135,238,132\n';
    const cues = thumbs.parseVtt(text, 'https://media.example/thumbs/t.vtt');
    assert.deepEqual(cues, [
        { start: 0, end: 60.5, url: 'https://media.example/thumbs/sprite.jpg', xywh: { x: 1, y: 1, w: 238, h: 132 } },
        { start: 60.5, end: 120, url: 'https://media.example/abs/s2.jpg', xywh: { x: 241, y: 135, w: 238, h: 132 } },
    ]);
    assert.deepEqual(thumbs.parseVtt('not a vtt', VTT_URL), []);
    assert.equal(thumbs.parseVtt(vttText(), VTT_URL).length, 3);
});

test('cueAt finds the cue for a time, holds the last one, and is null before the first', () => {
    const cues = thumbs.parseVtt(vttText(), VTT_URL);
    assert.equal(thumbs.cueAt(cues, 0).xywh.x, 1);
    assert.equal(thumbs.cueAt(cues, 59.99).xywh.x, 1);
    assert.equal(thumbs.cueAt(cues, 60).xywh.x, 241);
    assert.equal(thumbs.cueAt(cues, 10621).xywh.x, 1681);
    assert.equal(thumbs.cueAt(cues, 999999).xywh.x, 1681);
    assert.equal(thumbs.cueAt(cues, -1), null);
    assert.equal(thumbs.cueAt([], 5), null);
});

test('sanitize keeps a public https vtt, an optional sprite and only request headers', () => {
    assert.deepEqual(thumbs.sanitize({ vtt: VTT_URL, sprite: SPRITE_URL, headers: { ...HEADERS, Cookie: 'x', 'X-Evil': 'y' } }),
        { vtt: VTT_URL, sprite: SPRITE_URL, headers: HEADERS });
    assert.deepEqual(thumbs.sanitize({ vtt: VTT_URL }), { vtt: VTT_URL, headers: {} });
    assert.equal(thumbs.sanitize({ vtt: 'http://media.example/a.vtt' }), null);
    assert.equal(thumbs.sanitize({ vtt: 'https://127.0.0.1/a.vtt' }), null);
    assert.equal(thumbs.sanitize({ sprite: SPRITE_URL }), null);
    assert.equal(thumbs.sanitize('x'), null);
    assert.deepEqual(thumbs.sanitize({ vtt: VTT_URL, sprite: 'javascript:alert(1)', headers: { Referer: 'a\r\nb' } }), { vtt: VTT_URL, headers: {} });
});

test('normaliseStream keeps a valid thumbnails field and drops a bad one', () => {
    const { normaliseStream } = require('../utils/streamSchema');
    const row = normaliseStream({ url: 'https://h.example/m.m3u8', provider: 'hubcloud', thumbnails: { vtt: VTT_URL, sprite: SPRITE_URL, headers: HEADERS } });
    assert.deepEqual(row.thumbnails, { vtt: VTT_URL, sprite: SPRITE_URL, headers: HEADERS });
    assert.equal('thumbnails' in normaliseStream({ url: 'https://h.example/m.m3u8', thumbnails: { vtt: 'ftp://x' } }), false);
    assert.equal('thumbnails' in normaliseStream({ url: 'https://h.example/m.m3u8' }), false);
});

// ---- pass-through route ----------------------------------------------------
async function serve(fetchImpl, opts = {}) {
    const app = express();
    const calls = [];
    const box = thumbs.createSeekThumbs({ fetchImpl: async (url, o) => { calls.push({ url, o }); return fetchImpl(url, o); }, ...opts });
    box.register(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    return { box, calls, base, close: () => server.close(), get: (kind, u) => fetch(`${base}/api/thumbs/${kind}?u=${encodeURIComponent(u)}`) };
}
const upstream = (url) => url === VTT_URL ? { status: 200, body: Buffer.from(vttText()) }
    : url === SPRITE_URL ? { status: 200, body: JPEG } : { status: 404, body: Buffer.alloc(0) };

test('route refuses any URL no served row named, with no upstream request (no open proxy)', async () => {
    const s = await serve(upstream);
    try {
        for (const [kind, u] of [['vtt', VTT_URL], ['sprite', SPRITE_URL], ['vtt', 'https://other.example/x.vtt'], ['vtt', 'not a url']]) {
            const r = await s.get(kind, u);
            assert.equal(r.status, 403, `${kind} ${u}`);
            assert.equal(r.headers.get('cache-control'), 'no-store');
        }
        // Named as a vtt, asked as a sprite: refused too.
        s.box.remember([{ url: 'https://media.example/m.js', thumbnails: { vtt: VTT_URL, headers: HEADERS } }]);
        assert.equal((await s.get('sprite', VTT_URL)).status, 403);
        assert.equal(s.calls.length, 0);
    } finally { s.close(); }
});

test('route fetches the named VTT with the row headers and rewrites sprite URLs to itself', async () => {
    const s = await serve(upstream);
    try {
        s.box.remember([{ url: 'https://media.example/m.js', thumbnails: { vtt: VTT_URL, sprite: SPRITE_URL, headers: HEADERS } }]);
        const r = await s.get('vtt', VTT_URL);
        assert.equal(r.status, 200);
        assert.match(r.headers.get('content-type'), /^text\/vtt/);
        assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable');
        const text = await r.text();
        const cues = thumbs.parseVtt(text, 'http://ours.example/api/thumbs/vtt');
        assert.equal(cues.length, 3);
        assert.ok(cues.every(c => c.url === `http://ours.example/api/thumbs/sprite?u=${encodeURIComponent(SPRITE_URL)}`), text);
        assert.deepEqual(cues[2].xywh, { x: 1681, y: 2279, w: 238, h: 132 });
        assert.deepEqual(s.calls[0].o.headers, HEADERS);
        assert.equal(s.calls[0].o.maxBytes, thumbs.LIMITS.vtt.maxBytes);
        assert.equal(s.calls[0].o.timeoutMs, thumbs.LIMITS.vtt.timeoutMs);

        const img = await s.get('sprite', SPRITE_URL);
        assert.equal(img.status, 200);
        assert.equal(img.headers.get('content-type'), 'image/jpeg');
        assert.equal(Buffer.compare(Buffer.from(await img.arrayBuffer()), JPEG), 0);
        assert.equal(s.calls[1].o.maxBytes, thumbs.LIMITS.sprite.maxBytes);
        assert.equal(s.calls[1].o.timeoutMs, thumbs.LIMITS.sprite.timeoutMs);

        // Cached: no second upstream request for either file.
        assert.equal((await s.get('vtt', VTT_URL)).status, 200);
        assert.equal((await s.get('sprite', SPRITE_URL)).status, 200);
        assert.equal(s.calls.length, 2);
    } finally { s.close(); }
});

test('a sprite named only inside the VTT is allowed on the row hosts; a foreign host is dropped', async () => {
    const own = 'https://media.example/range/second.jpg';
    const foreign = 'https://evil.example/x.jpg';
    const text = `WEBVTT\n\n00:00.000 --> 01:00.000\n${own}#xywh=0,0,10,10\n\n01:00.000 --> 02:00.000\n${foreign}#xywh=0,0,10,10\n`;
    const s = await serve(url => url === VTT_URL ? { status: 200, body: Buffer.from(text) } : { status: 200, body: JPEG });
    try {
        s.box.remember([{ thumbnails: { vtt: VTT_URL, headers: HEADERS } }]);
        const cues = thumbs.parseVtt(await (await s.get('vtt', VTT_URL)).text(), 'http://o.example/api/thumbs/vtt');
        assert.equal(cues.length, 1);
        assert.match(cues[0].url, /second\.jpg$/);
        assert.equal((await s.get('sprite', own)).status, 200);
        assert.equal((await s.get('sprite', foreign)).status, 403);
        assert.ok(s.calls.every(c => !c.url.startsWith('https://evil.example')));
    } finally { s.close(); }
});

test('caps: redirect, oversize, timeout, wrong content and upstream errors are not cached', async () => {
    const cases = [
        [{ status: 302, location: 'https://www.google.com/', body: Buffer.alloc(0) }, 502, 'THUMBS_REDIRECT'],
        [Object.assign(new Error('too big'), { code: 'THUMBS_TOO_LARGE' }), 502, 'THUMBS_TOO_LARGE'],
        [Object.assign(new Error('slow'), { code: 'THUMBS_TIMEOUT' }), 504, 'THUMBS_TIMEOUT'],
        [{ status: 200, body: Buffer.from('<html>nope</html>') }, 502, 'THUMBS_BAD_CONTENT'],
        [{ status: 403, body: Buffer.alloc(0) }, 502, 'THUMBS_UPSTREAM'],
    ];
    for (const [reply, status, code] of cases) {
        const s = await serve(async () => { if (reply instanceof Error) throw reply; return reply; });
        try {
            s.box.remember([{ thumbnails: { vtt: VTT_URL, sprite: SPRITE_URL, headers: HEADERS } }]);
            for (const kind of ['vtt', 'sprite']) {
                const r = await s.get(kind, kind === 'vtt' ? VTT_URL : SPRITE_URL);
                assert.equal(r.status, status, `${code} ${kind}`);
                assert.equal((await r.json()).error, code);
                assert.equal(r.headers.get('cache-control'), 'no-store');
            }
            await s.get('vtt', VTT_URL);
            assert.equal(s.calls.length, 3, `${code}: a failure is never cached`);
        } finally { s.close(); }
    }
});

test('the default fetch enforces the byte cap and refuses non-public hosts', async () => {
    await assert.rejects(thumbs.fetchBinary('https://127.0.0.1/x.vtt', { maxBytes: 10, timeoutMs: 1000 }), /THUMBS_HOST|Untrusted/);
    assert.ok(thumbs.LIMITS.vtt.maxBytes <= 1024 * 1024);
    assert.ok(thumbs.LIMITS.sprite.maxBytes <= 8 * 1024 * 1024);
    assert.ok(thumbs.LIMITS.sprite.timeoutMs >= 20000, 'the O.M sprite took 17.26 s from the laptop');
});

test('the allowlist expires and is bounded', async () => {
    let now = 1000;
    const s = await serve(upstream, { now: () => now, ttlMs: 60000, maxEntries: 4 });
    try {
        s.box.remember([{ thumbnails: { vtt: VTT_URL, headers: HEADERS } }]);
        now += 61000;
        assert.equal((await s.get('vtt', VTT_URL)).status, 403);
        for (let i = 0; i < 10; i++) s.box.remember([{ thumbnails: { vtt: `https://media.example/v${i}.vtt` } }]);
        assert.ok(s.box._size() <= 4);
    } finally { s.close(); }
});
