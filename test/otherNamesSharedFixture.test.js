'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fx = require('./fixtures/other-names/cases.json');
const { otherNames } = require('../utils/titleMatch');
const { slimAlternatives } = require('../utils/tmdb');
const tm = require('../utils/titleMatch');
const M = require('../providers/types/steps/catalogueMatch');

// One fixture for the server and the APK (android OtherNamesTest.kt reads the
// same file). If this fails, the two sides have drifted: change the code,
// regenerate the fixture, and run the Kotlin test too.
for (const c of fx.otherNames) {
    test(`otherNames: ${c.name}`, () => {
        assert.deepStrictEqual(otherNames(c.tmdb == null ? null : slimAlternatives(c.tmdb)), c.expect);
    });
}

// The match runs where CastleTV runs it now: the engine's catalogue step (byOtherNames, rows dated by
// publishTime), given the fixture's names in place of the names it reads from TMDB details.
for (const c of fx.exact) {
    test(`other-name match: ${c.name}`, async () => {
        const real = tm.otherNames;
        tm.otherNames = () => c.names;
        try {
            const hit = await M.byOtherNames(null, c.year, async () => c.rows, { yearPath: 'publishTime' });
            assert.deepStrictEqual(hit ? { name: hit.name, ids: hit.matches.map((r) => r.id) } : null, c.expect);
        } finally { tm.otherNames = real; }
    });
}

test('TMDB details keep only Latin alternative titles', () => {
    const renamed = {
        title: 'A STAR IN THE SKY', original_title: 'ఆకాశం లో ఒక తార', original_language: 'te',
        alternative_titles: { titles: [{ title: 'AOT' }, { title: 'ആകാശത്തിൽ ഒരു താരകം' }, { title: 'Aakasam Lo Oka Tara' }] },
    };
    assert.deepStrictEqual(slimAlternatives(renamed).alternative_titles.titles.map((t) => t.title), ['AOT', 'Aakasam Lo Oka Tara']);
});
