import { skeleton, editDistance } from './fuzzy';

/**
 * Search ranking, built for how people type Indian titles: a few letters
 * ("pu", "sala"), loose romanisation ("bahubali"), punctuation they skip
 * ("hanuman" for Hanu-Man) or one typo ("kalky"). Pure functions, so ranking
 * is testable without TMDB.
 *
 * score = 100 * match tier + min(CAP, heat + freshness) + language - penalties
 *
 * The tier is text match quality. The capped secondary part lets a popular
 * title overtake an obscure one up to about two tiers away (a hot prefix
 * beats a forgotten exact title: "ramayana" puts the 2026 film above a 1942
 * Japanese one), but never lets a typo hit beat an exact or prefix match.
 * An exact title that has a real audience still beats a prefix.
 */

const pos = (x) => Math.max(0, Number(x) || 0);

export const TIER = {
  EXACT: 1, COMPACT_EXACT: 0.97, SKEL_EXACT: 0.95, PREFIX: 0.9, SKEL_PREFIX: 0.88,
  WORD_PREFIX: 0.8, SKEL_WORD_PREFIX: 0.78, TYPO: 0.6, PERSON: 0.62,
};

/**
 * Weights of the secondary signals, in score points (one tier step is 10).
 * cap + lang + unrated = 38 stays under the 40-point gap from EXACT to TYPO.
 * undated: a title with no date, no votes AND popularity under 0.3 is a
 * placeholder entry ("Prabhas", en, popularity 0.009), so an exact one drops
 * below a prefix match (20 > 10). Announced sequels with no date keep their
 * place: Kalki 2898-AD: Part 2 (2.67) and Jai Hanuman (0.51), 2026-12-20.
 */
export const UNDATED_MAX_POP = 0.3;
export const WEIGHTS = {
  heat: 35, lang: 8, fresh: 4, cap: 22, unrated: 8, undated: 12, adult: 100,
};

/**
 * People. A person leads only when the query IS their name and they are well
 * known: popularity >= 1 and a best-known title with >= 50 votes. Measured
 * 2026-12-21: Prabhas 2.48 (Baahubali 1005 votes), Mahesh Babu 1.70 (1:
 * Nenokkadine 110; Telugu films get few TMDB votes). Namesakes stay below:
 * Prabhas Sreenu 0.86, Mahesh Babu P 0.36, the director Mahesh Babu 0.12.
 */
export const PERSON = { minPopularity: 1, minFameVotes: 50, minTier: TIER.WORD_PREFIX, max: 8 };

/** Vote count of a TMDB person's best-known title. */
export const fameVotes = (p) => Math.max(0, ...(p?.known_for || []).map(k => pos(k.vote_count)));

/** Well known enough to be the top result for an exact-name query. */
export const isWellKnown = (p) => !!p?.profile_path
  && pos(p.popularity) >= PERSON.minPopularity && fameVotes(p) >= PERSON.minFameVotes;

// Above any title: 100 * EXACT + cap + lang is the highest a title can score.
const LEAD = 100 * TIER.EXACT + WEIGHTS.cap + WEIGHTS.lang + 10;

/** Lowercase, fold diacritics, keep Unicode letters and numbers separated by one space. */
export function norm(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

// Final schwa: Ramayan/Ramayana and Mahabharat/Mahabharata are one title.
// Only on longer words, so short words keep their exact spelling.
const unschwa = (w) => (w.length >= 5 && w.endsWith('a') ? w.slice(0, -1) : w);

/** Everything matchTier needs about one name, computed once. */
export function prepName(name) {
  const n = norm(name);
  const words = n ? n.split(' ') : [];
  const swords = words.map(w => unschwa(skeleton(w))).filter(Boolean);
  // nc: the name with spaces and punctuation removed, in any script.
  // sl: skeleton length before the schwa fold, the typo-length guard.
  const sl = words.reduce((len, w) => len + skeleton(w).length, 0);
  return { n, words, nc: words.join(''), sn: swords.join(' '), swords, cn: swords.join(''), sl };
}

export function prepQuery(q) {
  const p = prepName(q);
  return { ...p, cq: p.cn };
}

function typoNear(cq, target) {
  for (const len of [cq.length, cq.length + 1]) {
    if (len > target.length) continue;
    if (editDistance(cq, target.slice(0, len), 1) <= 1) return true;
  }
  return false;
}

/** How well a query matches one prepared name, as a TIER value or 0. */
export function matchTier(pq, pn) {
  if (!pq.n || !pn.n) return 0;
  if (pn.n === pq.n) return TIER.EXACT;
  if (pn.nc === pq.nc) return TIER.COMPACT_EXACT;
  // Skeletons collapse doubles and vowels, so a short one says little:
  // "rrr" is the skeleton "r" and matched every title starting with R.
  const skel = pq.cn.length >= 3;
  if (skel && pn.sn === pq.sn) return TIER.SKEL_EXACT;
  if (pn.n.startsWith(pq.n) || pn.nc.startsWith(pq.nc)) return TIER.PREFIX;
  if (skel && pn.sn.startsWith(pq.sn)) return TIER.SKEL_PREFIX;
  if (pn.n.includes(` ${pq.n}`)) return TIER.WORD_PREFIX;
  if (skel && pn.sn.includes(` ${pq.sn}`)) return TIER.SKEL_WORD_PREFIX;
  // One typo, only for queries long enough that one edit is not most of it.
  // A one-word query is compared with WHOLE words: as a prefix test, "ramam"
  // is one edit from "ramay" and pulled Ramayana above Sita Ramam.
  // Skeletons drop vowels and aspiration, so a 4-letter skeleton is too
  // loose: "dhootha" (duta) matched Duty, Dubai and Butta Bomma.
  if (pq.sl >= 5) {
    if (pq.swords.length > 1) {
      if (typoNear(pq.cq, pn.cn)) return TIER.TYPO;
    } else if (pn.swords.some(w => editDistance(pq.cq, w, 1) <= 1)) {
      return TIER.TYPO;
    }
  }
  return 0;
}


/** New or upcoming: released this year or last year, or not out yet. */
export function isFresh(year, now = Date.now()) {
  return (year || 0) >= new Date(now).getUTCFullYear() - 1;
}

/**
 * 0..1 audience signal. Votes are the stable part. TMDB popularity spikes
 * on a handful of views (Pushpa Impossible: popularity 45 on 1 vote), so it
 * counts in proportion to votes, except for new and upcoming titles, which
 * have no votes yet by nature (Ramayana 2026: popularity 104).
 */
export function heat({ votes, popularity, year }, now = Date.now()) {
  const v = Math.min(1, Math.log10(1 + pos(votes)) / 3.5);
  let p = Math.min(1, Math.log10(1 + pos(popularity)) / 2);
  if (!isFresh(year, now)) p *= Math.min(1, (pos(votes) + 1) / 20);
  return 0.6 * v + 0.4 * p;
}

/** Language boost: the first preferred language gets the full weight. */
export function langBoost(lang, langs = []) {
  const index = langs.indexOf(lang);
  return index >= 0 ? WEIGHTS.lang * (langs.length - index) / Math.max(1, langs.length) : 0;
}

export function rankScore({ tier, lang, votes, popularity, year, adult }, langs = [], now = Date.now()) {
  const fresh = isFresh(year, now);
  // Language sits outside the cap: Telugu-first must hold among hot titles.
  const extra = WEIGHTS.heat * heat({ votes, popularity, year }, now) + (fresh ? WEIGHTS.fresh : 0);
  return 100 * tier + Math.min(WEIGHTS.cap, extra) + langBoost(lang, langs)
    - (!fresh && pos(votes) === 0 ? WEIGHTS.unrated : 0)
    - (!year && pos(votes) === 0 && pos(popularity) < UNDATED_MAX_POP ? WEIGHTS.undated : 0)
    - (adult ? WEIGHTS.adult : 0);
}

/**
 * Score of a person entry. The lead (exact name, well known) beats every
 * title; their best-known films (leadFilm 0, 1, ...) come right after it.
 * Any other person sits at the PERSON tier, below title matches, so the
 * People group follows Movies and Shows.
 */
function personScore(x) {
  if (x.lead) return LEAD;
  if (x.leadFilm != null) return LEAD - 1 - x.leadFilm * 0.1;
  const fame = Math.min(1, Math.log10(1 + fameVotes(x.m)) / 3.5);
  return 100 * Math.min(x.tier, TIER.PERSON) + 10 * fame;
}

/**
 * Order merged candidates [{ m, tier, lead?, leadFilm? }] (m in TMDB
 * /search/multi shape, people included as media_type 'person').
 * Ties keep TMDB's own order (m.__rank). Shared by web and, through
 * /api/search, by the APK, which shows this order unchanged.
 */
export function rankCandidates(entries, { langs = [], now = Date.now() } = {}) {
  return entries
    .filter(x => x.tier > 0)
    .map(x => ({
      ...x,
      score: x.lead || x.leadFilm != null || x.m.media_type === 'person' ? personScore(x) : rankScore({ tier: x.tier, lang: x.m.original_language, votes: x.m.vote_count,
        popularity: x.m.popularity, year: yearOf(x.m), adult: x.m.adult === true }, langs, now),
    }))
    .sort((a, b) => (b.score - a.score) || ((a.m.__rank ?? 999) - (b.m.__rank ?? 999)));
}

/** Best tier over a TMDB-shaped record's display and original titles. */
export function tierOf(pq, m) {
  const names = [m.title, m.name, m.original_title, m.original_name].filter(Boolean);
  let best = 0;
  for (const name of names) best = Math.max(best, matchTier(pq, prepName(name)));
  return best;
}

export const yearOf = (m) =>
  Number(String(m.release_date || m.first_air_date || '').slice(0, 4)) || 0;
