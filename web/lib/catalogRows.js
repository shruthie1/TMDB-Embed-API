import { trendingIndia, trendingIndiaPool, trendingHero, trendingGlobal, trendingSeriesGlobal, recentlyAdded,
  languageRow, ottSeries, genreRow, comingSoon } from './catalog';
import { PREF_LANGS } from './prefs';
import { getRowsSignal, rankBySignal } from './rowsSignal';

const LANG_CODES = new Set(PREF_LANGS.map(l => l.code));
const GENRE_IDS = new Set([28, 53, 35, 10749, 10751]);
const ENGLISH = 'en';
// Rows that never take the viewer's languages: one language or worldwide.
const SINGLE_LANG_KIND = (kind) => kind === 'global' || kind === 'globalseries' || LANG_CODES.has(kind)
  || /^series-/.test(kind);
// English takes at most one row slot in this many.
export const ENGLISH_EVERY = 6;
// A row needs this many titles of its own before English joins: the highest
// `thin` limit on Home (genre rows, lib/homeRows.js), so English never lifts a
// hidden row into view.
export const ENGLISH_MIN_ROW = 6;

/**
 * English joins a row built from the other languages. Rules (2026-12-25,
 * reviewed the same day):
 * - one English title per six titles of the final row, counted from the
 *   real row, never from the limit: 30 titles take 5, 12 take 2, under
 *   ENGLISH_MIN_ROW take none;
 * - English sits at the end of each run of six (the start when English is
 *   ranked first), never in a block at the end;
 * - a full row: the first language's titles (Telugu by default) keep their
 *   exact slots, English takes a slot from the other languages and the last
 *   of those drops off;
 * - a short row: nothing drops. English goes in at its slot, or at the next
 *   slot in that run of six that is not the first language's, and the rest
 *   move down one.
 * English titles already in `main` stay where they are and count once.
 */
export function mixEnglish(main, english, langs, limit = 30) {
  const key = t => `${t.mediaType}-${t.tmdbId}`;
  const seen = new Set(main.map(key));
  const guests = [];
  for (const t of english) if (!seen.has(key(t))) { seen.add(key(t)); guests.push(t); }
  const row = main.slice(0, limit);
  if (!guests.length || row.length < ENGLISH_MIN_ROW) return main;
  const lead = langs[0] === ENGLISH;
  const first = lead ? null : langs[0];
  const isFirst = t => Boolean(first) && t.originalLang === first;
  const slot = g => (lead ? g * ENGLISH_EVERY : (g + 1) * ENGLISH_EVERY - 1);
  if (row.length < limit) {
    // n own titles and q English: q <= (n + q) / 6, so q = floor(n / 5).
    const quota = Math.min(guests.length, Math.floor(row.length / (ENGLISH_EVERY - 1)));
    const out = [...row];
    for (let g = 0; g < quota && out.length < limit; g++) {
      let at = slot(g);
      if (at >= out.length) break;
      const end = Math.min(out.length, at + ENGLISH_EVERY);
      for (let i = at; i < end; i++) if (!isFirst(out[i])) { at = i; break; }
      out.splice(at, 0, guests[g]);
    }
    return out;
  }
  const fixed = row.map(isFirst);
  const rest = row.filter((_, i) => !fixed[i]);
  const quota = Math.min(guests.length, Math.floor(limit / ENGLISH_EVERY));
  const out = [];
  let g = 0;
  for (let pos = 0; pos < limit; pos++) {
    if (fixed[pos]) { out.push(row[pos]); continue; }
    // English is due once its run of six reaches its slot (first or last).
    const due = g < quota && pos >= slot(g);
    if (due || (!rest.length && g < quota)) { out.push(guests[g++]); continue; }
    if (rest.length) out.push(rest.shift());
  }
  return out;
}

// Cache life of a top10 answer, in seconds. Ranked: the signal rebuilds every
// 10 minutes. Unranked (signal down, slow or empty): 60 s, the signal's own
// retry time, so one 1.5 s miss does not hide the ranking for 10 minutes (review M2).
export const TOP10_TTL_SEC = 600;
export const TOP10_UNRANKED_TTL_SEC = 60;
// The hero (TMDB trending today) lives 10 min, as do its trending pages
// (catalogResult upstreamTtlMs). Twelve titles leave spares for the client's
// backdrop and finished filters; it shows six (contract hero.count).
export const HERO_TTL_SEC = 600;
export const HERO_LIMIT = 12;

/**
 * `info`, when given, receives `ttlSec` for rows whose cache life depends on
 * the build (top10: ranked or not). Other rows leave it unset.
 */
export async function buildHomeRow(kind, langs, { limit = kind === 'hero' ? HERO_LIMIT : 30, info } = {}) {
  // English with other languages: asked on its own, because one combined
  // TMDB query sorted by popularity is mostly Hollywood and pushed the Indian
  // titles out of the pool. The other languages are asked exactly as before.
  const others = langs.filter(c => c !== ENGLISH);
  if (others.length && others.length < langs.length && !SINGLE_LANG_KIND(kind)) {
    const [main, english] = await Promise.all([
      buildRow(kind, others, { limit, info }), buildRow(kind, [ENGLISH], { limit, info })]);
    if (main === null) return null;
    return mixEnglish(main, english || [], langs, limit);
  }
  return buildRow(kind, langs, { limit, info });
}

async function buildRow(kind, langs, { limit, info }) {
  // Legacy kinds remain compatible; both are popularity pools, not charts.
  // top10: the popularity pool re-ranked by what played well here in the
  // viewer's languages. No signal (API down, slow, empty) = today's order.
  if (kind === 'top10') {
    const [pool, signal] = await Promise.all([trendingIndiaPool({ langs }), getRowsSignal()]);
    if (info) info.ttlSec = signal ? TOP10_TTL_SEC : TOP10_UNRANKED_TTL_SEC;
    return rankBySignal(pool, signal, langs).slice(0, limit);
  }
  if (kind === 'hero') {
    if (info) info.ttlSec = HERO_TTL_SEC;
    return trendingHero({ langs, limit });
  }
  if (kind === 'trending') return trendingIndia({ langs, limit });
  if (kind === 'upcoming') return comingSoon({ langs, limit });
  if (kind.startsWith('genre-') && GENRE_IDS.has(Number(kind.slice(6)))) {
    return genreRow(Number(kind.slice(6)), { langs, limit });
  }
  if (kind === 'global') return trendingGlobal({ limit });
  if (kind === 'globalseries') return trendingSeriesGlobal({ limit });
  if (kind === 'recent') return recentlyAdded({ langs, limit });
  // Kept for old clients: the combined series row, now OTT-only.
  if (kind === 'series') return ottSeries(langs, { limit });
  const [prefix, lang] = kind.includes('-') ? kind.split('-') : [null, kind];
  if (!LANG_CODES.has(lang)) return null;
  if (prefix === 'series') return ottSeries(lang, { limit });
  if (prefix === null) return languageRow(lang, { limit });
  return null;
}

