import { skeleton, editDistance } from './fuzzy';

/**
 * Prefix-first ranking for search, built for how people type Indian titles:
 * a few letters ("pu", "sala"), loose romanisation ("bahubali") or one typo
 * ("kalky"). Pure functions, so ranking is testable without TMDB.
 *
 * Match tier is the primary band. Ordered language preferences, bounded
 * popularity/votes, and freshness break ties without displacing an exact
 * requested title. This deliberately replaces the former additive score
 * that could let a popular preferred-language prefix beat an exact title.
 */

export const TIER = {
  EXACT: 1, PREFIX: 0.9, WORD_PREFIX: 0.8, SKEL_PREFIX: 0.7,
  SKEL_WORD_PREFIX: 0.65, TYPO: 0.6,
};

/** Lowercase, fold diacritics, keep Unicode letters and numbers separated by one space. */
export function norm(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

/** Everything matchTier needs about one name, computed once. */
export function prepName(name) {
  const n = norm(name);
  const words = n ? n.split(' ') : [];
  const swords = words.map(w => skeleton(w)).filter(Boolean);
  return { n, words, sn: swords.join(' '), swords, cn: swords.join('') };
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
  if (pn.n.startsWith(pq.n)) return TIER.PREFIX;
  if (pn.n.includes(` ${pq.n}`)) return TIER.WORD_PREFIX;
  if (pq.sn) {
    if (pn.sn.startsWith(pq.sn)) return TIER.SKEL_PREFIX;
    if (pn.sn.includes(` ${pq.sn}`)) return TIER.SKEL_WORD_PREFIX;
  }
  // One typo, only for queries long enough that one edit is not most of it.
  // A one-word query is compared with WHOLE words: as a prefix test, "ramam"
  // is one edit from "ramay" and pulled Ramayana above Sita Ramam.
  if (pq.cq.length >= 4) {
    if (pq.swords.length > 1) {
      if (typoNear(pq.cq, pn.cn)) return TIER.TYPO;
    } else if (pn.swords.some(w => editDistance(pq.cq, w, 1) <= 1)) {
      return TIER.TYPO;
    }
  }
  return 0;
}

export function rankScore({ tier, lang, votes, popularity, year }, langs = []) {
  // Relevance bands dominate every secondary signal: an exact requested
  // title must stay ahead of a popular prefix in a preferred language.
  const index = langs.indexOf(lang);
  const language = index >= 0 ? 2 * (langs.length - index) / Math.max(1, langs.length) : 0;
  return 100 * tier + language
    + 0.25 * Math.min(5, Math.log10(1 + Math.max(0, votes || 0)))
    + 0.25 * Math.min(4, Math.log10(1 + Math.max(0, popularity || 0)))
    + ((year || 0) >= 2015 ? 0.1 : 0);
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
