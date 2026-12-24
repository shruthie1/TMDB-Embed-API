'use strict';
// Two Castle rows named "Leo", both 2023 (search 2026-12-24): the animated
// Netflix film (7223864306456576, 6407 s, Australia/United States) came
// first and was served for TMDB 949229. Vijay's Leo (7119084510617600,
// 9688 s, India, firstLanguage Tamil) is the right one.
const { test } = require('node:test');
const assert = require('node:assert');
const { _internal } = require('../providers/castletv');

const ROWS = [
    { id: '7223864306456576', title: 'Leo', publishTime: 1700560800000, countries: ['Australia', 'United States'] },
    { id: '7119084510617600', title: 'Leo', publishTime: 1697644800000, countries: ['India'] },
    { id: '5744178005588992', title: 'Good Luck to You, Leo Grande', publishTime: 1655424000000 },
];
const DETAILS = {
    '7223864306456576': { data: { countries: ['Australia', 'United States'], episodes: [{ id: 'a', duration: 6407 }] } },
    '7119084510617600': { data: { countries: ['India'], firstLanguage: 'Tamil', episodes: [{ id: 'b', duration: 9688 }] } },
};
const TMDB = { title: 'Leo', original_title: 'லியோ', release_date: '2023-09-18', runtime: 163, original_language: 'ta', production_countries: [{ name: 'India' }] };

test('both same-year "Leo" rows match equally; the first is no longer taken blindly', () => {
    const m = _internal.matchCastleRows(ROWS, 'Leo', { year: 2023 });
    assert.deepStrictEqual(m.map((r) => r.id), ['7223864306456576', '7119084510617600']);
    assert.strictEqual(_internal.matchCastleRow(ROWS, 'Leo', { year: 2023 }).id, '7223864306456576', 'old single-match helper unchanged');
});

test('runtime, country and language pick Vijay\'s Leo, with its details reused', async (t) => {
    const lines = [];
    const log = console.log;
    console.log = (m) => lines.push(String(m));
    t.after(() => { console.log = log; });
    const m = _internal.matchCastleRows(ROWS, 'Leo', { year: 2023 });
    const asked = [];
    const r = await _internal.pickSameTitle('k', m, TMDB, 949229, { detailsOf: async (k, id) => { asked.push(id); return DETAILS[id]; } });
    assert.strictEqual(r.row.id, '7119084510617600');
    assert.strictEqual(r.details.episodes[0].duration, 9688);
    assert.deepStrictEqual(asked.sort(), ['7119084510617600', '7223864306456576']);
    assert.ok(lines.some((l) => /same-title 949229 "Leo".*picked 7119084510617600/.test(l)), lines.join('\n'));
});

test('no evidence either way: the tie is logged and catalogue order kept', async (t) => {
    const lines = [];
    const log = console.log;
    console.log = (m) => lines.push(String(m));
    t.after(() => { console.log = log; });
    const m = _internal.matchCastleRows(ROWS, 'Leo', { year: 2023 });
    const r = await _internal.pickSameTitle('k', m, { title: 'Leo' }, 1, { detailsOf: async () => { throw new Error('HTTP 500'); } });
    assert.strictEqual(r.row.id, '7223864306456576');
    assert.ok(lines.some((l) => /tie, kept catalogue order/.test(l)));
});
