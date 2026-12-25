import { describe, it, expect, afterEach, vi } from 'vitest';
import { parseQuery } from '../lib/searchQuery';
import { lookupPeople, creditMatches } from '../lib/searchPeople';
import { matchTier, prepName, prepQuery, rankCandidates, TIER } from '../lib/searchRank';
import { searchRanked } from '../lib/catalog';

/**
 * Queries people type that are not a bare title (spec "Matching", 2026-12-25):
 * a title plus a language, year, type or actor; a person by romanisation; a
 * title with a dropped vowel. TMDB is stubbed: the local title and people
 * indexes must carry these on their own.
 */
const LANGS = ['te', 'ta', 'hi', 'ml', 'kn'];

// byQuery: /search/multi results per query. paths: body per URL path suffix
// ("/person/550165/combined_credits", "/discover/movie").
function stubTmdb(byQuery = {}, paths = {}) {
  globalThis.fetch = vi.fn(async (input) => {
    const url = new URL(String(input));
    const q = (url.searchParams.get('query') || '').toLowerCase();
    const extra = Object.entries(paths).find(([k]) => url.pathname.endsWith(k));
    const body = url.pathname.endsWith('/search/multi') ? { results: byQuery[q] || [] }
      : extra ? (typeof extra[1] === 'function' ? extra[1](url) : extra[1]) : { results: [], metas: [] };
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  });
}
const calls = (re) => globalThis.fetch.mock.calls.map(c => new URL(String(c[0]))).filter(u => re.test(u.pathname));
afterEach(() => { vi.restoreAllMocks(); delete globalThis.fetch; });

describe('parseQuery', () => {
  it('splits title words from language, year and type words', () => {
    expect(parseQuery('leo telugu')).toMatchObject({ text: 'leo', lang: 'te', browse: false });
    expect(parseQuery('telugu movies 2022')).toMatchObject({ text: '', lang: 'te', year: 2022, type: 'movie', browse: true });
    expect(parseQuery('mahesh babu movies')).toMatchObject({ text: 'mahesh babu', type: 'movie', browse: false });
    expect(parseQuery('magadheera 2009')).toMatchObject({ text: 'magadheera', year: 2009 });
  });

  it('a query that is only a year or only a title stays a title', () => {
    expect(parseQuery('2018')).toMatchObject({ text: '2018', year: 0, browse: false });
    expect(parseQuery('kalki 2898ad')).toMatchObject({ text: 'kalki 2898ad', year: 0 });
    expect(parseQuery('rrr')).toMatchObject({ text: 'rrr', lang: '', type: '' });
  });

  it('genre words filter only beside another filter word; a title keeps them', () => {
    expect(parseQuery('telugu horror')).toMatchObject({ text: '', lang: 'te', genre: 27, browse: true });
    expect(parseQuery('hindi comedy movies')).toMatchObject({ lang: 'hi', genre: 35, type: 'movie', browse: true });
    expect(parseQuery('telugu thriller 2023')).toMatchObject({ lang: 'te', genre: 53, year: 2023, browse: true });
    expect(parseQuery('horror story')).toMatchObject({ text: 'horror story', genre: 0, browse: false });
    expect(parseQuery('horror')).toMatchObject({ text: 'horror', browse: false });
  });

  it('"web series" is a type', () => {
    expect(parseQuery('90s web series')).toMatchObject({ text: '90s', type: 'tv' });
  });
});

describe('dropped vowels and aspiration', () => {
  it('devra finds Devara, vaikuntapuramlo finds Vaikunthapurramuloo', () => {
    expect(matchTier(prepQuery('devra'), prepName('Devara: Part 1'))).toBeGreaterThanOrEqual(TIER.CONS_PREFIX);
    expect(matchTier(prepQuery('ala vaikuntapuramlo'), prepName('Ala Vaikunthapurramuloo'))).toBe(TIER.CONS_EXACT);
  });

  it('a title with a non-Latin word is not an exact match for its Latin part', () => {
    expect(matchTier(prepQuery('ntr'), prepName('捏造トラップ―NTR―'))).toBe(TIER.WORD_PREFIX);
  });

  it('short queries get no consonant match', () => {
    expect(matchTier(prepQuery('og'), prepName('Aag'))).toBe(0);
    expect(matchTier(prepQuery('leo'), prepName('Lie'))).toBe(0);
  });
});

describe('people index', () => {
  it('prabas finds Prabhas', () => {
    expect(lookupPeople(prepQuery('prabas'))[0]).toMatchObject({ id: 237045, name: 'Prabhas' });
  });

  it('reads a title plus an actor name', () => {
    expect(creditMatches('leo vijay').map(m => m.id)).toContain(949229);
    expect(creditMatches('vikram kamal').map(m => m.id)).toContain(743563);
    expect(creditMatches('vikram')).toEqual([]);
    expect(creditMatches('sita ramam')).toEqual([]);
  });
});

describe('rankCandidates: a person never pushes an exact title down', () => {
  it('the exact title with an audience leads the lead actor films', () => {
    const film = (id, title, votes) => ({ id, media_type: 'movie', title, vote_count: votes, popularity: 3, release_date: '2015-01-01' });
    const ranked = rankCandidates([
      { m: { id: 1, media_type: 'person', name: 'Vikram', popularity: 3 }, tier: 1, lead: true },
      { m: film(2, 'I', 900), tier: TIER.PERSON, leadFilm: 0 },
      { m: film(3, 'Vikram', 209), tier: TIER.EXACT },
      { m: film(4, 'Vikram', 0), tier: TIER.EXACT },
    ], { langs: LANGS });
    expect(ranked.map(x => x.m.id)).toEqual([1, 3, 2, 4]);
  });
});

describe('searchRanked on the spec queries', () => {
  const first = async (q, tmdb) => { stubTmdb(tmdb); return searchRanked(q, { langs: LANGS }); };

  it('vikram: the 2022 film first, not the actor films', async () => {
    const actor = { id: 93191, media_type: 'person', name: 'Vikram', popularity: 3, profile_path: '/v.jpg',
      known_for_department: 'Acting', known_for: [
        { id: 60670, media_type: 'movie', title: 'I', vote_count: 300, release_date: '2015-01-14' },
        { id: 21253, media_type: 'movie', title: 'Anniyan', vote_count: 200, release_date: '2005-06-17' }] };
    const { titles } = await first('vikram', { vikram: [actor] });
    expect(titles[0]).toMatchObject({ tmdbId: 743563, year: 2022 });
  });

  it.each([
    ['vikram kamal', 743563], ['leo vijay', 949229], ['leo telugu', 949229],
    ['devra', 811941], ['ala vaikuntapuramlo', 628241],
  ])('%s -> %i first', async (q, id) => {
    const { titles } = await first(q);
    expect(titles[0]?.tmdbId, q).toBe(id);
  });

  it('prabas: the person Prabhas first', async () => {
    const { people } = await first('prabas');
    expect(people[0]).toMatchObject({ tmdbId: 237045, name: 'Prabhas' });
  });

  it('mahesh babu movies: the person, then his films', async () => {
    const { titles, people } = await first('mahesh babu movies');
    expect(people[0]).toMatchObject({ tmdbId: 116924, rank: 0 });
    expect(titles.length).toBeGreaterThan(3);
    const films = new Set((await import('../lib/searchPeople')).filmsOf(116924));
    expect(titles.slice(0, 3).every(t => films.has(t.tmdbId))).toBe(true);
  });

  it('telugu movies 2022: Telugu films of 2022', async () => {
    const { titles } = await first('telugu movies 2022');
    expect(titles.length).toBeGreaterThan(10);
    expect(titles.every(t => t.originalLang === 'te' && t.year === 2022 && t.mediaType === 'movie')).toBe(true);
  });
});

describe('a consonant-only index hit still runs typo repair', () => {
  it('jerseey asks TMDB for the repaired spelling, so the Telugu Jersey can lead', async () => {
    const te = { id: 1, media_type: 'movie', title: 'Jersey', original_language: 'te', release_date: '2019-04-19', vote_count: 90, popularity: 3 };
    stubTmdb({ jersey: [te] });
    const { titles } = await searchRanked('jerseey', { langs: LANGS });
    expect(titles[0]).toMatchObject({ tmdbId: 1, originalLang: 'te' });
  });
});

describe('round 2: actors, nicknames, ambiguous names, genres', () => {
  const credit = (id, title, lang, extra = {}) => ({ id, media_type: 'movie', title, original_language: lang,
    release_date: '2020-01-01', vote_count: 100, popularity: 5, order: 0, character: 'Hero', genre_ids: [18], ...extra });

  it('a clear person match lists their filmography: main roles, no Self or talk shows, language first', async () => {
    const cast = [
      credit(1, 'The Gray Man', 'en', { vote_count: 4000, popularity: 40, order: 6 }),
      credit(2, 'Kuberaa', 'te', { vote_count: 60 }),
      credit(3, 'Asuran', 'ta', { vote_count: 300 }),
      credit(4, 'Koffee With Karan', 'hi', { media_type: 'tv', title: undefined, name: 'Koffee With Karan', genre_ids: [10767], character: 'Self', episode_count: 2 }),
      credit(5, 'Kuselan', 'ta', { character: 'Self' }),
      ...Array.from({ length: 30 }, (_, i) => credit(100 + i, `Film ${i}`, 'ta', { vote_count: 50 - i })),
    ];
    stubTmdb({}, { '/person/550165/combined_credits': { cast, crew: [] } });
    const { titles, people } = await searchRanked('dhanush telugu', { langs: LANGS });
    expect(people[0]).toMatchObject({ tmdbId: 550165, rank: 0 });
    expect(titles[0].title).toBe('Kuberaa');
    expect(titles).toHaveLength(24);
    expect(titles.map(t => t.title)).not.toContain('Kuselan');
    expect(titles.map(t => t.title)).not.toContain('Koffee With Karan');
    // Main roles first: the Gray Man (billed 7th) is below every lead role, here past the 24 cut.
    const gray = titles.findIndex(t => t.title === 'The Gray Man');
    expect(gray === -1 || gray > titles.findIndex(t => t.title === 'Asuran')).toBe(true);
    expect(titles.findIndex(t => t.title === 'Asuran')).toBeGreaterThan(0);
  });

  it('a film TMDB returned without a name match still shows as the star\'s film', async () => {
    const devara = credit(811941, 'Devara: Part 1', 'te', { vote_count: 233 });
    const filler = Array.from({ length: 5 }, (_, i) => credit(900 + i, `Zzz ${i}`, 'ja'));
    // Past TMDB's top five, so its own tier is 0.
    stubTmdb({ ntr: [...filler, devara] }, { '/person/148037/combined_credits': { cast: [devara, credit(579974, 'RRR', 'te', { vote_count: 900 })] } });
    const { titles } = await searchRanked('ntr', { langs: LANGS });
    expect(titles.map(t => t.title)).toContain('Devara: Part 1');
  });

  it('an exact title with an audience keeps the short known_for list (vikram)', async () => {
    stubTmdb({}, { '/combined_credits': { cast: Array.from({ length: 30 }, (_, i) => credit(100 + i, `Film ${i}`, 'ta')) } });
    const { titles } = await searchRanked('vikram', { langs: LANGS });
    expect(titles[0]).toMatchObject({ tmdbId: 743563 });
    expect(titles.filter(t => /^Film /.test(t.title))).toHaveLength(0);
  });

  it.each([['jr ntr', 148037], ['ntr', 148037], ['tarak', 148037], ['rajini', 91555], ['megastar', 147079],
    ['power star', 237048], ['thalapathy', 91547], ['rajamouli', 147021]])('nickname %s -> person %i', (q, id) => {
    expect(lookupPeople(prepQuery(q))[0]?.id).toBe(id);
  });

  it('a short TMDB alias lists the person but never makes them the lead', () => {
    const vikram = lookupPeople(prepQuery('kenny')).find(p => p.id === 93191);
    expect(vikram?.__aliasTier ?? 0).toBeLessThan(TIER.SKEL_EXACT);
    expect(lookupPeople(prepQuery('rajnikanth'))[0]).toMatchObject({ id: 91555 });
    expect(lookupPeople(prepQuery('rajnikanth'))[0].__aliasTier).toBeGreaterThanOrEqual(TIER.SKEL_EXACT);
  });

  it('nickname plus a typo title: jailar rajini -> Jailer', () => {
    const ids = creditMatches('jailar rajini').map(m => m.title);
    expect(ids).toContain('Jailer');
  });

  it('jailar rajini ranks Jailer above Jailer 2', async () => {
    stubTmdb();
    const { titles } = await searchRanked('jailar rajini', { langs: LANGS });
    expect(titles[0].title).toBe('Jailer');
  });

  it('ambiguous first name: the Indian star with an audience leads the people line', async () => {
    const western = (id, name) => ({ id, media_type: 'person', name, popularity: 6, profile_path: '/w.jpg',
      known_for_department: 'Acting', known_for: [{ id: id * 10, media_type: 'movie', title: 'Hollywood', vote_count: 9000 }] });
    stubTmdb({ samantha: [western(1, 'Samantha Morton'), western(2, 'Samantha Mathis'), western(3, 'Samantha Barks')] });
    const { people } = await searchRanked('samantha', { langs: LANGS });
    expect(people[0]).toMatchObject({ tmdbId: 225312, name: 'Samantha Ruth Prabhu' });
  });

  it('genre + language lists that genre from TMDB discover', async () => {
    const found = Array.from({ length: 20 }, (_, i) => credit(200 + i, `Horror ${i}`, 'te', { genre_ids: [27] }));
    stubTmdb({}, { '/discover/movie': (url) => (url.searchParams.get('with_genres') === '27'
      && url.searchParams.get('with_original_language') === 'te' ? { results: found, page: 1 } : { results: [] }) });
    const { titles } = await searchRanked('telugu horror', { langs: LANGS });
    expect(titles.length).toBeGreaterThanOrEqual(20);
    expect(titles.every(t => /^Horror /.test(t.title))).toBe(true);
  });

  it('90s web series finds #90s, the Telugu series', async () => {
    stubTmdb();
    const { titles } = await searchRanked('90s web series', { langs: LANGS });
    expect(titles[0]).toMatchObject({ tmdbId: 242983, mediaType: 'tv' });
  });

  it('a person matched by name skips the slow repair path (no Cinemeta)', async () => {
    stubTmdb();
    await searchRanked('prabas', { langs: LANGS });
    expect(calls(/\/catalog\//)).toHaveLength(0);
  });

  it('Cinemeta hits already found are not converted again with /find', async () => {
    stubTmdb({}, { '/catalog/movie/top/search=devra.json': { metas: [
      { id: 'tt1', imdb_id: 'tt1', name: 'Devara: Part 1', releaseInfo: '2024', type: 'movie' }] } });
    const { titles } = await searchRanked('devra', { langs: LANGS });
    expect(titles[0].tmdbId).toBe(811941);
    expect(calls(/\/find\//)).toHaveLength(0);
  });

  it('with an index match, at most 4 Cinemeta hits are converted and only the best gets a name search', async () => {
    const metas = Array.from({ length: 14 }, (_, i) => ({ id: `tt${i}`, imdb_id: `tt${i}`, name: `Devra ${i}`, releaseInfo: '2010' }));
    stubTmdb({}, { '/catalog/movie/top/search=devra.json': { metas }, '/find/': { movie_results: [], tv_results: [] } });
    await searchRanked('devra', { langs: LANGS });
    expect(calls(/\/find\//).length).toBeLessThanOrEqual(4);
    expect(calls(/\/search\/multi/).filter(u => /^devra \d/i.test(u.searchParams.get('query'))).length).toBeLessThanOrEqual(1);
  });
});

describe('round 3: vowel order, long names, season words', () => {
  it('a doubled vowel in the wrong place or swapped letters still match', () => {
    expect(matchTier(prepQuery('sahoo'), prepName('Saaho'))).toBe(TIER.LOOSE_EXACT);
    expect(matchTier(prepQuery('jesrey'), prepName('Jersey'))).toBe(TIER.TYPO);
  });

  it('short words get neither rule', () => {
    expect(matchTier(prepQuery('ohas'), prepName('Osha'))).toBe(0);
  });

  it('a long name with other vowels finds the person; a short one does not', () => {
    const [p] = lookupPeople(prepQuery('vijay devarakonda'));
    expect(p).toMatchObject({ id: 1508809 });
    expect(p.__aliasTier).toBeGreaterThanOrEqual(TIER.SKEL_EXACT);
    expect(lookupPeople(prepQuery('nanu')).some(x => x.id === 225387)).toBe(false);
  });

  it('season and episode words leave the title text, real titles keep them', () => {
    expect(parseQuery('mirzapur season 3')).toMatchObject({ text: 'mirzapur', type: 'tv' });
    expect(parseQuery('the boys s4')).toMatchObject({ text: 'the boys', type: 'tv' });
    expect(parseQuery('family man season 2 episode 1')).toMatchObject({ text: 'family man', type: 'tv' });
    expect(parseQuery('season of the witch')).toMatchObject({ text: 'season of the witch', type: '' });
    expect(parseQuery('s2')).toMatchObject({ text: 's2' });
  });

  it.each([['mirzapur season 3', 84105], ['family man season 2 episode 1', 93352], ['sahoo', 454292]])('%s -> %i first', async (q, id) => {
    stubTmdb();
    const { titles } = await searchRanked(q, { langs: LANGS });
    expect(titles[0]?.tmdbId).toBe(id);
  });

  it('vijay devarakonda: the person leads', async () => {
    stubTmdb();
    const { people, titles } = await searchRanked('vijay devarakonda', { langs: LANGS });
    expect(people[0]).toMatchObject({ tmdbId: 1508809, rank: 0 });
    expect(titles.length).toBeGreaterThan(3);
  });
});

describe('round 4: reviewer findings', () => {
  const film = (id, title, lang, extra = {}) => ({ id, media_type: 'movie', title, original_language: lang,
    release_date: '2019-01-01', vote_count: 100, popularity: 5, ...extra });
  const person = (id, name, popularity, votes) => ({ id, media_type: 'person', name, popularity, profile_path: '/p.jpg',
    known_for_department: 'Acting', known_for: [{ id: id * 10, media_type: 'movie', title: `${name} hit`, vote_count: votes }] });

  it('1: a unique first name of a star with 8+ indexed films leads', async () => {
    expect(lookupPeople(prepQuery('trivikram'))[0]).toMatchObject({ id: 116923 });
    expect(lookupPeople(prepQuery('trivikram'))[0].__aliasTier).toBeGreaterThanOrEqual(TIER.SKEL_EXACT);
    stubTmdb({}, { '/person/116923/combined_credits': { cast: [], crew: Array.from({ length: 9 }, (_, i) =>
      ({ ...film(300 + i, `Trivikram Film ${i}`, 'te'), job: 'Director' })) } });
    const { people, titles } = await searchRanked('trivikram', { langs: LANGS });
    expect(people[0]).toMatchObject({ tmdbId: 116923, rank: 0 });
    expect(titles[0].title).toMatch(/^Trivikram Film/);
  });

  it('1: a far more popular namesake keeps the first place (jackie)', async () => {
    stubTmdb({ jackie: [person(18897, 'Jackie Chan', 20, 6000)] });
    const { people } = await searchRanked('jackie', { langs: LANGS });
    expect(people[0]).toMatchObject({ name: 'Jackie Chan' });
    expect(people.find(p => p.name === 'Jackie Shroff')?.rank ?? 99).toBeGreaterThan(0);
  });

  it('1: a film named by the first name still wins', async () => {
    stubTmdb({ trivikram: [film(1, 'Trivikram', 'te', { vote_count: 80 })] });
    const { titles } = await searchRanked('trivikram', { langs: LANGS });
    expect(titles[0].title).toBe('Trivikram');
  });

  it('2: a year with only a type word is a title', async () => {
    expect(parseQuery('2018 movie')).toMatchObject({ text: '2018', type: 'movie', year: 0, browse: false });
    expect(parseQuery('telugu movies 2022')).toMatchObject({ browse: true });
    stubTmdb({ 1917: [film(530915, '1917', 'en', { vote_count: 12000, popularity: 20 })] });
    expect((await searchRanked('2018 movie', { langs: LANGS })).titles[0].tmdbId).toBe(866440);
    expect((await searchRanked('1917 movie', { langs: LANGS })).titles[0].tmdbId).toBe(530915);
  });

  it('3: the whole typed text naming a film beats a type-word reading (show time)', async () => {
    stubTmdb({ 'show time': [film(7, 'Show Time', 'te', { release_date: '2025-07-04', vote_count: 5, popularity: 2 })],
      time: [{ id: 8, media_type: 'tv', name: 'Time', original_language: 'en', first_air_date: '2021-06-06', vote_count: 500, popularity: 30 }] });
    const { titles } = await searchRanked('show time', { langs: LANGS });
    expect(titles[0].title).toBe('Show Time');
  });

  it('4: a 100-word query costs under 50 ms of CPU', async () => {
    stubTmdb();
    const q = Array.from({ length: 100 }, (_, i) => String.fromCharCode(97 + (i % 26))).join(' ');
    await searchRanked('warm', { langs: LANGS });
    const t = performance.now();
    await searchRanked(q, { langs: LANGS });
    expect(performance.now() - t).toBeLessThan(50);
  });

  it('5: title + person finds a film outside the index through the person\'s credits', async () => {
    stubTmdb({}, { '/person/237048/combined_credits': { cast: [film(60, 'Khushi', 'te', { release_date: '2001-04-27', order: 0 })] } });
    const { titles } = await searchRanked('kushi pawan kalyan', { langs: LANGS });
    expect(titles[0]?.title).toBe('Khushi');
  });

  it('6: commas separate words', async () => {
    expect(parseQuery('leo,telugu')).toMatchObject({ text: 'leo', lang: 'te' });
    stubTmdb();
    expect((await searchRanked('leo,telugu', { langs: LANGS })).titles[0]?.tmdbId).toBe(949229);
  });

  it.each([['ప్రభాస్', 237045], ['रजनीकांत', 91555]])('7: native-script name %s -> %i', (q, id) => {
    const [p] = lookupPeople(prepQuery(q));
    expect(p?.id).toBe(id);
    expect(p.__aliasTier).toBeGreaterThanOrEqual(TIER.SKEL_EXACT);
  });

  it('9: a sequel number matches an ordinal title (hit 2 telugu)', async () => {
    expect(matchTier(prepQuery('hit 2'), prepName('HIT: The 2nd Case'))).toBeGreaterThanOrEqual(TIER.SKEL_PREFIX);
    expect(matchTier(prepQuery('hit 2'), prepName('HIT: The First Case'))).toBe(0);
    stubTmdb({ 'hit 2': [film(9, 'Hit 2 Pass', 'en', { vote_count: 3, popularity: 1 })] });
    expect((await searchRanked('hit 2 telugu', { langs: LANGS })).titles[0]?.tmdbId).toBe(811945);
  });
});
