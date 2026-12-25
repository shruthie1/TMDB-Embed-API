/**
 * Web direct-vs-proxy decision for one row (owner rule 2026-11-21: proxy only
 * when required; the provider config on the server says when).
 *
 * The API row keeps its proxied `url` (masterUrl here) and, when the server's
 * lib/routing/providerRoutes.js marks the provider web-direct, also carries
 * `directUrl` (webDirectUrl here). A browser cannot set Referer, so only rows
 * the config marks web-direct ever get one.
 *
 * One route per row (owner decision 2026-12-26, provider-architecture.md
 * step 8): a web-direct row plays direct only, a proxied row proxy only. A
 * direct play that fails is NOT retried through the proxy: the player moves
 * to the next server in the ranked list (useHls hands the failure to onFatal,
 * or leaves a stall to the switch clocks). The only proxy pick for a direct
 * row is made before any request, when this client cannot send what the CDN
 * needs (clientRoute).
 */

export const DIRECT_FIRST_FRAME_MS = 10000;
// P6 (2026-11-22): before the first frame, a direct row that has received NO
// bytes for this long is logged as stalled (it once went to the proxy here).
// The startup and switch clocks decide when the player leaves it.
export const DIRECT_NO_BYTES_MS = 4000;

/**
 * Referrer policy for a direct attempt. 'origin' when the server marked the
 * row webReferrer 'origin' (the CDN needs a Referer, any https one): the
 * request then carries our own origin, overriding the site's no-referrer meta
 * for that request only. Never a foreign Referer.
 */
export function directReferrerPolicy(src, mode) {
  return mode === 'direct' && src?.webReferrer === 'origin' ? 'origin' : null;
}

/**
 * The stream for one row. Every path builds through here: the first play,
 * a manual switch, failover, a revert, a stale-url refresh and a pairing.
 * The whole row is kept, so webDirectUrl and webReferrer reach planPlayUrl
 * the same way on each path (a manual switch once dropped them and sent
 * vidrock and vidout through the VM proxy). A paired master is a new url
 * the server built, so it never keeps the video row's direct route.
 */
export function streamFromRow(row) {
  if (!row?.masterUrl) return null;
  const out = {
    ...row,
    referer: row.referer ?? null,
    variants: row.variants ?? [],
    progressive: row.progressive ?? false,
    audioTracks: row.audioTracks ?? [],
    codecs: row.codecs ?? null,
    webDirectUrl: row.webDirectUrl || null,
    webReferrer: row.webReferrer || null,
  };
  if (out.hybrid) { out.webDirectUrl = null; out.webReferrer = null; }
  return out;
}

/** @returns {{url: string, mode: 'direct'|'proxy', reason: string, referrerPolicy?: 'origin'}} */
export function planPlayUrl(src) {
  const direct = src?.webDirectUrl || null;
  const proxy = src?.masterUrl || null;
  if (!direct) return { url: proxy, mode: 'proxy', reason: 'config-proxy' };
  // <video src> has no per-request referrer policy, so a progressive file on
  // a Referer-needing CDN cannot go direct.
  if (proxy && src?.webReferrer === 'origin' && src?.progressive) return { url: proxy, mode: 'proxy', reason: 'referrer-needs-fetch' };
  const plan = (mode, url, reason) => {
    const rp = directReferrerPolicy(src, mode);
    return rp ? { url, mode, reason, referrerPolicy: rp } : { url, mode, reason };
  };
  return plan('direct', direct, 'config-direct');
}

/**
 * The route this client can really use for a planned attempt. A direct row
 * whose CDN needs a Referer (webReferrer 'origin') can only send it through
 * hls.js's FetchLoader. Safari's native HLS (no hls.js) and an hls.js build
 * without FetchLoader cannot, so those clients play the row through its
 * proxy from the first request. This is a route choice made before any
 * request, never a retry after a failed direct play.
 * @returns {'direct'|'proxy'}
 */
export function clientRoute(src, mode, { native = false, fetchLoader = true } = {}) {
  if (mode !== 'direct' || !src?.masterUrl) return mode;
  if (directReferrerPolicy(src, mode) && (native || !fetchLoader)) return 'proxy';
  return mode;
}

/**
 * The failure reason to report for a row. The server counts "http 403/404/410"
 * in a report as evidence that the file's host is dead for every viewer
 * (lib/media/deadHosts.js). A direct play that fails before its first frame
 * saw only this viewer's network (a block, a geo rule, an expired link): it
 * used to be retried through the proxy and reported only if the proxy failed
 * too. Since that retry is gone (owner decision 2026-12-26) its code is sent as
 * "direct 403", which the server keeps as the reason but not as host evidence.
 * Proxied plays and mid-film failures keep "http NNN", as before.
 */
export function reportReason(reason, { direct = false, framed = true } = {}) {
  if (typeof reason !== 'string' || !direct || framed) return reason;
  return reason.replace(/\bhttp (\d{3})\b/g, 'direct $1');
}

// Only a FATAL error (hls.js gave up, or useHls escalated repeated manifest
// failures to fatal) counts. hls.js retries non-fatal load errors itself, and
// one transient fragment error must not fail the row.
export function isEarlyFailure(data, firstFrame) {
  if (firstFrame) return false;
  return Boolean(data?.fatal);
}

export function hostOf(url) {
  try { return new URL(url).hostname; } catch { return '?'; }
}

/** One greppable line per routing decision. */
export function logRoute(event, src, extra = '') {
  try {
    console.info(`[route] web ${event} provider=${src?.provider ?? '?'} host=${hostOf(src?.webDirectUrl || src?.masterUrl)}${extra ? ` ${extra}` : ''}`);
  } catch { /* logging must never break playback */ }
}
