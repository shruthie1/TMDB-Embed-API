import { languageKey } from '../subtitles';
import { RUNTIME_MIN_RATIO } from './runtimeCheck';

// What the server knows about a film's length (2026-12-24, APK PlayPolicy):
//   answer `sameNameFilm: true` another film with the same name exists within a
//                               year, or the lookup has not answered
//                               (`sameNameState` 'pending' or 'failed'): a
//                               shorter copy may be that film. 'none' only:
//                               a shorter copy plays as a shorter version.
//   row `durationSec`           the row's measured length; unknown when absent.
//   row `lengthSuspect: true`   sinks below every row (backend.js rankSources).
// Unknown lengths change nothing.

const langKey = languageKey;
const dur = (s) => (Number.isFinite(Number(s?.durationSec)) && Number(s.durationSec) > 0 ? Number(s.durationSec) : null);
const runtime = (m) => (Number(m) > 0 ? Number(m) : null);

/** The row's durationSec reaches 0.82 of the runtime. */
export function fullLengthKnown(s, runtimeMin) {
  const d = dur(s); const r = runtime(runtimeMin);
  return d != null && r != null && d / 60 >= r * RUNTIME_MIN_RATIO;
}

/** The row's durationSec is under 0.82 of the runtime. */
export function knownShort(s, runtimeMin) {
  const d = dur(s); const r = runtime(runtimeMin);
  return d != null && r != null && d / 60 < r * RUNTIME_MIN_RATIO;
}

/** Both rows name a common language. An untagged row has no known language. */
export function shareLanguage(a, b) {
  const mine = new Set((a?.languages || []).map(langKey).filter(Boolean));
  return (b?.languages || []).map(langKey).some((l) => l && mine.has(l));
}

/**
 * The title's sameNameFilm after an answer (backend answerFacts). Strict facts
 * ('found', 'pending', 'failed') set it; 'none' clears it, so a later answer
 * settles an earlier unknown; an answer with neither keeps it.
 */
export function nextSameNameFilm(prev, facts = {}) {
  if (facts?.sameNameFilm === true) return true;
  if (facts?.sameNameState === 'none') return false;
  return Boolean(prev);
}

/** The strict one-level rule applies: sameNameFilm, and not the viewer's own pick. */
export function strictLength({ sameNameFilm = false, pickedByHand = false } = {}) {
  return Boolean(sameNameFilm) && !pickedByHand;
}

const usable = (s) => s?.masterUrl && !s.lengthSuspect && !s.unsupported;

/**
 * The row a shorter version (lengthVerdict 'shorter') leaves for, or null:
 * an untried row of the same language whose durationSec is known full length.
 * `dead`: failed rows. `left`: rows already left for this reason (by the row
 * the play left, so a shorter row stays a fallback when the full one dies).
 */
export function shorterExit({ sources = [], playing = null, runtimeMin = null, dead = new Set(), left = new Set() } = {}) {
  if (!playing) return null;
  return sources.find((s) => usable(s) && s.id !== playing.id && !dead.has(s.id) && !left.has(s.id)
    && shareLanguage(playing, s) && fullLengthKnown(s, runtimeMin)) || null;
}

/**
 * First pick: when the top row is known short, the first same-language row
 * known full length goes ahead of it. Otherwise the order stands.
 */
export function preferFullLength(sources, runtimeMin) {
  if (!Array.isArray(sources) || sources.length < 2) return sources;
  const top = sources[0];
  if (!knownShort(top, runtimeMin)) return sources;
  const at = sources.findIndex((s, i) => i > 0 && usable(s) && shareLanguage(top, s) && fullLengthKnown(s, runtimeMin));
  if (at < 0) return sources;
  try { console.info(`[runtime] first pick: ${sources[at].provider} (full length) before ${top.provider} (known short)`); } catch { /* log only */ }
  return [sources[at], ...sources.slice(0, at), ...sources.slice(at + 1)];
}
