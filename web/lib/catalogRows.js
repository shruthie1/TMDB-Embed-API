import { trendingIndia, trendingGlobal, trendingSeriesGlobal, recentlyAdded,
  languageRow, ottSeries, genreRow, comingSoon } from './catalog';
import { PREF_LANGS } from './prefs';

const LANG_CODES = new Set(PREF_LANGS.map(l => l.code));
const GENRE_IDS = new Set([28, 53, 35, 10749, 10751]);

export async function buildHomeRow(kind, langs, { limit = 30 } = {}) {
  // Legacy kinds remain compatible; both are popularity pools, not charts.
  if (kind === 'top10') return trendingIndia({ langs, limit });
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

