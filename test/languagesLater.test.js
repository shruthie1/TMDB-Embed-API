'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// Owner 2026-11-24: "we cannot have that delay". File-tag probes (ShowsSt
// ffprobe, CastleTV and vidrock segment PMT) no longer hold a provider's
// answer. A cold file goes out with what is known now and is probed in the
// background; the landed tags reach the next read through the overlay.

const later = require('../lib/media/languagesLater');
const { normaliseStream } = require('../utils/streamSchema');
const tsLang = require('../lib/media/tsLanguages');

const fixture = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n));
const FIVE = ['Hindi', 'Tamil', 'Telugu', 'Malayalam', 'Kannada'];

test('schema keeps languageSource when the row has languages, drops it otherwise', () => {
    const a = normaliseStream({ url: 'https://x/a.m3u8', provider: 'vidrock', languages: ['Telugu'], languageSource: 'ts-pmt' });
    assert.equal(a.languageSource, 'ts-pmt');
    const b = normaliseStream({ url: 'https://x/b.m3u8', provider: 'vidrock', languages: [], languageSource: 'ts-pmt' });
    assert.equal(b.languageSource, undefined);
});

test('tsLanguages: cachedSegmentLanguages is undefined until a probe settles', async () => {
    const pl = '#EXTM3U\n#EXTINF:6,\nhttps://seg.test/peek/seg0.ts\n';
    assert.equal(tsLang.cachedSegmentLanguages(pl, 'https://seg.test/peek/i.m3u8'), undefined);
    await tsLang.probeSegmentLanguages(pl, 'https://seg.test/peek/i.m3u8', {}, { fetchHeadFn: async () => fixture('vidrock-pmt-hin-tam-tel-mal-kan.ts') });
    assert.deepEqual(tsLang.cachedSegmentLanguages(pl, 'https://seg.test/peek/i.m3u8').languages, FIVE);
});

test('a probe that throws leaves rows as sent and marks nothing landed', async () => {
    const t0 = Date.now();
    const rows = await later.later('showsst', 42, async () => { throw new Error('ffprobe 403'); });
    assert.deepEqual(rows, []);
    assert.equal(later.landedSince('42', t0), false);
});
