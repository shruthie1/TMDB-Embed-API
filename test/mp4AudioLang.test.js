'use strict';
// The audio language an mp4 file's own header states (moov/trak/mdia/mdhd of
// the 'soun' track). Live 2026-12-23, Srimathi 1737773, VidBolt atlas, the
// "Telugu" 480p bcdnt file: ftyp@0+32, moov@32+5203763 (faststart), video
// trak first, then the sound trak; mdhd lang "tel" on the sound track.
const { test } = require('node:test');
const assert = require('node:assert');
const { mp4InfoOf } = require('../lib/mmhub/mp4AudioLang');
const audioLangOfMp4 = async (read) => (await mp4InfoOf(read)).lang;
const { buildTestMp4 } = require('./fixtures/multimovies/mp4Fixture');

function reader(buf) {
    const reads = [];
    const read = async (start, end) => { reads.push([start, end]); return buf.subarray(start, Math.min(buf.length, end + 1)); };
    return { read, reads };
}

test('faststart file: the sound track language is read with two small ranges', async () => {
    const buf = buildTestMp4({ tracks: [{ handler: 'vide', lang: 'tel', pad: 200000 }, { handler: 'soun', lang: 'tel' }] });
    const { read, reads } = reader(buf);
    assert.equal(await audioLangOfMp4(read), 'tel');
    assert.ok(reads.length <= 2, JSON.stringify(reads));
    for (const [s, e] of reads) assert.ok(e - s < 70000, `range too large: ${s}-${e}`);
});

test('the video track language is never taken for the audio', async () => {
    const buf = buildTestMp4({ tracks: [{ handler: 'vide', lang: 'tel' }, { handler: 'soun', lang: 'tam' }] });
    assert.equal(await audioLangOfMp4(reader(buf).read), 'tam');
});

test('moov after mdat (not faststart): no answer, never a guess', async () => {
    const buf = buildTestMp4({ moovLast: true, tracks: [{ handler: 'vide', lang: 'tel' }, { handler: 'soun', lang: 'tel' }] });
    assert.equal(await audioLangOfMp4(reader(buf).read), null);
});

test('two sound tracks with different languages: no single answer', async () => {
    const buf = buildTestMp4({ tracks: [{ handler: 'vide', lang: 'und' }, { handler: 'soun', lang: 'tel' }, { handler: 'soun', lang: 'tam' }] });
    assert.equal(await audioLangOfMp4(reader(buf).read), null);
});

test('not an mp4, or a read that fails: null', async () => {
    assert.equal(await audioLangOfMp4(async () => Buffer.from('<html>no</html>')), null);
    assert.equal(await audioLangOfMp4(async () => { throw new Error('boom'); }), null);
});

// The film length from mvhd, read from the same bytes (no extra range).
// Leo 949229, 2026-12-24: the three VidBolt "Telugu" bcdnt files state
// 6407.4 s - Netflix's animated Leo, not Vijay's (9686.8 s Kannada file).
test('mvhd length comes with the language, in the same reads (v0 and v1)', async () => {
    const v0 = buildTestMp4({ timescale: 1000, duration: 6407456, tracks: [{ handler: 'vide', lang: 'eng' }, { handler: 'soun', lang: 'tel' }] });
    const r0 = reader(v0);
    assert.deepStrictEqual(await mp4InfoOf(r0.read), { lang: 'tel', durationSec: 6407.5 });
    assert.ok(r0.reads.length <= 2);
    const v1 = buildTestMp4({ mvhdV1: true, timescale: 90000, duration: 871812000, tracks: [{ handler: 'soun', lang: 'kan' }] });
    assert.deepStrictEqual(await mp4InfoOf(reader(v1).read), { lang: 'kan', durationSec: 9686.8 });
});
test('no mvhd length (zero timescale) or moov at the end: durationSec null', async () => {
    const zero = buildTestMp4({ tracks: [{ handler: 'soun', lang: 'tel' }] });
    assert.deepStrictEqual(await mp4InfoOf(reader(zero).read), { lang: 'tel', durationSec: null });
    const last = buildTestMp4({ moovLast: true, timescale: 1000, duration: 5000, tracks: [{ handler: 'soun', lang: 'tel' }] });
    assert.deepStrictEqual(await mp4InfoOf(reader(last).read), { lang: null, durationSec: null });
});

// The same vectors drive the app's port (android Mp4AudioLangTest.kt), so web
// and app read one file the same way.
test('shared vectors (fixtures/multimovies/mp4-lang-vectors.json): built bytes and results match', async () => {
    const crypto = require('crypto');
    const { vectors } = require('./fixtures/multimovies/mp4-lang-vectors.json');
    assert.ok(vectors.length >= 8);
    for (const v of vectors) {
        const buf = buildTestMp4(v.build);
        assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), v.sha256, v.name);
        const { read, reads } = reader(buf);
        assert.deepStrictEqual(await mp4InfoOf(read), { lang: v.lang, durationSec: v.durationSec }, v.name);
        assert.equal(reads.length, v.reads, v.name);
        if (v.maxRangeBytes) for (const [s, e] of reads) assert.ok(e - s < v.maxRangeBytes, v.name);
    }
});
