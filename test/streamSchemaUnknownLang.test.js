'use strict';
// insertunit 27205 (review 2026-12-20): the provider logged
// langs=[Russian,Uk,English], the API row said [Russian,English]. A tagged
// rendition whose LANGUAGE tag the schema did not know lost its language.
// CLAUDE.md rule 1: a language tag is audio information; keep it.
const { test } = require('node:test');
const assert = require('node:assert');
const { normaliseStream } = require('../utils/streamSchema');
const tagged = require('../lib/media/taggedHlsRow');

const MASTER = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="rus",NAME="Russian",DEFAULT=YES,URI="r.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="uk",NAME="Ukr",URI="u.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="eng",NAME="English",URI="e.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="xqz",NAME="Track 4",URI="x.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="tel",NAME="Telugu",URI="t.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="und",NAME="Audio",URI="n.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,AUDIO="a"', 'v.m3u8', '',
].join('\n');

test('tagged rows: Uk maps to Ukrainian, an unknown tag is kept, und stays unknown, Telugu kept', () => {
    const row = tagged.rowFromMaster(MASTER, 'https://h.example/m.m3u8', { provider: 'insertunit', display: 'Insertunit', headers: {} });
    const n = normaliseStream(row);
    assert.deepEqual(n.audio.map((a) => a.language), ['Russian', 'Ukrainian', 'English', 'Xqz', 'Telugu', null]);
    // Tag order, as before this change (tagged rows are not reordered here).
    assert.deepEqual(n.languages, ['Russian', 'Ukrainian', 'English', 'Xqz', 'Telugu']);
});

test('structured languages: ukr / Ukrainian / uk resolve to Ukrainian; unknown kept', () => {
    const n = normaliseStream({ url: 'https://h.example/a.m3u8', languages: ['Russian', 'Uk', 'ukr', 'Ukrainian', 'Zzlang'] });
    assert.deepEqual(n.languages, ['Russian', 'Ukrainian', 'Zzlang']);
});

test('a "[UK]" label bracket is not read as Ukrainian (region tag, not a language)', () => {
    const n = normaliseStream({ url: 'https://h.example/a.mp4', name: 'Film [UK]' });
    assert.deepEqual(n.languages, []);
});
