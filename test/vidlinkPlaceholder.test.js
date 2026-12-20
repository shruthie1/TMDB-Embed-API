'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vidlink = require('../providers/vidlink');

// Recorded 2026-12-20 14:04Z from the laptop: GET vidlink.pro/api/b/movie/<enc 27205>?multiLang=0.
// sourceId mwVault, type "file". All four qualities carry the SAME url on a
// host that does not exist (www.fzmovies.cms, linkType 2): a reference the
// site resolves elsewhere, not a playable file. Caption signatures redacted.
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'vidlink', 'inception-27205-mwvault.json'), 'utf8'));

test('vidlink: placeholder (linkType 2) urls are not emitted as playable streams', () => {
    assert.throws(() => vidlink._internals.streamsFromApi(FX), /placeholder/);
});

test('vidlink: a real file response keeps codec and captions with their languages', () => {
    const real = JSON.parse(JSON.stringify(FX));
    const q = real.stream.qualities;
    q['1080'].url = 'https://cdn.example/inception-1080.mp4';
    q['1080'].linkType = 1;
    q['2160'].url = 'https://cdn.example/inception-2160.mp4';
    q['2160'].linkType = 1;
    const streams = vidlink._internals.streamsFromApi(real);
    // 360/480 still share one placeholder url and are dropped; the real ones stay.
    assert.deepEqual(streams.map((s) => s.quality), ['2160p', '1080p']);
    assert.equal(streams[0].videoCodec, 'hevc');
    assert.equal(streams[1].videoCodec, 'avc'); // upstream codecName h264
    assert.equal(streams[0].size, '9204270701');
    assert.equal(streams[0].container, 'mp4');
    assert.equal(streams[0].subtitles.length, 16);
    const en = streams[0].subtitles.find((s) => s.language === 'English');
    assert.ok(en && en.url.startsWith('https://cacdn.hakunaymatata.com/'));
    assert.equal(en.format, 'srt');
    // No audio language is stated by upstream: stays empty, never guessed.
    assert.deepEqual(streams[0].languages, []);
});

test('vidlink: null body (title not in catalog) is no streams, not an error', () => {
    assert.deepEqual(vidlink._internals.streamsFromApi(null), []);
});
