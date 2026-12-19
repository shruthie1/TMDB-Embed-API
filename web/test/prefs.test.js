// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { getPrefs, savePrefs, hasPrefs, parseLangs, prefsQuery, effectiveLangs,
         DEFAULT_PREFS, INDIA_PROVIDERS } from '../lib/prefs';
import { homeRows, dedupeRows } from '../lib/homeRows';

beforeEach(() => { localStorage.clear(); });

describe('prefs', () => {
  it('starts with nothing chosen, which means all five Indian languages', () => {
    expect(hasPrefs()).toBe(false);
    expect(getPrefs()).toEqual({ langs: [] });
    expect(effectiveLangs(getPrefs())).toEqual(['te', 'ta', 'hi', 'ml', 'kn']);
  });

  it('saves in order, drops unknown codes, and ignores an old providers field', () => {
    savePrefs({ langs: ['hi', 'xx', 'te', 'hi'], providers: [8] });
    expect(hasPrefs()).toBe(true);
    expect(getPrefs()).toEqual({ langs: ['hi', 'te'] });
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['ta'], providers: [8] }));
    expect(getPrefs()).toEqual({ langs: ['ta'] });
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
  it('follows the OTT home pattern, languages in preference order', () => {
    const kinds = homeRows(['hi', 'te']).map(r => r.kind);
    expect(kinds).toEqual([
      'continue', 'recent', 'series', 'top10',
      'hi', 'series-hi', 'te', 'series-te',
      'genre-28', 'genre-53', 'genre-35', 'genre-10749', 'genre-10751',
      'list', 'upcoming',
    ]);
    expect(homeRows(['hi']).find(r => r.kind === 'top10').ranked).toBeUndefined();
    expect(homeRows(['te']).find(r => r.kind === 'recent').href).toBe('/browse?row=recent&lang=te&sort=primary_release_date.desc');
  });

  it('keeps card ownership stable when an earlier rail arrives late', () => {
    const t = id => ({ mediaType: 'movie', tmdbId: id });
    const rows = [{ kind: 'recent', thin: 2 }, { kind: 'top10', thin: 2 }];
    const owners = new Map();
    dedupeRows(rows, { top10: [t(1), t(2)] }, owners);
    const loaded = dedupeRows(rows, { recent: [t(1), t(3), t(4)], top10: [t(1), t(2)] }, owners);
    expect(loaded.recent).toEqual([t(3), t(4)]);
    expect(loaded.top10).toEqual([t(1), t(2)]);
    // Removing a title from its producer releases ownership for its sibling.
    const refreshed = dedupeRows(rows, { recent: [t(1), t(3), t(4)], top10: [t(2)] }, owners);
    expect(refreshed.recent).toEqual([t(1), t(3), t(4)]);
    expect(owners.get('movie-2')).toBeUndefined(); // hidden thin row releases
  });
  it('releases hidden thin row ownership before settling earlier siblings', () => {
    const t = id => ({ mediaType: 'movie', tmdbId: id });
    const rows = [{ kind: 'recent', thin: 2 }, { kind: 'top10', thin: 2 }];
    const owners = new Map([['movie-1', 'top10']]);
    const result = dedupeRows(rows, { recent: [t(1), t(2)], top10: [t(1)] }, owners);
    expect(result.recent).toEqual([t(1), t(2)]);
    expect(owners.get('movie-1')).toBe('recent');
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
