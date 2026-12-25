import { describe, it, expect } from 'vitest';
import { matchTier, prepName, prepQuery, rankScore, heat, rankCandidates, TIER } from '../lib/searchRank';
import { lookupIndex, indexSize } from '../lib/searchIndex';

const tier = (q, name) => matchTier(prepQuery(q), prepName(name));

describe('matchTier', () => {
  it('orders exact, title prefix, then inner word prefix', () => {
    expect(tier('rrr', 'RRR')).toBe(TIER.EXACT);
    expect(tier('push', 'Pushpa: The Rise')).toBe(TIER.PREFIX);
    expect(tier('og', 'They Call Him OG')).toBe(TIER.WORD_PREFIX);
  });

  it('matches loose romanisation through the skeleton', () => {
    expect(tier('bahubali', 'Bāhubali: The Beginning')).toBe(TIER.PREFIX);
    expect(tier('bahubali', 'Baahubali 2')).toBe(TIER.SKEL_PREFIX);
    expect(tier('salar', 'Salaar: Part 1 - Ceasefire')).toBe(TIER.SKEL_PREFIX);
    expect(tier('puspa', 'Pushpa 2 - The Rule')).toBe(TIER.SKEL_PREFIX);
  });

  it('allows one typo against a whole word', () => {
    expect(tier('kalky', 'Kalki 2898-AD')).toBe(TIER.TYPO);
    // Same consonants beat a typo: "devra" must lead with Devara (spec 2026-12-25).
    expect(tier('devra', 'Devara: Part 1')).toBe(TIER.CONS_PREFIX);
    expect(tier('manjumal', 'Manjummel Boys')).toBe(TIER.CONS_PREFIX);
  });

  it('does not treat a one-edit prefix of a longer word as a typo', () => {
    // "ramam" vs "ramay..." pulled Ramayana above Sita Ramam.
    expect(tier('ramam', 'Ramayana: Rise of a Legend')).toBe(0);
    expect(tier('ramam', 'Sita Ramam')).toBe(TIER.WORD_PREFIX);
  });

  it('matches titles written in Telugu instead of discarding the query', () => {
    expect(tier('హనుమాన్', 'హనుమాన్')).toBe(TIER.EXACT);
    expect(tier('హను', 'హనుమాన్')).toBe(TIER.PREFIX);
  });

  it('ignores punctuation, diacritics and a final schwa', () => {
    expect(tier('hanuman', 'Hanu-Man')).toBe(TIER.COMPACT_EXACT);
    expect(tier('హనుమాన్', 'హను-మాన్')).toBe(TIER.COMPACT_EXACT);
    expect(tier('rāmāyaṇa', 'Ramayana')).toBe(TIER.EXACT);
    expect(tier('ramayana', 'Ramayan')).toBe(TIER.SKEL_EXACT);
    expect(tier('baahu', 'Bāhubali: The Beginning')).toBe(TIER.SKEL_PREFIX);
  });

  it('does not match on short or loose skeletons', () => {
    // "rrr" is the skeleton "r"; "dhootha" is "duta", one edit from Duty.
    expect(tier('rrr', 'Ranabaali')).toBe(0);
    expect(tier('dhootha', 'Officer on Duty')).toBe(0);
    expect(tier('dhootha', 'Butta Bomma')).toBe(0);
  });

  it('rejects unrelated titles', () => {
    expect(tier('pushpa', 'Interstellar')).toBe(0);
    expect(tier('kan', '')).toBe(0);
  });
});

describe('rankScore', () => {
  it('honors the full ordered language preference list within a relevance band', () => {
    const langs = ['te', 'ta', 'hi', 'ml', 'kn'];
    const score = lang => rankScore({ tier: TIER.PREFIX, lang }, langs);
    expect(score('te')).toBeGreaterThan(score('ta'));
    expect(score('ta')).toBeGreaterThan(score('hi'));
    expect(score('kn')).toBeGreaterThan(score('en'));
  });

  const now = Date.UTC(2026, 11, 20);
  it('lets a hot prefix overtake an obscure exact title', () => {
    // Live TMDB 2026-12-20: Ramayana (1942, 2 votes) vs Ramayana: Rise of a Legend.
    const obscure = rankScore({ tier: TIER.EXACT, lang: 'ja', votes: 2, popularity: 0.65, year: 1942 }, [], now);
    const hot = rankScore({ tier: TIER.PREFIX, lang: 'hi', votes: 103, popularity: 104, year: 2026 }, [], now);
    expect(hot).toBeGreaterThan(obscure);
  });
  it('keeps an exact title with a real audience ahead of a prefix', () => {
    const exact = rankScore({ tier: TIER.EXACT, lang: 'en', votes: 2500, popularity: 6, year: 2009 }, ['te'], now);
    const prefix = rankScore({ tier: TIER.PREFIX, lang: 'te', votes: 215, popularity: 2, year: 2021 }, ['te'], now);
    expect(exact).toBeGreaterThan(prefix);
  });
  it('never lets a typo hit beat an exact title, however popular', () => {
    const exact = rankScore({ tier: TIER.EXACT, lang: 'en', votes: 0, year: 1990 }, ['te'], now);
    const typo = rankScore({ tier: TIER.TYPO, lang: 'te', votes: 1e9, popularity: 1e9, year: 2026 }, ['te'], now);
    expect(exact).toBeGreaterThan(typo);
  });
  it('does not trust a popularity spike without votes, except for new titles', () => {
    // Pushpa Impossible: popularity 45 on 1 vote.
    expect(heat({ votes: 1, popularity: 45, year: 2022 }, now))
      .toBeLessThan(heat({ votes: 178, popularity: 3.1, year: 2024 }, now));
    expect(heat({ votes: 0, popularity: 45, year: 2027 }, now)).toBeGreaterThan(0.3);
  });
  it('demotes unrated old titles and adult titles', () => {
    const rated = rankScore({ tier: TIER.EXACT, votes: 1, year: 1976 }, [], now);
    expect(rankScore({ tier: TIER.EXACT, votes: 0, year: 1976 }, [], now)).toBeLessThan(rated);
    expect(rankScore({ tier: TIER.EXACT, votes: 0, year: 2027 }, [], now))
      .toBeGreaterThan(rankScore({ tier: TIER.EXACT, votes: 0, year: 1976 }, [], now));
    expect(rankScore({ tier: TIER.EXACT, votes: 1, year: 1976, adult: true }, [], now)).toBeLessThan(rated - 50);
  });

  const base = { votes: 500, popularity: 10, year: 2024 };
  it('lets a preferred-language prefix beat a same-tier foreign title', () => {
    const te = rankScore({ ...base, tier: TIER.PREFIX, lang: 'te' }, ['te']);
    const en = rankScore({ ...base, tier: TIER.PREFIX, lang: 'en', votes: 5000 }, ['te']);
    expect(te).toBeGreaterThan(en);
  });
  it('still lets a far better match win over the language boost', () => {
    const exactEn = rankScore({ ...base, tier: TIER.EXACT, lang: 'en' }, ['te']);
    const typoTe = rankScore({ ...base, tier: TIER.TYPO, lang: 'te' }, ['te']);
    expect(exactEn).toBeGreaterThan(typoTe);
  });
});

describe('search index', () => {
  it('loads the committed index', () => {
    expect(indexSize()).toBeGreaterThan(1000);
  });
  it('finds Pushpa, Salaar and Kalki from short prefixes', () => {
    const titles = (q) => lookupIndex(q).map(x => x.m.title || x.m.name);
    expect(titles('pu').some(t => /^Pushpa/.test(t))).toBe(true);
    expect(titles('sala').some(t => /^Salaar/.test(t))).toBe(true);
    expect(titles('kalk').some(t => /^Kalki 2898/.test(t))).toBe(true);
  });
  // 'rrr' is not here: the local index misses it and the TMDB half of
  // searchAll supplies it (rank 1 on /api/search).
  // Ranked as search ranks them: raw index order is popularity only, and a
  // refresh (2026-12-21) put Kantara sixth there while it ranks third.
  it('ranks every prefix query target in the top five', () => {
    const top5 = (q) => rankCandidates(lookupIndex(q), { langs: ['te', 'ta', 'hi', 'ml', 'kn'] })
      .slice(0, 5).map(x => x.m.title || x.m.name);
    for (const [q, re] of [['pu', /^Pushpa/], ['push', /^Pushpa/], ['kal', /^Kalki 2898/],
      ['dev', /^Devara/], ['sal', /^Salaar/], ['bah', /^Baahubali|^Bāhubali/],
      ['manjum', /^Manjummel/], ['kan', /^Kantara/]]) {
      expect(top5(q).some(t => re.test(t)), `${q} -> ${top5(q).join(' | ')}`).toBe(true);
    }
  });
  it('finds the title through a one-letter typo or loose romanisation', () => {
    const top5 = (q) => lookupIndex(q).slice(0, 5).map(x => x.m.title || x.m.name);
    for (const [q, re] of [['puspa', /^Pushpa/], ['bahubali', /^Baahubali|^Bāhubali/],
      ['salar', /^Salaar/], ['kalky', /^Kalki/], ['devra', /^Devara/], ['manjumal', /^Manjummel/]]) {
      expect(top5(q).some(t => re.test(t)), `${q} -> ${top5(q).join(' | ')}`).toBe(true);
    }
  });
});
