import { trendingIndia, trendingIndiaPool, trendingGlobal, trendingSeriesGlobal, recentlyAdded,
  languageRow, ottSeries, genreRow, comingSoon } from './catalog';
import { PREF_LANGS } from './prefs';
import { getRowsSignal, rankBySignal } from './rowsSignal';

const LANG_CODES = new Set(PREF_LANGS.map(l => l.code));
const GENRE_IDS = new Set([28, 53, 35, 10749, 10751]);

// Cache life of a top10 answer, in seconds. Ranked: the signal rebuilds every
// 10 minutes. Unranked (signal down, slow or empty): 60 s, the signal's own
// retry time, so one 1.5 s miss does not hide the ranking for 10 minutes (review M2).
export const TOP10_TTL_SEC = 600;
export const TOP10_UNRANKED_TTL_SEC = 60;

/**
 * `info`, when given, receives `ttlSec` for rows whose cache life depends on
 * the build (top10: ranked or not). Other rows leave it unset.
 */
export async function buildHomeRow(kind, langs, { limit = 30, info } = {}) {
  // Legacy kinds remain compatible; both are popularity pools, not charts.
  // top10: the popularity pool re-ranked by what played well here in the
  // viewer's languages. No signal (API down, slow, empty) = today's order.
  if (kind === 'top10') {
    const [pool, signal] = await Promise.all([trendingIndiaPool({ langs }), getRowsSignal()]);
    if (info) info.ttlSec = signal ? TOP10_TTL_SEC : TOP10_UNRANKED_TTL_SEC;
    return rankBySignal(pool, signal, langs).slice(0, limit);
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

