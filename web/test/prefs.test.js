// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { getPrefs, savePrefs, hasPrefs, parseLangs, prefsQuery, effectiveLangs,
         DEFAULT_PREFS, INDIA_PROVIDERS } from '../lib/prefs';
import { homeRows, dedupeRows } from '../lib/homeRows';

beforeEach(() => { localStorage.clear(); });

describe('prefs', () => {
  it('starts with nothing chosen, which means all six languages, English last', () => {
    expect(hasPrefs()).toBe(false);
    expect(getPrefs()).toEqual({ langs: [] });
    expect(effectiveLangs(getPrefs())).toEqual(['te', 'ta', 'hi', 'ml', 'kn', 'en']);
  });

  it('saves in the fixed order (Telugu first), drops unknown codes, and ignores an old providers field', () => {
    // APK LanguagePrefs.saveChosen: te, ta, hi, ml, kn, en, not tap order.
    expect(savePrefs({ langs: ['hi', 'xx', 'te', 'hi'], providers: [8] })).toEqual({ langs: ['te', 'hi'] });
    expect(hasPrefs()).toBe(true);
    expect(JSON.parse(localStorage.getItem('chitram:prefs:v1'))).toEqual({ langs: ['te', 'hi'], v: 2 });
    expect(getPrefs()).toEqual({ langs: ['te', 'hi'] });
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['ta'], providers: [8] }));
    expect(getPrefs()).toEqual({ langs: ['ta'] });
  });

  it('reads a list saved in tap order in the fixed order, Telugu first', () => {
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['en', 'hi', 'ta', 'te'], v: 2 }));
    expect(getPrefs()).toEqual({ langs: ['te', 'ta', 'hi', 'en'] });
    // From before English: the old five in any order still gain English, last.
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['kn', 'ml', 'hi', 'ta', 'te'] }));
    expect(getPrefs()).toEqual({ langs: ['te', 'ta', 'hi', 'ml', 'kn', 'en'] });
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['ta', 'te'] }));
    expect(getPrefs()).toEqual({ langs: ['te', 'ta'] });
  });

  it('stores Skip as an empty choice that still counts as answered', () => {
    savePrefs({ langs: [] });
    expect(hasPrefs()).toBe(true);
    expect(getPrefs()).toEqual({ langs: [] });
    expect(effectiveLangs(getPrefs())).toEqual(DEFAULT_PREFS.langs);
    localStorage.setItem('chitram:prefs:v1', '{bad');
    expect(effectiveLangs(getPrefs())).toEqual(DEFAULT_PREFS.langs);
  });

  it('parses query params defensively', () => {
    expect(parseLangs('ta,te')).toEqual(['ta', 'te']);
    expect(parseLangs('')).toEqual(DEFAULT_PREFS.langs);
    expect(parseLangs('<script>')).toEqual(DEFAULT_PREFS.langs);
    expect(prefsQuery({ langs: ['te', 'hi'] })).toBe('langs=te%2Chi');
  });

  it('uses every major India OTT app for the OTT rows', () => {
    expect(INDIA_PROVIDERS).toEqual(expect.arrayContaining([8, 119, 2336, 232, 237, 309, 532]));
  });
});

describe('homeRows', () => {
  // Continue watching leads, Top 10 right after it (user, 2026-12-25). With no
  // history the empty Continue row is hidden, so Top 10 is the first row shown.
  it('leads with Continue watching then Top 10, three genres, no per-language rows', () => {
    const kinds = homeRows(['hi', 'te']).map(r => r.kind);
    expect(kinds).toEqual([
      'continue', 'top10', 'recent', 'series',
      'genre-28', 'genre-53', 'genre-35',
      'upcoming', 'list',
    ]);
    // Only My list keeps See all, to /list (Browse is gone, 2026-12-25;
    // the APK keeps the same link).
    expect(homeRows(['hi', 'te']).filter(r => 'href' in r).map(r => [r.kind, r.href])).toEqual([['list', '/list']]);
    // top10 is a chart: ranked, capped at 10.
    const top10 = homeRows(['hi']).find(r => r.kind === 'top10');
    expect(top10.ranked).toBe(true);
    expect(top10.limit).toBe(10);
    expect(homeRows(['hi']).filter(r => r.ranked).map(r => r.kind)).toEqual(['top10']);
  });

  it('shows and claims only the first 10 of the Top 10 pool, so the rest fill later rows', () => {
    const t = id => ({ mediaType: 'movie', tmdbId: id });
    const rows = [{ kind: 'top10', thin: 4, ranked: true, limit: 10 }, { kind: 'recent', thin: 4 }];
    const pool = Array.from({ length: 30 }, (_, i) => t(i + 1));
    const out = dedupeRows(rows, { top10: pool, recent: pool.slice(5, 25) });
    expect(out.top10).toEqual(pool.slice(0, 10));
    expect(out.recent).toEqual(pool.slice(10, 25));
  });

  it('gives a title to the earlier plan row even when that row arrives late', () => {
    const t = id => ({ mediaType: 'movie', tmdbId: id });
    const rows = [{ kind: 'recent', thin: 2 }, { kind: 'top10', thin: 2 }];
    expect(dedupeRows(rows, { top10: [t(1), t(2)] }).top10).toEqual([t(1), t(2)]);
    const loaded = dedupeRows(rows, { recent: [t(1), t(3), t(4)], top10: [t(1), t(2)] });
    expect(loaded.recent).toEqual([t(1), t(3), t(4)]);
    expect(loaded.top10).toEqual([t(2)]); // under thin: hidden, claims nothing
  });
  it('a hidden thin row claims nothing, so later rows keep its titles', () => {
    const t = id => ({ mediaType: 'movie', tmdbId: id });
    const rows = [{ kind: 'recent', thin: 2 }, { kind: 'top10', thin: 2 }, { kind: 'te', thin: 1 }];
    const result = dedupeRows(rows, { recent: [t(1), t(2)], top10: [t(1), t(3)], te: [t(3)] });
    expect(result.recent).toEqual([t(1), t(2)]);
    expect(result.top10).toEqual([t(3)]);
    expect(result.te).toEqual([t(3)]);
  });
  it('dedupes visible rows without letting a hidden thin row consume titles', () => {
    const t = (id) => ({ mediaType: 'movie', tmdbId: id });
    const rows = [{ kind: 'continue' }, { kind: 'recent', thin: 4 },
      { kind: 'top10' }, { kind: 'te' }, { kind: 'list' }];
    const out = dedupeRows(rows, { continue: [t(1)], recent: [t(1), t(2)],
      top10: [t(2), t(3)], te: [t(3), t(4)], list: [t(4)] });
    expect(out.continue).toEqual([t(1)]);
    expect(out.recent).toEqual([t(2)]);
    expect(out.top10).toEqual([t(2), t(3)]);
    expect(out.te).toEqual([t(4)]);
    expect(out.list).toEqual([t(4)]);
  });
});
