import { languageCandidates } from './languageSources';
import { PREFERRED_LANGUAGE } from '../backend';
import { fileKey, markDead, nextAlive } from './deadSources';
import { languageKey } from '../subtitles';
import { providerGroup, providerLabel } from '../providers';
import { PROVEN_NO_FRAME_MS } from './startRace';
import { noByteLimitMs } from './segmentLimit';

/**
 * One SOURCE switch, from the click to a decoded frame or a verdict of dead.
 *
 * Owner complaint (2026-11-20): switching to any server "doesn't respond for a
 * while, looks frozen". Two causes in the old flow:
 *   1. The overlay's landing poll watched the OLD stream. During a language
 *      pairing the old picture keeps playing while /hybrid/pair runs, so the
 *      poll saw the clock move and cleared the overlay after ~1s, and took the
 *      12s backstop with it. The click then looked like it did nothing.
 *   2. A provider that answered SOMETHING (a manifest, no frame) passed the
 *      12s "any sign of life" check and was never judged again.
 *
 * So the switch is judged only on the NEW stream (`attached`), with two
 * bounds:
 *   SWITCH_NO_LIFE_MS  new stream attached, but no manifest, no buffer, no
 *                      metadata: the origin is not
 *                      answering. 8s. A healthy proxied master answers in a
 *                      second or two (and a warmed one is in the proxy's
 *                      segment cache), while hls.js itself would sit up to
 *                      20s x 4 tries on a dead origin (hlsConfig.js
 *                      manifestLoadingTimeOut 20000, MaxRetry 3).
 *   SWITCH_HARD_MS     something arrived but no frame. 20s. First frames of
 *                      14-19s were measured on slow devices for streams that
 *                      then played (Player.jsx STARTUP_SWITCH_MS note), so a
 *                      live-but-slow server gets that long, and no longer.
 * The old flow waited 12s + 6s = 18s and then only showed an error.
 */
export const SWITCH_NO_LIFE_MS = 8000;
export const SWITCH_HARD_MS = 20000;
export const SWITCH_TICK_MS = 500;
/**
 * Bytes still arriving (a `progress` event within SWITCH_FLOW_GAP_MS) are life:
 * a progressive mp4 with a large moov (NetMirror bcdnxw: 7.3 MB) shows no
 * buffer, duration or readyState until all of it is in. Such a row waits up to
 * SWITCH_FLOWING_MAX_MS while bytes flow; once they stop, the normal cuts apply.
 */
export const SWITCH_FLOW_GAP_MS = 3000;
export const SWITCH_FLOWING_MAX_MS = 45000;

/**
 * True when a `progress` event arrived after `since` and within the last
 * SWITCH_FLOW_GAP_MS. Shared by the switch watchdog and the first-play startup
 * watchdog (useStartupSwitch).
 */
export function bytesFlowing({ since, lastProgressAt = 0, now = Date.now() }) {
  return lastProgressAt >= since && now - lastProgressAt < SWITCH_FLOW_GAP_MS;
}

/**
 * Any sign the new stream is alive. `videoWidth` is left out on purpose: the
 * element keeps the PREVIOUS source's dimensions after a failed attach
 * (measured on 1408162, videoWidth read 1722 with VaPlayer down).
 */
export function hasLife(v) {
  return Boolean(v && (
    v.buffered?.length > 0
    || (Number.isFinite(v.duration) && v.duration > 0)
    || v.readyState >= 2
  ));
}

/**
 * State: null, or { target, label, at, ctx, startedAt, streamKey, phase }.
 *   phase 'requested'  clicked; the new stream is not attached yet (a pairing
 *                      may still be running). The old picture may be playing.
 *   phase 'loading'    the new stream is attached; waiting for a frame.
 * Terminal verdicts are returned by tick(), and the state goes back to null.
 */
export function beginSourceSwitch({ target, label, at = 0, ctx = {}, streamKey = null, now = Date.now() }) {
  return {
    target, label: label || target?.provider || 'That server',
    at, ctx: { lang: ctx.lang || null, height: ctx.height || null, ...(ctx.strictLanguage ? { strictLanguage: true, ...(ctx.fallback ? { fallback: ctx.fallback } : {}) } : {}) },
    startedAt: now, streamKey, phase: 'requested',
  };
}

/**
 * One look at the switch. Returns { state, verdict } with verdict one of
 * 'wait' | 'landed' | 'dead'. `streamKey` is the stream on screen now; it
 * differs from the one at begin once the new stream is attached. `frames` is
 * true once the new stream fired `playing` or reached readyState >= 3.
 */
// `proven`: the target was PROVEN in the start race and is not the last
// playable row (caller decides). It is left at PROVEN_NO_FRAME_MS after it
// attached with no frame, bytes or not (RACE-SPEC.md, no repeats).
// `held`: the viewer paused, or play() was refused (autoplay blocked; iOS
// native HLS loads nothing until play). That time does not count toward any
// verdict here: the clock start moves forward by the held interval.
export function tickSourceSwitch(state, { streamKey, frames = false, alive = false, lastProgressAt = 0, now = Date.now(), proven = false, held = false }) {
  if (!state) return { state: null, verdict: 'wait' };
  const last = state.tickAt ?? now;
  state = held ? { ...state, startedAt: state.startedAt + (now - last), tickAt: now } : { ...state, tickAt: now };
  const attached = streamKey !== state.streamKey;
  const next = attached && state.phase === 'requested' ? { ...state, phase: 'loading' } : state;
  if (attached && frames) return { state: null, verdict: 'landed' };
  const elapsed = now - state.startedAt;
  // Before attach (a pairing still running on the backend) there is nothing
  // to look at yet, so only the hard cap applies.
  // A web-direct row is judged like any other: it has no proxy retry to wait
  // for (owner decision 2026-12-26).
  const flowing = attached && bytesFlowing({ since: state.startedAt, lastProgressAt, now });
  if (proven && attached && elapsed >= PROVEN_NO_FRAME_MS) return { state: null, verdict: 'dead' };
  // A server with its own segment limit (record segmentTimeoutMs) gets that
  // long for its first frame: max(SWITCH_HARD_MS, limit), as the app's hardMs.
  const hard = noByteLimitMs(state.target, SWITCH_HARD_MS);
  if (elapsed >= (flowing ? Math.max(SWITCH_FLOWING_MAX_MS, hard) : hard) || (attached && elapsed >= SWITCH_NO_LIFE_MS && !alive && !flowing)) {
    return { state: null, verdict: 'dead' };
  }
  return { state: next, verdict: 'wait' };
}

/**
 * Where to go after a switch failed: mark the target dead, then the next
 * alive row in the language that was playing AT THE CLICK. The context is
 * snapshotted then because a dead attach has no audio tracks, and reading the
 * live context would drop the language and let a Hindi row win on list order.
 * With no language known the preferred language (Telugu) leads.
 */
export function advanceTarget(sources, dead, failed, ctx = {}) {
  if (failed) markDead(dead, { id: failed.id ?? null, provider: failed.provider ?? null });
  return nextAlive(ctx.strictLanguage ? languageCandidates(sources, ctx.lang).filter(s => !s.unsupported) : sources, dead, {
    lang: ctx.lang || PREFERRED_LANGUAGE,
    height: ctx.height || null,
  });
}

/** The Server menu's group of a row (VideoMenu providerName): record group, row group, record label, provider. */
export function rowGroup(s) {
  return providerGroup(s?.provider) || s?.providerGroup || providerLabel(s?.provider) || s?.provider || null;
}

/**
 * A hand pick of `failed` was refused or failed before its frame: the picked server's own
 * next row (same menu group), alive, not refused, not unsupported, not the same file, in
 * the wanted language or untagged (never another language). Null when there is none.
 * 1322273 (2026-12-29): VidBolt and GD mirror Telugu rows refused every segment while the
 * same server's untagged 2160p row played. APK twin: PlayPolicy.sameServerNext.
 */
export function sameServerNext(sources, dead, failed, ctx = {}, groupOf = rowGroup) {
  if (!failed) return null;
  const group = groupOf(failed);
  const want = languageKey(ctx.lang || PREFERRED_LANGUAGE);
  const file = fileKey(failed);
  const pool = (sources || []).filter((s) => {
    if (!s || s === failed || (s.id != null && s.id === failed.id) || groupOf(s) !== group) return false;
    if (s.bytesRefused || s.race === 'refused' || s.unsupported || (file && fileKey(s) === file)) return false;
    const langs = (Array.isArray(s.languages) ? s.languages : []).filter(Boolean);
    return !langs.length || langs.some((l) => languageKey(l) === want);
  });
  const dead2 = new Set(dead || []);
  markDead(dead2, { id: failed.id ?? null, provider: failed.provider ?? null });
  return nextAlive(pool, dead2, { lang: ctx.lang || PREFERRED_LANGUAGE, height: ctx.height || null });
}

/**
 * A hand pick of a row already refused (server byte check, this play's start race, or
 * `isRefused`): the picked server's own next live row (sameServerNext) plays instead, so the
 * refused row is not tried again. Null when the pick is not refused or the server has no such
 * row: the pick plays as asked. APK twin: PlayPolicy.manualPick.
 */
export function refusedPickTarget(sources, dead, picked, ctx = {}, isRefused = undefined, groupOf = rowGroup) {
  if (!picked) return null;
  const refused = picked.bytesRefused || picked.race === 'refused' || (isRefused ? isRefused(picked) : false);
  return refused ? sameServerNext(sources, dead, picked, ctx, groupOf) : null;
}

// The advance copy lives in loadingModel.js, shared with the APK's
// LoadingModel.kt: "{from} didn't start. Trying {to}."
export { advanceNotice } from './loadingModel';
