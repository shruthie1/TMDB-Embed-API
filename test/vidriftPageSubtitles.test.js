'use strict';
// Audit 2026-12-23: the Vidrift page carries `var subtitleTracks = [...]`
// (RRR: 69, relative /api/subtitles/... urls, text/vtt, CORS *, Telugu as
// code x28 with lang "") and embedMeta.bigbangSubtitles (absolute VTT urls).
// Rows only had the master's HLS subtitle tracks (playlists, filtered out).
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrsub-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'remote.json');
delete process.env.RESOLVE_CONFIG_URL;
delete process.env.VIDRIFT_BASE;

const vidrift = require('../providers/vidrift');
const { normaliseStream } = require('../utils/streamSchema');

const FX = path.join(__dirname, 'fixtures', 'vidrift');
const read = (f) => fs.readFileSync(path.join(FX, f), 'utf8');
const BB_PAGE = read('rrr-bigbang-page.html');
const BB_MASTER = read('master-bigbang-rrr.m3u8');
const TRACKS = read('rrr-subtitle-tracks.html');
const BB_URL = 'https://hazel9.grey58.top/p/00d01bb3c0001176/index.m3u8?cdn=e1';
const PAGE = BB_PAGE.replace('</body>', TRACKS.replace(/^[\s\S]*?<body>/, '').replace(/<\/body>[\s\S]*$/, '') + '</body>');

const realFetch = global.fetch;
const realDeps = { ...vidrift._deps };
afterEach(() => { global.fetch = realFetch; Object.assign(vidrift._deps, realDeps); });
const text = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => body, body: null });
function stub(page) {
    global.fetch = async (url) => (String(url) === BB_URL ? text(BB_MASTER) : text('nope', 404));
    vidrift._deps.getPage = async (url) => (/\/embed\/movie\/579974$/.test(url) ? { status: 200, text: page } : { status: 404, text: '' });
}

test('parseSubtitleTracks reads the page list', () => {
    const list = vidrift.parseSubtitleTracks(PAGE);
    assert.equal(list.length, 69);
    assert.deepEqual(list.find((s) => s.code === 'x28'), { code: 'x28', label: 'Telugu', lang: '', url: '/api/subtitles/movie/579974/x28' });
    assert.deepEqual(vidrift.parseSubtitleTracks('<html>no list</html>'), []);
});

test('RRR row carries the page subtitleTracks and bigbangSubtitles: absolute, labelled, no duplicates', async () => {
    stub(PAGE);
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    const subs = rows[0].subtitles;
    const urls = subs.map((s) => s.url);
    assert.equal(new Set(urls).size, urls.length, 'no duplicate urls');
    for (const u of urls) assert.match(u, /^https:\/\//);
    // 69 page tracks + 2 BigBang VTTs.
    assert.equal(subs.length, 71);
    const te = subs.find((s) => s.url.endsWith('/api/subtitles/movie/579974/x28'));
    assert.ok(te, 'Telugu page subtitle kept');
    assert.match(te.url, /^https:\/\/embed\.vidrift\.(net|in)\/api\/subtitles\/movie\/579974\/x28$/);
    assert.equal(te.lang, 'Telugu');
    assert.equal(te.label, 'Telugu');
    const en2 = subs.find((s) => s.url.endsWith('/en-2'));
    assert.equal(en2.lang, 'English');
    assert.equal(en2.label, 'English 2');
    const bbHi = subs.find((s) => /subtitles_hi_/.test(s.url));
    assert.equal(bbHi.lang, 'Hindi');
    assert.equal(bbHi.label, 'Hindi · BigBang');
    // The normalised row keeps them, Telugu included.
    const n = normaliseStream(rows[0]);
    assert.equal(n.subtitles.length, 71);
    assert.ok(n.subtitles.some((s) => s.lang === 'Telugu'));
});

test('a page track repeated in bigbangSubtitles appears once', async () => {
    const dup = PAGE.replace('"bigbangSubtitles":[', '"bigbangSubtitles":[{"code":"bb-te","lang":"te","label":"Telugu · BigBang","url":"/api/subtitles/movie/579974/x28"},');
    stub(dup);
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.equal(rows[0].subtitles.filter((s) => s.url.endsWith('/x28')).length, 1);
});

test('a page with no subtitle list still resolves, with none added', async () => {
    stub(BB_PAGE.replace(/"bigbangSubtitles":\[.*?\],"bigbangPilot"/, '"bigbangSubtitles":[],"bigbangPilot"'));
    const rows = await vidrift.getVidriftStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].subtitles, []);
});
