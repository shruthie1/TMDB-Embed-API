'use strict';
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { createCipheriv } = require('crypto');

// Castle's catalogue states ONE episode length, but each language file is its
// own cut. Measured 2026-12-24: Krack (784572) catalogue 9051 s, Castle Telugu
// playlist 6150 s (ENDLIST); Leo (949229) catalogue 9688 s, Telugu 8125.8 s.
// Stamping the catalogue length on every file hid the truncated Telugu file
// and fed a wrong length to the same-name verdict. A Castle row's length now
// comes from that file's own playlist only.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, getDetails: async () => ({ title: 'Krack', release_date: '2021-01-09', runtime: 155 }) });
const castle = require('../providers/castletv');
const castleDemux = require('../utils/castleDemux');
const republish = require('../lib/media/republish');
const runtime = require('../lib/runtime/environment');
const rowLength = require('../lib/media/rowLength');

const SEC = Buffer.from('0123456789abcdef').toString('base64');
function enc(obj) {
    const key = castle._deriveKey(SEC);
    const c = createCipheriv('aes-128-cbc', key, key);
    return Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]).toString('base64');
}
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; rowLength._reset(); });

const TELUGU_URL = 'https://img1.hscow.example/hls/784572/720/index_telugu.m3u8';
// 3 x 2050 s = 6150 s, a finished (ENDLIST) media playlist.
const PLAYLIST = ['#EXTM3U', '#EXT-X-TARGETDURATION:2050',
    '#EXTINF:2050.0,', 's0.ts', '#EXTINF:2050.0,', 's1.ts', '#EXTINF:2050.0,', 's2.ts', '#EXT-X-ENDLIST', ''].join('\n');

test('Castle rows do not carry the catalogue length (Krack: catalogue 9051, Telugu file 6150)', async () => {
    global.fetch = async (url) => {
        const u = String(url);
        if (u.includes('getSecurityKey')) return new Response(JSON.stringify({ code: 200, data: SEC }), { status: 200 });
        if (u.includes('searchByKeyword')) return new Response(JSON.stringify({ data: enc({ data: { rows: [{ id: 5, title: 'Krack', year: 2021 }] } }) }), { status: 200 });
        if (/\/movie\?/.test(u)) {
            return new Response(JSON.stringify({ data: enc({ data: { episodes: [{ id: 11, number: 1, duration: 9051,
                tracks: [{ languageId: 1, languageName: 'Telugu', isDefault: true }] }] } }) }), { status: 200 });
        }
        if (u.includes('getVideo')) return new Response(JSON.stringify({ data: enc({ data: { videoUrl: TELUGU_URL } }) }), { status: 200 });
        return new Response('', { status: 404 });
    };
    const out = await castle.getCastletvStreams('784572', 'movie');
    assert.ok(out.length > 0, 'Castle returned a row');
    for (const s of out) assert.notStrictEqual(Number(s.durationSec), 9051, `${s.name}: catalogue length stamped on a file`);
});

test('the Castle demux carries its own playlist length, and notes it for the plain row', async (t) => {
    const feat = runtime.features.castleDemux;
    Object.defineProperty(runtime.features, 'castleDemux', { value: true, configurable: true, writable: true });
    t.after(() => { runtime.features.castleDemux = feat; });
    castleDemux.setProbe(TELUGU_URL, { videoIndex: 0, videoWidth: 1280, videoHeight: 720,
        audio: [{ index: 1, language: 'tel', codec: 'aac', profile: 'LC' }, { index: 2, language: 'hin', codec: 'aac', profile: 'LC' }] });
    global.fetch = async (url) => (String(url) === TELUGU_URL ? new Response(PLAYLIST, { status: 200 }) : new Response('', { status: 404 }));
    const row = { provider: 'CastleTV', name: 'CastleTV Telugu', url: TELUGU_URL, quality: '720p', headers: {} };
    const entry = await republish.buildCastleDemuxEntry([row], 'http://127.0.0.1:1');
    assert.ok(entry, 'demux built');
    assert.strictEqual(entry.durationSec, 6150);
    assert.strictEqual(entry.durationSource, 'hls-playlist');
    assert.deepStrictEqual(rowLength.serverLength(row, null), { sec: 6150, source: 'hls-warm' });
});

test('Castle notes its catalogue\'s original language per file, and the demux inherits it (Kalki: Malayalam)', async (t) => {
    global.fetch = async (url) => {
        const u = String(url);
        if (u.includes('getSecurityKey')) return new Response(JSON.stringify({ code: 200, data: SEC }), { status: 200 });
        if (u.includes('searchByKeyword')) return new Response(JSON.stringify({ data: enc({ data: { rows: [{ id: 6, title: 'Krack', year: 2021 }] } }) }), { status: 200 });
        if (/\/movie\?/.test(u)) {
            return new Response(JSON.stringify({ data: enc({ data: { firstLanguage: 'Malayalam', episodes: [{ id: 12, number: 1, duration: 7987,
                tracks: [{ languageId: 1, languageName: 'Telugu', isDefault: true }] }] } }) }), { status: 200 });
        }
        if (u.includes('getVideo')) return new Response(JSON.stringify({ data: enc({ data: { videoUrl: TELUGU_URL } }) }), { status: 200 });
        if (u === TELUGU_URL) return new Response(PLAYLIST, { status: 200 });
        return new Response('', { status: 404 });
    };
    const out = await castle.getCastletvStreams('784572', 'movie');
    assert.ok(out.length > 0);
    for (const s of out) assert.strictEqual(rowLength.catalogueLanguageOf(s), 'Malayalam');
    const feat = runtime.features.castleDemux;
    Object.defineProperty(runtime.features, 'castleDemux', { value: true, configurable: true, writable: true });
    t.after(() => { runtime.features.castleDemux = feat; });
    castleDemux.setProbe(TELUGU_URL, { videoIndex: 0, audio: [{ index: 1, language: 'tel', codec: 'aac', profile: 'LC' }, { index: 2, language: 'hin', codec: 'aac', profile: 'LC' }] });
    const entry = await republish.buildCastleDemuxEntry([{ ...out[0], url: TELUGU_URL }], 'http://127.0.0.1:1');
    assert.strictEqual(rowLength.catalogueLanguageOf(entry), 'Malayalam');
});
