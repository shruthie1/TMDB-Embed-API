'use strict';
// Same-name films and file lengths (lib/media/filmIdentity.js).
// TMDB shapes measured 2026-12-24:
//   949229  Leo (Vijay)        ta 2023-09-18 163 min
//   1075794 Leo (Netflix)      en 2023-11-17 102 min (the animated one)
//   1169632 Leo                en 2023-09-29  15 min
//   1070365 Leo                   2022        70 min
//   1793054 Naa Wife Missing   te 2026-10-22 138 min, TMDB search: 1 result (itself)
//   579974  RRR                te 2022-03-24 187 min, no same-name film
// Files measured the same day: animated Leo 6407.4 s (Castle, VidBolt
// Telugu mp4 x3, VidBolt HLS), Vijay's Leo 9688 s (Castle catalogue),
// 9686.8 s (VidBolt Kannada mp4), 9694.7 s (vidrock); Naa Wife Missing
// copies 99.4 min (5964 s, a real shorter cut).
const { test } = require('node:test');
const assert = require('node:assert');
const fi = require('../lib/media/filmIdentity');
const { canonicalLanguage } = require('../utils/streamSchema');

const MOVIES = {
    949229: { id: 949229, title: 'Leo', original_title: 'லியோ', release_date: '2023-09-18', runtime: 163, original_language: 'ta',
        production_countries: [{ name: 'India' }] },
    1075794: { id: 1075794, title: 'Leo', original_title: 'Leo', release_date: '2023-11-17', runtime: 102 },
    1169632: { id: 1169632, title: 'Leo', original_title: 'Leo', release_date: '2023-09-29', runtime: 15 },
    1070365: { id: 1070365, title: 'Leo', original_title: 'Leo', release_date: '2022-05-01', runtime: 70 },
    30862: { id: 30862, title: 'Leo', original_title: 'Leo', release_date: '2002-03-12', runtime: 104 },
    758330: { id: 758330, title: 'Good Luck to You, Leo Grande', original_title: 'Good Luck to You, Leo Grande', release_date: '2022-06-17', runtime: 97 },
    1793054: { id: 1793054, title: 'Naa Wife Missing', original_title: 'నా వైఫ్ మిస్సింగ్', release_date: '2026-10-22', runtime: 138 },
    579974: { id: 579974, title: 'RRR', original_title: 'రౌద్రం రణం రుధిరం', release_date: '2022-03-24', runtime: 187 },
    // One film listed twice (Telugu and Tamil entries, same director) and another film of the name.
    9100001: { id: 9100001, title: 'Twin', original_title: 'Twin', release_date: '2022-05-01', runtime: 154, original_language: 'te', credits: { crew: [{ id: 10, job: 'Director' }, { id: 99, job: 'Producer' }] } },
    9100002: { id: 9100002, title: 'Twin', original_title: 'Twin', release_date: '2022-05-01', runtime: 150, original_language: 'ta', credits: { crew: [{ id: 10, job: 'Director' }] } },
    9100003: { id: 9100003, title: 'Twin', original_title: 'Twin', release_date: '2022-09-01', runtime: 102, original_language: 'en', credits: { crew: [{ id: 20, job: 'Director' }] } },
    9000001: { id: 9000001, title: 'Leo', original_title: 'Leo', release_date: '', runtime: 120 },
    1400515: { id: 1400515, title: 'RRR: Behind & Beyond', original_title: 'ఆర్‌ఆర్‌ఆర్‌: బిహైండ్‌ అండ్‌ బియాండ్‌', release_date: '2024-12-20', runtime: 98 },
};
function fakeTmdb({ fail = false } = {}) {
    const calls = { details: 0, search: 0 };
    return {
        calls,
        details: async (type, id) => { calls.details++; if (fail) throw new Error('TMDB request failed 503'); return MOVIES[id]; },
        search: async (q, year) => {
            calls.search++;
            if (fail) throw new Error('TMDB request failed 503');
            const n = fi.normTitle(q);
            // search results carry no runtime, like TMDB's
            return Object.values(MOVIES).filter((m) => (fi.normTitle(m.title).includes(n) || fi.normTitle(m.original_title).includes(n))
                && (!year || (m.release_date || '').startsWith(String(year)))).map(({ runtime, credits, ...m }) => m); // eslint-disable-line no-unused-vars
        },
    };
}

test('Leo 949229: same-name features within a year, with their runtimes; the 15-min short, 2002 and "Leo Grande" are not namesakes', async () => {
    fi._setDeps(fakeTmdb());
    const info = await fi.start('movie', 949229);
    assert.strictEqual(info.sameNameFilm, true);
    assert.strictEqual(info.runtimeSec, 9780);
    assert.deepStrictEqual(info.namesakes.map((n) => [n.id, n.runtimeSec]).sort((a, b) => a[0] - b[0]),
        [[1070365, 4200], [1075794, 6120]]);
    assert.deepStrictEqual(fi.peek('movie', 949229), info);
});

test('Naa Wife Missing and RRR: no same-name film', async () => {
    fi._setDeps(fakeTmdb());
    assert.strictEqual((await fi.start('movie', 1793054)).sameNameFilm, false);
    assert.strictEqual((await fi.start('movie', 579974)).sameNameFilm, false);
    assert.strictEqual(await fi.start('series', 1399), null, 'series: no lookup');
});

test('TMDB down: null (unknown), one log line, never false', async (t) => {
    const lines = [];
    const log = console.log;
    console.log = (m) => lines.push(String(m));
    t.after(() => { console.log = log; });
    fi._setDeps(fakeTmdb({ fail: true }));
    assert.strictEqual(await fi.start('movie', 949229), null);
    assert.strictEqual(fi.peek('movie', 949229), null);
    assert.strictEqual(lines.filter((l) => l.includes('[same-name]')).length, 1);
});

test('running lookup: peek is undefined and pending is true; one TMDB fan-out per title', async () => {
    const t = fakeTmdb();
    let release;
    const gate = new Promise((r) => { release = r; });
    fi._setDeps({ details: async (...a) => { await gate; return t.details(...a); }, search: t.search });
    const p1 = fi.start('movie', 949229);
    const p2 = fi.start('movie', 949229);
    assert.strictEqual(p1, p2);
    assert.strictEqual(fi.peek('movie', 949229), undefined);
    assert.strictEqual(fi.pending('movie', 949229), true);
    release();
    await p1;
    assert.strictEqual(fi.pending('movie', 949229), false);
});

test('length verdicts: measured files', async () => {
    fi._setDeps(fakeTmdb());
    const leo = await fi.start('movie', 949229);
    // the animated Leo: under 0.82 x 163 min and fits Netflix Leo (102 min, +4.7 %)
    assert.deepStrictEqual(fi.lengthVerdict(6407.4, leo), { suspect: true, namesake: 1075794 });
    // Vijay's Leo: Castle, Kannada mp4, vidrock
    for (const sec of [9688, 9686.8, 9694.7]) assert.strictEqual(fi.lengthVerdict(sec, leo), null, String(sec));
    // short, fits no namesake: a possible cut of our film, not another film
    assert.deepStrictEqual(fi.lengthVerdict(7500, leo), { cut: true });
    // unknown length: no verdict
    assert.strictEqual(fi.lengthVerdict(null, leo), null);
    // Naa Wife Missing 99.4 min copies: no same-name film, no verdict at all
    const naa = await fi.start('movie', 1793054);
    assert.strictEqual(fi.lengthVerdict(5964, naa), null);
    // RRR full length and a short file: no same-name film, no verdict
    const rrr = await fi.start('movie', 579974);
    assert.strictEqual(fi.lengthVerdict(11220, rrr), null);
    assert.strictEqual(fi.lengthVerdict(3000, rrr), null);
});

test('a namesake runtime that is not known is no evidence: a short file is a possible cut, never a suspect', () => {
    const info = { sameNameFilm: true, runtimeSec: 9780, namesakes: [{ id: 1, runtimeSec: null }] };
    assert.deepStrictEqual(fi.lengthVerdict(6000, info), { cut: true });
});

test('tolerance: max(5 min, 8 %) of the namesake runtime', () => {
    assert.strictEqual(fi.namesakeTolerance(6120), 489.6);
    assert.strictEqual(fi.namesakeTolerance(900), 300);
    assert.strictEqual(fi.fitsRuntime(6407.4, 6120), true, 'animated Leo +4.7 %');
    assert.strictEqual(fi.fitsRuntime(9694.7, 9780), true, 'Vijay Leo -0.9 %');
    assert.strictEqual(fi.fitsRuntime(5964, 8280), false, 'Naa Wife Missing cut -28 %');
});

test('client report minutes: both client formats', () => {
    assert.strictEqual(fi.reportedSeconds('runtime mismatch (107m vs 163m)'), 6420);
    assert.strictEqual(fi.reportedSeconds('runtime mismatch: 102.5m vs 154m'), 6150);
    assert.strictEqual(fi.reportedSeconds('stall'), null);
});

test('same-title catalogue rows: runtime, country and language pick Vijay\'s Leo over the animated one', async () => {
    fi._setDeps(fakeTmdb());
    const info = await fi.start('movie', 949229);
    const castle = [
        { durationSec: 6407, countries: ['Australia', 'United States'], language: null },
        { durationSec: 9688, countries: ['India'], language: 'Tamil' },
    ];
    const r = fi.pickCandidate(castle, MOVIES[949229], info, canonicalLanguage);
    assert.strictEqual(r.best, 1);
    assert.strictEqual(r.tie, false);
    assert.deepStrictEqual(r.scores.map((x) => x.why), [['namesake-runtime', 'other-country'], ['runtime', 'country', 'language']]);
    const tie = fi.pickCandidate([{}, {}], MOVIES[949229], info, canonicalLanguage);
    assert.strictEqual(tie.tie, true, 'no evidence either way: a tie the caller logs');
});

test('Kalki 610096 (te 2019, 142 min) against Kalki 619593 (ml 2019, 152 min): both fit the runtime and India; the language decides', () => {
    const want = { runtime: 142, original_language: 'te', production_countries: [{ name: 'India' }] };
    const info = { sameNameFilm: true, runtimeSec: 8520, namesakes: [{ id: 619593, runtimeSec: 9120 }] };
    const r = fi.pickCandidate([
        { durationSec: 9120, countries: ['India'], language: 'Malayalam' },
        { durationSec: 8520, countries: ['India'], language: 'Telugu' },
    ], want, info, canonicalLanguage);
    assert.strictEqual(r.tie, false);
    assert.strictEqual(r.best, 1);
});

// Review 2026-12-24: with no release year every same-title film of any year
// counted as near (and as later: y > NaN + 1). A year we do not know places
// no namesake near or later.
test('release year unknown: no namesake, near or later', async () => {
    fi._setDeps(fakeTmdb());
    const info = await fi.start('movie', 9000001);
    assert.strictEqual(info.sameNameFilm, false);
    assert.deepStrictEqual(info.namesakes, []);
    assert.deepStrictEqual(info.farNamesakes || [], []);
});

// Review 2026-12-24: directors come with the details call already made
// (utils/tmdb.js appends credits). A same-title entry sharing a director is
// the same film listed twice, not a namesake.
test('directors: ours and each namesake\'s; an entry sharing our director is no namesake', async () => {
    fi._setDeps(fakeTmdb());
    const info = await fi.start('movie', 9100001);
    assert.deepStrictEqual(info.directors, [10]);
    assert.deepStrictEqual(info.namesakes.map((n) => [n.id, n.directors]), [[9100003, [20]]]);
    assert.strictEqual(info.sameNameFilm, true);
});

test('utils/tmdb slimCredits keeps only director ids', () => {
    const { slimCredits } = require('../utils/tmdb');
    const d = slimCredits({ id: 1, runtime: 100, credits: { cast: [{ id: 5 }], crew: [{ id: 7, job: 'Director', name: 'A' }, { id: 8, job: 'Writer' }] } });
    assert.deepStrictEqual(d.credits, { crew: [{ id: 7, job: 'Director' }] });
    assert.strictEqual(d.runtime, 100);
    assert.deepStrictEqual(slimCredits({ id: 2 }), { id: 2 });
});
