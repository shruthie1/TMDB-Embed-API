'use strict';
// Atlantic (stream.hls.lol/mbox), measured 2026-12-26 from the laptop and VM1:
// one GET by TMDB id answers JSON tracks, one progressive mp4 per language and
// quality on bcdnt.hakunaymatata.com. The files play with NO Referer (206) and
// answer 429 to one. The "Original" track of RRR is tagged `und` in the file:
// it is never called Telugu without proof (CLAUDE.md non-negotiable 1).
const test = require('node:test');
const assert = require('node:assert/strict');
// Atlantic is a json-source record (lib/providers/records.json); no code file.
// The stubs below feed the engine's deps (providers/types/json-source.js).
const records = require('../lib/providers/records');
const jsonSource = require('../providers/types/json-source');
const _deps = {};
const atlantic = {
    _deps,
    getAtlanticStreams: (...a) => jsonSource.create(records.get('atlantic'), { deps: {
        read: (url, o) => (o.bytes ? _deps.readBytes(url, o) : _deps.read(url, o)),
        runtimeMinutes: (id) => _deps.runtimeMinutes(id),
        cachedTags: (url) => (_deps.cachedTags ? _deps.cachedTags(url) : undefined),
        probeLater: (id, tmdbId, cold) => _deps.probeLater(tmdbId, cold),
    } }).resolveTitle(...a),
};
test.afterEach(() => { for (const k of Object.keys(_deps)) delete _deps[k]; });

const CDN = 'https://bcdnt.hakunaymatata.com';
const track = (id, lang, quality, mode, path) => ({ id: String(id), url: `${CDN}/${path}.mp4?sign=abc&t=1798271910`, kind: 'mp4', quality, codec: 'h264', size: 0, lang, mode });
const RRR = {
    expiresAt: '2026-12-26T11:00:12Z', server: 'Lyra', subtitles: [],
    tracks: [
        track(0, 'Original', '1080p', 'original', 'resource/orig1080'),
        track(1, 'Original', '480p', 'original', 'tran-audio/orig480'),
        track(3, 'Bengali', '1080p', 'dub', 'resource/ben1080'),
        track(5, 'Hindi', '1080p', 'dub', 'southfreak/hin1080'),
        track(8, 'Telugu', '1080p', 'dub', 'tran-audio/tel1080'),
        track(9, 'Telugu', '480p', 'dub', 'tran-audio/tel480'),
    ],
};
// An mp4 head: ftyp, then moov > mvhd (timescale 1000, duration in ms).
function mp4Head(seconds) {
    const ftyp = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex');
    const mvhd = Buffer.alloc(108); mvhd.writeUInt32BE(108, 0); mvhd.write('mvhd', 4);
    mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(Math.round(seconds * 1000), 24);
    const moov = Buffer.alloc(8); moov.writeUInt32BE(8 + mvhd.length, 0); moov.write('moov', 4);
    return Buffer.concat([ftyp, moov, mvhd]);
}
function stub({ body = RRR, status = 200, seconds = 11093, runtime = 187, headStatus = 206 } = {}) {
    const calls = [];
    atlantic._deps.read = async (url, options = {}) => { calls.push({ url, options }); return { status, text: JSON.stringify(body) }; };
    atlantic._deps.readBytes = async (url, options = {}) => {
        calls.push({ url, options, head: true });
        if (options.headers && (options.headers.Referer || options.headers.Origin)) return { status: 429, bytes: Buffer.from('429') };
        return { status: headStatus, bytes: seconds == null ? Buffer.from('000000206674797069736f6d', 'hex') : mp4Head(seconds) };
    };
    atlantic._deps.runtimeMinutes = async () => runtime;
    atlantic._deps.probeLater = () => {};
    return calls;
}

test('the API is asked once by TMDB id, movie and episode', async () => {
    const calls = stub();
    await atlantic.getAtlanticStreams('579974', 'movie');
    const api = calls.filter((c) => !c.head);
    assert.equal(api.length, 1);
    assert.equal(api[0].url, 'https://stream.hls.lol/mbox?tmdbId=579974&type=movie');
    calls.length = 0;
    await atlantic.getAtlanticStreams('200946', 'tv', 1, 1);
    assert.equal(calls.filter((c) => !c.head)[0].url, 'https://stream.hls.lol/mbox?tmdbId=200946&type=tv&seasonId=1&episodeId=1');
});

test('one mp4 row per track, the dub language kept, no Referer on any row', async () => {
    stub();
    const rows = await atlantic.getAtlanticStreams('579974', 'movie');
    assert.equal(rows.length, 6);
    for (const r of rows) {
        assert.equal(r.provider, 'atlantic');
        assert.equal(r.container, 'mp4');
        assert.equal(new URL(r.url).hostname, 'bcdnt.hakunaymatata.com');
        assert.match(r.url, /\?sign=abc&t=1798271910$/);
        assert.equal(r.selectableAudio, false);
        for (const k of Object.keys(r.headers || {})) assert.doesNotMatch(k, /^(referer|origin)$/i, 'a Referer gives 429');
    }
    const telugu = rows.filter((r) => r.languages.includes('Telugu'));
    assert.deepEqual(telugu.map((r) => r.quality).sort(), ['1080p', '480p']);
    assert.deepEqual(rows.find((r) => /hin1080/.test(r.url)).languages, ['Hindi']);
    assert.deepEqual(rows.find((r) => /ben1080/.test(r.url)).languages, ['Bengali']);
});

test('the Original track is never called Telugu: it stays unlabelled and is probed later', async () => {
    stub();
    const probed = [];
    atlantic._deps.probeLater = (tmdbId, cold) => probed.push(...cold.map((c) => c.url));
    const rows = await atlantic.getAtlanticStreams('579974', 'movie');
    const orig = rows.filter((r) => /orig/.test(r.url));
    assert.equal(orig.length, 2);
    for (const r of orig) {
        assert.deepEqual(r.languages, []);
        assert.equal(r.audio[0].language, null);
        assert.equal(r.audio[0].name, 'Original');
        assert.doesNotMatch(`${r.name} ${r.title}`, /telugu/i);
    }
    assert.deepEqual(probed.sort(), orig.map((r) => r.url).sort());
});

test('a cached file tag labels the Original row now', async () => {
    stub();
    atlantic._deps.cachedTags = (url) => (/orig1080/.test(url) ? [{ language: 'tel', channels: 6, codec: 'aac' }] : /orig480/.test(url) ? [{ language: 'und' }] : undefined);
    const rows = await atlantic.getAtlanticStreams('579974', 'movie');
    assert.deepEqual(rows.find((r) => /orig1080/.test(r.url)).languages, ['Telugu']);
    assert.deepEqual(rows.find((r) => /orig480/.test(r.url)).languages, [], 'und is no language');
});

test('right film: an 8-minute-short file passes, a short clip drops every row', async () => {
    stub({ seconds: 11093, runtime: 187 });
    assert.equal((await atlantic.getAtlanticStreams('579974', 'movie')).length, 6);
    stub({ seconds: 179 * 60, runtime: 187 });
    assert.equal((await atlantic.getAtlanticStreams('579974', 'movie')).length, 6);
    stub({ seconds: 600, runtime: 187 });
    const rows = await atlantic.getAtlanticStreams('579974', 'movie');
    assert.equal(rows.length, 0);
    assert.equal(rows.titleMiss, true);
});

test('a length that cannot be read, or no TMDB runtime, keeps the rows', async () => {
    stub({ seconds: null });
    assert.equal((await atlantic.getAtlanticStreams('579974', 'movie')).length, 6);
    stub({ runtime: null });
    assert.equal((await atlantic.getAtlanticStreams('579974', 'movie')).length, 6);
});

test('the file check reads one head without a Referer, and a refused file is no rows', async () => {
    const calls = stub();
    await atlantic.getAtlanticStreams('579974', 'movie');
    const heads = calls.filter((c) => c.head);
    assert.equal(heads.length, 1);
    assert.ok(/tel1080/.test(heads[0].url), 'the best Telugu file is checked');
    assert.equal(heads[0].options.headers.Referer, undefined);
    stub({ headStatus: 404 });
    await assert.rejects(atlantic.getAtlanticStreams('579974', 'movie'), /Atlantic file HTTP 404/);
});

test('episodes skip the film-length check', async () => {
    const calls = stub({ seconds: 2563, runtime: 187 });
    const rows = await atlantic.getAtlanticStreams('200946', 'tv', 1, 1);
    assert.equal(rows.length, 6);
    assert.ok(calls.some((c) => c.head), 'the file is still read once');
});

test('not listed, throttled and broken answers', async () => {
    stub({ status: 404 });
    assert.equal((await atlantic.getAtlanticStreams('1', 'movie')).notListed, true);
    stub({ body: { tracks: [] } });
    assert.equal((await atlantic.getAtlanticStreams('1', 'movie')).notListed, true);
    stub({ status: 429 });
    await assert.rejects(atlantic.getAtlanticStreams('1', 'movie'), (e) => e.status === 429);
    stub({ status: 500 });
    await assert.rejects(atlantic.getAtlanticStreams('1', 'movie'), /Atlantic request HTTP 500/);
    atlantic._deps.read = async () => ({ status: 200, text: '<html>' });
    await assert.rejects(atlantic.getAtlanticStreams('1', 'movie'), /Atlantic answer shape changed/);
});

test('API subtitles are kept on every row', async () => {
    stub({ body: { ...RRR, subtitles: [{ url: 'https://cc.example/en.srt', lang: 'English', label: 'English' }, { url: 'javascript:x', lang: 'x' }] } });
    const rows = await atlantic.getAtlanticStreams('579974', 'movie');
    for (const r of rows) assert.deepEqual(r.subtitles.map((s) => [s.url, s.lang]), [['https://cc.example/en.srt', 'English']]);
});

test('signed file links are cached for less than their 3 hours', () => {
    const { urlExpiresAt } = require('../lib/urlExpiry');
    const mint = 1798271910;
    const exp = urlExpiresAt(`${CDN}/tran-audio/x.mp4?sign=abc&t=${mint}`, mint * 1000, 'atlantic');
    assert.ok(exp > mint * 1000 && exp < (mint + 3 * 3600) * 1000, String(exp));
    assert.equal(urlExpiresAt(`https://other.example/x.mp4?t=${mint}`, mint * 1000, 'atlantic'), null);
});
