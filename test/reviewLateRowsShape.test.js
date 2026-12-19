'use strict';
// Compat 2026-12-19 item 1c: late MultiMovies rows appended to a cached
// partial skipped normaliseStream, so they lacked language, providerGroup,
// serverLabel and the [Telugu] name bracket. They now take the same path as
// every other row.
const { test } = require('node:test');
const assert = require('node:assert');

const later = require('../lib/media/languagesLater');
const { normaliseStream } = require('../utils/streamSchema');

test('late rows are normalised like the cached rows they join', () => {
    const anchor = normaliseStream({ url: 'https://cdn.vb/a/master.m3u8', provider: 'multimovies', name: 'MultiMovies', languages: ['Hindi'] });
    const raw = { url: 'https://cdn.vb/late/master.m3u8', name: 'MultiMovies', title: 'RRR', languages: ['Telugu'],
        audio: [{ language: 'te', name: 'Telugu', uri: 'a.m3u8' }], quality: '1080p' };
    later.rowsLater('multimovies', 579974, [anchor.url], [raw], 60000);
    const out = later.apply([anchor]);
    assert.strictEqual(out.length, 2);
    const late = out[1];
    const want = normaliseStream({ ...raw, provider: 'multimovies' });
    assert.deepStrictEqual(late, want);
    for (const k of Object.keys(anchor)) assert.ok(k in late, `late row lacks ${k}`);
});
