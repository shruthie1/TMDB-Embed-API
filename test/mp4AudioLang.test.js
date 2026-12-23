'use strict';
// The audio language an mp4 file's own header states (moov/trak/mdia/mdhd of
// the 'soun' track). Live 2026-12-23, Srimathi 1737773, VidBolt atlas, the
// "Telugu" 480p bcdnt file: ftyp@0+32, moov@32+5203763 (faststart), video
// trak first, then the sound trak; mdhd lang "tel" on the sound track.
const { test } = require('node:test');
const assert = require('node:assert');
const { audioLangOfMp4 } = require('../lib/mmhub/mp4AudioLang');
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
