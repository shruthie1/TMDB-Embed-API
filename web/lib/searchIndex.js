import data from './data/search-index.json';
import { prepName, prepQuery, matchTier, TIER } from './searchRank';

/**
 * In-memory index of popular Indian titles (te, ta, hi, ml, kn) plus about
 * 600 well-known English films and series (2026-12-25), built by
 * scripts/build-search-index.mjs and committed. Loaded once per server
 * process; a lookup is a synchronous scan of ~3,500 prepared names.
 */
let records = null;

function load() {
  if (records) return records;
  const f = Object.fromEntries(data.fields.map((name, i) => [name, i]));
  records = data.rows.map(r => {
    const tv = r[f.tv] === 1;
    const title = r[f.title];
    const orig = r[f.original_title] || '';
    const year = r[f.year] || 0;
    const date = year ? `${year}-01-01` : '';
    return {
      // TMDB /search/multi shape, so index hits and live hits merge as one.
      m: {
        id: r[f.id], media_type: tv ? 'tv' : 'movie',
        ...(tv ? { name: title, original_name: orig || title, first_air_date: date }
               : { title, original_title: orig || title, release_date: date }),
        original_language: r[f.original_language],
        popularity: r[f.popularity], vote_count: r[f.vote_count],
        vote_average: r[f.vote_average], poster_path: r[f.poster_path] || null,
        __index: true,
      },
      names: [prepName(title), ...(orig ? [prepName(orig)] : [])],
    };
  });
  return records;
}

export const indexBuiltAt = () => data.builtAt;
export const indexSize = () => load().length;

/** Index hits for a query: [{ m, tier }], unsorted. */
export function lookupIndex(q) {
  const pq = prepQuery(q);
  if (!pq.n) return [];
  const out = [];
  for (const rec of load()) {
    let tier = 0;
    for (const pn of rec.names) tier = Math.max(tier, matchTier(pq, pn));
    // An English row needs more than a typo match: "pushpa" read as a typo of
    // "Pulp Fiction". English typos still reach TMDB's own search.
    if (tier > 0 && !(rec.m.original_language === 'en' && tier <= TIER.TYPO)) out.push({ m: rec.m, tier });
  }
  return out;
}

let movieById = null;

/** The index's movie record (TMDB shape) for a TMDB movie id, or null. */
export function indexRecord(id) {
  if (!movieById) movieById = new Map(load().filter(r => r.m.media_type === 'movie').map(r => [r.m.id, r.m]));
  return movieById.get(id) || null;
}

/**
 * Index titles for a query of filters only ("telugu movies 2022"): every
 * title of that language, year and type, as [{ m, tier }]. Ranking orders
 * them by audience.
 */
export function browseIndex({ lang = '', year = 0, type = '' } = {}, tier = 0.9) {
  return load().filter(({ m }) => (!lang || m.original_language === lang)
    && (!type || m.media_type === type)
    && (!year || Number(String(m.release_date || m.first_air_date || '').slice(0, 4)) === year))
    .map(({ m }) => ({ m, tier }));
}
