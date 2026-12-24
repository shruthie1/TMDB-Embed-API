import { PREFERRED_LANGUAGE, rankSources, sourceTier } from '../backend';
import { audioLanguageKey } from './languageSources';
import { deadKey } from './deadSources';

// A row without the preferred language (Telugu) started before a Telugu row
// existed. 656908 (2026-12-19): the first answer held Russian and Hindi rows
// only; MultiMovies' Telugu row came with ?full=1, and onMore "never touches
// stream", so Russian kept playing. Rule: switch ONCE to the best Telugu row,
// keeping the position, while the film is still in its first
// LATE_SWITCH_WINDOW_S seconds. Never when the viewer picked the server or the
// audio track by hand, never twice per title.

/** Position (s) under which a late Telugu row may still replace the playing one. */
export const LATE_SWITCH_WINDOW_S = 60;

/**
 * true: the row offers the preferred language. false: the row names its
 * languages and the preferred one is not among them. null: no languages known
 * (an untagged row may well be Telugu; it is never switched away from).
 */
export function preferredState(src, preferred = PREFERRED_LANGUAGE) {
  if (!src) return null;
  if (src.hybrid) return true;
  const langs = [...(src.languages || []), ...(src.audioLanguages || [])].filter(Boolean);
  if (!langs.length) return null;
  const want = audioLanguageKey(preferred);
  return langs.some((l) => audioLanguageKey(l) === want);
}

/**
 * The row to switch to, or null. Pure.
 * `dead`: the session's dead-row set (lib/player/deadSources.js).
 */
export function lateTeluguTarget({ sources = [], playingId = null, positionS = 0, used = false,
  viewerChose = false, switching = false, dead = new Set() } = {}) {
  if (used || viewerChose || switching || playingId == null) return null;
  if (!(Number(positionS) < LATE_SWITCH_WINDOW_S)) return null;
  const playing = sources.find((s) => s.id === playingId);
  if (!playing || preferredState(playing) !== false) return null;
  // A lengthSuspect row (server) never replaces a playing row by itself.
  const candidates = sources.filter((s) => s.id !== playingId && s.masterUrl && !s.unsupported && !s.lengthSuspect
    && sourceTier(s) <= 2 && !dead.has(deadKey(s)));
  return rankSources(candidates)[0] || null;
}
