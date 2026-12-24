'use strict';
// Measured file lengths per provider x media identity (lib/media/lengthStore.js),
// and the row annotation that uses them (lib/media/rowLength.js).
const { test } = require('node:test');
const assert = require('node:assert');
const { openStore, mediaIdentityOf } = require('../utils/store');
const rowLength = require('../lib/media/rowLength');
const { MAX_AGE_MS } = require('../lib/media/lengthStore');

const LEO = { sameNameFilm: true, runtimeSec: 9780, namesakes: [{ id: 1075794, runtimeSec: 6120 }, { id: 1169632, runtimeSec: 900 }] };
const NAA = { sameNameFilm: false, runtimeSec: 8280, namesakes: [] };

test('a file length is stored per provider + identity (signature ignored) and expires after 30 days', () => {
    const s = openStore(':memory:');
    assert.strictEqual(s.lengthHistory, true);
    const url1 = 'https://bcdnt.example/resource/abc.mp4?sign=1&t=2';
    const url2 = 'https://bcdnt.example/resource/abc.mp4?sign=9&t=9';
    s.lengthPut({ provider: 'MultiMovies', media_identity: mediaIdentityOf(url1), duration_sec: 6407.4, source: 'mp4-mvhd', tmdb_id: 949229, type: 'movie', verdict: 'suspect' });
    const r = s.lengthGet('multimovies', mediaIdentityOf(url2));
    assert.strictEqual(r.duration_sec, 6407.4);
    assert.strictEqual(r.verdict, 'suspect');
    assert.strictEqual(s.lengthPrune(Date.now() + MAX_AGE_MS + 1000), 1);
    assert.strictEqual(s.lengthGet('multimovies', mediaIdentityOf(url2)), null);
});

test('the JSON fallback keeps no lengths and says so', () => {
    const { lengthJson } = require('../lib/media/lengthStore');
    const j = lengthJson();
    assert.strictEqual(j.lengthHistory, false);
    assert.strictEqual(j.lengthGet('x', 'y'), null);
});

test('annotate: a stored length reaches a later row of the same file; suspect only with sameNameFilm', () => {
    rowLength._reset();
    const s = openStore(':memory:');
    const first = [{ provider: 'castletv', url: 'https://img1.hscow.example/hls/243807369/720/index_287.m3u8', durationSec: 6407, durationSource: 'castle-catalogue', languages: ['Telugu'] }];
    const a = rowLength.annotate(first, { tmdbId: 949229, type: 'movie' }, { store: s, info: LEO });
    assert.deepStrictEqual(a.suspect, [true]);
    assert.strictEqual(a.rows[0].lengthSuspect, true);
    assert.strictEqual(a.rows[0].durationSource, undefined, 'internal field stripped');
    // Next resolve: Castle's rotating suffix and signature change, no length on the row.
    const later = [{ provider: 'castletv', url: 'https://img1.hscow.example/hls/243807369/720/index_912.m3u8?k=2', languages: ['Telugu'] }];
    const b = rowLength.annotate(later, { tmdbId: 949229, type: 'movie' }, { store: s, info: LEO });
    assert.strictEqual(b.rows[0].durationSec, 6407);
    assert.strictEqual(b.rows[0].lengthSuspect, true);
    // Same length, a film with no namesake: durationSec only, no flag.
    const c = rowLength.annotate(later, { tmdbId: 1793054, type: 'movie' }, { store: s, info: NAA });
    assert.strictEqual(c.rows[0].durationSec, 6407);
    assert.strictEqual(c.rows[0].lengthSuspect, undefined);
    // Unknown identity info (TMDB late): no flag, a stale one is removed.
    const d = rowLength.annotate([{ ...a.rows[0] }], { tmdbId: 949229, type: 'movie' }, { store: s, info: undefined });
    assert.strictEqual(d.rows[0].lengthSuspect, undefined);
});

test('a client report flags a row only when a server-measured file of the answer fits the same namesake', () => {
    rowLength._reset();
    const row = { provider: 'multimovies', url: 'https://x.example/a.m3u8', languages: ['Telugu'] };
    // Leo 949229: the server measured the animated Leo's Telugu mp4 (6407.4 s) in this answer.
    const measured = { provider: 'multimovies', url: 'https://bcdnt.example/te.mp4', durationSec: 6407.4, languages: ['Telugu'] };
    const report = (reason) => (s) => (s.url === row.url ? { play_fail_reason: reason, play_fails: 1 } : null);
    const fits = rowLength.annotate([row, measured], null, { info: LEO, reportOf: report('runtime mismatch (107m vs 163m)') });
    assert.deepStrictEqual(fits.suspect, [true, true]);
    assert.strictEqual(fits.rows[0].durationSec, undefined, 'a client report is not a server length');
    const cut = rowLength.annotate([row, measured], null, { info: LEO, reportOf: report('runtime mismatch (125m vs 163m)') });
    assert.strictEqual(cut.rows[0].lengthSuspect, undefined, 'fits no namesake: a cut, not another film');
    // Alone (no server measurement of that namesake): the public endpoint cannot flag a file.
    const alone = rowLength.annotate([row], null, { info: LEO, reportOf: report('runtime mismatch (107m vs 163m)') });
    assert.strictEqual(alone.rows[0].lengthSuspect, undefined);
    const unknownRt = { ...LEO, namesakes: [{ id: 1, runtimeSec: null }] };
    const weak = rowLength.annotate([row, measured], null, { info: unknownRt, reportOf: report('runtime mismatch (107m vs 163m)') });
    assert.strictEqual(weak.rows[0].lengthSuspect, undefined, 'no known namesake runtime backs the report');
});

test('a warmed playlist length is noted by file identity', () => {
    rowLength._reset();
    rowLength.note('https://cdn2.example/movie/x/index.m3u8?sig=1', 9694.746);
    const r = rowLength.annotate([{ provider: 'vidrock', url: 'http://127.0.0.1:1/m3u8-proxy?url=' + encodeURIComponent('https://cdn2.example/movie/x/index.m3u8?sig=2') }], null, { info: LEO });
    assert.strictEqual(r.rows[0].durationSec, 9694.7);
    assert.strictEqual(r.rows[0].lengthSuspect, undefined);
});

test('streamSchema keeps durationSec (and the internal source) through normalisation', () => {
    const { normaliseStream } = require('../utils/streamSchema');
    const s = normaliseStream({ provider: 'castletv', url: 'https://x.example/a.m3u8', quality: '720p', durationSec: 9688, durationSource: 'castle-catalogue' });
    assert.strictEqual(s.durationSec, 9688);
    assert.strictEqual(s.durationSource, 'castle-catalogue');
    assert.strictEqual(normaliseStream({ provider: 'x', url: 'https://x.example/b.m3u8', durationSec: 'abc' }).durationSec, undefined);
});

// Review 2026-12-24: annotate copied a stored length onto durationSec and
// dropped its source. The memo keeps that row, so the next sort read it as a
// fresh row measurement, skipped the played-fine rule, and remember()
// rewrote the store with measured_at=now: a replaced file stayed suspect
// across restarts.
test('a stored length echoed on an answered row is not re-measured: played-fine still wins, store untouched', () => {
    const Database = require('better-sqlite3');
    const { lengthSqlite } = require('../lib/media/lengthStore');
    rowLength._reset();
    let clock = 1_000_000;
    const b = lengthSqlite(new Database(':memory:'), () => clock);
    const store = { lengthHistory: true, lengthGet: (p, id) => b.lengthGet(p, id), lengthPut: (r) => b.lengthPut(r) };
    const info = { sameNameFilm: true, runtimeSec: 163 * 60, namesakes: [{ id: 1075794, runtimeSec: 102 * 60 }], farNamesakes: [] };
    const url = 'https://cdn.example/f/leo-tel.mp4';
    const id = mediaIdentityOf(url);
    const row = { provider: 'multimovies', url, languages: ['Telugu'] };
    const learn = { tmdbId: 949229, type: 'movie' };
    b.lengthPut({ provider: 'multimovies', media_identity: id, duration_sec: 6407.4, source: 'mp4-mvhd', verdict: 'suspect' });
    const measuredAt = b.lengthGet('multimovies', id).measured_at;
    clock += 60_000;
    let report = null;
    const fresh = rowLength.annotate([row], learn, { store, info: undefined, reportOf: () => report }).rows;
    assert.strictEqual(fresh[0].durationSec, 6407.4);
    assert.ok(!('durationSource' in JSON.parse(JSON.stringify(fresh[0]))), 'the source never reaches a client');
    clock += 60_000;
    report = { played_ok_at: clock, play_fails: 0 };
    // Memo hit: the answered row (and a spread copy of it, as later passes make) is annotated again.
    for (const again of [fresh[0], { ...fresh[0], langRank: 2 }]) {
        clock += 60_000;
        const out = rowLength.annotate([again], learn, { store, info, reportOf: () => report }).rows[0];
        assert.ok(!out.lengthSuspect, 'a file played fine after the measurement is not flagged from the old length');
        assert.ok(!(out.durationSec > 0), 'the replaced length is not shown');
    }
    const r = b.lengthGet('multimovies', id);
    assert.strictEqual(r.measured_at, measuredAt, 'the stored measurement is not re-stamped');
    assert.strictEqual(r.source, 'mp4-mvhd');
    // Restart: the raw row is read from the store again, and played-fine still wins.
    rowLength._reset();
    const after = rowLength.annotate([row], learn, { store, info, reportOf: () => report }).rows[0];
    assert.ok(!after.lengthSuspect);
});

test('a provider-measured row keeps its source through a second annotate (no re-stamp as "row")', () => {
    rowLength._reset();
    const s = openStore(':memory:');
    const url = 'https://cdn.example/f/naa.mp4';
    const row = { provider: 'multimovies', url, durationSec: 8200, durationSource: 'mp4-mvhd' };
    const once = rowLength.annotate([row], { tmdbId: 1, type: 'movie' }, { store: s, info: NAA }).rows[0];
    rowLength._reset();
    rowLength.annotate([once], { tmdbId: 1, type: 'movie' }, { store: s, info: NAA });
    assert.strictEqual(s.lengthGet('multimovies', mediaIdentityOf(url)).source, 'mp4-mvhd');
});
