'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

// Measured live 2026-12-23 (laptop): Castle search "Jersey 2019" for TMDB
// 592898 (Telugu, 2019) returns the 2022 Hindi remake FIRST, then the 2019
// film. Both rows are titled "Jersey"; only publishTime (epoch ms, the release
// date) tells them apart. Matching on title alone served the Hindi remake.
// Series rows carry the LATEST season's date (Game of Thrones row: 2019 for a
// 2011 show), so the year gate applies to films only.

const { _internal: { matchCastleRow, castleYear } } = require('../providers/castletv');

const jersey2022 = { id: '6779220384624640', title: 'Jersey', publishTime: 1650621600000 };
const jersey2019 = { id: '6690038511077376', title: 'Jersey', publishTime: Date.UTC(2019, 3, 19, 10) };
const shore = { id: '5791362819701760', title: 'Jersey Shore Massacre', publishTime: Date.UTC(2014, 0, 1, 10) };

test('castle year: publishTime reads as a UTC year, absent is null', () => {
    assert.strictEqual(castleYear(jersey2022), 2022);
    assert.strictEqual(castleYear({ title: 'x' }), null);
    assert.strictEqual(castleYear({ title: 'x', publishTime: 0 }), null);
});

test('castle year: Jersey 2019 picks the 2019 film, not the 2022 remake listed first', () => {
    const hit = matchCastleRow([jersey2022, jersey2019, shore], 'Jersey', { year: '2019' });
    assert.strictEqual(hit && hit.id, jersey2019.id);
});

test('castle year: a catalogue release one year off still matches', () => {
    const off = { ...jersey2019, publishTime: Date.UTC(2020, 0, 3, 10) };
    const hit = matchCastleRow([jersey2022, off], 'Jersey', { year: '2019' });
    assert.strictEqual(hit && hit.id, off.id);
});

test('castle year: an exact year beats a one-off year', () => {
    const off = { id: 'off', title: 'Jersey', publishTime: Date.UTC(2020, 0, 3, 10) };
    const hit = matchCastleRow([off, jersey2019], 'Jersey', { year: 2019 });
    assert.strictEqual(hit && hit.id, jersey2019.id);
});

test('castle year: a row without publishTime can still match', () => {
    const bare = { id: 'bare', title: 'Jersey' };
    assert.strictEqual(matchCastleRow([bare], 'Jersey', { year: '2019' }).id, 'bare');
    assert.strictEqual(matchCastleRow([jersey2022, bare], 'Jersey', { year: '2019' }).id, 'bare');
});

test('castle year: only the remake (3 years off) listed is no match, not the wrong film', () => {
    assert.strictEqual(matchCastleRow([jersey2022, shore], 'Jersey', { year: '2019' }), null);
});

test('castle year: series ignore the year (row dates its latest season)', () => {
    const got = { id: '6022239424303104', title: 'Game of Thrones', publishTime: 1555236000000 };
    const other = { id: 'x', title: 'Game of Love', publishTime: Date.UTC(2011, 0, 1) };
    assert.strictEqual(matchCastleRow([got, other], 'Game of Thrones', { year: '2011', series: true }).id, got.id);
});

test('castle year: no TMDB year keeps the title-only match', () => {
    assert.strictEqual(matchCastleRow([jersey2022, jersey2019], 'Jersey', { year: null }).id, jersey2022.id);
});

test('castle year: seconds, ISO and 4-digit forms read the right year', () => {
    assert.strictEqual(castleYear({ publishTime: 1650621600 }), 2022);
    assert.strictEqual(castleYear({ publishTime: '1650621600000' }), 2022);
    assert.strictEqual(castleYear({ publishTime: '2019-04-19T10:00:00Z' }), 2019);
    assert.strictEqual(castleYear({ publishTime: '2019-04-19' }), 2019);
    assert.strictEqual(castleYear({ publishTime: '2019' }), 2019);
});

test('castle year: out-of-range or junk years are unknown, not 1970', () => {
    assert.strictEqual(castleYear({ publishTime: 0 }), null);
    assert.strictEqual(castleYear({ publishTime: 'soon' }), null);
    assert.strictEqual(castleYear({ publishTime: Date.UTC(2999, 0, 1) }), null);
    assert.strictEqual(castleYear({ publishTime: '1850' }), null);
});

test('castle year: Jersey still picks 2019 when publishTime is seconds or ISO', () => {
    const s22 = { ...jersey2022, publishTime: Math.floor(jersey2022.publishTime / 1000) };
    const s19 = { ...jersey2019, publishTime: Math.floor(jersey2019.publishTime / 1000) };
    assert.strictEqual(matchCastleRow([s22, s19], 'Jersey', { year: '2019' }).id, jersey2019.id);
    const i22 = { ...jersey2022, publishTime: '2022-04-22T10:00:00Z' };
    const i19 = { ...jersey2019, publishTime: '2019-04-19T10:00:00Z' };
    assert.strictEqual(matchCastleRow([i22, i19], 'Jersey', { year: '2019' }).id, jersey2019.id);
});

test('castle year: an unreadable publishTime on every row still matches by title', () => {
    const rows = [{ id: 'a', title: 'Jersey', publishTime: 'n/a' }];
    assert.strictEqual(matchCastleRow(rows, 'Jersey', { year: '2019' }).id, 'a');
});

// getCastletvStreams matches with matchCastleRows since the same-name work
// (2026-12-24): the year rules above must hold on that path too.
test('matchCastleRows (the path getCastletvStreams uses) keeps the year rules', () => {
    const { _internal: { matchCastleRows } } = require('../providers/castletv');
    assert.deepStrictEqual(matchCastleRows([jersey2022, jersey2019, shore], 'Jersey', { year: '2019' }).map((r) => r.id), [jersey2019.id]);
    const off = { id: 'off', title: 'Jersey', publishTime: Date.UTC(2020, 0, 3, 10) };
    assert.deepStrictEqual(matchCastleRows([jersey2022, off], 'Jersey', { year: 2019 }).map((r) => r.id), ['off']);
    assert.deepStrictEqual(matchCastleRows([jersey2022, shore], 'Jersey', { year: '2019' }), [], 'remake only: no match');
    assert.deepStrictEqual(matchCastleRows([jersey2022, jersey2019], 'Jersey', { series: true }).map((r) => r.id), [jersey2022.id, jersey2019.id]);
});
