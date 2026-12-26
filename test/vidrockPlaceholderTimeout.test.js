'use strict';
// RRR 579974, VM 2026-12-26 14:25Z (request 43a42ecb): the resolve-time byte
// check of "VidRock · Nova" said "timeout", so the row went out unmarked and
// its 1080p outranked the playable "Atlas" row (Auto). Nova's segments are a
// 72 B 1x1 WebP; Atlas plays (VM and laptop, 14:33Z). VM chain at 14:33Z:
// master 0.46 s + 360p playlist (515 KB, 2223 segments) 1.23 s + first segment
// 1.07 s = 2.76 s, past the 2.5 s cap. Same shape, example hosts, short cap.
process.env.SEGMENT_VERIFY_ATTEMPT_MS = '400';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vidrock = require('../providers/vidrock');
const sv = require('../lib/media/segmentVerify');

vidrock._deps.fetchSubs = async () => new Response('[]', { status: 200 });
vidrock._deps.runtimeMinutes = async () => 187;

const WEBP = fs.readFileSync(path.join(__dirname, 'fixtures/vidrock/nova-placeholder-72b.webp'));
const ts = () => { const b = Buffer.alloc(4096, 0xff); for (let i = 0; i < b.length; i += 188) b[i] = 0x47; return b; };
// VM 14:33Z: the 360p first segment came back as 4 KB behind a 1x1 PNG header.
const pngFirst = () => Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(40, 0), ts()]);

function enc(url) {
    const { createCipheriv, randomBytes } = require('crypto');
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', vidrock._internal.streamKey(), iv);
    const body = Buffer.concat([c.update(url, 'utf8'), c.final()]);
    return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const N = 'https://planetaryodyssey.example';
const A = 'https://cdn2.ngcloud.example';
const NOVA_MASTER = ['#EXTM3U', '#EXT-X-VERSION:3',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080', `${N}/seg/hi`,
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720', `${N}/seg/mid`,
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360', `${N}/seg/lo`, ''].join('\n');
const media = (base, n, secs) => `#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-PLAYLIST-TYPE:VOD\n${Array.from({ length: n }, (_, i) => `#EXTINF:${secs},\n${base}/s${i}\n`).join('')}#EXT-X-ENDLIST\n`;

// url -> handler(callNo) -> { body, ct, delayMs }
function install(t, routes) {
    const real = global.fetch;
    const calls = {};
    global.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/movie/579974')) {
            return new Response(JSON.stringify({
                Nova: { url: enc(`${N}/movie/x/bigtits.m3u8`), language: 'English', type: 'hls' },
                Atlas: { url: enc(`${A}/movie/y/bigtits.m3u8`), language: 'English', type: 'hls' },
            }));
        }
        calls[u] = (calls[u] || 0) + 1;
        const r = routes[u] ? routes[u](calls[u]) : { status: 404, body: '' };
        if (r.delayMs) {
            await new Promise((res, rej) => {
                const tm = setTimeout(res, r.delayMs);
                if (init.signal) init.signal.addEventListener('abort', () => { clearTimeout(tm); const e = new Error('aborted'); e.name = 'AbortError'; rej(e); });
            });
        }
        return new Response(r.body, { status: r.status || 200, headers: { 'content-type': r.ct || 'application/vnd.apple.mpegurl' } });
    };
    t.after(() => { global.fetch = real; sv.clearVerifyCache(); });
    return calls;
}

const atlasRoutes = {
    [`${A}/movie/y/bigtits.m3u8`]: () => ({ body: media(A, 9, 1240) }),
    [`${A}/s0`]: () => ({ body: ts(), ct: 'application/xml' }),
    [`${A}/s4`]: () => ({ body: ts(), ct: 'image/jpeg' }),
};

test('Nova check runs out of time on the 515 KB playlist, the second look proves the 72 B WebP: only Atlas is sent', async (t) => {
    sv.clearVerifyCache();
    const calls = install(t, {
        ...atlasRoutes,
        [`${N}/movie/x/bigtits.m3u8`]: () => ({ body: NOVA_MASTER }),
        // First look: the playlist alone eats the cap. Second look: in time.
        [`${N}/seg/lo`]: (n) => ({ body: media(N, 9, 5.005), delayMs: n === 1 ? 2000 : 20 }),
        [`${N}/s0`]: () => ({ body: pngFirst(), ct: 'image/png' }),
        [`${N}/s4`]: () => ({ body: WEBP, ct: 'image/webp' }),
    });
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    assert.deepEqual(rows.map((r) => r.title), ['VidRock · Atlas'], JSON.stringify(rows.map((r) => [r.title, r.byteCheck])));
    assert.equal(calls[`${N}/seg/lo`], 2, 'one second look, no more');
    assert.equal(rows.upstreamError, undefined, 'a placeholder is the answer, not a blip');
});

test('both looks run out of time: Nova stays (a timeout never drops a row), unmarked', async (t) => {
    sv.clearVerifyCache();
    const calls = install(t, {
        ...atlasRoutes,
        [`${N}/movie/x/bigtits.m3u8`]: () => ({ body: NOVA_MASTER }),
        [`${N}/seg/lo`]: () => ({ body: media(N, 9, 5.005), delayMs: 2000 }),
    });
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    assert.deepEqual(rows.map((r) => r.title).sort(), ['VidRock · Atlas', 'VidRock · Nova']);
    assert.equal(rows.find((r) => r.title === 'VidRock · Nova').byteCheck, undefined);
    assert.equal(calls[`${N}/seg/lo`], 2, 'one second look, no more');
});

test('a check that passed or proved the row dead the first time gets no second look', async (t) => {
    sv.clearVerifyCache();
    const calls = install(t, {
        ...atlasRoutes,
        [`${N}/movie/x/bigtits.m3u8`]: () => ({ body: NOVA_MASTER }),
        [`${N}/seg/lo`]: () => ({ body: media(N, 9, 5.005) }),
        [`${N}/s0`]: () => ({ body: pngFirst(), ct: 'image/png' }),
        [`${N}/s4`]: () => ({ body: WEBP, ct: 'image/webp' }),
    });
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    assert.deepEqual(rows.map((r) => r.title), ['VidRock · Atlas']);
    assert.equal(calls[`${N}/seg/lo`], 1);
    assert.equal(calls[`${A}/movie/y/bigtits.m3u8`], 2, 'Atlas: the provider read + one check read');
});

test('no time left before the provider deadline: no second look, the row stays unmarked', async (t) => {
    sv.clearVerifyCache();
    const prev = process.env.PROVIDER_DEADLINE_MS;
    process.env.PROVIDER_DEADLINE_MS = '1000'; // first look (400 ms cap) leaves < 400 ms + margin
    t.after(() => { if (prev === undefined) delete process.env.PROVIDER_DEADLINE_MS; else process.env.PROVIDER_DEADLINE_MS = prev; });
    const calls = install(t, {
        ...atlasRoutes,
        [`${N}/movie/x/bigtits.m3u8`]: () => ({ body: NOVA_MASTER }),
        [`${N}/seg/lo`]: (n) => ({ body: media(N, 9, 5.005), delayMs: n === 1 ? 2000 : 20 }),
        [`${N}/s0`]: () => ({ body: pngFirst(), ct: 'image/png' }),
        [`${N}/s4`]: () => ({ body: WEBP, ct: 'image/webp' }),
    });
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    assert.deepEqual(rows.map((r) => r.title).sort(), ['VidRock · Atlas', 'VidRock · Nova']);
    assert.equal(rows.find((r) => r.title === 'VidRock · Nova').byteCheck, undefined);
    assert.equal(calls[`${N}/seg/lo`], 1, 'second look skipped');
});
