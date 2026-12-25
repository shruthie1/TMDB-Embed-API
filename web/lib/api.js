// Chitram API client.
//
// Metadata is served by Next.js route handlers; streams come from the local
// Express backend on API_ORIGIN (see lib/backend.js). There is no VM resolver
// any more - it was removed 2026-09-22 once useResolve was already importing
// resolveLive from lib/backend.js and nothing called the VM relay's
// resolveStreamLive.

import { abortReason, isAbort } from './abortReason';
import { takeEarly } from './earlyRows';
import { rememberLogo } from './logoBook';

export const IMG = 'https://image.tmdb.org/t/p';

/**
 * TMDB image url sized for the surface. The old rule was "never `original`".
 * Owner, 2026-11-21: the desktop/TV hero uses `original` (TMDB has no 1920
 * size; w1280 upscaled 1.5x on a 1920 screen). The browser scales it to the
 * element box. Keep `original` to that one hero element; cards use srcset.
 */
export function poster(path, size = 'w342') {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  return `${IMG}/${size}${path}`;
}

/** Card poster widths. The browser picks one from `sizes` and the screen DPR. */
export const POSTER_WIDTHS = [342, 500, 780];

/**
 * Card `sizes`, from globals.css: phones (<=559px) show a 3-column grid or a
 * 132px rail card (both about 33vw); TV rails are 290px; desktop rails are
 * 176px and grid cells up to about 200px.
 */
export const CARD_SIZES = '(max-width:559px) 34vw, (min-width:1700px) 290px, 200px';

/** srcset for a TMDB poster path; null for a full url (no other sizes exist). */
export function posterSrcSet(path) {
  if (!path || path.startsWith('http')) return null;
  return POSTER_WIDTHS.map(w => `${IMG}/w${w}${path} ${w}w`).join(', ');
}

/** Hero backdrop: phones w1280 (400 CSS px x3), wider screens `original`. */
export function heroBackdrop(path, narrow) {
  return poster(path, narrow ? 'w1280' : 'original');
}

/** Title logo (transparent png), w500. */
export function logoUrl(path) {
  return poster(path, 'w500');
}

/**
 * Every JSON call: a timeout (JSON_TIMEOUT_MS) and ONE retry (APK parity,
 * 2026-11-22). The phone hung 30 s on /api/title/.../full over a dead pooled
 * connection; a dead request now ends at ~10 s and the retry opens a fresh
 * one. Retried: a network error, our own timeout, 5xx and 429. Not retried: a
 * 4xx or a caller cancel. A timeout reports `timedOut: true` (never
 * `aborted`), so the page shows its retry state instead of hanging.
 *
 * `hedgeMs` (the title page): no answer after that long sends a second
 * request; the first ok answer wins and the other is aborted.
 */
export const JSON_TIMEOUT_MS = 10000;
export const TITLE_HEDGE_MS = 2500;

async function getJsonOnce(url, { timeoutMs, signal, force = false }) {
  const ctrl = new AbortController();
  let timedOut = false;
  // Always abort WITH a reason: a bare abort() reports as "signal is aborted
  // without reason" in Next's dev overlay even though the catch below handles
  // it. See lib/abortReason.js.
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(abortReason(`timeout after ${timeoutMs}ms`)); }, timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason ?? abortReason('caller cancelled'));
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const res = await fetch(url, { signal: ctrl.signal, ...(force ? { cache: 'reload' } : {}) });
    if (!res.ok) return { ok: false, status: res.status, body: await res.json().catch(() => null) };
    // age: the HTTP Age of an edge copy, in seconds (lib/homeCache deviceTimes).
    return { ok: true, status: res.status, body: await res.json(), age: Number(res.headers?.get?.('age')) || 0 };
  } catch (err) {
    if (timedOut) return { ok: false, status: 0, timedOut: true, error: `timeout after ${timeoutMs}ms` };
    // A caller cancel (unmount, a lost hedge) says so, so a navigation away
    // never looks like a slow backend in the log.
    if (isAbort(err) || signal?.aborted) return { ok: false, status: 0, aborted: true, error: err.message || 'cancelled' };
    return { ok: false, status: 0, error: err.message };
  } finally {
    clearTimeout(timer);
    // The listener outlived the request otherwise: a long-lived caller signal
    // (a page-level controller) accumulated one per fetch.
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

const worthRetry = (r) => !r.ok && !r.aborted && (r.status === 0 || r.status >= 500 || r.status === 429);

async function getJsonRetry(url, opts) {
  const first = await getJsonOnce(url, opts);
  if (!worthRetry(first) || opts.signal?.aborted) return first;
  try { console.info(`[api] retry ${url} after ${first.timedOut ? 'timeout' : first.status || first.error}`); } catch { /* none */ }
  return getJsonOnce(url, opts);
}

/** Two racing requests: the second starts after hedgeMs without an answer. */
function getJsonHedged(url, opts, hedgeMs) {
  const legs = [new AbortController(), new AbortController()];
  const onAbort = () => legs.forEach((c) => c.abort(opts.signal.reason ?? abortReason('caller cancelled')));
  if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
  return new Promise((resolve) => {
    let done = false;
    let hedge = null;
    let pending = 1;
    let lastFail = null;
    const finish = (r, winner) => {
      if (done) return;
      done = true;
      clearTimeout(hedge);
      legs.forEach((c, i) => { if (i !== winner) c.abort(abortReason('hedge lost')); });
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const leg = (i) => getJsonRetry(url, { timeoutMs: opts.timeoutMs, signal: legs[i].signal }).then((r) => {
      if (r.ok || r.status) { finish(r, i); return; }
      lastFail = r;
      pending -= 1;
      if (pending === 0) finish(lastFail, i);
    });
    hedge = setTimeout(() => {
      if (done) return;
      pending += 1;
      try { console.info(`[api] hedge ${url} after ${hedgeMs}ms`); } catch { /* none */ }
      leg(1);
    }, hedgeMs);
    leg(0);
  });
}

async function getJson(url, { timeoutMs = JSON_TIMEOUT_MS, signal, hedgeMs = 0, force = false } = {}) {
  if (signal?.aborted) return { ok: false, status: 0, aborted: true };
  // Home's first rows may already be on the way from the HTML (earlyRows.js).
  const early = force ? null : takeEarly(url);
  if (early) {
    const res = await new Promise(resolve => {
      const onAbort = () => { signal?.removeEventListener('abort', onAbort); resolve(null); };
      signal?.addEventListener('abort', onAbort, { once: true });
      early.then(value => { signal?.removeEventListener('abort', onAbort); resolve(value); }, () => { signal?.removeEventListener('abort', onAbort); resolve(null); });
    });
    if (signal?.aborted) return { ok: false, status: 0, aborted: true };
    if (res) return res;
  }
  if (hedgeMs > 0) return getJsonHedged(url, { timeoutMs, signal, force }, hedgeMs);
  return getJsonRetry(url, { timeoutMs, signal, force });
}

/** Fast record for cards: Cinemeta-first, ~0.02s warm. */
export const fetchTitle = (type, id, opts) =>
  getJson(`/api/title/${type}/${id}`, opts);

/**
 * Full record for the detail page: adds runtime, genres, language and the
 * title logo. Every answer notes the logo on the device (lib/logoBook.js), so
 * the next open of this title draws the logo before any request.
 */
export const fetchTitleFull = (type, id, opts) =>
  getJson(`/api/title/${type}/${id}/full`, opts).then((r) => {
    if (r?.ok && r.body && typeof r.body === 'object' && 'logo' in r.body) rememberLogo(type, id, r.body.logo);
    return r;
  });

/** "More like this" for the title page. */
export const fetchSimilar = (type, id, opts) =>
  getJson(`/api/similar/${type}/${id}`, opts);

/** `opts.query` is a prepared query string, e.g. prefsQuery(getPrefs()). */
export const fetchRow = (kind, opts = {}) =>
  getJson(`/api/rows/${kind}${opts.query ? `?${opts.query}` : ''}`, opts);

/** `opts.langs` ranks those original languages first. */
export const searchTitles = (q, opts = {}) =>
  getJson(`/api/search?q=${encodeURIComponent(q)}${
    opts.langs?.length ? `&langs=${opts.langs.join(',')}` : ''}`, opts);


/**
 * Every source the resolver currently holds for a title.
 *
 * Read-only: it reports what has landed, and never starts a resolve. Opening
 * the settings sheet to check the quality should not spend a browser context.
 *
 * This replaces relying on the live progress feed to populate the source
 * picker. The background quality upgrade finishes seconds AFTER playback
 * starts, and a bounded poller could miss it three ways - its 45s window
 * expiring, the server's 60s progress retention lapsing, or a cursor
 * desyncing - each of them silently. Fetching when the sheet opens has one
 * failure mode, and reopening the sheet retries it.
 */
export async function listSources() {
  // The resolver that held a source inventory is gone, and the local backend
  // has no read-only equivalent - `/api/sources/...` 404s on :8790 (measured
  // 2026-09-22). Every call spent a request to learn nothing.
  //
  // Returns null, which this function has always used to mean "could not ask"
  // as distinct from "none exist", so the settings sheet keeps showing the
  // sources it already resolved instead of blanking to an empty list.
  return null;
}

/**
 * Tell the resolver what actually happened when we tried to play a source.
 *
 * The resolver's own `validated_at` only means a segment range request
 * returned bytes FROM THE VM. It says nothing about whether the stream plays
 * on a viewer's device: Karuppu's mapple row validated fine and then stalled,
 * while vidking played immediately. The browser is the only thing that knows,
 * and until now that knowledge died with the tab.
 *
 * Fire-and-forget by design. A report must never delay a frame, never surface
 * an error, and never block a source switch - the viewer's playback matters
 * and this does not. When a transport returns it needs `keepalive`, so a
 * report sent as the player tears down still leaves the browser.
 */
export function reportPlayback({ mediaType, tmdbId, season = 0, episode = 0,
                                 provider, ok, reason, startupMs = 0, waitMs = 0,
                                 stallCount = 0, stallMs = 0, recoveryCount = 0,
                                 device = null, connection = null,
                                 mediaIdentity = null, mediaUrl = null,
                                 audioLang = null, langOk = null, prefOk = null, playId = null,
                                 blockMs = null, longFrames = null }) {
  if (!provider || !tmdbId) return;
  // Sink: POST /api/playback-report on the Express backend (apiServer.js),
  // which writes source_stats (learned ranking) and, when langOk is a
  // boolean, audio_evidence. The server bounds every field.
  //
  // mediaUrl is the stream url the player was handed; the server reduces it to
  // a media identity (host + path, signature dropped) and never stores it.
  try {
    if (typeof fetch !== 'function') return;
    fetch('/api/playback-report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // keepalive: a report sent as the player tears down still leaves.
      keepalive: true,
      body: JSON.stringify({
        tmdbId, type: mediaType, season, episode, provider, mediaIdentity, mediaUrl,
        playedOk: ok === true, ok: ok === true, reason, startupMs, waitMs,
        stallCount, stallMs, recoveryCount, audioLang,
        langOk: typeof langOk === 'boolean' ? langOk : null,
        // prefOk: the played row's own tags hold the preferred language
        // (Player.jsx preferredState). false keeps the row unconfirmed on the
        // server (lib/events/ingest.js playedWithoutPreferred); it never
        // changes or clears a language label.
        prefOk: typeof prefOk === 'boolean' ? prefOk : null,
        device, connection,
        // Play counts (server lib/plays/counter.js): one play per playback
        // session. playId is random per title/episode opened, never per device.
        client: 'web', playId: typeof playId === 'string' ? playId : null,
        // Main-thread blocking from Play to the first frame (lib/player/longFrames.js):
        // the worst long frame in ms and how many. null where the browser cannot tell.
        blockMs: Number.isFinite(blockMs) ? blockMs : null,
        longFrames: Number.isFinite(longFrames) ? longFrames : null,
      }),
    }).catch(() => {});
  } catch {
    // Telemetry must never break playback.
  }
}
