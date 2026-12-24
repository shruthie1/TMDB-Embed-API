'use strict';
// MultiMovies media playlists (one level, muxed TS) carry no manifest
// language; the first segment's PMT does. Leo 949229, 2026-12-24: two VidBolt
// 720p/480p playlists of Vijay's film (8125.8 s, frame checked by eye) were
// listed Telugu, lost the claim as duplicates (no MPD), and ended with
// languages [] although every segment's audio is tagged `tel`. The byte check
// already fetches that first segment: its head now also gives the language.
// Fixture: the first 4 TS packets of that segment (ffprobe: audio tel).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { normaliseStream } = require('../utils/streamSchema');

const TEL = fs.readFileSync(path.join(__dirname, 'fixtures/multimovies/vidbolt-leo-pmt-tel.ts'));
const UND = fs.readFileSync(path.join(__dirname, 'fixtures/vidrock-pmt-und.ts'));
const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg-0.ts\n#EXTINF:6,\nseg-1.ts\n#EXT-X-ENDLIST\n';
const SRC = 'https://proxy.vidbolt.xyz/m/leo720.m3u8';

function stub(t, segBody, sources = [{ url: SRC, kind: 'hls', quality: '720p', language: null }]) {
    const real = global.fetch;
    const seg = [];
    global.fetch = async (url, opts = {}) => {
        const u = String(url);
        if (/\/api\/resolve/.test(u)) return new Response(JSON.stringify({ stream: { server: 'vega', sources } }), { status: 200 });
        if (/leo\d+\.m3u8/.test(u)) return new Response(MEDIA, { status: 200 });
        if (/seg-0\.ts/.test(u)) { seg.push((opts.headers && (opts.headers.Range || opts.headers.range)) || ''); return new Response(segBody, { status: 206 }); }
        return new Response('', { status: 404 });
    };
    t.after(() => { global.fetch = real; });
    return seg;
}
function fresh(t) {
    const mm = require('../providers/multimovies');
    const saved = { ...mm._config };
    Object.assign(mm._config, { audioTimeoutMs: 200 });
    mm._clearServerList();
    mm._clearDisguiseCache();
    t.after(async () => { Object.assign(mm._config, saved); mm._clearServerList(); await mm._disguiseSettled(); });
    return mm;
}

test('untagged media playlist: the first segment PMT (tel) labels the row Telugu, from the same one read', async (t) => {
    const mm = fresh(t);
    const seg = stub(t, TEL);
    const rows = await mm.getMultimoviesStreams('949229', 'movie');
    assert.equal(rows.length, 1);
    const row = normaliseStream(rows[0]);
    assert.deepStrictEqual(row.languages, ['Telugu']);
    assert.equal(rows[0].languageSource, 'ts-pmt', 'a file tag: proof for the ranking (guessDemotion)');
    assert.match(rows[0].name, /Telugu/);
    assert.equal(rows[0].byteCheck && rows[0].byteCheck.ok, true);
    assert.equal(seg.length, 1, 'no extra request: the byte check read is the language read');
    assert.match(seg[0], /^bytes=0-\d+$/);
});

test('Leo shape: a Telugu claim dropped as a duplicate gets Telugu back from its own segment tag', async (t) => {
    const mm = fresh(t);
    stub(t, TEL, [
        { url: SRC, kind: 'hls', quality: '720p', language: 'Telugu' },
        { url: SRC.replace('leo720', 'leo480'), kind: 'hls', quality: '480p', language: 'Telugu' },
    ]);
    const rows = (await mm.getMultimoviesStreams('949229', 'movie')).map(normaliseStream);
    assert.equal(rows.length, 2);
    for (const r of rows) assert.deepStrictEqual(r.languages, ['Telugu'], r.name);
});

test('und or no PMT: the row stays untagged, never guessed', async (t) => {
    const mm = fresh(t);
    stub(t, UND);
    const rows = await mm.getMultimoviesStreams('949229', 'movie');
    assert.deepStrictEqual(normaliseStream(rows[0]).languages, []);
    assert.equal(rows[0].languageSource, undefined);
});

// Review 2026-12-24 (user decision): a claim dropped because evidence
// disagreed is never restored or replaced by the segment tag; the row, its
// note and its unverified state stay. A bare `eng` tag (encoder default)
// never moves an unlabelled row down.
const tsLang = require('../lib/media/tsLanguages');
function withCode(code) { const b = Buffer.from(TEL); b.write(code, TEL.indexOf(Buffer.from('tel'))); return b; }
function dropped(mm, reason) {
    return mm.streamFromMaster({ url: SRC, kind: 'hls', quality: '720p', language: 'Telugu' }, MEDIA, SRC, null, { dropLabel: true, reason });
}

test('a claim dropped because its MPD tag disagreed: the segment tag does not restore it; row, note and unverified state stay', () => {
    const mm = require('../providers/multimovies');
    const row = dropped(mm, 'mpd');
    const before = { ...row };
    mm._labelFromSegment(row, tsLang.pmtAudioTracks(TEL), '1', { reason: 'mpd', listed: 'Telugu' });
    assert.deepStrictEqual(row.languages, []);
    assert.equal(row.languageSource, undefined);
    assert.equal(row.title, before.title);
    assert.match(row.title, /\[audio tag disagrees, unverified\]$/);
});

test('a duplicate-listing drop: a tag of another language does not replace the claim; the listed language restores it with the note kept', () => {
    const mm = require('../providers/multimovies');
    const other = dropped(mm, 'duplicate');
    mm._labelFromSegment(other, tsLang.pmtAudioTracks(withCode('tam')), '1', { reason: 'duplicate', listed: 'Telugu' });
    assert.deepStrictEqual(other.languages, []);
    assert.match(other.title, /\[duplicate listing, unverified\]$/);
    const same = dropped(mm, 'duplicate');
    mm._labelFromSegment(same, tsLang.pmtAudioTracks(TEL), '1', { reason: 'duplicate', listed: 'Telugu' });
    assert.deepStrictEqual(same.languages, ['Telugu']);
    assert.match(same.title, /Telugu \(Telugu\) \[duplicate listing, unverified\]$/, 'the note is not lost');
});

test('an unlabelled row with a bare eng tag stays unlabelled (never moved down); eng with tel still labels', async (t) => {
    const mm = fresh(t);
    stub(t, withCode('eng'));
    const rows = await mm.getMultimoviesStreams('949229', 'movie');
    assert.equal(rows.length, 1, 'the row is kept');
    assert.deepStrictEqual(normaliseStream(rows[0]).languages, []);
    assert.equal(rows[0].languageSource, undefined);
    const row = mm.streamFromMaster({ url: SRC, kind: 'hls', quality: '720p', language: null }, MEDIA, SRC);
    mm._labelFromSegment(row, [{ pid: 1, language: 'English' }, { pid: 2, language: 'Telugu' }], '1');
    assert.deepStrictEqual(row.languages, ['Telugu', 'English']);
});
