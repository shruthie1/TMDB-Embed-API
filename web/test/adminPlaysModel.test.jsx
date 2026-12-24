// Plays page model (components/admin/plays/playsModel.js): wrong or missing
// fields, "-" as Unknown, problems, filters and search, drawer facts.
import { describe, it, expect } from 'vitest';
import {
  normalizePlays, titleRow, keyLabel, clientLabel, failTone, problemsOf, bars, languageOptions,
  filterTitles, findTitle, titleFacts, titleMeta, titleName, utcDay, UNKNOWN,
} from '../components/admin/plays/playsModel';

const T = (o) => ({ type: 'movie', tmdbId: 1, title: 'A', posterPath: null, year: 2020, plays: 1, ok: 1, fails: 0, lastAt: 1766500000000, languages: [], clients: ['web'], ...o });

describe('normalizePlays', () => {
  it('returns null for a body that is not an object', () => {
    expect(normalizePlays(null)).toBeNull();
    expect(normalizePlays('oops')).toBeNull();
    expect(normalizePlays([])).toBeNull();
  });

  it('turns missing or wrong numbers into null, never 0', () => {
    const d = normalizePlays({ totals: { plays: '12', ok: 'x', fails: -1, failRate: 1.5, teluguShare: NaN } });
    expect(d.totals.plays).toBe(12);
    expect(d.totals.ok).toBeNull();
    expect(d.totals.fails).toBeNull();
    expect(d.totals.failRate).toBeNull();
    expect(d.totals.teluguShare).toBeNull();
    expect(d.totals.knownLangPlays).toBeNull();
    expect(d.top).toEqual([]);
    expect(d.byLanguage).toEqual([]);
    expect(d.notes).toEqual([]);
  });

  it('keeps zero as zero', () => {
    const d = normalizePlays({ totals: { plays: 0, ok: 0, fails: 0, failRate: null, teluguShare: null } });
    expect(d.totals.plays).toBe(0);
    expect(d.totals.failRate).toBeNull();
  });

  it('gives a blank breakdown key "-" and drops non-object rows', () => {
    const d = normalizePlays({ byAppVersion: [{ key: '', plays: 3, ok: 3, fails: 0 }, null, 'x', { key: '1.2.96', plays: 2, ok: 2, fails: 0 }] });
    expect(d.byAppVersion.map((r) => r.key)).toEqual(['-', '1.2.96']);
  });

  it('computes a provider fail rate only when the server left it out and plays exist', () => {
    const d = normalizePlays({ byProvider: [{ key: 'a', plays: 10, ok: 7, fails: 3 }, { key: 'b', plays: 0, ok: 0, fails: 0 }, { key: 'c', plays: 4, ok: 4, fails: 0, failRate: 0 }] });
    expect(d.byProvider[0].failRate).toBeCloseTo(0.3);
    expect(d.byProvider[1].failRate).toBeNull();
    expect(d.byProvider[2].failRate).toBe(0);
  });

  it('drops list rows with no TMDB id and counts them', () => {
    const d = normalizePlays({ top: [T({ tmdbId: null }), T({ tmdbId: 5 })], recent: [{}, T({ tmdbId: 5 })] });
    expect(d.top).toHaveLength(1);
    expect(d.recent).toHaveLength(1);
    expect(d.dropped).toBe(2);
  });

  it('reads an older server without persistent as not off', () => {
    expect(normalizePlays({}).persistent).toBe(true);
    expect(normalizePlays({ persistent: false }).persistent).toBe(false);
  });
});

describe('titleRow', () => {
  it('cleans each field', () => {
    const t = titleRow({ type: 'tv', tmdbId: '1399', title: '  ', posterPath: 'javascript:x', year: 'n/a', plays: 5, ok: 5, fails: 0,
      lastAt: 1766500000, languages: ['Telugu', '', null, 3], clients: 'web', episodes: 3 });
    expect(t.key).toBe('tv:1399');
    expect(t.title).toBeNull();
    expect(t.posterPath).toBeNull();
    expect(t.year).toBeNull();
    expect(t.lastAt).toBe(1766500000000);   // seconds read as seconds
    expect(t.languages).toEqual(['Telugu']);
    expect(t.clients).toEqual([]);
    expect(t.episodes).toBe(3);
  });
  it('gives a movie no episode count and an unknown type movie', () => {
    expect(titleRow({ type: 'x', tmdbId: 7, episodes: 4 })).toMatchObject({ type: 'movie', episodes: null, key: 'movie:7' });
  });
});

describe('words', () => {
  it('shows "-" and blanks as Unknown', () => {
    expect(keyLabel('-')).toBe('Unknown');
    expect(keyLabel('')).toBe('Unknown');
    expect(keyLabel('1.2.96')).toBe('1.2.96');
    expect(clientLabel('-')).toBe('Unknown');
    expect(clientLabel('apk')).toBe('APK');
    expect(clientLabel('web')).toBe('Web');
  });
  it('names a title without a TMDB name by type and id', () => {
    expect(titleName({ type: 'tv', tmdbId: 1399, title: null })).toBe('TV 1399');
    expect(titleName({ type: 'movie', tmdbId: 9, title: 'Pushpa 2' })).toBe('Pushpa 2');
    expect(titleMeta({ type: 'tv', year: 2019, episodes: 1 })).toBe('TV show · 2019 · 1 episode');
    expect(titleMeta({ type: 'movie', year: null })).toBe('Movie');
  });
  it('gives each fail rate a tone and a word', () => {
    expect(failTone(null)).toBeNull();
    expect(failTone(0.05)).toEqual({ tone: 'ok', label: 'Normal' });
    expect(failTone(0.2)).toEqual({ tone: 'warn', label: 'Raised' });
    expect(failTone(0.21)).toEqual({ tone: 'bad', label: 'High' });
  });
  it('writes the UTC start day', () => {
    expect(utcDay(Date.UTC(2026, 11, 23))).toBe('23 Dec 2026');
    expect(utcDay(null)).toBeNull();
  });
});

describe('problemsOf', () => {
  it('lists the store first, then providers over 20% worst first, then capped sessions', () => {
    const d = normalizePlays({ persistent: false, capped: 3, byProvider: [
      { key: 'castletv', plays: 25, ok: 24, fails: 1, failRate: 0.04 },
      { key: 'netmirror', plays: 15, ok: 12, fails: 3, failRate: 0.2 },
      { key: 'vidrock', plays: 10, ok: 6, fails: 4, failRate: 0.4 },
      { key: '-', plays: 2, ok: 0, fails: 2, failRate: 1 },
    ] });
    const p = problemsOf(d);
    expect(p.map((x) => x.id)).toEqual(['store', 'p:-', 'p:vidrock', 'capped']);
    expect(p[1]).toMatchObject({ title: 'Unknown provider', href: null, badge: '100% failed' });
    expect(p[2]).toMatchObject({ href: '/admin/providers/vidrock', badge: '40% failed', text: '4 of 10 plays failed on this provider.' });
    expect(p[3].text).toBe('3 sessions since the last restart: one IP went over its daily budget.');
  });
  it('is empty when nothing is wrong', () => {
    expect(problemsOf(normalizePlays({ byProvider: [{ key: 'a', plays: 5, ok: 5, fails: 0, failRate: 0 }] }))).toEqual([]);
  });
});

describe('bars', () => {
  it('labels "-" Unknown, marks Telugu and notes fails', () => {
    const b = bars([{ key: 'Telugu', plays: 29, ok: 27, fails: 2 }, { key: '-', plays: 4, ok: 4, fails: 0 }, { key: 'x', plays: null }], { accent: 'Telugu' });
    expect(b).toEqual([
      { key: 'Telugu', label: 'Telugu', value: 29, tone: 'accent', note: '2 failed' },
      { key: '-', label: 'Unknown', value: 4, tone: 'muted', note: undefined },
    ]);
  });
});

describe('titles', () => {
  const rows = [
    T({ tmdbId: 1, title: 'అల వైకుంఠపురములో Ala Vaikunthapurramuloo', languages: ['Telugu', 'Hindi'], clients: ['apk', 'web'], fails: 1 }),
    T({ tmdbId: 2, type: 'tv', title: null, languages: [], clients: ['web'], episodes: 2 }),
    T({ tmdbId: 3, title: 'Pushpa 2', year: 2024, languages: ['Hindi'], clients: ['apk'] }),
  ];

  it('searches the title, the Telugu script, the year and the TMDB id', () => {
    expect(filterTitles(rows, { q: 'vaikuntha' }).map((t) => t.tmdbId)).toEqual([1]);
    expect(filterTitles(rows, { q: 'వైకుంఠ' }).map((t) => t.tmdbId)).toEqual([1]);
    expect(filterTitles(rows, { q: '2024' }).map((t) => t.tmdbId)).toEqual([3]);
    expect(filterTitles(rows, { q: 'tv 2' }).map((t) => t.tmdbId)).toEqual([2]);
  });

  it('filters by language, unknown language, client, outcome and type', () => {
    expect(filterTitles(rows, { lang: ['Telugu'] }).map((t) => t.tmdbId)).toEqual([1]);
    expect(filterTitles(rows, { lang: [UNKNOWN] }).map((t) => t.tmdbId)).toEqual([2]);
    expect(filterTitles(rows, { client: ['apk'] }).map((t) => t.tmdbId)).toEqual([1, 3]);
    expect(filterTitles(rows, { outcome: ['failed'] }).map((t) => t.tmdbId)).toEqual([1]);
    expect(filterTitles(rows, { outcome: ['clean'] }).map((t) => t.tmdbId)).toEqual([2, 3]);
    expect(filterTitles(rows, { type: ['tv'] }).map((t) => t.tmdbId)).toEqual([2]);
    expect(filterTitles(rows, { lang: ['Hindi'], client: ['apk'], q: 'pushpa' }).map((t) => t.tmdbId)).toEqual([3]);
  });

  it('offers Telugu first even with no Telugu plays, then by plays, then Unknown', () => {
    const d = normalizePlays({ byLanguage: [{ key: 'Hindi', plays: 9 }, { key: '-', plays: 3 }, { key: 'Tamil', plays: 12 }], top: [T({ languages: ['Kannada'] })] });
    expect(languageOptions(d).map((o) => o.value)).toEqual(['Telugu', 'Tamil', 'Hindi', 'Kannada', UNKNOWN]);
  });

  it('finds the open title in either list and gives its facts', () => {
    const d = normalizePlays({ totals: { plays: 40 }, top: [T({ tmdbId: 9 }), T({ tmdbId: 1, plays: 10, fails: 4 })], recent: [T({ tmdbId: 77, plays: 2, fails: 0 })] });
    expect(findTitle(d, 'movie:77').tmdbId).toBe(77);
    expect(findTitle(d, 'movie:404')).toBeNull();
    expect(titleFacts(findTitle(d, 'movie:1'), d)).toMatchObject({ plays: 10, fails: 4, failRate: 0.4, share: 0.25, rank: 2, rankOf: 2 });
    expect(titleFacts(findTitle(d, 'movie:77'), d)).toMatchObject({ rank: null, failRate: 0 });
  });

  it('gives no fail rate or share when the numbers are missing', () => {
    const d = normalizePlays({ totals: {}, top: [T({ tmdbId: 4, plays: null, fails: null })] });
    expect(titleFacts(d.top[0], d)).toMatchObject({ failRate: null, share: null });
  });
});
