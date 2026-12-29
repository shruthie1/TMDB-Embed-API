'use strict';
const { test, afterEach } = require('node:test');
const assert = require('node:assert');

// Castle's catalogue states ONE episode length, but each language file is its
// own cut. Measured 2026-12-24: Krack (784572) catalogue 9051 s, Castle Telugu
// playlist 6150 s (ENDLIST); Leo (949229) catalogue 9688 s, Telugu 8125.8 s.
// Stamping the catalogue length on every file hid the truncated Telugu file
// and fed a wrong length to the same-name verdict. A Castle row's length now
// comes from that file's own playlist only.
const castleDemux = require('../utils/castleDemux');
const republish = require('../lib/media/republish');
const runtime = require('../lib/runtime/environment');
const rowLength = require('../lib/media/rowLength');

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; rowLength._reset(); });

const TELUGU_URL = 'https://img1.hscow.example/hls/784572/720/index_telugu.m3u8';
// 3 x 2050 s = 6150 s, a finished (ENDLIST) media playlist.
const PLAYLIST = ['#EXTM3U', '#EXT-X-TARGETDURATION:2050',
    '#EXTINF:2050.0,', 's0.ts', '#EXTINF:2050.0,', 's1.ts', '#EXTINF:2050.0,', 's2.ts', '#EXT-X-ENDLIST', ''].join('\n');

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

// The engine notes the catalogue's first language on each Castle row (providers/types/steps/2catalogue.js,
// lengthProof.catalogueLanguage); the demux built from that row inherits it.
test('a Castle row noted with its catalogue\'s original language passes it to the demux (Kalki: Malayalam)', async (t) => {
    rowLength.noteCatalogueLanguage(TELUGU_URL, 'Malayalam');
    const row = { provider: 'castletv', name: 'CastleTV Telugu', url: TELUGU_URL, quality: '720p', headers: {} };
    assert.strictEqual(rowLength.catalogueLanguageOf(row), 'Malayalam');
    global.fetch = async (url) => (String(url) === TELUGU_URL ? new Response(PLAYLIST, { status: 200 }) : new Response('', { status: 404 }));
    const feat = runtime.features.castleDemux;
    Object.defineProperty(runtime.features, 'castleDemux', { value: true, configurable: true, writable: true });
    t.after(() => { runtime.features.castleDemux = feat; });
    castleDemux.setProbe(TELUGU_URL, { videoIndex: 0, audio: [{ index: 1, language: 'tel', codec: 'aac', profile: 'LC' }, { index: 2, language: 'hin', codec: 'aac', profile: 'LC' }] });
    const entry = await republish.buildCastleDemuxEntry([row], 'http://127.0.0.1:1');
    assert.strictEqual(rowLength.catalogueLanguageOf(entry), 'Malayalam');
});
