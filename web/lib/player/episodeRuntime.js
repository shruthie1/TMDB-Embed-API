// The runtime one play is checked against (runtime check, success report,
// subtitle picker): the episode's own runtime, then the series runtime, then
// unknown. Same order as the APK (Vms.kt `e.runtimeMin ?: t.runtimeMin`).
// The series runtime alone rejected any episode under 82% of it as the wrong
// title, and dropped subtitle files cut for the real episode length.
import { useEffect, useState } from 'react';
import { abortReason } from '../abortReason';

const positive = (n) => (Number(n) > 0 ? Number(n) : null);

/**
 * { runtimeMin, final } for this play. `final` says a null runtime is really
 * absent, not late (lib/player/runtimeCheck.js confirmVerdict).
 *   lookup       'pending' | 'done' | 'failed': the episode lookup (tv only).
 *   recordFinal  the full title record is in (title page `full`).
 * While the episode lookup is pending nothing is known: using the series
 * runtime then would reject a short episode before its own runtime lands.
 */
export function playRuntime({ mediaType, seriesRuntimeMin = null, episodeRuntimeMin = null,
                              lookup = 'pending', recordFinal = false } = {}) {
  const series = positive(seriesRuntimeMin);
  if (mediaType !== 'tv') return { runtimeMin: series, final: Boolean(recordFinal) };
  if (lookup === 'pending') return { runtimeMin: null, final: false };
  const ep = positive(episodeRuntimeMin);
  if (ep) return { runtimeMin: ep, final: true };
  return { runtimeMin: series, final: Boolean(recordFinal) };
}

/** The episode's runtime from a /api/season answer, or null. */
export function episodeRuntimeFrom(answer, episode) {
  const ep = (answer?.episodes || []).find((e) => Number(e.episode) === Number(episode));
  return positive(ep?.runtimeMin);
}

export const seasonKey = (tmdbId, season, episode) => `${tmdbId}:${season}:${episode}`;

// The lookup's bound. A hung /api/season left `lookup` 'pending' for good, so
// the play never confirmed and the runtime check never ran. The route's own
// TMDB fetch gives up at 9 s (lib/catalog.js j()); this allows that plus 1 s.
// Measured 2026-12-24 on :3200: 1.05 s cold, 0.01 s warm. A timeout is a
// failed lookup: the series runtime, as for any other failure.
export const SEASON_TIMEOUT_MS = 10000;

// One request per season per page load (the next-episode lookup asks too).
const seasons = new Map();
export function fetchSeason(tmdbId, season, { fetchImpl = (...a) => fetch(...a), timeoutMs = SEASON_TIMEOUT_MS } = {}) {
  const k = `${tmdbId}:${season}`;
  if (!seasons.has(k)) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(abortReason(`season lookup timeout after ${timeoutMs}ms`)), timeoutMs);
    const p = Promise.resolve()
      .then(() => fetchImpl(`/api/season/${tmdbId}/${season}`, { signal: c.signal }))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`season ${r.status}`))))
      .catch((e) => { seasons.delete(k); throw e; })
      .finally(() => clearTimeout(t));
    seasons.set(k, p);
  }
  return seasons.get(k);
}

/**
 * { runtimeMin, lookup } for the episode playing. Keyed by title, season and
 * episode: a next episode or auto-advance reads 'pending' on its first render,
 * never the previous episode's runtime.
 */
export function useEpisodeRuntime({ mediaType, tmdbId, season = 0, episode = 0 }) {
  const isTv = mediaType === 'tv' && Number(season) > 0 && Number(episode) > 0;
  const key = seasonKey(tmdbId, season, episode);
  const [state, setState] = useState({ key: null, runtimeMin: null, lookup: 'pending' });
  useEffect(() => {
    if (!isTv) return undefined;
    let alive = true;
    fetchSeason(tmdbId, season)
      .then((d) => { if (alive) setState({ key, runtimeMin: episodeRuntimeFrom(d, episode), lookup: 'done' }); })
      .catch(() => { if (alive) setState({ key, runtimeMin: null, lookup: 'failed' }); });
    return () => { alive = false; };
  }, [isTv, key, tmdbId, season, episode]);
  if (!isTv) return { runtimeMin: null, lookup: 'done' };
  return state.key === key ? { runtimeMin: state.runtimeMin, lookup: state.lookup }
                           : { runtimeMin: null, lookup: 'pending' };
}
