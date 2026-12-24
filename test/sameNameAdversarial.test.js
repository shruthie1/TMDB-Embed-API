'use strict';
// Can a RIGHT film be flagged, or lose its place? (review 2026-12-24 of the
// same-name work, docs/api/streams.md). TMDB shapes measured that day:
//   1090486 BRO (te 2023, 133 min): the only "Bro" within a year is a 3-min short (1369088, 2024)
//   894200  Devil (te 2023, 144 min): namesakes 35 min, 35 min and 1167205 with no runtime
//   800383  Beast (ta 2022, 155 min): 3 shorts, then Beast (2022, Idris Elba, 93 min)
//   937020  Jailer (ta 2023, 165 min): Jailer (ml 2023, 121 min)
//   857598  Pushpa 2 (te 2024): TMDB 225 min, the reloaded cut; the theatrical cut is about 200 min
const { test } = require('node:test');
const assert = require('node:assert');
const fi = require('../lib/media/filmIdentity');
const rowLength = require('../lib/media/rowLength');
const { openStore, mediaIdentityOf } = require('../utils/store');

function tmdbOf(movies, { failDetails = [], failSearch = false } = {}) {
    return {
        details: async (type, id) => {
            if (failDetails.includes(Number(id))) throw new Error('TMDB request failed 503');
            return movies[id];
        },
        search: async (q) => {
            if (failSearch) throw new Error('TMDB request failed 503');
            return Object.values(movies).filter((m) => m.title === q).map(({ runtime, ...m }) => m);
        },
    };
}
const m = (id, title, date, runtime) => ({ id, title, original_title: title, release_date: date, runtime });

test('a short film of the same name is no namesake: BRO keeps the normal length rule', async () => {
    fi._setDeps(tmdbOf({ 1090486: m(1090486, 'BRO', '2023-07-28', 133), 1369088: m(1369088, 'BRO', '2024-01-10', 3) }));
    const info = await fi.start('movie', 1090486);
    assert.strictEqual(info.sameNameFilm, false, 'clients turn strict on sameNameFilm; a 3-min short cannot be served as this film');
});

test('a namesake whose runtime TMDB does not know is no evidence: Devil, a 110-min copy keeps its place', async () => {
    fi._setDeps(tmdbOf({
        894200: m(894200, 'Devil', '2023-12-29', 144), 1182906: m(1182906, 'Devil', '2023-03-01', 35), 1167205: m(1167205, 'Devil', '2024-02-01', 0),
    }));
    const info = await fi.start('movie', 894200);
    assert.strictEqual(info.sameNameFilm, false);
    const r = rowLength.annotate([{ provider: 'castletv', url: 'https://c.example/devil/te.m3u8', durationSec: 6600, languages: ['Telugu'] }],
        { tmdbId: 894200, type: 'movie' }, { info });
    assert.strictEqual(r.rows[0].lengthSuspect, undefined);
});

test('the feature namesake is found behind several shorts (Beast)', async () => {
    fi._setDeps(tmdbOf({
        800383: m(800383, 'Beast', '2022-04-13', 155),
        835880: m(835880, 'Beast', '2021-05-01', 11), 1097860: m(1097860, 'Beast', '2021-06-01', 24), 1655793: m(1655793, 'Beast', '2021-07-01', 10),
        828751: m(828751, 'Beast', '2022-01-01', 16), 900001: m(900001, 'Beast', '2022-02-01', 9), 760741: m(760741, 'Beast', '2022-08-19', 93),
    }));
    const info = await fi.start('movie', 800383);
    assert.deepStrictEqual(info.namesakes.map((n) => n.id), [760741]);
});

test('TMDB failing on a namesake or a search: unknown (null, retried), never a namesake without a runtime', async () => {
    const movies = { 937020: m(937020, 'Jailer', '2023-08-10', 165), 993982: m(993982, 'Jailer', '2023-08-18', 121) };
    // search results carry no runtime, so the namesake's details are read; they fail
    fi._setDeps(tmdbOf(movies, { failDetails: [993982] }));
    assert.strictEqual(await fi.start('movie', 937020), null);
    fi._setDeps(tmdbOf(movies, { failSearch: true }));
    assert.strictEqual(await fi.start('movie', 937020), null, 'a failed search is not "no namesake" for 6 hours');
});

test('a forged client report cannot flag a right file: Jailer, no copy of the namesake in the answer', async () => {
    rowLength._reset();
    fi._setDeps(tmdbOf({ 937020: m(937020, 'Jailer', '2023-08-10', 165), 993982: m(993982, 'Jailer', '2023-08-18', 121) }));
    const info = await fi.start('movie', 937020);
    assert.strictEqual(info.sameNameFilm, true);
    const rows = [
        { provider: 'multimovies', url: 'https://hls.example/jailer/te/index.m3u8', languages: ['Telugu'] },
        { provider: 'castletv', url: 'https://c.example/jailer/te.m3u8', durationSec: 9840, languages: ['Telugu'] },
    ];
    const forged = (s) => (s.provider === 'multimovies' ? { play_fail_reason: 'runtime mismatch (121m vs 165m)', play_fails: 1 } : null);
    const r = rowLength.annotate(rows, { tmdbId: 937020, type: 'movie' }, { info, reportOf: forged });
    assert.deepStrictEqual(r.suspect, [false, false]);
});

test('a stored length goes stale when a client played the file fine after it was measured (upstream replaced it)', () => {
    rowLength._reset();
    const store = openStore(':memory:');
    const url = 'https://bcdnt.example/resource/leo-te.mp4?sign=1';
    store.lengthPut({ provider: 'multimovies', media_identity: mediaIdentityOf(url), duration_sec: 6407.4, source: 'mp4-mvhd', tmdb_id: 949229, type: 'movie' });
    const measuredAt = store.lengthGet('multimovies', mediaIdentityOf(url)).measured_at;
    const info = { sameNameFilm: true, runtimeSec: 9780, namesakes: [{ id: 1075794, runtimeSec: 6120 }] };
    const row = [{ provider: 'multimovies', url: url.replace('sign=1', 'sign=2'), languages: ['Telugu'] }];
    const learn = { tmdbId: 949229, type: 'movie' };
    // a play before the measurement changes nothing
    const before = rowLength.annotate(row, learn, { store, info, reportOf: () => ({ played_ok_at: measuredAt - 1000, play_fails: 0 }) });
    assert.strictEqual(before.rows[0].lengthSuspect, true);
    // a confirmed play after it: the clients confirm only past their own runtime check
    const after = rowLength.annotate(row, learn, { store, info, reportOf: () => ({ played_ok_at: measuredAt + 1000, play_fails: 0 }) });
    assert.strictEqual(after.rows[0].lengthSuspect, undefined);
    assert.strictEqual(after.rows[0].durationSec, undefined, 'the stale length is not served either');
});

test('wrong or missing TMDB runtime, longer cuts: no flag', () => {
    const pushpa = { sameNameFilm: true, runtimeSec: 225 * 60, namesakes: [{ id: 1, runtimeSec: 130 * 60 }] };
    assert.strictEqual(fi.lengthVerdict(200 * 60, pushpa), null, 'theatrical 200 min against TMDB 225 (0.89)');
    assert.strictEqual(fi.lengthVerdict(240 * 60, pushpa), null, 'a director\'s cut longer than TMDB');
    assert.strictEqual(fi.lengthVerdict(100 * 60, { ...pushpa, runtimeSec: null }), null, 'TMDB has no runtime: no verdict');
});

test('a 6-hour refresh of the TMDB answer keeps the last answer visible while it runs (memo hits re-rank on it)', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const movies = { 949229: m(949229, 'Leo', '2023-09-18', 163), 1075794: m(1075794, 'Leo', '2023-11-17', 102) };
    let gate = null;
    const base = tmdbOf(movies);
    fi._setDeps({ details: async (...a) => { if (gate) await gate; return base.details(...a); }, search: base.search });
    assert.strictEqual((await fi.start('movie', 949229)).sameNameFilm, true);
    t.mock.timers.tick(6 * 3600 * 1000 + 1);
    let release;
    gate = new Promise((r) => { release = r; });
    const p = fi.start('movie', 949229);
    assert.strictEqual(fi.peek('movie', 949229) && fi.peek('movie', 949229).sameNameFilm, true, 'no answer without the flag while TMDB is asked again');
    release();
    await p;
    assert.strictEqual(fi.peek('movie', 949229).sameNameFilm, true);
});

test('a namesake from another year is no namesake even when TMDB search returns it', async () => {
    const movies = { 949229: m(949229, 'Leo', '2023-09-18', 163), 30862: m(30862, 'Leo', '2002-03-12', 104), 1075794: m(1075794, 'Leo', '2023-11-17', 102) };
    fi._setDeps(tmdbOf(movies)); // this search ignores the year, as a loose TMDB match may
    const info = await fi.start('movie', 949229);
    assert.deepStrictEqual(info.namesakes.map((n) => n.id), [1075794]);
});

test('a report backed by a server measurement of ANOTHER namesake does not flag', () => {
    rowLength._reset();
    const info = { sameNameFilm: true, runtimeSec: 9780, namesakes: [{ id: 1070365, runtimeSec: 4200 }, { id: 1075794, runtimeSec: 6120 }] };
    const row = { provider: 'multimovies', url: 'https://x.example/right.m3u8', languages: ['Telugu'] };
    const measured = { provider: 'multimovies', url: 'https://bcdnt.example/te.mp4', durationSec: 6407.4, languages: ['Telugu'] };
    const r = rowLength.annotate([row, measured], null, { info, reportOf: (s) => (s === row ? { play_fail_reason: 'runtime mismatch (70m vs 163m)', play_fails: 1 } : null) });
    assert.deepStrictEqual(r.suspect, [false, true], 'only the 102-min namesake is in circulation; a 70-min report is not backed');
});

// Beast 800383 (2022, 155 min): its Telugu rows at 6869.9 s were Russell
// Crowe's Beast (1292415, 2026, 115 min; frames at 900/3000/5000 s, 2026-12-24).
// A LATER namesake marks a ROW only when another measured file of the answer
// fits our runtime; it never sets the top-level sameNameFilm.
const BEAST = {
    800383: m(800383, 'Beast', '2022-04-12', 155), 760741: m(760741, 'Beast', '2022-08-11', 93),
    1292415: m(1292415, 'Beast', '2026-04-10', 115), 470918: m(470918, 'Beast', '2018-04-18', 107),
};
const beastRows = () => [
    { provider: 'castletv', url: 'https://img1.example/hls/b/720/index.m3u8', durationSec: 9396, languages: ['Telugu'] },
    { provider: 'multimovies', url: 'https://bcdnt.example/beast-te.mp4', durationSec: 6869.9, languages: ['Telugu'] },
];

test('Beast: a later namesake flags the measured short row when a full-length row is in the answer', async () => {
    rowLength._reset();
    fi._setDeps(tmdbOf(BEAST));
    const info = await fi.start('movie', 800383);
    assert.deepStrictEqual(info.namesakes.map((n) => n.id), [760741], 'sameNameFilm stays within one year');
    assert.deepStrictEqual(info.farNamesakes.map((n) => n.id), [1292415], 'the 2018 Beast is older: not kept');
    const r = rowLength.annotate(beastRows(), null, { info });
    assert.deepStrictEqual(r.suspect, [false, true]);
});

test('Beast shape without sameNameFilm: the later namesake still marks the row (and the top level stays off)', async () => {
    rowLength._reset();
    const movies = { 800383: BEAST[800383], 1292415: BEAST[1292415] };
    fi._setDeps(tmdbOf(movies));
    const info = await fi.start('movie', 800383);
    assert.strictEqual(info.sameNameFilm, false);
    assert.deepStrictEqual(rowLength.annotate(beastRows(), null, { info }).suspect, [false, true]);
});

test('every copy short (a real shorter cut): a later namesake flags nothing', async () => {
    rowLength._reset();
    fi._setDeps(tmdbOf(BEAST));
    const info = await fi.start('movie', 800383);
    const rows = beastRows().slice(1).concat([{ provider: 'vidrock', url: 'https://v.example/b.m3u8', durationSec: 6870, languages: ['Telugu'] }]);
    assert.deepStrictEqual(rowLength.annotate(rows, null, { info }).suspect, [false, false]);
});

test('an OLDER namesake of another year flags nothing, even with a full-length row (Custody 2023: six 1985-2018 films)', async () => {
    rowLength._reset();
    const movies = { 965203: m(965203, 'Custody', '2023-05-12', 150), 451657: m(451657, 'Custody', '2018-01-01', 93) };
    fi._setDeps(tmdbOf(movies));
    const info = await fi.start('movie', 965203);
    assert.deepStrictEqual(info.farNamesakes, []);
    const rows = [{ provider: 'castletv', url: 'https://c.example/a.m3u8', durationSec: 8747, languages: ['Telugu'] },
        { provider: 'multimovies', url: 'https://c.example/b.mp4', durationSec: 5580, languages: ['Telugu'] }];
    assert.deepStrictEqual(rowLength.annotate(rows, null, { info }).suspect, [false, false]);
});

test('length tiers: every copy short keeps its order; series are never tiered; unknown is never moved', () => {
    const { lengthTiers, TIER } = rowLength;
    const info = { runtimeSec: 138 * 60 };
    // Naa Wife Missing 1793054: every copy 5965 s (0.72) and one at 4500 s (0.54): no full copy, no move.
    assert.deepStrictEqual(lengthTiers([{ durationSec: 5965 }, { durationSec: 4500 }, {}], info, 'movie'), [TIER.FULL, TIER.FULL, TIER.FULL]);
    // ...but a 10-minute file is a fragment whatever the others are.
    assert.deepStrictEqual(lengthTiers([{ durationSec: 5965 }, { durationSec: 600 }], info, 'movie'), [TIER.FULL, TIER.SHORT]);
    // With one full copy: 0.72 is a CUT, 0.54 SHORT, unknown FULL.
    assert.deepStrictEqual(lengthTiers([{ durationSec: 8280 }, { durationSec: 5965 }, { durationSec: 4500 }, {}], info, 'movie'),
        [TIER.FULL, TIER.CUT, TIER.SHORT, TIER.FULL]);
    assert.deepStrictEqual(lengthTiers([{ durationSec: 8280 }, { durationSec: 600 }], info, 'tv'), [TIER.FULL, TIER.FULL]);
    assert.deepStrictEqual(lengthTiers([{ durationSec: 600 }], undefined, 'movie'), [TIER.SHORT], 'TMDB unknown: only the 40-min floor');
});

test('sinkCuts: a CUT row moves only below KNOWN full rows of its own group; unknown rows and other groups keep their places', () => {
    const e = (id, g, tier, full) => ({ id, g, tier, full });
    const rows = [e('cut', 0, 1, false), e('unk', 0, 0, false), e('full', 0, 0, true), e('unk2', 0, 0, false), e('hi-full', 3, 0, true)];
    const out = rowLength.sinkCuts(rows, (x) => x.g, (x) => x.tier, (x) => x.full).map((x) => x.id);
    assert.deepStrictEqual(out, ['unk', 'full', 'cut', 'unk2', 'hi-full']);
    const none = [e('cut', 0, 1, false), e('unk', 0, 0, false), e('hi-full', 3, 0, true)];
    assert.deepStrictEqual(rowLength.sinkCuts(none, (x) => x.g, (x) => x.tier, (x) => x.full).map((x) => x.id), ['cut', 'unk', 'hi-full']);
});

// Catalogue language (Kalki 610096). Castle firstLanguage against TMDB
// original_language, measured 2026-12-24 on 26 titles: 2 of 23 right entries
// differ (Major te -> Hindi, Kushi te -> Tamil); neither is a namesake's language.
const { canonicalLanguage } = require('../utils/streamSchema');
// Directors: TMDB credits 2026-12-24. Kalki 610096 Prasanth Varma (1967161), 619593 Praveen Prabharam (2375315).
const nsInfo = (language, namesakes) => ({ sameNameFilm: namesakes.length > 0, runtimeSec: 8520, language, directors: [1967161], namesakes });

test('namesakeLanguage: Kalki is the Malayalam namesake; Major, Kushi, Jailer and Khiladi as catalogued stay ours', () => {
    const f = (cat, ours, info) => fi.namesakeLanguage(cat, canonicalLanguage(ours), info, canonicalLanguage);
    assert.strictEqual(f('Malayalam', 'te', nsInfo('te', [{ id: 619593, runtimeSec: 9120, language: 'ml', directors: [2375315] }])), true, 'Kalki');
    assert.strictEqual(f('Hindi', 'te', nsInfo('te', [{ id: 834921, runtimeSec: 6180, language: 'fa', directors: [1] }])), false, 'Major: Hindi is no namesake\'s language');
    assert.strictEqual(f('Tamil', 'te', nsInfo('te', [])), false, 'Kushi: no namesake');
    assert.strictEqual(f('Tamil', 'ta', nsInfo('ta', [{ id: 993982, runtimeSec: 7260, language: 'ml' }])), false, 'Jailer: ours');
    assert.strictEqual(f('Telugu', 'te', nsInfo('te', [{ id: 1137592, runtimeSec: 8700, language: 'hi' }])), false, 'Khiladi: ours');
    assert.strictEqual(f(null, 'te', nsInfo('te', [{ id: 619593, runtimeSec: 9120, language: 'ml', directors: [2375315] }])), false, 'no catalogue language: no verdict');
    assert.strictEqual(f('Malayalam', 'te', null), false, 'TMDB unknown: no verdict');
});

test('pickCandidate: a same-title Castle entry in OUR language beats the namesake-language one of the same length', () => {
    const want = { runtime: 142, original_language: 'te', production_countries: [{ name: 'India' }] };
    const info = nsInfo('te', [{ id: 619593, runtimeSec: 9120, language: 'ml', directors: [2375315] }]);
    const cands = [{ durationSec: 7987, countries: ['India'], language: 'Malayalam' }, { durationSec: 7987, countries: ['India'], language: 'Telugu' }];
    const got = fi.pickCandidate(cands, want, info, canonicalLanguage);
    assert.strictEqual(got.best, 1);
    assert.deepStrictEqual(got.scores.map((s) => s.why), [['runtime', 'country', 'namesake-language'], ['runtime', 'country', 'language']]);
});

const kalkiInfo = () => ({ sameNameFilm: true, runtimeSec: 8520, language: 'te', directors: [1967161], namesakes: [{ id: 619593, runtimeSec: 9120, language: 'ml', directors: [2375315] }] });
const kr = (p, sec, url) => ({ provider: p, url: `https://${p}.example/${url}`, languages: ['Telugu'], ...(sec ? { durationSec: sec } : {}) });

test('Kalki: the namesake file and its copies within 1.5 s are flagged; other lengths and unknown are not', () => {
    rowLength._reset();
    const rows = [kr('castletv', 8342.2, 'c.m3u8'), kr('vidrock', 8342.2, 'v.m3u8'), kr('multimovies', 8343.6, 'm.m3u8'), kr('multimovies', 8344, 'far.m3u8'), kr('multimovies', null, 'u.m3u8')];
    rowLength.noteCatalogueLanguage(rows[0].url, 'Malayalam');
    assert.deepStrictEqual(rowLength.annotate(rows, null, { info: kalkiInfo() }).suspect, [true, true, true, false, false]);
});

test('Kalki: a file of that length catalogued in OUR language stops the copy rule; the namesake entry itself stays flagged', () => {
    rowLength._reset();
    const rows = [kr('castletv', 8342.2, 'c.m3u8'), kr('vidrock', 8342.2, 'v.m3u8'), kr('castletv', 8342.5, 'ours.m3u8')];
    rowLength.noteCatalogueLanguage(rows[0].url, 'Malayalam');
    rowLength.noteCatalogueLanguage(rows[2].url, 'Telugu');
    assert.deepStrictEqual(rowLength.annotate(rows, null, { info: kalkiInfo() }).suspect, [true, false, false]);
});

test('Kalki: a namesake Castle row with no measured length carries nothing over (no guess)', () => {
    rowLength._reset();
    const rows = [kr('castletv', null, 'c.m3u8'), kr('vidrock', 8342.2, 'v.m3u8')];
    rowLength.noteCatalogueLanguage(rows[0].url, 'Malayalam');
    assert.deepStrictEqual(rowLength.annotate(rows, null, { info: kalkiInfo() }).suspect, [true, false]);
});

test('Kalki: the catalogue verdict survives a memo re-sort (evidence kept by file, not on the row)', () => {
    rowLength._reset();
    const rows = [kr('castletv', 8342.2, 'c.m3u8'), kr('vidrock', 8342.2, 'v.m3u8')];
    rowLength.noteCatalogueLanguage(rows[0].url, 'Malayalam');
    const once = rowLength.annotate(rows, null, { info: kalkiInfo() }).rows;
    assert.deepStrictEqual(rowLength.annotate(once, null, { info: kalkiInfo() }).suspect, [true, true]);
    assert.ok(once.every((r) => !('catalogueLanguage' in r)), 'no internal field on the answer');
});

// Review 2026-12-24: TMDB can list one film twice (a Telugu and a Tamil
// entry, same title and year). A namesake is another film only with
// evidence: runtimes known and more than 2 min apart, and directors known
// and none shared. Otherwise the catalogue language flags nothing.
const twin = (extra) => ({ sameNameFilm: true, runtimeSec: 154 * 60, language: 'te', directors: [10], namesakes: [{ id: 2, runtimeSec: 154 * 60, language: 'ta', directors: [10], ...extra }], farNamesakes: [] });
test('twin TMDB entry: same runtime, shared director, or missing evidence never makes the catalogue language a namesake', () => {
    const f = (info) => fi.namesakeLanguage('Tamil', 'Telugu', info, canonicalLanguage);
    assert.strictEqual(f(twin({ directors: [11] })), false, 'runtime within 2 min');
    assert.strictEqual(f(twin({ runtimeSec: 140 * 60 })), false, 'shared director');
    assert.strictEqual(f(twin({ runtimeSec: 140 * 60, directors: null })), false, 'namesake credits missing');
    assert.strictEqual(f({ ...twin({ runtimeSec: 140 * 60, directors: [11] }), directors: null }), false, 'our credits missing');
    assert.strictEqual(f(twin({ runtimeSec: null, directors: [11] })), false, 'namesake runtime missing');
    assert.strictEqual(f(twin({ runtimeSec: 140 * 60, directors: [11] })), true, 'distinct film: the rule holds');
});

test('twin TMDB entry (probe p6): Castle\'s one Tamil-first entry of our film flags none of its files', () => {
    rowLength._reset();
    const info = twin({});
    const rows = [
        { provider: 'CastleTV', url: 'https://castle.example/f/love/tel_720/index.m3u8', languages: ['Telugu'], durationSec: 9180.4 },
        { provider: 'CastleTV', url: 'https://castle.example/f/love/tam_720/index.m3u8', languages: ['Tamil'], durationSec: 9181.0 },
        { provider: 'multimovies', url: 'https://vb.example/m/love-te.m3u8', languages: ['Telugu'], durationSec: 9181.6 },
        { provider: 'vidrock', url: 'https://vr.example/love-te.m3u8', languages: ['Telugu'] },
    ];
    rowLength.noteCatalogueLanguage(rows[0].url, 'Tamil'); rowLength.noteCatalogueLanguage(rows[1].url, 'Tamil');
    assert.deepStrictEqual(rowLength.annotate(rows, null, { info }).suspect, [false, false, false, false]);
    const cands = [{ durationSec: 9180, countries: ['India'], language: 'Tamil' }];
    const got = fi.pickCandidate(cands, { runtime: 154, original_language: 'te', production_countries: [{ name: 'India' }] }, info, canonicalLanguage);
    assert.ok(!got.scores[0].why.includes('namesake-language'), JSON.stringify(got.scores));
});
