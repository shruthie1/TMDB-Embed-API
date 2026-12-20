import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { searchAll, personTitles } from '../lib/catalog';
import { prepQuery } from '../lib/searchRank';
import { replaySearchFixture, SEARCH_QUERIES, label } from './searchFixtures';

/**
 * Ranking against TMDB responses captured on 2026-12-20. The ranked output
 * is committed as ranked-2026-12-20.json, the /api/search `titles` body per
 * query. The APK test SearchRankParityTest reads the same file, so web and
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

  it('matches the committed ranked order the APK is tested against', async () => {
    const actual = {};
    for (const q of SEARCH_QUERIES) actual[q] = { titles: await run(q) };
    if (process.env.UPDATE_SEARCH_FIXTURE) {
      fs.writeFileSync(RANKED, `${JSON.stringify({ capturedAt: '2026-12-20', langs: LANGS, queries: actual }, null, 1)}\n`);
    }
    const expected = JSON.parse(fs.readFileSync(RANKED, 'utf8')).queries;
    for (const q of SEARCH_QUERIES) {
      expect(actual[q].titles.map(label), q).toEqual(expected[q].titles.map(label));
    }
  });
});

describe('person matches', () => {
  const person = (name, popularity, known) => ({ media_type: 'person', name, popularity,
    known_for: known.map((title, i) => ({ id: i + 1, media_type: 'movie', title })) });

  it('adds known_for titles only for a well-known exact name', () => {
    const people = [person('Prabhas', 9, ['Salaar: Part 1 - Ceasefire']),
      person('Kalki Koechlin', 5, ['Zindagi Na Milegi Dobara']), person('Prabhas', 0.1, ['Other'])];
    expect(personTitles(people, prepQuery('prabhas')).map(t => t.title)).toEqual(['Salaar: Part 1 - Ceasefire']);
    expect(personTitles(people, prepQuery('kalki'))).toEqual([]);
  });
});
