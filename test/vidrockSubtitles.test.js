// VidRock row subtitles from its own service sub.vdrk.site (2026-12-23):
// /v1/movie/<id>, /v1/tv/<id>/<s>/<e>; [{label, file}]. Asked in parallel,
// never holds the rows more than 500 ms, failure is silent in the row but logged.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const vidrock = require('../providers/vidrock');
vidrock._deps.verifyBytes = async () => null;
vidrock._deps.runtimeMinutes = async () => null;

const realFetch = global.fetch;
const realFetchSubs = vidrock._deps.fetchSubs;
// A kept answer of one test (languagesLater late subtitles) must not reach the next.
afterEach(() => { global.fetch = realFetch; vidrock._deps.fetchSubs = realFetchSubs; require('../lib/media/languagesLater')._lateSubs.clear(); });

// One server whose master is a small master playlist (no crypto needed: the
// recorded Nova entry from vidrock.test.js would do, but any url that fails
// decrypt yields no row, so reuse a real ciphertext via encrypt below).
const { createCipheriv, randomBytes } = require('crypto');
function encrypt(url) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', vidrock._internal.streamKey(), iv);
    const body = Buffer.concat([c.update(url, 'utf8'), c.final()]);
    return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nhttps://cdn.example/v/1080.m3u8\n';
function upstream() {
    const masterUrl = 'https://cdn.example/master.m3u8';
    global.fetch = async (url) => (String(url).includes('/api/')
        ? new Response(JSON.stringify({ Nova: { url: encrypt(masterUrl), language: 'English' } }), { status: 200 })
        : new Response(MASTER, { status: 200 }));
}
const LIST = [
    { label: 'Arabic', file: 'https://cache.vdrk.site/v1/vtt/movie/579974/Arabic.vtt' },
    { label: 'English Hi4', file: 'https://cache.vdrk.site/v1/vtt/movie/579974/English Hi4.vtt' },
    { label: 'English2', file: 'https://cache.vdrk.site/v1/vtt/movie/579974/English2.vtt' },
    { label: 'Telugu', file: 'https://cache.vdrk.site/v1/vtt/movie/579974/Telugu.vtt' },
];

test('paths: movie and tv, as the vidrock player builds them', () => {
    assert.equal(vidrock.subtitlesPath('movie', 579974), '/v1/movie/579974');
    assert.equal(vidrock.subtitlesPath('tv', 1399, 1, 2), '/v1/tv/1399/1/2');
});

test('parse: language from the label, copy number and Hi tag removed, label kept', () => {
    const out = vidrock.parseSubtitles([...LIST, { label: 'x', file: 'https://h/p.m3u8' }, { label: 'y', file: '/rel.vtt' }, LIST[0]]);
    assert.deepEqual(out.map((s) => [s.lang, s.label]), [['Arabic', 'Arabic'], ['English', 'English Hi4'], ['English', 'English2'], ['Telugu', 'Telugu']]);
    assert.deepEqual(vidrock.parseSubtitles({ error: 'x' }), []);
});

test('rows carry the service subtitles (asked for the right path)', async () => {
    upstream();
    const asked = [];
    vidrock._deps.fetchSubs = async (u) => { asked.push(u); return new Response(JSON.stringify(LIST), { status: 200 }); };
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    assert.deepEqual(asked, ['https://sub.vdrk.site/v1/movie/579974']);
    assert.equal(rows[0].subtitles.length, 4);
    assert.ok(rows[0].subtitles.some((s) => s.lang === 'Telugu'));
});

test('tv episode asks the tv path', async () => {
    upstream();
    const asked = [];
    vidrock._deps.fetchSubs = async (u) => { asked.push(u); return new Response('[]', { status: 200 }); };
    await vidrock.getVidrockStreams('1399', 'tv', 1, 2);
    assert.deepEqual(asked, ['https://sub.vdrk.site/v1/tv/1399/1/2']);
});

test('a slow service holds the rows at most ~500 ms, and they go out without subtitles', async () => {
    upstream();
    vidrock._deps.fetchSubs = () => new Promise((r) => setTimeout(() => r(new Response(JSON.stringify(LIST))), 3000).unref());
    const t0 = Date.now();
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    const took = Date.now() - t0;
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].subtitles, []);
    assert.ok(took < 900, `took ${took} ms`);
});

test('a failing service is silent in the row, logged once', async (t) => {
    upstream();
    vidrock._deps.fetchSubs = async () => new Response('nope', { status: 503 });
    const logs = [];
    const log = console.log;
    console.log = (...a) => { logs.push(a.join(' ')); };
    t.after(() => { console.log = log; });
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    console.log = log;
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].subtitles, []);
    assert.equal(rows.upstreamError, undefined, 'a subtitle failure is not a stream failure');
    assert.ok(logs.some((l) => /subtitles \/v1\/movie\/579974: none \(HTTP 503\)/.test(l)), logs.join('\n'));
});

test('a thrown fetch is also silent', async () => {
    upstream();
    vidrock._deps.fetchSubs = async () => { throw new TypeError('fetch failed'); };
    const rows = await vidrock.getVidrockStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].subtitles, []);
});
