'use strict';
// Vidrift moved RRR (and most titles) from Orion to a "BigBang" master
// (live 2026-12-19 08:03Z, embed.vidrift.in): embedMeta.orionStreams null,
// embedMeta.bigbangUrl one HLS master with two AUDIO renditions named
// "Russian" and "Telugu" (NAME only, no LANGUAGE). Prod read only
// orionStreams, so RRR was notListed: 0 rows, canary drift, heal loop.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrbb-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'remote.json');
delete process.env.RESOLVE_CONFIG_URL;
delete process.env.VIDRIFT_BASE;

const vidrift = require('../providers/vidrift');
const vrHeal = require('../lib/selfheal/vidrift');
const { normaliseStream } = require('../utils/streamSchema');

const FX = path.join(__dirname, 'fixtures', 'vidrift');
const read = (f) => fs.readFileSync(path.join(FX, f), 'utf8');
const BB_PAGE = read('rrr-bigbang-page.html');
const BB_MASTER = read('master-bigbang-rrr.m3u8');
const ORION_PAGE = read('rrr-page.html');
const MASTER_TE = read('master-telugu.m3u8');
const BB_URL = 'https://hazel9.grey58.top/p/00d01bb3c0001176/index.m3u8?cdn=e1';
const BB_FALLBACK = 'https://hazel9.grey58.top/p/00d01bb3c0001176/index.m3u8?cdn=pl';

const realFetch = global.fetch;
const realDeps = { ...vidrift._deps };
afterEach(() => { global.fetch = realFetch; Object.assign(vidrift._deps, realDeps); });

function text(body, status = 200) {
    return { ok: status >= 200 && status < 300, status, text: async () => body, body: null };
}
function stubFetch(routes, calls = []) {
    global.fetch = async (url, init = {}) => {
        const u = String(url);
        calls.push({ url: u, headers: init.headers || {} });
        for (const [match, h] of routes) if (match(u)) return h(u, init);
        return text('nope', 404);
    };
    vidrift._deps.getPage = async (url, headers, signal) => {
        const r = await global.fetch(url, { headers, signal });
        return { status: r.status, text: await r.text() };
    };
    return calls;
}
const isPage = (u) => /\/embed\/movie\/579974$/.test(u);

test('RRR BigBang page: one row from bigbangUrl, Telugu audio from the rendition NAME', async () => {
    const calls = stubFetch([[isPage, () => text(BB_PAGE)], [(u) => u === BB_URL, () => text(BB_MASTER)]]);
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.ok(!rows.notListed, 'a page with a BigBang master is not notListed');
    assert.equal(rows.length, 1);
    const n = normaliseStream(rows[0]);
    assert.equal(n.url, BB_URL);
    assert.ok(n.languages.includes('Telugu'), `languages ${JSON.stringify(n.languages)}`);
    assert.equal(n.audio.find((a) => a.name === 'Telugu').language, 'Telugu');
    assert.equal(n.selectableAudio, true);
    assert.equal(n.quality, '2160p');
    assert.match(n.title, /BigBang/);
    assert.ok(!/Orion/.test(n.title), 'not labelled Orion');
    // Untagged "Russian" keeps its name; nothing dropped.
    assert.equal(n.audio.length, 2);
    assert.ok(n.audio.some((a) => a.name === 'Russian'));
    assert.equal(calls.filter((c) => isPage(c.url)).length, 1, 'one page GET');
    assert.equal(rows[0].headers.Referer, 'https://embed.vidrift.net/');
});

test('BigBang: primary master dead, bigbangFallback answers', async () => {
    stubFetch([[isPage, () => text(BB_PAGE)], [(u) => u === BB_URL, () => text('gone', 502)],
        [(u) => u === BB_FALLBACK, () => text(BB_MASTER)]]);
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, BB_FALLBACK);
});

test('BigBang: both BigBang masters dead and no orion: throws (an error, not an empty)', async () => {
    stubFetch([[isPage, () => text(BB_PAGE)]]);
    await assert.rejects(() => vidrift.getVidriftStreams('579974', 'movie'), /every master failed/);
});

test('page with orionStreams AND bigbangUrl: orion rows plus the BigBang row', async () => {
    const meta = vidrift.parseEmbedMeta(ORION_PAGE);
    meta.bigbangUrl = BB_URL;
    const page = `<script>var embedMeta = ${JSON.stringify(meta)};</script>`;
    stubFetch([[isPage, () => text(page)], [(u) => u === BB_URL, () => text(BB_MASTER)],
        [(u) => /\/master\.m3u8$/.test(u), () => text(MASTER_TE)]]);
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.equal(rows.length, meta.orionStreams.length + 1);
    assert.equal(rows.filter((r) => r.url === BB_URL).length, 1);
});

test('orionStreams null and no bigbangUrl on every host: still notListed', async () => {
    const meta = vidrift.parseEmbedMeta(BB_PAGE);
    meta.bigbangUrl = ''; meta.bigbangFallback = '';
    stubFetch([[isPage, () => text(`<script>var embedMeta = ${JSON.stringify(meta)};</script>`)]]);
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.equal(rows.length, 0);
    assert.equal(rows.notListed, true);
});

test('rendition NAME "Audio" (old Orion masters) is not a language', () => {
    const row = vidrift.streamFromMaster({ name: 'Orion · Hindi' },
        MASTER_TE.replace('NAME="Audio"', 'NAME="Audio"'), 'https://embed.vidrift.net/api/orion/a/master.m3u8',
        'https://embed.vidrift.net', null);
    assert.deepEqual(row.languages, ['Hindi'], 'single untagged "Audio" still takes the page label');
});

test('heal validate: a RRR page with only a BigBang master passes', async () => {
    const H = 'https://embed.vidrift.in';
    const routes = { [`${H}/embed/movie/579974`]: BB_PAGE, [BB_URL]: BB_MASTER };
    const f = async (url) => {
        const u = String(url);
        if (routes[u] === undefined) throw new Error(`unexpected ${u}`);
        return { status: 200, ok: true, headers: { get: () => null }, text: async () => routes[u], body: { resume() {} } };
    };
    const run = vrHeal.createRun();
    const lines = [];
    const orig = console.warn; console.warn = (...a) => lines.push(a.join(' '));
    let ok;
    try { ok = await run.validate(H, { fetch: f }); } finally { console.warn = orig; }
    assert.equal(ok, true, lines.join('\n'));
});

test('BigBang master has no CODECS: the page bigbangCodec (h264) gives videoCodec avc', async () => {
    stubFetch([[isPage, () => text(BB_PAGE)], [(u) => u === BB_URL, () => text(BB_MASTER)]]);
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.equal(rows[0].videoCodec, 'avc');
    assert.equal(normaliseStream(rows[0]).videoCodec, 'avc');
});

// Guard, live 2026-12-23: Srimathi 1737773 and RRR 579974 BigBang masters now
// carry ONE rendition NAME="Original" (no LANGUAGE), the page says lang "te",
// and the audio init (mdhd) says `eng` on both: the two 764-byte inits differ
// in 12 bytes only, so `eng` is the packager's constant. Nothing proves the
// audio language, so the row stays unlabelled (never Telugu from the page or
// TMDB, never English from the init).
test('BigBang NAME="Original" with page lang te: row stays unlabelled', () => {
    const master = '#EXTM3U\n'
        + '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Original",DEFAULT=YES,AUTOSELECT=YES,URI="audio_original.m3u8?cdn=s4"\n'
        + '#EXT-X-STREAM-INF:BANDWIDTH=6282357,RESOLUTION=1920x1080,AUDIO="audio"\nvideo_1080.m3u8?cdn=s4\n';
    const url = 'https://maple6.example.top/p/81b66675961f7405/index.m3u8?cdn=s4';
    const row = vidrift.streamFromMaster({ server: 'BigBang', name: '', urls: [url], codec: 'h264', lang: 'te' }, master, url, 'https://embed.vidrift.net');
    assert.deepEqual(row.languages, []);
    assert.equal(row.audio[0].language, null);
    const n = normaliseStream(row);
    assert.ok(!(n.languages || []).length, `normalised languages ${JSON.stringify(n.languages)}`);
});
