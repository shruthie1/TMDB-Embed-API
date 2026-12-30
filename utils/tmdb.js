const fetch = (...args) => import('node-fetch').then(m => m.default(...args));
const { getTmdbApiKey, tmdbError } = require('./tmdbKey');

const cache = {
  imdbByTmdb: new Map(),
  details: new Map(),
  searches: new Map(),
};
const TTL_MS = 6 * 60 * 60 * 1000;
function isFresh(entry) { return entry && (Date.now() - entry.ts) < TTL_MS; }

async function tmdbFetchJson(url) {
  const apiKey = getTmdbApiKey();
  if (!apiKey) throw new Error('TMDB_API_KEY missing');
  const sep = url.includes('?') ? '&' : '?';
  const full = `${url}${sep}api_key=${apiKey}`;
  // The error never holds `full` (its query carries the key): only safe text leaves here.
  let res;
  try { res = await fetch(full, { timeout: 15000 }); } catch (e) { throw tmdbError(e, apiKey); }
  if (!res.ok) throw Object.assign(new Error(`TMDB request failed ${res.status}`), { tmdbStatus: res.status });
  try { return await res.json(); } catch (e) { throw tmdbError(e, apiKey); }
}
async function getExternalIds(type, tmdbId) {
  const key = `${type}:${tmdbId}`;
  const cached = cache.imdbByTmdb.get(key);
  if (isFresh(cached)) return cached.data;
  const json = await tmdbFetchJson(`https://api.tmdb.org/3/${type}/${tmdbId}/external_ids`);
  cache.imdbByTmdb.set(key, { data: json, ts: Date.now() });
  return json;
}
// Film details carry their directors (append_to_response=credits, the same
// one request): lib/media/filmIdentity.js tells one film listed twice from
// another film of the same name. Only director ids are kept: credits are
// 7-42 KB per film (measured 2026-12-24), the cache holds them for 6 h.
function slimCredits(json) {
  if (!json || typeof json !== 'object' || !('credits' in json)) return json;
  const crew = json.credits && Array.isArray(json.credits.crew) ? json.credits.crew : [];
  return { ...json, credits: { crew: crew.filter((c) => c && c.job === 'Director').map((c) => ({ id: c.id, job: 'Director' })) } };
}
// TMDB can hold only an English title and a native-script original ("A STAR IN
// THE SKY" / "ఆకాశం లో ఒక తార", 1322273 on 2026-12-25), while catalogues list the
// romanised name, which sits in alternative_titles ("Aakasam Lo Oka Tara"). Only
// Latin names are kept, with their country (otherNames ranks by it); same one request.
const LATIN_NAME = /^[\x20-\x7e\u00c0-\u024f\u1e00-\u1eff\u2010-\u2019]+$/;
function slimAlternatives(json) {
  if (!json || typeof json !== 'object' || !('alternative_titles' in json)) return json;
  const list = json.alternative_titles && Array.isArray(json.alternative_titles.titles) ? json.alternative_titles.titles : [];
  return { ...json, alternative_titles: { titles: list.filter((t) => t && LATIN_NAME.test(t.title || '')).map((t) => ({ title: t.title, ...(t.iso_3166_1 ? { iso_3166_1: t.iso_3166_1 } : {}) })) } };
}
async function getDetails(type, tmdbId) {
  const key = `${type}:${tmdbId}:details`;
  const cached = cache.details.get(key);
  if (isFresh(cached)) return cached.data;
  const json = slimAlternatives(slimCredits(await tmdbFetchJson(`https://api.tmdb.org/3/${type}/${tmdbId}${type === 'movie' ? '?append_to_response=credits,alternative_titles' : ''}`)));
  cache.details.set(key, { data: json, ts: Date.now() });
  return json;
}
async function searchTitles(query, mediaType = 'all') {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const kind = mediaType === 'series' ? 'tv' : mediaType === 'movie' ? 'movie' : 'all';
  const cacheKey = `${kind}:${q.toLowerCase()}`;
  const cached = cache.searches.get(cacheKey);
  if (isFresh(cached)) return cached.data;
  const json = await tmdbFetchJson(`https://api.tmdb.org/3/search/multi?query=${encodeURIComponent(q)}&include_adult=false&language=en-US&page=1`);
  const results = (Array.isArray(json.results) ? json.results : [])
    .filter(item => (kind === 'all' ? ['movie', 'tv'].includes(item.media_type) : item.media_type === kind))
    .slice(0, 20)
    .map(item => ({
      id: item.id,
      mediaType: item.media_type === 'tv' ? 'series' : 'movie',
      title: item.title || item.name || 'Untitled',
      overview: item.overview || '',
      year: String(item.release_date || item.first_air_date || '').slice(0, 4),
      rating: Number(item.vote_average || 0).toFixed(1),
      poster: item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : null,
      backdrop: item.backdrop_path ? `https://image.tmdb.org/t/p/w780${item.backdrop_path}` : null,
    }));
  cache.searches.set(cacheKey, { data: results, ts: Date.now() });
  return results;
}
// Raw TMDB movie search, one page, optional primary release year. Cached like
// the rest (6 h). Used by lib/media/filmIdentity.js for same-name films.
async function searchMovies(query, { year = null } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const cacheKey = `movie-raw:${year || ''}:${q.toLowerCase()}`;
  const cached = cache.searches.get(cacheKey);
  if (isFresh(cached)) return cached.data;
  const y = Number(year) > 0 ? `&primary_release_year=${Number(year)}` : '';
  const json = await tmdbFetchJson(`https://api.tmdb.org/3/search/movie?query=${encodeURIComponent(q)}&include_adult=false&page=1${y}`);
  const results = (Array.isArray(json.results) ? json.results : []).map((r) => ({
    id: r.id, title: r.title || '', original_title: r.original_title || '', release_date: r.release_date || '',
    original_language: r.original_language || '', runtime: r.runtime,
  }));
  cache.searches.set(cacheKey, { data: results, ts: Date.now() });
  return results;
}
async function resolveImdbId(type, tmdbId) {
  try { const ext = await getExternalIds(type, tmdbId); return ext.imdb_id || null; } catch { return null; }
}
module.exports = { getExternalIds, getDetails, searchTitles, searchMovies, resolveImdbId, slimCredits, slimAlternatives };
