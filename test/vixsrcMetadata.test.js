'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vixsrc = require('../providers/vixsrc');

// Synthetic fixtures (see test/fixtures/vixsrc/README.txt): vixsrc.to resets
// TLS from the dev laptop, so no live page could be recorded on 2026-12-20.
const FX = path.join(__dirname, 'fixtures', 'vixsrc');
const EMBED = fs.readFileSync(path.join(FX, 'embed.html'), 'utf8');
const MASTER = fs.readFileSync(path.join(FX, 'master.m3u8'), 'utf8');
const PAGE_API = 'https://vixsrc.to/api/movie/170060';

test('vixsrc: playlist url comes from the masterPlaylist block, not the first url: on the page', () => {
    const t = vixsrc._internals.extractTokenData(EMBED);
    assert.ok(t, 'token data parsed');
    assert.equal(t.token, 'tok_ABC123');
    assert.equal(t.expires, '4102444800');
    assert.equal(t.playlist, 'https://vixsrc.to/playlist/170060?b=1');
    assert.equal(
        vixsrc._internals.buildMasterUrl(t),
        'https://vixsrc.to/playlist/170060?b=1&token=tok_ABC123&expires=4102444800&h=1',
    );
});

test('vixsrc: master audio languages and subtitles reach the stream (CLAUDE.md rule 1)', () => {
    const masterUrl = 'https://vixsrc.to/playlist/170060?b=1&token=tok_ABC123&expires=4102444800&h=1';
    const { sources } = vixsrc._internals.parsePlaylist(MASTER, masterUrl, PAGE_API);
    assert.equal(sources.length, 1);
    const s = sources[0];
    assert.equal(s.url, masterUrl);
    assert.equal(s.quality, '1080p');
    assert.equal(s.provider, 'Vixsrc');
    assert.deepEqual(s.languages, ['Italian', 'English']);
    assert.equal(s.audio.length, 2);
    assert.deepEqual(s.audio.map((a) => a.languageCode), ['ita', 'eng']);
    assert.equal(s.audio[1].channels, 6);
    assert.equal(s.selectableAudio, true);
    // Subtitle renditions are m3u8 playlists the player reads from the master:
    // kept with their language, but not offered as side-loaded vtt files.
    assert.deepEqual(s.subtitles, []);
    assert.deepEqual(s.renditionSubtitles.map((x) => x.language), ['English', 'Italian']);
    assert.ok(s.renditionSubtitles.every((x) => x.url.startsWith('https://vixsrc.to/playlist/170060?type=subtitle')));
    assert.deepEqual(s.levels.map((l) => l.quality), ['1080p', '720p', '480p']);
    assert.equal(s.videoCodec, 'avc');
    assert.equal(s.headers.Referer, PAGE_API);
});

test('vixsrc: an untagged audio rendition stays unknown, never guessed', () => {
    const untagged = MASTER.replace(/,LANGUAGE="eng"/, '').replace(/NAME="English"/, 'NAME="Track 2"');
    const { sources } = vixsrc._internals.parsePlaylist(untagged, 'https://vixsrc.to/m', PAGE_API);
    assert.deepEqual(sources[0].languages, ['Italian']);
    assert.equal(sources[0].audio[1].language, null);
});
