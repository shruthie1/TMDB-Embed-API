'use client';

/**
 * Adapter: TMDB-Embed-API  ->  the shape this UI was built for.
 *
 * This UI came from the Chitram repo, where the backend was a "resolver" that
 * streamed NDJSON progress events and answered with {masterUrl, referer}.
 * The backend here is different in three ways, and this file is the only
 * place that knows it:
 *
 *   1. It returns ONE JSON response after the provider fan-out, not a live
 *      event feed. So the progress log is synthesised (see resolveLive).
 *   2. Its stream objects are `{url, provider, quality, levels, languages,
 *      audio, selectableAudio, container}` - the canonical shape from
 *      utils/streamSchema.js - not `{masterUrl, referer}`.
 *   3. It proxies upstream Referer itself (proxy/proxyServer.js rewrites every
 *      url through /m3u8-proxy), so the browser never needs to send one. That
 *      is why `referer` is always null below rather than threaded through.
 *
 * Keeping the translation here means the components stay byte-identical to the
 * Chitram originals - the reason the UI looks the same is that it IS the same.
 */

// Empty means same-origin, which is the normal case: next.config.mjs rewrites
// the backend's routes to the Express API, so the browser never needs its
// origin and there is no CORS to configure. Set NEXT_PUBLIC_API_BASE only to
// point a local UI at a remote backend.
import { abortReason } from './abortReason';
import { isUnsupported } from './player/codecSupport';
import { preferFullLength } from './player/lengthFacts';
import { titleKey, getSlot, hasSlot, peekSlot, putSlot, dropTitle, slotUntil, PARTIAL_CACHE_TTL_MS, STREAM_CACHE_TTL_MS } from './streamCache';
import { clearPlaylists } from './player/playlistCache';
import { rowThumbnails } from './player/seekThumbs';
import { rowProviderOnWeb, rowRankLast } from './providers';
import { liftOrder } from './player/weightedOrder';
import { segmentTimeoutOf } from './player/segmentLimit';

const BASE = process.env.NEXT_PUBLIC_API_BASE || '';

/** The viewer's preferred audio language. */
export const PREFERRED_LANGUAGE =
  process.env.NEXT_PUBLIC_PREFERRED_LANGUAGE || 'Telugu';

async function getJson(path, { timeoutMs = 60000, signal } = {}) {
  const ac = new AbortController();
  // Abort WITH a reason. A bare abort() surfaces as "signal is aborted without
  // reason" in Next's dev overlay at the throw site, even though every caller
  // here handles it (listSources catches, resolveLive checks signal.aborted).
  const timer = setTimeout(() => ac.abort(abortReason(`timeout after ${timeoutMs}ms`)), timeoutMs);
  const onAbort = () => ac.abort(signal.reason ?? abortReason('caller cancelled'));
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const r = await fetch(`${BASE}${path}`, { cache: 'no-store', signal: ac.signal });
    if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
    return await r.json();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Waits before the 2nd and 3rd attempt at /api/streams. Exported (and
 * mutable) only so tests can run without real sleeps.
 *
 * A retry is worth it for a dropped connection or a 5xx/429: a VM restart, a
 * Vercel rewrite hiccup or mobile handover. It is NOT worth it for a 4xx (the
 * request itself is wrong), a caller cancel, or our own timeout (the backend
 * already spent its full budget; asking again doubles the wait).
 */
export const STREAMS_RETRY_DELAYS_MS = [800, 2500];
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});
const retryable = (err) => (err?.status ? err.status >= 500 || err.status === 429 : !isAbortLike(err));
function isAbortLike(err) {
  return err?.name === 'AbortError' || err?.name === 'TimeoutError' || /timeout after|cancel|superseded/i.test(String(err?.message || ''));
}
async function getJsonWithRetry(path, opts) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getJson(path, opts);
    } catch (err) {
      if (opts.signal?.aborted || attempt >= STREAMS_RETRY_DELAYS_MS.length || !retryable(err)) throw err;
      await sleep(STREAMS_RETRY_DELAYS_MS[attempt], opts.signal);
    }
  }
}

/**
 * Streams service liveness (uptime audit 2026-12-19). A hung API kept the
 * viewer on "Finding sources" for up to 120 s (nginx proxy_read_timeout)
 * with no word that the server itself was down. When /api/streams has not
 * answered after `afterMs`, the player asks /api/health (cheap, answered from
 * the event loop) with a short timeout. A failed probe emits `service-down`
 * and re-probes every `everyMs`; a passing one after that emits `service-up`.
 * The streams request is never cut short: a slow but healthy API still gets
 * its full budget and its retries. Mutable only so tests run without sleeps.
 */
export const SERVICE_PROBE = { afterMs: 3000, timeoutMs: 3000, everyMs: 5000 };
export const SERVICE_DOWN_REASON = 'The streams service is down. Try again in a minute.';

/** True when /api/health answers ok:true within the probe timeout. */
export async function probeService({ signal } = {}) {
  try {
    const d = await getJson('/api/health', { timeoutMs: SERVICE_PROBE.timeoutMs, signal });
    return d?.ok === true;
  } catch {
    return false;
  }
}

/**
 * Per-title cache of the last /api/streams answer (P15, 2026-11-22).
 *
 * The request is no-store (signed urls), so every replay of a title re-ran the
 * whole provider fan-out (2-10s). The answer now lives in the client stream
 * cache (lib/streamCache.js: memory + localStorage, cut short by the earliest
 * URL expiry, 50 titles), matching the APK.
 *
 * A complete answer lives 30 min. A PARTIAL one (`partial` early answer, a
 * provider in `providerErrors`, an `incomplete` row) lives 5 min (APK parity
 * fix, 2026-11-22): it used to be dropped, so every Play refetched. Its replay
 * still asks ?full=1 in the background (resolveLive), and that complete answer
 * replaces it. A partial never replaces a kept complete answer. An empty
 * answer is never kept. A failed row drops the title (forgetTitleStreams), and
 * a refresh skips and replaces the slot.
 */
const VM_SLOT = 'vm';
const cacheKey = (type, id, season, episode) => titleKey(type, id, season, episode);
const hasRows = (d) => Array.isArray(d?.streams) && d.streams.length > 0;
export function isPartialAnswer(d) {
  return Boolean(d?.partial || d?.providerError)
    || (Array.isArray(d?.providerErrors) && d.providerErrors.length > 0)
    || (Array.isArray(d?.streams) && d.streams.some((s) => s?.incomplete));
}
// An answer whose same-name lookup was unsettled ('pending', 'failed') is
// kept this long only: the next Play after it asks the server again (a memo
// hit there, no new provider runs), which then has the settled state. No
// timer and no extra request: only the next ask is affected.
export const UNSETTLED_CACHE_TTL_MS = 60 * 1000;
const unsettled = (d) => d?.sameNameState === 'pending' || d?.sameNameState === 'failed';
function cacheGet(key) { return getSlot(key, VM_SLOT); }
/** When the kept answer's slot ends: a held row lives no longer (withHeldRows). */
const heldUntilOf = (key) => slotUntil(key, VM_SLOT);
function cachePut(key, d, slot = VM_SLOT) {
  try {
    if (!hasRows(d)) return;
    if (!isPartialAnswer(d) && unsettled(d)) {
      if (putSlot(key, slot, d, undefined, { maxTtlMs: UNSETTLED_CACHE_TTL_MS })) {
        console.info(`[cache] put ${key}#${slot} same-name ${d.sameNameState} ttl=${UNSETTLED_CACHE_TTL_MS / 1000}s`);
      }
      return;
    }
    if (!isPartialAnswer(d)) { putSlot(key, slot, d); return; }
    const kept = peekSlot(key, slot);
    if (kept && !isPartialAnswer(kept)) { console.info(`[cache] keep-complete ${key}#${slot} partial-ignored`); return; }
    if (putSlot(key, slot, d, undefined, { maxTtlMs: PARTIAL_CACHE_TTL_MS })) {
      console.info(`[cache] put ${key}#${slot} partial ttl=${PARTIAL_CACHE_TTL_MS / 1000}s`);
    }
  } catch { /* no cache, still plays */ }
}

/** Keep one /api/streams answer for a title (same rules as a resolve). */
export function keepStreamsAnswer(type, id, d, { season = 0, episode = 0 } = {}) {
  cachePut(cacheKey(type, id, season, episode), d);
}

/** A row of this title failed to play: its kept rows go, the next ask is fresh. */
export function forgetTitleStreams(type, id, { season = 0, episode = 0, reason = '' } = {}) {
  dropTitle(cacheKey(type, id, season, episode), reason);
  // Kept playlist text belongs to those rows' urls (P3): drop it with them.
  clearPlaylists();
}

/**
 * One /api/streams request per title at a time, shared by every caller.
 *
 * The title page warms the list while the viewer reads (prewarmStreams), and
 * Play then joins that request instead of starting a second fan-out. Not
 * aborted when one caller goes away: the answer still lands in the session
 * cache and the backend's own cache, which is the point of warming.
 * A refresh never joins: it exists to mint new signed urls.
 */
const inflight = new Map();
function fetchStreamsShared(key, path) {
  const running = inflight.get(key);
  if (running) return running;
  const p = getJsonWithRetry(path, { timeoutMs: 120000 })
    .then((d) => { cachePut(key, d); return d; })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/**
 * "Refresh sources" (owner 2026-11-22): drop this title's kept answer and ask
 * the VM ONCE with refresh=1 (no retry: one tap is one request). The new
 * answer replaces the kept one, so Play and the player start from it. Never
 * joins a running warm request: a refresh exists to mint new signed urls.
 * Resolves to the raw answer; throws when the VM fails.
 */
export async function refreshStreams(type, id, { season = 0, episode = 0, signal } = {}) {
  const key = cacheKey(type, id, season, episode);
  const held = cacheGet(key);
  const heldUntil = heldUntilOf(key);
  const d = withHeldRows(await getJson(endpoint(type, id, { season, episode, refresh: true }), { timeoutMs: 120000, signal }), held, { heldUntil });
  // Gap 10.5: the kept rows stay until a new answer arrives (an offline or
  // failed refresh throws above and keeps them). Then every slot of the title
  // goes: VM, NetMirror lookup and browser rows.
  dropTitle(key, 'refresh');
  cachePut(key, d);
  return d;
}

/**
 * Start resolving a title the viewer has opened, before Play is pressed.
 *
 * Only for the title page, which is a strong play intent. Hover and D-pad
 * dwell stay on the no-op in lib/prefetch.js: a row of cards must not start a
 * fan-out for every title the pointer crosses. Fire-and-forget.
 */
/** One greppable line per prewarm decision: `[prewarm] <provider> <what>`. */
export function logPrewarm(provider, what) {
  try { console.info(`[prewarm] ${provider} ${what}`); } catch { /* never breaks a page */ }
}

/** Gap 13.10: the browser says it has no network. A prewarm then sends nothing. */
export function browserOffline() {
  try { return typeof navigator !== 'undefined' && navigator.onLine === false; } catch { return false; }
}

/**
 * The ?full=1 follow-up to a partial answer, one per title at a time, shared
 * by the prewarm and Play (web run 2026-12-19: ?full=1 went out only at Play
 * and waited for gdmirror at +8 s, so a late Telugu row reached the player
 * late). The complete answer replaces the kept partial one. Never aborted by
 * one caller: like the prewarm, its answer is kept for the next.
 */
const fullInflight = new Map();
/**
 * The web host's own backend (lib/web/ownStreams.js) names in `ownSettled` the
 * servers it finished in the first answer. The follow-up echoes them
 * (`settled=`): that host keeps no memory between calls, so without this it
 * runs them again, and a re-signed url is a second row to the list's merge
 * (useResolve sameSource: provider + url + quality). It answers
 * `ownSettledKept` for the servers it left out, and their rows come from the
 * first answer here, so the kept full answer still lists them.
 * A kept row goes right after the last full row that stood above it in the
 * first answer (same row: provider + url + quality), so the server's order
 * (Telugu, favourite, admin order, ranking) between them holds (review N8).
 * An answer with no `ownSettled` (the VM) sends and changes nothing.
 */
const settledOf = (d) => (Array.isArray(d?.ownSettled) ? d.ownSettled.filter((p) => typeof p === 'string' && /^[a-z0-9_-]+$/i.test(p)) : []);
const sameRow = (a, b) => a?.provider === b?.provider && (a.url || a.masterUrl || '') === (b.url || b.masterUrl || '') && (a.quality || '') === (b.quality || '');
/**
 * Review N12: with our server down, the own host settles every server whose
 * rows it listed and names the ones that erred in `ownOpen`. Those are left out
 * of `settled=` so they run again; a follow-up row that is the same file as a
 * row held from the first answer is dropped, and the held row stands
 * (withSettledRows). Same file: the same media address (fileOf) and every other
 * fact equal (rowFacts), so a row with other languages, subtitles, quality,
 * headers or label stays.
 */
const openOf = (d) => new Set((Array.isArray(d?.ownOpen) ? d.ownOpen : []).map((p) => String(p).toLowerCase()));
export function settledEcho(first) {
  const open = openOf(first);
  return settledOf(first).filter((p) => !open.has(p.toLowerCase()));
}
// The media address of a url: host and path, a wrapped `url=` followed, a
// numbered HLS rung named as its master. Mirrors utils/store.js mediaIdentityOf.
function fileOf(url, depth = 0) {
  if (!url) return '';
  let u;
  try { u = new URL(String(url), 'http://local.invalid'); } catch { return ''; }
  const inner = u.searchParams.get('url');
  if (inner && depth < 2 && /^https?:\/\//i.test(inner)) return fileOf(inner, depth + 1);
  const host = u.hostname === 'local.invalid' ? '' : u.hostname.toLowerCase();
  return (host + u.pathname.replace(/_(\d+)(\.m3u8)$/i, '$2')).slice(0, 300);
}
// Every fact of a row, each url as its media address, the per-answer id left out.
function rowFacts(v, depth = 0) {
  if (typeof v === 'string') return /^https?:\/\//i.test(v) ? `file:${fileOf(v)}` : v;
  if (!v || typeof v !== 'object' || depth > 6) return v;
  if (Array.isArray(v)) return v.map((x) => rowFacts(x, depth + 1));
  return Object.fromEntries(Object.keys(v).filter((k) => !(depth === 0 && k === 'id')).sort().map((k) => [k, rowFacts(v[k], depth + 1)]));
}
const sameFile = (a, b) => a?.provider === b?.provider && Boolean(fileOf(a.url || a.masterUrl))
  && JSON.stringify(rowFacts(a)) === JSON.stringify(rowFacts(b));
export function withSettledRows(full, first) {
  const kept = Array.isArray(full?.ownSettledKept) ? new Set(full.ownSettledKept.map((p) => String(p).toLowerCase())) : new Set();
  const open = openOf(first);
  if ((!kept.size && !open.size) || !Array.isArray(full?.streams) || !Array.isArray(first?.streams)) return full;
  const prov = (r) => String(r?.provider || '').toLowerCase();
  const isKept = (r) => kept.has(prov(r)) || open.has(prov(r));
  const heldOpen = first.streams.filter((r) => open.has(prov(r)));
  const others = full.streams.filter((r) => !kept.has(prov(r)) && !(open.has(prov(r)) && heldOpen.some((h) => sameFile(h, r))));
  const firstAt = others.map((r) => first.streams.findIndex((f) => !isKept(f) && sameRow(f, r)));
  const keptRows = first.streams.map((r, i) => ({ r, after: isKept(r) ? firstAt.reduce((pos, j, p) => (j >= 0 && j < i ? p : pos), -1) : null }))
    .filter((k) => k.after !== null);
  const put = (pos) => keptRows.filter((k) => k.after === pos).map((k) => k.r);
  const streams = [...put(-1), ...others.flatMap((r, p) => [r, ...put(p)])];
  const { ownSettledKept: _k, ...rest } = full;
  return { ...rest, streams, count: streams.length };
}
/**
 * The web host's own run keeps no memory between calls (lib/web/ownStreams.js).
 * A source may answer empty the second time for a row it gave the first time,
 * and only our server would remember it. The host names in `ownRunOnly` the own
 * servers whose part of the answer is that run alone. A row this viewer holds
 * (`held`: the kept answer, so its address has not expired and has not failed:
 * a failed row drops the title, forgetTitleStreams) from such a server, that the
 * new answer does not give again, is kept, right after the last new row that
 * stood above it in the held answer. Given again: the same provider, file,
 * languages and quality. No shared cache: only this viewer's own rows.
 * An answer with no `ownRunOnly` (the VM, the switch off) is unchanged.
 */
const runOnlyOf = (d) => new Set((Array.isArray(d?.ownRunOnly) ? d.ownRunOnly : []).map((p) => String(p).toLowerCase()));
const langsOf = (r) => [...new Set([...(Array.isArray(r?.languages) ? r.languages : []), r?.language].filter(Boolean).map((l) => String(l).toLowerCase()))].sort().join(',');
const givenAgain = (a, b) => sameRow(a, b) || (a?.provider === b?.provider && Boolean(fileOf(a.url || a.masterUrl))
  && fileOf(a.url || a.masterUrl) === fileOf(b.url || b.masterUrl) && langsOf(a) === langsOf(b) && (a.quality || '') === (b.quality || ''));
export function withHeldRows(fresh, held, { now = Date.now(), heldUntil = null } = {}) {
  const ran = runOnlyOf(fresh);
  if (!ran.size || !Array.isArray(fresh?.streams) || !Array.isArray(held?.streams)) return fresh;
  const prov = (r) => String(r?.provider || '').toLowerCase();
  // A held row lives no longer than the answer that gave it (`keptUntil`, set on the first carry
  // from the held slot's end): a refresh never renews it, so a row the source stopped giving goes.
  const until = Number.isFinite(heldUntil) ? heldUntil : now + STREAM_CACHE_TTL_MS;
  const carry = held.streams.map((r, i) => ({ r, i }))
    .filter(({ r }) => ran.has(prov(r)) && !(Number(r.keptUntil) <= now) && !fresh.streams.some((f) => givenAgain(f, r)));
  if (!carry.length) return fresh;
  const heldAt = fresh.streams.map((r) => held.streams.findIndex((h) => givenAgain(h, r)));
  const after = (i) => heldAt.reduce((pos, j, p) => (j >= 0 && j < i ? p : pos), -1);
  // R10: a held row never goes above a new row the ranking puts first (Telugu first), nor
  // below one it puts after (compareSources, the same order rankSources uses).
  const rank = (r) => toSource(r) || {};
  const freshRank = fresh.streams.map(rank);
  const slotOf = (c) => {
    const me = rank(c.r);
    const cmp = freshRank.map((f) => compareSources(f, me));
    const lastBetter = cmp.reduce((pos, d, p) => (d < 0 ? p : pos), -1);
    const firstWorse = cmp.findIndex((d) => d > 0);
    const capped = firstWorse >= 0 ? Math.min(after(c.i), firstWorse - 1) : after(c.i);
    return Math.max(capped, lastBetter);
  };
  const placed = carry.map((c) => ({ ...c, at: slotOf(c) }));
  const put = (pos) => placed.filter((c) => c.at === pos).sort((a, b) => compareSources(rank(a.r), rank(b.r)))
    .map((c) => ({ ...c.r, keptFromEarlier: true, keptUntil: Number.isFinite(c.r.keptUntil) ? c.r.keptUntil : until }));
  const streams = [...put(-1), ...fresh.streams.flatMap((r, p) => [r, ...put(p)])];
  try { console.info(`[cache] held rows kept=${carry.length} servers=${[...new Set(carry.map((c) => prov(c.r)))].join(',')}`); } catch { /* log only */ }
  return { ...fresh, streams, count: streams.length };
}
function fetchFullShared(key, type, id, season, episode, first = null) {
  const running = fullInflight.get(key);
  if (running) return running;
  const settled = settledEcho(first);
  const p = getJson(endpoint(type, id, { season, episode, full: true, settled }), { timeoutMs: 60000 })
    .then((answer) => { const full = withHeldRows(withSettledRows(answer, first), first, { heldUntil: heldUntilOf(key) }); cachePut(key, full); return full; })
    .finally(() => fullInflight.delete(key));
  fullInflight.set(key, p);
  return p;
}
/** A partial early answer, or one where a provider threw: ask ?full=1. */
function wantsFull(d) {
  return Boolean(d?.partial) || (Array.isArray(d?.providerErrors) && d.providerErrors.length > 0);
}

export function prewarmStreams(type, id, { season = 0, episode = 0 } = {}) {
  if (!id) return;
  const key = cacheKey(type, id, season, episode);
  if (browserOffline()) { logPrewarm('vm', 'skip offline'); return; }
  if (hasSlot(key, VM_SLOT) || inflight.has(key)) { logPrewarm('vm', 'skip kept-or-running'); return; }
  logPrewarm('vm', 'start');
  fetchStreamsShared(key, endpoint(type, id, { season, episode }))
    .then((d) => {
      // A partial prewarm asks ?full=1 now, so Play finds the complete list
      // (or joins the running follow-up) instead of starting it.
      if (!hasRows(d) || !wantsFull(d)) return;
      logPrewarm('vm', 'full start');
      fetchFullShared(key, type, id, season, episode, d).catch(() => {});
    })
    .catch(() => {});
}

/**
 * One backend stream -> one UI "source".
 *
 * `masterUrl` is what useHls attaches. `referer` stays null on purpose: see
 * point 3 above. Sending one would be harmless but misleading - it would
 * suggest the browser is authenticating to the CDN when the server already did.
 */
export function isHls(s) {
  const c = String(s.container || '').toLowerCase();
  if (c) return c === 'hls';
  // No container stated: fall back to the url, allowing for the proxy wrapper.
  const u = String(s.url || '');
  return /\.m3u8(\?|$)/i.test(u) || /m3u8-proxy|[?&]url=[^&]*m3u8/i.test(u);
}

// Server labels (lib/media/guessDemotion.js); same strings in APK Ranking.kt.
const UNTAGGED_OK = 'untagged-ok';
const GUESS_FAILED = 'guess-failed';
const LANG_RANKS = new Set([UNTAGGED_OK, GUESS_FAILED]);
// Inside tier 3: the working untagged rows, then the failed guess, then the
// rest. Another language never rises above the guess.
const langRankOrder = (s) => (s.langRank === UNTAGGED_OK ? 0 : s.langRank === GUESS_FAILED ? 1 : 2);

export function toSource(s, i = 0) {
  if (!s || !s.url) return null;
  const languages = Array.isArray(s.languages) ? s.languages : [];
  return {
    // Aggregate and supplemental NetMirror replies have different indexes.
    // Identify a catalog/quality row by its URL identity (sameSource in useResolve).
    id: String(s.provider || '').toLowerCase() === 'netmirror'
      ? `netmirror-${encodeURIComponent(JSON.stringify([s.url, s.quality || 'Auto']))}`
      : `${s.provider || 'src'}-${i}`,
    provider: s.provider || s.name || 'Unknown',
    label: s.title || s.provider || 'Stream',
    providerGroup: s.providerGroup || null,
    serverLabel: s.serverLabel || null,
    masterUrl: s.url,
    // The upstream url, only when the server's provider config says a browser
    // can fetch it without the proxy (lib/routing/providerRoutes.js). useHls
    // plays it, and only it: a direct failure goes to the next server.
    webDirectUrl: s.route?.web === 'direct' && typeof s.directUrl === 'string' && s.directUrl
      ? s.directUrl : null,
    // 'origin': this direct CDN needs a Referer; the player sends our own
    // origin on its requests (fetch referrerPolicy). Server: providerRoutes.
    webReferrer: s.route?.web === 'direct' && s.route?.webReferrer === 'origin' ? 'origin' : null,
    // The server record's own no-byte limit (OneTouchTV 35 s), or null: the
    // player's no-byte cuts wait max(base, this) for this row (segmentLimit.js).
    segmentTimeoutMs: segmentTimeoutOf(s.route?.segmentTimeoutMs),
    referer: null,
    // Anything not HLS goes to <video src> directly rather than through
    // hls.js - useHls branches on this.
    //
    // Decided by `container`, NOT by the url. Every url here is already
    // rewritten to `/m3u8-proxy?url=<encoded>` by proxy/proxyServer.js, so the
    // ".m3u8" is inside an encoded query parameter and a url test reports HLS
    // masters as progressive. That sends a real HLS master to <video src>,
    // where it plays without hls.js and therefore with NO quality ladder and
    // NO audio menu - exactly the two things this UI is for. Measured on
    // Irumudi: 4 of 5 streams were misclassified this way.
    progressive: !isHls(s),
    quality: s.quality || 'Auto',
    // The measured ladder when the backend knows it (lib/media + the provider
    // fix in providers/vaplayer.js). [] means unknown, never "one level".
    levels: Array.isArray(s.levels) ? s.levels : [],
    languages,
    netmirrorCatalog: s.netmirrorCatalog || null,
    catalogLanguages: Array.isArray(s.catalogLanguages) ? s.catalogLanguages : [],
    audio: Array.isArray(s.audio) ? s.audio : [],
    audioTagsOnly: Boolean(s.audioTagsOnly),
    // 'ts-pmt': languages read from the segment's PMT tags (muxed TS, isMuxedSource).
    languageSource: s.languageSource || null,
    // The server's call on a failed Telugu GUESS (lib/media/guessDemotion.js):
    // 'guess-failed' leaves the Telugu tiers, 'untagged-ok' goes just above it.
    langRank: LANG_RANKS.has(s.langRank) ? s.langRank : null,
    // True only when the manifest really carries selectable renditions, so the
    // Audio menu is not offered on a stream that cannot switch.
    selectableAudio: Boolean(s.selectableAudio),
    incomplete: Boolean(s.incomplete),
    // A synthetic master binding one provider's video to another's audio
    // (utils/hybridStream.js). It is the only way to get the best video AND
    // the preferred language on titles where no single provider has both, so
    // the ranking treats it as the top tier.
    hybrid: Boolean(s.hybrid),
    subtitles: Array.isArray(s.subtitles) ? s.subtitles : [],
    // The web host found this row itself (lib/web/ownStreams.js playRouteOf): it leads the
    // server's row of its server (lib/player/ownRows.js). Only on own rows.
    ...(s.playRoute ? { playRoute: s.playRoute } : {}),
    // Seek-bar thumbnails (docs/api/thumbnails.md), read through /api/thumbs.
    thumbnails: rowThumbnails(s.thumbnails),
    // The video codec the backend measured ("hevc", "avc", ...; null when not
    // known) and the master's CODECS string. `unsupported` is true only when
    // this browser is known NOT to decode it: such a row plays audio over a
    // black screen (The Paradise, 1376856, HEVC on Chrome Android), so it is
    // ranked last and marked in the server menu. It can still be picked.
    videoCodec: s.videoCodec || null,
    codecString: typeof s.codecs === 'string' ? s.codecs : null,
    unsupported: isUnsupported({ videoCodec: s.videoCodec, codecString: s.codecs }),
    // The row's measured length in seconds (server), null when unknown
    // (lib/player/lengthFacts.js). lengthSuspect: the server doubts the
    // length; the row sorts below every other row (rankSources) but stays
    // pickable in Servers.
    durationSec: Number.isFinite(Number(s.durationSec)) && Number(s.durationSec) > 0 ? Number(s.durationSec) : null,
    lengthSuspect: s.lengthSuspect === true,
    // The server's byte check refused this row's first segment with HTTP 403,
    // 404 or 410 (lib/media/segmentVerify.js; APK Ranking.refusedBy). It is
    // kept and pickable, but never probed by the start hedge and tried last
    // inside its language (deadSources.nextAlive). A timeout proves nothing.
    bytesRefused: bytesRefusedBy(s.byteCheck),
    // The server's ranking facts { bad, learned, step } (apiServer.js
    // rankFactsOf), so the device weighs favourites and direct play with the
    // same costs (lib/player/weightedOrder.js). null from an old server.
    rankFacts: s.rankFacts && typeof s.rankFacts === 'object' ? s.rankFacts : null,
  };
}

const REFUSED_CODES = new Set([403, 404, 410]);
function bytesRefusedBy(check) {
  if (!check || check.ok !== false) return false;
  const m = String(check.reason || '').match(/\bhttp (\d{3})\b/);
  return Boolean(m && REFUSED_CODES.has(Number(m[1])));
}

/** Pixel height of a source's best level, for ranking. 0 when unknown. */
export function sourceHeight(s) {
  const fromLevels = (s?.levels || [])
    .map((l) => Number(l?.height) || 0)
    .reduce((m, h) => (h > m ? h : m), 0);
  if (fromLevels) return fromLevels;
  const m = String(s?.quality || '').match(/(\d{3,4})p/);
  return m ? Number(m[1]) : 0;
}

/**
 * Rank sources so the RIGHT one is already playing.
 *
 * The viewer chooses nothing. Measured across 16 Telugu titles on 2026-09-22,
 * every one of them had 1080p video but only 9 had the preferred language at
 * all - so the scarce resource is LANGUAGE, not pixels, and the ranking spends
 * resolution to buy it rather than the other way round.
 *
 * The order is a fallback chain, best tier first:
 *
 *   1. HYBRID - best video bound to preferred-language audio, in sync. The
 *      only tier that gets both. Offered on 7 of the 16.
 *   2. PREFERRED LANGUAGE, switchable - a real multi-track master. Switching
 *      language keeps the playback position.
 *   3. PREFERRED LANGUAGE, any resolution - 4 more titles (Salaar, RRR, Saaho,
 *      Maharshi) carry Telugu ONLY below HD. 720p Telugu beats 1080p Hindi:
 *      the standing requirement is the language.
 *   4. SWITCHABLE audio - no preferred language anywhere, but the viewer can
 *      at least choose.
 *   5. Anything else, best resolution first - the remaining 5 titles have no
 *      Telugu at all. Play rather than refuse.
 *
 * Within a tier the server's order stands: the server score already weights
 * quality and learned playback outcomes. Resolution never crosses a tier. A
 * working stream in the wrong language is still worse than a smaller correct one.
 */
export function sourceTier(s) {
  // A Telugu label that is a guess and failed twice on this title is not
  // counted as Telugu; the row keeps its label (server guessDemotion.js).
  const preferred = (s.languages || []).includes(PREFERRED_LANGUAGE) && s.langRank !== GUESS_FAILED;
  if (s.hybrid) return 0;
  if (preferred && s.selectableAudio) return 1;
  if (preferred) return 2;
  if (s.langRank) return 3;
  if (s.selectableAudio) return 3;
  return 4;
}

/** The order rankSources sorts by, before the device's lift. */
export function compareSources(a, b) {
  const tier = sourceTier;
  // A row the server marks lengthSuspect goes below every other row,
  // across language groups (APK Ranking.rank). Kept, still pickable.
  const l = (a.lengthSuspect ? 1 : 0) - (b.lengthSuspect ? 1 : 0);
  if (l !== 0) return l;
  // A row this browser cannot decode loses to every row it can, whatever
  // its tier: a black picture in the right language is not a result.
  const u = (a.unsupported ? 1 : 0) - (b.unsupported ? 1 : 0);
  if (u !== 0) return u;
  const t = tier(a) - tier(b);
  if (t !== 0) return t;
  const g = langRankOrder(a) - langRankOrder(b);
  if (g !== 0) return g;
  // A server whose record says rankLast goes after the other rows of its
  // tier (record client.rankLast; APK Ranking.baseRank).
  const r = (rowRankLast(a.provider) ? 1 : 0) - (rowRankLast(b.provider) ? 1 : 0);
  if (r !== 0) return r;
  // A progressive source has no ladder and no audio menu, so within a tier
  // it loses to an HLS one of the same height.
  const p = (a.progressive ? 1 : 0) - (b.progressive ? 1 : 0);
  if (p !== 0) return p;
  // Within a tier keep the server's order. The server ranks by learned
  // playback outcomes and already weights quality, so a client re-sort by
  // height would throw that learning away. Array sort is stable.
  return 0;
}

export function rankSources(sources) {
  const sorted = [...sources].sort(compareSources);
  // Then the device's lift: favourites and direct play here
  // (lib/player/weightedOrder.js). A row never leaves its group.
  return liftOrder(sorted, { group: rankGroup, extra: rankExtraCost });
}

/**
 * The weighted order's group: every key the sort above puts before the
 * server's order. Tiers 0, 1 and 2 are one Telugu group; known-bad rows
 * (bytesRefused) are a fact, not a group.
 */
export function rankGroup(s) {
  return [s.lengthSuspect ? 1 : 0, s.unsupported ? 1 : 0, sourceTier(s) <= 2 ? 'te' : 'other', langRankOrder(s)].join('|');
}

/**
 * Inside Telugu, passing a better tier costs 0.5 a tier; an HLS row passed by a progressive one, 0.5.
 * A rankLast row never passes a row without the flag (APK Ranking.rank).
 */
export function rankExtraCost(row, above) {
  if (rowRankLast(row.provider) && !rowRankLast(above.provider)) return Infinity;
  let c = 0;
  const tr = sourceTier(row);
  const ta = sourceTier(above);
  if (tr <= 2 && ta <= 2) c += 0.5 * Math.max(0, tr - ta);
  if (row.progressive && !above.progressive) c += 0.5;
  return c;
}

export function endpoint(type, id, { season, episode, provider, refresh, capabilities, full, settled } = {}) {
  // The backend's own route vocabulary is movie|series, not movie|tv.
  const kind = type === 'tv' || type === 'series' ? 'series' : 'movie';
  const qs = new URLSearchParams();
  if (season) qs.set('season', String(season));
  if (episode) qs.set('episode', String(episode));
  if (refresh) qs.set('refresh', '1');
  if (capabilities) qs.set('capabilities', '1');
  if (full) qs.set('full', '1');
  if (full && Array.isArray(settled) && settled.length) qs.set('settled', settled.join(','));
  // The server skips APK-only providers (mapple, VaPlayer) for the web, so the
  // answer never waits on their timeouts (lib/routing/providerRoutes.js).
  qs.set('client', 'web');
  const q = qs.toString();
  const path = provider
    ? `/api/streams/${provider}/${kind}/${id}`
    : `/api/streams/${kind}/${id}`;
  return `${path}${q ? `?${q}` : ''}`;
}

/**
 * A row whose provider record is off, or off for the web (mapple and VaPlayer
 * are APK-only, owner rule 2026-11-21), never plays here. The server no longer
 * sends them to the web; this also drops them from an old or cached answer.
 */
const offForWeb = (raw) => !rowProviderOnWeb(String(raw?.provider || raw?.name || '').trim());

/** Keep partial catalog coverage visible instead of turning it into a complete source list. */
/** Stable: lengthSuspect rows move to the end, every row kept (useResolve merges). */
export function sinkLengthSuspect(list) {
  if (!Array.isArray(list) || !list.some((s) => s?.lengthSuspect)) return list;
  return [...list.filter((s) => !s?.lengthSuspect), ...list.filter((s) => s?.lengthSuspect)];
}

/**
 * Answer-level facts. `sameNameState` (server lib/media/filmIdentity.js state):
 * 'found', 'none', 'pending' or 'failed'. Only 'none' lets a shorter copy play
 * as a shorter version: every other state is strict (`sameNameFilm` true),
 * with or without the old field. An answer without the state (tv, an answer
 * kept from before 2026-12-26) keeps the old reading of `sameNameFilm`.
 */
const STRICT_STATES = ['found', 'pending', 'failed'];
export function answerFacts(d) {
  const state = typeof d?.sameNameState === 'string' ? d.sameNameState : null;
  return { sameNameFilm: d?.sameNameFilm === true || STRICT_STATES.includes(state), ...(state ? { sameNameState: state } : {}) };
}

export function sourcesFromResponse(d) {
  const pending = Boolean(d?.partial || d?.providerError)
    || (Array.isArray(d?.providerErrors) && d.providerErrors.some((p) => String(p).toLowerCase() === 'netmirror'));
  return rankSources((Array.isArray(d?.streams) ? d.streams : [])
    .filter((raw) => !offForWeb(raw)).map((raw, i) => {
    const s = toSource(raw, i);
    return s && pending && String(s.provider).toLowerCase() === 'netmirror' ? { ...s, incomplete: true } : s;
  }).filter(Boolean));
}

/**
 * Fetch and adapt every playable source for a title.
 *
 * A per-provider ask without refresh (the NetMirror lookup after playback
 * starts) is kept 30 min like the main answer, so a second Play makes no
 * request. A refresh ask never reads or writes the cache.
 */
export async function listSources(type, id, opts = {}) {
  const slot = opts.provider && !opts.refresh ? `vm:${String(opts.provider).toLowerCase()}` : null;
  const key = slot ? cacheKey(type, id, opts.season, opts.episode) : null;
  try {
    const kept = slot ? getSlot(key, slot) : null;
    if (kept) return sourcesFromResponse(kept);
    const d = await getJson(endpoint(type, id, opts), opts);
    if (slot) cachePut(key, d, slot);
    return sourcesFromResponse(d);
  } catch {
    return null; // null = "could not ask", [] = "asked, none exist"
  }
}

/**
 * Start on the remembered provider (P8), never at the cost of the language.
 *
 * `sources` arrive ranked (rankSources: language tier first). The remembered
 * provider is a NAME, and a provider can return several rows (CastleTV: five
 * on Devara, only one the demux master with the audio menu). So its first row
 * moves to the front ONLY when it sits in the same tier as the current top
 * row: same language situation, same selectable-audio state, decodable, and
 * in the preferred language. A Hindi row of the remembered provider never
 * jumps a Telugu row or another Hindi row, and a stale pin can never hide the
 * language switcher. Otherwise the order is unchanged.
 *
 * Logs `[last] <key> provider=<p> hit|miss`.
 */
export function applyLastProvider(sources, provider, key = '') {
  if (!provider || !Array.isArray(sources) || !sources.length) return sources;
  const want = String(provider).toLowerCase();
  const top = sources[0];
  // Only a row in the preferred language (tiers 0-2) is lifted. 656908
  // (2026-12-19): a remembered Russian-only insertunit row jumped the Hindi
  // rows; a pin older than the Player.jsx remember rule can still say so.
  const at = sources.findIndex((s) => String(s.provider).toLowerCase() === want
    && !s.unsupported && !s.lengthSuspect && sourceTier(s) === sourceTier(top) && sourceTier(s) <= 2);
  const log = (what) => { try { console.info(`[last] ${key} provider=${provider} ${what}`); } catch { /* never breaks play */ } };
  if (at < 0) {
    const mine = sources.filter((s) => String(s.provider).toLowerCase() === want);
    const sameTier = mine.some((s) => !s.unsupported && sourceTier(s) === sourceTier(top));
    log(`miss reason=${!mine.length ? 'not-in-list' : sameTier ? 'no-preferred-language' : 'not-in-chosen-language'}`);
    return sources;
  }
  log('hit');
  if (at === 0) return sources;
  return [sources[at], ...sources.slice(0, at), ...sources.slice(at + 1)];
}

/**
 * Resolve with a progress log.
 *
 * The backend has no event feed, so the log is synthesised around the single
 * request. It is deliberately honest about that: it reports the request
 * starting and what came back, and never invents per-provider events it did
 * not observe. Inventing a plausible-looking "trying vaplayer…" for a provider
 * that was never contacted would be a lie the viewer cannot check.
 *
 * Signature matches Chitram's resolveStreamLive so useResolve is unchanged.
 * @returns {() => void} cancel
 */
export function resolveLive(type, id, {
  season = 0, episode = 0, provider = null, refresh = false,
  onEvent, onDone, onFail, onMore, clientFallback = null,
  // true when the ?full=1 follow-up starts, false when it ends (rows or not).
  // The player waits on it before a failover leaves Telugu (lib/player/fullWait.js).
  onMorePending = null,
  // An answer "Refresh sources" already fetched: used as is, no request.
  prefetched = null,
  // The film's runtime: a known-short first row gives way to a known
  // full-length row of its language (lib/player/lengthFacts.js).
  runtimeMin = null,
} = {}) {
  const ac = new AbortController();
  let settled = false;
  const emit = (e) => { if (!settled && onEvent) onEvent({ ...e, at: Date.now() }); };

  // The VM failed or had nothing: rows the browser can resolve itself
  // (lib/oneTouchClient.js) before the failure reaches the viewer. Rows come
  // in the server's shape, so they map exactly like server rows.
  // `answer`: the server's answer when it came with no row; none when the
  // server did not answer. A film with no answer has no same-name lookup:
  // 'failed', strict (only 'none' lets a shorter copy play as shorter).
  const failOrFallback = (err, answer = null) => {
    if (typeof clientFallback !== 'function') { onFail?.(err); return; }
    const facts = answer ? answerFacts(answer) : type === 'movie' ? answerFacts({ sameNameState: 'failed' }) : {};
    emit({ type: 'wave-start', providers: ['browser-side providers'] });
    Promise.resolve()
      .then(() => clientFallback(type, id, { season, episode, signal: ac.signal }))
      .then((rows) => {
        if (ac.signal.aborted) return;
        const sources = sourcesFromResponse({ streams: Array.isArray(rows) ? rows : [] });
        if (!sources.length) { onFail?.(err); return; }
        for (const p of new Set(sources.map((s) => s.provider))) emit({ type: 'extract-ok', provider: p, ms: 0 });
        onDone?.({ ...sources[0], sources, ...facts });
      })
      .catch(() => { if (!ac.signal.aborted) onFail?.(err); });
  };

  // `provider` is the viewer's LAST-USED provider, remembered per title. It is
  // a PREFERENCE, not a filter.
  //
  // It used to be passed to the backend, which made the URL
  // /api/streams/CastleTV/movie/<id> - and that endpoint resolves ONLY that
  // provider. Measured on movie/256040: pinned returned 2 streams from 1
  // provider, the full fan-out returned 3 from 2. So every replay of a title
  // silently lost every other provider, including (on other titles) the
  // NetMirror master that carries the extra audio renditions. The Source list
  // then showed a single entry and the audio menu had nothing to offer.
  //
  // Fan out fully and let rankSources put the remembered one first.
  emit({ type: 'wave-start', providers: ['all enabled providers'] });

  const key = cacheKey(type, id, season, episode);
  const cached = prefetched || (refresh ? null : cacheGet(key));
  // A refresh replaces the kept answer: rows the own host did not give again stay (withHeldRows).
  const held = refresh && !prefetched ? cacheGet(key) : null;
  const heldUntil = held ? heldUntilOf(key) : null;
  if (cached && !prefetched) emit({ type: 'cache-hit', provider: 'list from this session' });
  // See SERVICE_PROBE: only a request that goes to the network is watched.
  let serviceDown = false;
  let probeTimer = null;
  const stopProbe = () => { if (probeTimer) clearTimeout(probeTimer); probeTimer = null; };
  const probe = () => {
    probeTimer = null;
    if (settled || ac.signal.aborted) return;
    probeService({ signal: ac.signal }).then((up) => {
      if (settled || ac.signal.aborted) return;
      if (!up && !serviceDown) { serviceDown = true; emit({ type: 'service-down' }); }
      else if (up && serviceDown) { serviceDown = false; emit({ type: 'service-up' }); }
      if (!up) probeTimer = setTimeout(probe, SERVICE_PROBE.everyMs);
    });
  };
  if (!cached) probeTimer = setTimeout(probe, SERVICE_PROBE.afterMs);
  const downReason = (err) => {
    if (!serviceDown || !err || typeof err !== 'object') return err;
    try { err.reason = SERVICE_DOWN_REASON; err.serviceDown = true; } catch { /* frozen error: keep it */ }
    return err;
  };
  (cached ? Promise.resolve(cached)
    : refresh
      ? getJsonWithRetry(endpoint(type, id, { season, episode, provider: null, refresh }),
        { timeoutMs: 120000, signal: ac.signal }).then((d) => { const kept = withHeldRows(d, held, { heldUntil }); cachePut(key, kept); return kept; })
      : fetchStreamsShared(key, endpoint(type, id, { season, episode })))
    .then((d) => {
      if (settled) return;
      let sources = sourcesFromResponse(d);
      // Honour the remembered provider by ORDER (P8). See applyLastProvider:
      // the language choice always wins over the remembered provider.
      sources = applyLastProvider(sources, provider, cacheKey(type, id, season, episode));
      sources = preferFullLength(sources, runtimeMin);

      // Report per provider from what actually came back. The backend also
      // returns providerTimings, so these numbers are measured, not guessed.
      const timings = d?.providerTimings || {};
      const seen = new Set();
      for (const s of sources) {
        const key = String(s.provider).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        emit({ type: 'extract-ok', provider: s.provider, ms: timings[key] ?? 0 });
      }
      for (const [name, ms] of Object.entries(timings)) {
        if (!seen.has(String(name).toLowerCase())) {
          emit({ type: 'extract-fail', provider: name, ms });
        }
      }

      settled = true;
      stopProbe();
      if (!sources.length) { failOrFallback(new Error('No playable source found.'), d); return; }
      onDone?.({ ...sources[0], sources, ...answerFacts(d) });
      // A partial answer went out while slower providers were still running
      // (backend PRIMARY_PROVIDERS). Ask once more for the complete list; the
      // backend joins those running calls rather than starting them again.
      // The picture never waits for this: rows are merged as they land.
      // A provider that THREW (providerErrors) is asked again the same way:
      // the backend never memoizes such an answer, so ?full=1 re-runs it and
      // a wanted server gets its url instead of staying missing.
      // A prewarm that already started the follow-up is joined, not repeated.
      if (wantsFull(d) && onMore) {
        onMorePending?.(true);
        fetchFullShared(key, type, id, season, episode, d)
          .then((full) => {
            if (ac.signal.aborted) return;
            const more = sourcesFromResponse(full);
            // sameNameFilm may come only with the full answer, and a full
            // answer may settle an earlier 'pending' or 'failed' ('none'):
            // passed on even when it adds no row.
            const facts = answerFacts(full);
            if (more.length || facts.sameNameFilm || facts.sameNameState === 'none') onMore(more, facts);
          })
          .catch(() => { /* the first list stands */ })
          .finally(() => { if (!ac.signal.aborted) onMorePending?.(false); });
      }
    })
    .catch((err) => {
      if (settled || ac.signal.aborted) return;
      settled = true;
      stopProbe();
      failOrFallback(downReason(err));
    });

  return () => { settled = true; stopProbe(); ac.abort(abortReason('resolve superseded or unmounted')); };
}

/**
 * Ask the backend to play one source's picture with another's audio.
 *
 * Called when the viewer has picked a language that does not exist inside the
 * video source they are watching. The backend applies its duration gate before
 * agreeing - two sources that disagree on runtime are very likely two
 * different films, since CastleTV matches by TITLE - so a 409 here means "this
 * combination is not real", not "the server failed".
 *
 * @returns {Promise<{url: string, delta: number, padded: boolean, codecs: ({video: string[], audio: string|null}|null)}|null>} null when
 * not pairable. `padded` true means the two halves are the same film but cut
 * with different ad/intro padding, so the automatic PTS probe cannot close the
 * gap and the viewer may need the Audio timing bar.
 */
export async function pairSources(video, audio, opts = {}) {
  if (!video?.masterUrl || !audio?.masterUrl) return null;
  // `codecs`: the CODECS the provider measured, so the server need not guess
  // them for an fMP4/HEVC source (docs/PENDING-WORK.md H6).
  const side = (s) => ({
    url: s.masterUrl, provider: s.provider, quality: s.quality,
    ...(s.codecString ? { codecs: s.codecString } : {}),
  });
  const body = { video: side(video), audio: side(audio) };
  // Which title this is, so the server can ask TMDB for the runtime.
  //
  // The runtime is what lets a PADDED source pair at all: without it the only
  // same-film test the server has is "the two sides agree on length", which
  // refuses a 2160p picture carrying an ad reel even when the audio beside it
  // is the only Telugu track on the title. Measured 2026-09-23 on movie/1290190
  // - mapple 9376s vs CastleTV 8974s, both within minutes of TMDB's 151min.
  //
  // Deliberately NOT sending headers alongside: the server resolved these urls
  // and already knows their headers first-hand (lib/media/streamHeaders.js).
  // Echoing them back from the browser would let a caller point our fetcher at
  // an arbitrary host with arbitrary headers.
  if (opts.tmdbId) {
    body.tmdbId = opts.tmdbId;
    body.type = opts.mediaType === 'tv' || opts.mediaType === 'series' ? 'series' : 'movie';
  }
  // A manual offset from the Audio timing bar, ADDED to whatever the automatic
  // PTS probe works out. Positive means the viewer wants the audio later.
  if (Number(opts.nudge)) body.nudge = Number(opts.nudge);
  // Step 2: the language the viewer asked to add. The server answers 409
  // 'not pairable' when the donor does not carry it (null here).
  if (opts.language) body.language = opts.language;
  try {
    const r = await fetch(`${BASE}/hybrid/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    if (!r.ok) return null;
    const d = await r.json();
    return d?.url ? d : null;
  } catch {
    return null;
  }
}
