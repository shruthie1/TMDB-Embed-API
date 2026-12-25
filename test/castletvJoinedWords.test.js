'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

// Live 2026-12-25: TMDB 1322273 is "Aakasamlo Oka Tara"; Castle lists "Aakasam
// Lo Oka Tara". All 7 server lookups that day found no match, so the Fire TV got
// one HubCloud row and took 25.8 s to start. The app's matcher already ignored spaces.

const { _internal: { matchCastleRow, matchCastleRows, otherNames, matchByOtherNames } } = require('../providers/castletv');
const at = (y) => Date.UTC(y, 5, 1);
const row = (id, title, y) => ({ id, title, publishTime: y ? at(y) : undefined });

test('joined words: "Aakasamlo" finds "Aakasam Lo"', () => {
    const rows = [row('x', 'Oka Tara', 2026), row('a', 'Aakasam Lo Oka Tara', 2026)];
    assert.deepStrictEqual(matchCastleRows(rows, 'Aakasamlo Oka Tara', { year: '2026' }).map((r) => r.id), ['a']);
});

test('joined words: language tags are ignored and split words find joined ones', () => {
    assert.strictEqual(matchCastleRow([row('a', 'Alavaikunthapurramuloo (Telugu)', 2020)], 'Ala Vaikunthapurramuloo', { year: 2020 }).id, 'a');
});

test('joined words: the year still decides, exact before one off', () => {
    const rows = [row('off', 'Man Hunt', 2021), row('hit', 'Man Hunt', 2020)];
    assert.strictEqual(matchCastleRow(rows, 'Manhunt', { year: 2020 }).id, 'hit');
    assert.strictEqual(matchCastleRow([row('far', 'Man Hunt', 2017)], 'Manhunt', { year: 2020 }), null);
});

test('joined words: a properly spelled row wins over a joined one', () => {
    const rows = [row('joined', 'Man Hunt', 2020), row('exact', 'Manhunt', 2021)];
    assert.strictEqual(matchCastleRow(rows, 'Manhunt', { year: 2020 }).id, 'exact');
});

test('joined words: other films and very short titles never match', () => {
    assert.strictEqual(matchCastleRow([row('p2', 'Aakasam Lo Oka Tara 2', 2026)], 'Aakasamlo Oka', { year: 2026 }), null);
    assert.strictEqual(matchCastleRow([row('s', 'R R', 2022)], 'RR', { year: 2022 }), null);
});

// Later the same day TMDB renamed the film; the romanised name is only in alternative_titles.
const renamed = {
    title: 'A STAR IN THE SKY', original_title: 'ఆకాశం లో ఒక తార', original_language: 'te',
    alternative_titles: { titles: [{ title: 'AOT' }, { title: 'ആകാശത്തിൽ ഒരു താരകം' }, { title: 'Aakasam Lo Oka Tara' }] },
};

test('other names: only romanised names of a non-English film, no abbreviations', () => {
    assert.deepStrictEqual(otherNames(renamed), ['Aakasam Lo Oka Tara']);
    assert.deepStrictEqual(otherNames({ ...renamed, original_language: 'en' }), []);
    assert.deepStrictEqual(otherNames({ title: 'RRR', original_title: 'RRR', original_language: 'te' }), []);
    assert.deepStrictEqual(otherNames(null), []);
});

test('other names: the renamed film is found, and the row must state a near year', async () => {
    const search = (rows) => async () => rows;
    const hit = await matchByOtherNames(otherNames(renamed), '2026', search([row('a', 'Aakasam Lo Oka Tara', 2026)]));
    assert.deepStrictEqual(hit.matches.map((r) => r.id), ['a']);
    assert.strictEqual(await matchByOtherNames(otherNames(renamed), '2026', search([row('b', 'Aakasam Lo Oka Tara')])), null);
    assert.strictEqual(await matchByOtherNames(otherNames(renamed), '2026', search([row('c', 'Aakasam Lo Oka Tara', 2011)])), null);
    assert.strictEqual(await matchByOtherNames(otherNames(renamed), null, search([row('a', 'Aakasam Lo Oka Tara', 2026)])), null);
    await assert.rejects(matchByOtherNames(['Some Name'], '2026', async () => { throw new Error('down'); }), /down/);
});

test('TMDB details keep only Latin alternative titles', () => {
    const { slimAlternatives } = require('../utils/tmdb');
    assert.deepStrictEqual(slimAlternatives(renamed).alternative_titles.titles.map((t) => t.title), ['AOT', 'Aakasam Lo Oka Tara']);
});

// Review 2026-12-25: an other-name hit is weaker than a title hit.
const { _internal: castleInternal } = require('../providers/castletv');

test('other names: exact forms only, "The Warden" never finds "Warden", "Pushpa Raj" never finds "Pushpa Raj 2"', async () => {
    const search = (rows) => async () => rows;
    assert.strictEqual(await matchByOtherNames(['The Warden'], 2023, search([row('w', 'Warden', 2023)])), null);
    assert.strictEqual(await matchByOtherNames(['Pushpa Raj'], 2021, search([row('p2', 'Pushpa Raj 2', 2022)])), null);
    const hit = await matchByOtherNames(['Aakasam Lo Oka Tara'], 2026, search([row('j', 'AakasamLo Oka Tara', 2026)]));
    assert.deepStrictEqual(hit.matches.map((r) => r.id), ['j'], 'spaces ignored still counts');
});

test('other names: even one row needs runtime or language evidence', async () => {
    const tmdb = { ...renamed, release_date: '2026-03-01', runtime: 159, production_countries: [{ name: 'India' }] };
    const one = [row('a', 'Aakasam Lo Oka Tara', 2026)];
    const pick = (details) => castleInternal.pickSameTitle('k', one, tmdb, 1322273, { requireEvidence: true, detailsOf: async () => details });
    // Castle film details for 1322273 say about 156 minutes; TMDB says 159.
    assert.strictEqual((await pick({ data: { episodes: [{ duration: 156 * 60 }] } })).row.id, 'a');
    assert.strictEqual(await pick({ data: { episodes: [{ duration: 95 * 60 }], countries: ['India'] } }), null, 'wrong runtime, country alone is not enough');
    assert.strictEqual(await pick({ data: { countries: ['India'] } }), null, 'no runtime, no language: no match');
    assert.strictEqual((await pick({ data: { firstLanguage: 'Telugu' } })).row.id, 'a', 'original language is evidence');
    assert.strictEqual(await pick(null), null, 'details unreadable: no evidence');
});

test('other names: a failed details call is an error, not "not listed"', async () => {
    const { _internal } = require('../providers/castletv');
    await assert.rejects(_internal.pickSameTitle('k', [row('a', 'Aakasam Lo Oka Tara', 2026)], renamed, 1322273,
        { requireEvidence: true, detailsOf: async () => { throw new Error('details down'); } }), /details down/);
});
