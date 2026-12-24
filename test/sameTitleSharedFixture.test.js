'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fx = require('./fixtures/same-title/castle-candidates.json');
const fi = require('../lib/media/filmIdentity');
const { canonicalLanguage } = require('../utils/streamSchema');

// One fixture for the server and the APK (android FilmIdentityTest.kt reads
// the same file). If this fails, the two sides have drifted: change the code,
// regenerate the fixture, and run the Kotlin test too.
test('shared constants', () => {
    assert.strictEqual(fi.LENGTH_RATIO, fx.constants.LENGTH_RATIO);
    assert.strictEqual(fi.TOL_RATIO, fx.constants.TOL_RATIO);
    assert.strictEqual(fi.TOL_MIN_SEC, fx.constants.TOL_MIN_SEC);
});

for (const c of fx.pick) {
    test(`pick: ${c.name}`, () => {
        const info = c.namesakes ? { sameNameFilm: true, runtimeSec: (c.want.runtime || 0) * 60, namesakes: c.namesakes } : null;
        const got = fi.pickCandidate(c.candidates, c.want, info, canonicalLanguage);
        assert.deepStrictEqual({ best: got.best, tie: got.tie, scores: got.scores.map((s) => s.score), why: got.scores.map((s) => s.why) }, c.expect);
    });
}

for (const c of fx.length) {
    test(`length: ${c.name}`, () => {
        const info = { sameNameFilm: c.namesakes.length > 0, runtimeSec: c.runtimeSec, namesakes: c.namesakes };
        const v = fi.lengthVerdict(c.durationSec, info);
        const kind = v == null ? null : v.suspect ? 'suspect' : v.cut ? 'cut' : JSON.stringify(v);
        assert.strictEqual(kind, c.expect);
    });
}

test('shared length-order constants', () => {
    const rowLength = require('../lib/media/rowLength');
    assert.strictEqual(rowLength.SHORT_RATIO, fx.constants.SHORT_RATIO);
    assert.strictEqual(fi.FEATURE_MIN_SEC, fx.constants.FEATURE_MIN_SEC);
});

for (const c of fx.lengthFar.cases) {
    test(`length, later namesake: ${c.name}`, () => {
        const info = { sameNameFilm: c.sameNameFilm, runtimeSec: c.runtimeSec, namesakes: c.namesakes, farNamesakes: c.farNamesakes };
        const v = fi.lengthVerdict(c.durationSec, info, { fullSeen: c.fullSeen });
        assert.strictEqual(v == null ? null : v.suspect ? 'suspect' : v.cut ? 'cut' : JSON.stringify(v), c.expect);
    });
}

for (const c of fx.tiers.cases) {
    test(`tiers: ${c.name}`, () => {
        const rowLength = require('../lib/media/rowLength');
        const rows = c.lengths.map((x) => (x ? { durationSec: x } : {}));
        assert.deepStrictEqual(rowLength.lengthTiers(rows, c.runtimeSec ? { runtimeSec: c.runtimeSec } : undefined, c.type), c.expect);
    });
}

for (const c of fx.catalogueLanguage.cases) {
    test(`catalogue language: ${c.name}`, () => {
        const info = { sameNameFilm: c.namesakes.length > 0, runtimeSec: c.ourRuntimeSec, directors: c.ourDirectors, language: c.ours, namesakes: c.namesakes };
        assert.strictEqual(fi.namesakeLanguage(c.catalogueLanguage, canonicalLanguage(c.ours), info, canonicalLanguage), c.expect);
    });
}
for (const c of fx.catalogueLanguage.pick) {
    test(`catalogue language pick: ${c.name}`, () => {
        const info = { sameNameFilm: true, runtimeSec: c.want.runtime * 60, directors: c.ourDirectors, language: c.want.original_language, namesakes: c.namesakes };
        const got = fi.pickCandidate(c.candidates, c.want, info, canonicalLanguage);
        assert.deepStrictEqual({ best: got.best, tie: got.tie, scores: got.scores.map((s) => s.score), why: got.scores.map((s) => s.why) }, c.expect);
    });
}
for (const c of fx.catalogueLanguage.twin) {
    test(`twin entry: ${c.name}`, () => {
        assert.strictEqual(fi.twinEntry(c.namesake, { runtimeSec: c.ourRuntimeSec, directors: c.ourDirectors }), c.expect);
    });
}
test('shared twin constant', () => assert.strictEqual(fi.TWIN_RUNTIME_SEC, fx.constants.TWIN_RUNTIME_SEC));
