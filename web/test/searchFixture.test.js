import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { searchAll, searchRanked, personTitles, personEntries } from '../lib/catalog';
import { mergeRanked } from '../components/search/searchModel';
import { prepQuery } from '../lib/searchRank';
import { replaySearchFixture, SEARCH_QUERIES, label } from './searchFixtures';

/**
 * Ranking against TMDB responses captured on 2026-12-20. The ranked output
 * is committed as ranked-2026-12-20.json, the /api/search `titles` body per
 * query ({ titles, people }). "prabhas" was added on 2026-12-21 (one TMDB
 * call). The APK test SearchRankParityTest reads the same file, so web and
 * APK order cannot drift. Regenerate with UPDATE_SEARCH_FIXTURE=1.
 */
const RANKED = path.join(__dirname, 'fixtures/search/ranked-2026-12-20.json');
const LANGS = ['te', 'ta', 'hi', 'ml', 'kn']; // default when none is selected

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-20T06:00:00Z'));
  replaySearchFixture();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete globalThis.fetch; });

const run = async (q) => searchAll(q, { langs: LANGS });

describe('search on captured TMDB data', () => {
  it('puts the hot title first', async () => {
    const top = async (q) => label((await run(q))[0]);
    // Ramayana: Rise of a Legend (2026): popularity 104, 103 votes. The
    // exact-title Ramayana (1942, Japanese) has 2 votes.
    expect(await top('ramayana')).toBe('Ramayana: Rise of a Legend (2026, hi, movie)');
    expect(await top('rāmāyaṇa')).toBe('Ramayana: Rise of a Legend (2026, hi, movie)');
    expect(await top('rrr')).toBe('RRR (2022, te, movie)');
    expect(await top('pushpa')).toMatch(/^Pushpa/);
    expect(await top('pushpa 2')).toBe('Pushpa 2 - The Rule (2024, te, movie)');
    expect(await top('dhootha')).toBe('Dhootha (2023, te, tv)');
    expect(await top('inception')).toBe('Inception (2010, en, movie)');
    expect(await top('inceptoin')).toBe('Inception (2010, en, movie)');
    expect(await top('baahu')).toBe('Bāhubali: The Beginning (2015, te, movie)');
    expect(await top('kalki')).toBe('Kalki 2898-AD (2024, te, movie)');
    expect(await top('హనుమాన్')).toBe('Hanu-Man (2024, te, movie)');
  });

  it('keeps unrelated loose matches out', async () => {
    const titles = (await run('dhootha')).map(t => t.title);
    expect(titles).toEqual(['Dhootha']);
    const rrr = (await run('rrr')).slice(0, 5).map(t => t.title);
    expect(rrr.every(t => /^rrr/i.test(t))).toBe(true);
  });

  it('prabhas: the star leads, his films follow, the undated namesake title does not lead', async () => {
    const { titles, people } = await searchRanked('prabhas', { langs: LANGS });
    const merged = mergeRanked(titles, people);
    expect(label(merged[0])).toBe('Prabhas (?, undefined, person)');
    expect(merged[0].tmdbId).toBe(237045);
    expect(merged[0].knownFor).toBe('Acting');
    expect(merged[0].knownForTitles.map(t => t.title)).toEqual(['Bāhubali: The Beginning', 'Bāhubali 2: The Conclusion']);
    expect(merged.slice(1, 4).map(t => t.title)).toEqual(['Bāhubali: The Beginning', 'Bāhubali 2: The Conclusion', 'Salaar: Part 1 - Ceasefire']);
    // "Prabhas" (en, no date, 0 votes) is a placeholder: below every lead film.
    const namesake = merged.findIndex(t => t.tmdbId === 660795);
    expect(namesake).toBeGreaterThan(3);
    // Namesakes are People, never the top result.
    expect(people.filter(p => p.rank !== 0).map(p => p.name)).toContain('Prabhas Sreenu');
  });

  it('/api/search adds people beside titles; titles stay titles only for older clients', async () => {
    const { GET } = await import('../app/api/search/route');
    const res = await GET(new Request('http://x/api/search?q=prabhas&langs=te,ta,hi,ml,kn'));
    const body = await res.json();
    expect(body.status).toBe('success');
    expect(body.titles.every(t => t.mediaType === 'movie' || t.mediaType === 'tv')).toBe(true);
    expect(body.titles[0].title).toBe('Bāhubali: The Beginning');
    expect(body.people[0]).toMatchObject({ tmdbId: 237045, mediaType: 'person', name: 'Prabhas', rank: 0,
      knownFor: 'Acting', profile: expect.stringMatching(/^\/.+\.jpg$/) });
    expect(body.people[0].knownForTitles).toHaveLength(2);
  });

  it('the no-date, no-vote penalty spares announced sequels with an audience', async () => {
    const at = async (q, re) => (await run(q)).findIndex(t => re.test(t.title)) + 1;
    // Popularity 2.67 and 0.51: above the 0.3 gate, so no penalty.
    expect(await at('kalki', /Kalki 2898-AD: Part 2/)).toBe(10);
    expect(await at('హనుమాన్', /^Jai Hanuman/)).toBe(3);
  });

  it('a title query never puts a person first', async () => {
    for (const q of SEARCH_QUERIES.filter(x => x !== 'prabhas')) {
      const { people } = await searchRanked(q, { langs: LANGS });
      expect(people.every(p => p.rank > 0), q).toBe(true);
    }
  });

  it('matches the committed ranked order the APK is tested against', async () => {
    const actual = {};
    for (const q of SEARCH_QUERIES) actual[q] = await searchRanked(q, { langs: LANGS });
    if (process.env.UPDATE_SEARCH_FIXTURE) {
      fs.writeFileSync(RANKED, `${JSON.stringify({ capturedAt: '2026-12-20', langs: LANGS, queries: actual }, null, 1)}\n`);
    }
    const expected = JSON.parse(fs.readFileSync(RANKED, 'utf8')).queries;
    for (const q of SEARCH_QUERIES) {
      expect(actual[q].titles.map(label), q).toEqual(expected[q].titles.map(label));
      expect(actual[q].people.map(p => `${p.rank} ${p.name}`), q).toEqual((expected[q].people || []).map(p => `${p.rank} ${p.name}`));
    }
  });
});

describe('person matches', () => {
  const person = (id, name, popularity, known, profile = '/p.jpg') => ({ id, media_type: 'person', name, popularity,
    profile_path: profile, known_for_department: 'Acting',
    known_for: known.map(([title, votes], i) => ({ id: id * 10 + i, media_type: 'movie', title, vote_count: votes })) });

  it('adds known_for titles only for a well-known exact name, best known first', () => {
    const people = [person(1, 'Prabhas', 2.5, [['Salaar: Part 1 - Ceasefire', 135], ['Bāhubali: The Beginning', 1005]]),
      person(2, 'Kalki Koechlin', 5, [['Zindagi Na Milegi Dobara', 900]]), person(3, 'Prabhas', 0.1, [['Other', 3]])];
    expect(personTitles(people, prepQuery('prabhas')).map(t => t.title)).toEqual(['Bāhubali: The Beginning', 'Salaar: Part 1 - Ceasefire']);
    expect(personTitles(people, prepQuery('kalki'))).toEqual([]);
  });

  it('a namesake with no famous title or no photo never leads', () => {
    const minor = [person(4, 'Prabhas', 0.86, [['Lucky Baskhar', 119]])];
    expect(personEntries(minor, prepQuery('prabhas')).some(e => e.lead)).toBe(false);
    const fewVotes = [person(6, 'Prabhas', 3, [['Small Film', 40]])];
    expect(personEntries(fewVotes, prepQuery('prabhas')).some(e => e.lead)).toBe(false);
    const telugu = [person(7, 'Mahesh Babu', 1.7, [['1: Nenokkadine', 110], ['Athadu', 85]])];
    expect(personTitles(telugu, prepQuery('mahesh babu')).map(t => t.title)).toEqual(['1: Nenokkadine', 'Athadu']);
    expect(personEntries(minor, prepQuery('prabhas')).some(e => e.lead)).toBe(false);
    const noPhoto = [person(5, 'Prabhas', 3, [['Big Film', 1000]], null)];
    expect(personEntries(noPhoto, prepQuery('prabhas')).some(e => e.lead)).toBe(false);
  });
});
