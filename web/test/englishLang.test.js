// @vitest-environment jsdom
// English as a sixth content language (2026-12-25). Telugu stays first:
// English sits last in every list, takes at most one row slot in six, never a
// Telugu slot, and never joins the audio order from its default last place.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PREF_LANGS, DEFAULT_PREFS, getPrefs, savePrefs, parseLangs, effectiveLangs } from '../lib/prefs';
import { EARLY_ROWS_SCRIPT } from '../lib/earlyRows';
import { mixEnglish } from '../lib/catalogRows';
import { audioLanguageOrder, initialAudioTrack } from '../lib/player/useHls';
import { languageSummary } from '../lib/settings';

const OLD_FIVE = ['te', 'ta', 'hi', 'ml', 'kn'];
const SIX = [...OLD_FIVE, 'en'];

beforeEach(() => { localStorage.clear(); delete window.__chitramEarly; });

describe('English in the language list', () => {
  it('is the sixth language, last; no choice means all six', () => {
    expect(PREF_LANGS.map(l => l.code)).toEqual(SIX);
    expect(PREF_LANGS.at(-1)).toEqual({ code: 'en', label: 'English' });
    expect(DEFAULT_PREFS.langs).toEqual(SIX);
    expect(effectiveLangs(getPrefs())).toEqual(SIX);
    expect(parseLangs('')).toEqual(SIX);
    expect(parseLangs('en')).toEqual(['en']);
    expect(parseLangs('te,en')).toEqual(['te', 'en']);
  });

  it('a saved list of exactly the old five, in any order, means all: it gains English, once', () => {
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: OLD_FIVE }));
    expect(getPrefs()).toEqual({ langs: SIX });
    // Read in the fixed order, Telugu first, whatever order it was saved in.
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['ta', 'te', 'kn', 'ml', 'hi'] }));
    expect(getPrefs()).toEqual({ langs: SIX });
    // Stored back, so a later choice without English stays without it.
    expect(JSON.parse(localStorage.getItem('chitram:prefs:v1')).langs).toEqual(SIX);
    savePrefs({ langs: OLD_FIVE });
    expect(getPrefs()).toEqual({ langs: OLD_FIVE });
  });

  it('any other saved list keeps its languages, read in the fixed order', () => {
    for (const [langs, read] of [[['te'], ['te']], [['te', 'hi'], ['te', 'hi']], [['ta', 'te', 'hi', 'ml'], ['te', 'ta', 'hi', 'ml']], [[], []]]) {
      localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs }));
      expect(getPrefs()).toEqual({ langs: read });
    }
  });

  it('the early rows script asks for the same languages getPrefs gives', () => {
    const seen = [];
    globalThis.fetch = vi.fn(async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => ({ titles: [] }) }; });
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: OLD_FIVE }));
    new Function(EARLY_ROWS_SCRIPT)(); // eslint-disable-line no-new-func
    expect(seen[1]).toBe('/api/rows/top10?langs=te%2Cta%2Chi%2Cml%2Ckn%2Cen');
    // A list saved by this build (v 2) is taken as it is.
    seen.length = 0; delete window.__chitramEarly;
    savePrefs({ langs: OLD_FIVE });
    new Function(EARLY_ROWS_SCRIPT)(); // eslint-disable-line no-new-func
    expect(seen[1]).toBe('/api/rows/top10?langs=te%2Cta%2Chi%2Cml%2Ckn');
    seen.length = 0; delete window.__chitramEarly;
    savePrefs({ langs: ['te', 'en'] });
    new Function(EARLY_ROWS_SCRIPT)(); // eslint-disable-line no-new-func
    expect(seen[1]).toBe('/api/rows/top10?langs=te%2Cen');
  });

  it('Settings reads "Telugu, Tamil +4" for all six', () => {
    expect(languageSummary([])).toBe('Telugu, Tamil +4');
    expect(languageSummary(['te', 'en'])).toBe('Telugu, English');
  });
});

const t = (lang, n) => ({ tmdbId: `${lang}${n}`, mediaType: 'movie', originalLang: lang });
// Today's all-languages top10 shape, measured 2026-12-25: te 9, ta 9, hi 8, ml 3, kn 1.
function todayRow() {
  const left = { te: 9, ta: 9, hi: 8, ml: 3, kn: 1 };
  const out = [];
  const n = { te: 0, ta: 0, hi: 0, ml: 0, kn: 0 };
  while (out.length < 30) for (const c of OLD_FIVE) if (n[c] < left[c] && out.length < 30) out.push(t(c, n[c]++));
  return out;
}
const english = Array.from({ length: 20 }, (_, i) => t('en', i));
const count = (row, lang) => row.filter(x => x.originalLang === lang).length;

describe('English in the rows', () => {
  it('takes at most one slot in six and never a Telugu slot, in any prefix', () => {
    const main = todayRow();
    const row = mixEnglish(main, english, SIX, 30);
    expect(row).toHaveLength(30);
    expect(count(row, 'en')).toBe(5);
    expect(count(row, 'te')).toBe(9);
    // Telugu titles keep their exact places.
    main.forEach((x, i) => { if (x.originalLang === 'te') expect(row[i]).toBe(x); });
    // English lands at the end of each run of six, or the next slot that is
    // not Telugu's (slot 5 is a Telugu title here).
    expect(row.map((x, i) => (x.originalLang === 'en' ? i : -1)).filter(i => i >= 0)).toEqual([6, 11, 17, 23, 29]);
    expect(row[0].originalLang).toBe('te');
  });

  it('te + en: Telugu keeps every title and English fills at most one in six', () => {
    const main = Array.from({ length: 22 }, (_, i) => t('te', i));
    const row = mixEnglish(main, english, ['te', 'en'], 30);
    expect(count(row, 'te')).toBe(22);
    expect(count(row, 'en')).toBe(4); // 26 titles: one in six
    expect(row[0].originalLang).toBe('te');
  });

  // Review 2026-12-25: the quota came from the limit, so short rows grew a
  // block of English (3 Tamil became 8 titles, 12 Telugu got 5 at the end).
  it('a short row gets one English title per six real titles, spread, never a block', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => t('te', i));
    const row = mixEnglish(twelve, english, ['te', 'en'], 30);
    expect(count(row, 'te')).toBe(12);
    expect(count(row, 'en')).toBe(2);
    const at = row.map((x, i) => (x.originalLang === 'en' ? i : -1)).filter(i => i >= 0);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(5);
    expect(at.at(-1)).toBeLessThan(row.length - 1);
    const six = [...Array.from({ length: 4 }, (_, i) => t('te', i)), t('ta', 0), t('ta', 1)];
    expect(count(mixEnglish(six, english, SIX, 30), 'en')).toBe(1);
    expect(mixEnglish(six, english, SIX, 30)).toHaveLength(7);
  });

  it('English never lifts a row over the thin limit: under six titles of its own, none', () => {
    for (const n of [1, 3, 5]) {
      const main = Array.from({ length: n }, (_, i) => t('ta', i));
      expect(mixEnglish(main, english, ['ta', 'en'], 30)).toEqual(main);
    }
  });

  it('English already in the row and repeats are not counted twice', () => {
    const main = todayRow();
    const row = mixEnglish(main, [main[1], ...english], SIX, 30);
    expect(new Set(row.map(x => x.tmdbId)).size).toBe(row.length);
  });

  it('no English titles leaves the row as it was', () => {
    const main = todayRow();
    expect(mixEnglish(main, [], SIX, 30)).toEqual(main);
  });

  it('English ranked first leads each run of six, still one in six', () => {
    const row = mixEnglish(todayRow(), english, ['en', ...OLD_FIVE], 30);
    expect(row[0].originalLang).toBe('en');
    expect(count(row, 'en')).toBe(5);
  });
});

describe('English in buildHomeRow', () => {
  it('asks the Indian languages exactly as before and English on its own', async () => {
    vi.resetModules();
    const calls = [];
    vi.doMock('../lib/catalog', () => {
      const rowFor = (langs) => (langs.length === 1 && langs[0] === 'en' ? english : todayRow());
      const fn = (name) => async (...args) => {
        const opts = args.find(a => a && typeof a === 'object' && !Array.isArray(a)) || {};
        const langs = Array.isArray(args[0]) ? args[0] : opts.langs;
        calls.push([name, langs]);
        return rowFor(langs);
      };
      return {
        trendingIndia: fn('trendingIndia'), trendingIndiaPool: fn('trendingIndiaPool'),
        trendingGlobal: fn('trendingGlobal'), trendingSeriesGlobal: fn('trendingSeriesGlobal'),
        recentlyAdded: fn('recentlyAdded'), languageRow: fn('languageRow'), ottSeries: fn('ottSeries'),
        genreRow: fn('genreRow'), comingSoon: fn('comingSoon'),
      };
    });
    vi.doMock('../lib/rowsSignal', () => ({ getRowsSignal: async () => null, rankBySignal: (p) => p }));
    const { buildHomeRow } = await import('../lib/catalogRows');
    for (const kind of ['top10', 'recent', 'series', 'genre-28', 'upcoming']) {
      calls.length = 0;
      const row = await buildHomeRow(kind, SIX);
      expect(calls.map(c => c[1])).toEqual([OLD_FIVE, ['en']]);
      expect(count(row, 'te')).toBe(9);
      expect(count(row, 'en')).toBe(5);
      calls.length = 0;
      expect(count(await buildHomeRow(kind, ['en']), 'en')).toBe(20);
      expect(calls.map(c => c[1])).toEqual([['en']]);
      calls.length = 0;
      await buildHomeRow(kind, OLD_FIVE);
      expect(calls.map(c => c[1])).toEqual([OLD_FIVE]);
    }
    vi.doUnmock('../lib/catalog');
    vi.doUnmock('../lib/rowsSignal');
  });
});

describe('English and the audio order', () => {
  it('with any Indian language chosen it is left out: Indian titles start as today', () => {
    expect(audioLanguageOrder(null, [])).toEqual(['Telugu', 'Tamil', 'Hindi', 'Malayalam', 'Kannada']);
    expect(audioLanguageOrder(null, SIX)).toEqual(['Telugu', 'Tamil', 'Hindi', 'Malayalam', 'Kannada']);
    expect(audioLanguageOrder(null, ['te', 'en'])).toEqual(['Telugu']);
    // Any order given (prefs.js now saves and reads the fixed order): Tamil after
    // English; a Tamil film with Tamil and English tracks must start in Tamil.
    expect(audioLanguageOrder(null, ['te', 'hi', 'ml', 'kn', 'en', 'ta'])).toEqual(['Telugu', 'Hindi', 'Malayalam', 'Kannada', 'Tamil']);
    expect(audioLanguageOrder(null, ['en', 'te'])).toEqual(['Telugu']);
    const tracks = [{ id: 0, name: 'English', lang: 'en' }, { id: 1, name: 'Tamil', lang: 'ta' }];
    expect(initialAudioTrack(tracks, audioLanguageOrder(null, ['te', 'hi', 'ml', 'kn', 'en', 'ta']))).toBe(1);
  });

  it('chosen alone, it counts', () => {
    expect(audioLanguageOrder(null, ['en'])).toEqual(['English']);
  });
});

describe('English in search ranking', () => {
  // Review 2026-12-25: "hit" put Heat (a skeleton match) above the Telugu HIT
  // films; "lucifer" and "stree" put English titles above Indian ones on an
  // equal or weaker match. A clear English search keeps the English title first.
  const first = async (q) => {
    const { searchRanked } = await import('../lib/catalog');
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ results: [], total_pages: 0 }) }));
    const { titles } = await searchRanked(q, { langs: SIX });
    return titles.map(x => `${x.title}|${x.originalLang}`);
  };
  it('an Indian title comes first on an equal or weaker English match', async () => {
    expect((await first('hit')).slice(0, 3).every(s => s.endsWith('|te') || s.endsWith('|hi'))).toBe(true);
    expect((await first('lucifer'))[0]).toBe('Lucifer|ml');
    const stree = await first('stree');
    expect(stree.indexOf('Stree 2|hi')).toBeLessThan(stree.findIndex(s => s.startsWith('Street Fighter')));
    for (const [q, lead] of [['mirai', 'Mirai|te'], ['bro', 'BRO|te'], ['agent', 'Agent|te'], ['fighter', 'Fighter|hi']]) {
      const out = await first(q);
      expect(out[0], q).toBe(lead);
      expect(out[1].endsWith('|en'), q).toBe(false);
    }
    expect((await first('love'))[1].endsWith('|en')).toBe(false);
  });
  it('a clear English search gives the English title first', async () => {
    expect((await first('heat'))[0]).toBe('Heat|en');
    expect((await first('street fighter'))[0]).toBe('Street Fighter|en');
    expect((await first('pulp fiction'))[0]).toBe('Pulp Fiction|en');
  });
});

describe('English in the search index', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lib', 'data', 'search-index.json'), 'utf8'));
  const rows = doc.rows;
  it('holds about 600 popular English films and series, and every Indian row it had', () => {
    const en = rows.filter(r => r[4] === 'en');
    expect(en.length).toBeGreaterThanOrEqual(500);
    expect(en.length).toBeLessThanOrEqual(700);
    expect(en.some(r => r[1] === 1)).toBe(true);
    expect(en.some(r => r[1] === 0)).toBe(true);
    expect(rows.filter(r => r[4] !== 'en').length).toBeGreaterThanOrEqual(2800);
  });

  it('the build script asks English separately and keeps it out of the people file', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-search-index.mjs'), 'utf8');
    expect(src).toMatch(/ENGLISH_PAGES/);
    expect(src).toMatch(/r\[4\] !== 'en'/);
  });
});
