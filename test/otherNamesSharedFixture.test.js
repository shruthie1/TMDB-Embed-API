'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fx = require('./fixtures/other-names/cases.json');
const { otherNames } = require('../utils/titleMatch');
const { slimAlternatives } = require('../utils/tmdb');
const { _internal: { matchByOtherNames } } = require('../providers/castletv');

// One fixture for the server and the APK (android OtherNamesTest.kt reads the
// same file). If this fails, the two sides have drifted: change the code,
// regenerate the fixture, and run the Kotlin test too.
for (const c of fx.otherNames) {
    test(`otherNames: ${c.name}`, () => {
        assert.deepStrictEqual(otherNames(c.tmdb == null ? null : slimAlternatives(c.tmdb)), c.expect);
    });
}

for (const c of fx.exact) {
    test(`other-name match: ${c.name}`, async () => {
        const hit = await matchByOtherNames(c.names, c.year, async () => c.rows);
        assert.deepStrictEqual(hit ? { name: hit.name, ids: hit.matches.map((r) => r.id) } : null, c.expect);
    });
}
