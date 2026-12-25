'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { findTitleMatch, findBestMatch, otherNames, matchByOtherNames, sameJoined } = require('../utils/titleMatch');

// Shared by castletv, onetouchtv, netmirror and the MultiMovies hub (2026-12-25).
test('findTitleMatch: joined and split words match as a last pass', () => {
    assert.strictEqual(findTitleMatch([{ title: 'Aakasam Lo Oka Tara' }], 'Aakasamlo Oka Tara').title, 'Aakasam Lo Oka Tara');
    assert.strictEqual(findBestMatch({ title: 'Ala Vaikunthapurramuloo' }, [{ title: 'Alavaikunthapurramuloo' }]).best.title, 'Alavaikunthapurramuloo');
    assert.strictEqual(findTitleMatch([{ title: 'Man Hunt' }, { title: 'Manhunt' }], 'Manhunt').title, 'Manhunt', 'exact first');
    assert.strictEqual(findTitleMatch([{ title: 'R R' }], 'RR'), null, 'under 4 letters never');
    assert.strictEqual(findTitleMatch([{ title: 'Aakasam Lo Oka Tara' }], 'Aakasamlo Oka Tara', { joined: false }), null);
    assert.strictEqual(sameJoined('Aakasam Lo Oka Tara 2', 'Aakasamlo Oka Tara'), false);
});

test('otherNames: romanised names of a non-English film, at most 3, no abbreviations or other scripts', () => {
    const d = { title: 'A STAR IN THE SKY', original_title: 'ఆకాశం లో ఒక తార', original_language: 'te',
        alternative_titles: { titles: ['AOT', 'Aakasam Lo Oka Tara', 'Aakasamlo Oka Tara', 'One', 'Two Names', 'Three Names', 'Four Names'].map((title) => ({ title })) } };
    assert.deepStrictEqual(otherNames(d), ['Aakasam Lo Oka Tara', 'Two Names', 'Three Names']);
    assert.deepStrictEqual(otherNames({ ...d, original_language: 'en' }), []);
});

test('matchByOtherNames: no year, no lookup; sequential stops at the first failure', async () => {
    let asked = 0;
    const search = async () => { asked += 1; return [{ title: 'x' }]; };
    assert.strictEqual(await matchByOtherNames(['Long Name'], null, search, (rows) => rows), null);
    assert.strictEqual(asked, 0);
    const hit = await matchByOtherNames(['First Name', 'Second Name'], 2026, async (n) => [n], (rows, n) => rows.filter((r) => r === 'Second Name'), { sequential: true });
    assert.deepStrictEqual(hit, { name: 'Second Name', matches: ['Second Name'] });
    await assert.rejects(matchByOtherNames(['First Name', 'Second Name'], 2026, async () => { throw new Error('down'); }, (rows) => rows, { sequential: true }), /down/);
});

test('otherNames: home-country titles before foreign translations, before the cap', () => {
    const d = { title: 'A STAR IN THE SKY', original_title: 'ఆకాశం లో ఒక తార', original_language: 'te', production_countries: [{ iso_3166_1: 'IN' }],
        alternative_titles: { titles: [{ title: 'Une Etoile Dans Le Ciel', iso_3166_1: 'FR' }, { title: 'Ein Stern Am Himmel', iso_3166_1: 'DE' },
            { title: 'Una Estrella En El Cielo', iso_3166_1: 'ES' }, { title: 'Aakasam Lo Oka Tara', iso_3166_1: 'IN' }] } };
    assert.deepStrictEqual(otherNames(d), ['Aakasam Lo Oka Tara', 'Une Etoile Dans Le Ciel', 'Ein Stern Am Himmel']);
});

test('findTitleMatch: the joined-words pass never takes a row with another stated year', () => {
    const opts = { year: 2020, getYear: (r) => r.year };
    assert.strictEqual(findTitleMatch([{ title: 'Man Hunt', year: 2017 }], 'Manhunt', opts), null);
    assert.strictEqual(findTitleMatch([{ title: 'Man Hunt', year: 2020 }], 'Manhunt', opts).title, 'Man Hunt');
    assert.strictEqual(findTitleMatch([{ title: 'Man Hunt' }], 'Manhunt', opts).title, 'Man Hunt', 'unknown year never rejects');
});
