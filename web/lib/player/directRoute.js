/**
 * Web direct-vs-proxy decision for one row (owner rule 2026-11-21: proxy only
 * when required; the provider config on the server says when).
 *
 * The API row keeps its proxied `url` (masterUrl here) and, when the server's
 * lib/routing/providerRoutes.js marks the provider web-direct, also carries
 * `directUrl` (webDirectUrl here). A browser cannot set Referer, so only rows
 * the config marks web-direct ever get one.
 *
 * Direct is tried first. If it fails before the first frame, the SAME row is
 * retried once through the proxy before the player fails over to another
 * server. A row that failed direct stays on the proxy for this page session.
 */

export const DIRECT_FIRST_FRAME_MS = 10000;
// P6 (2026-11-22): before the first frame, a direct row that has received NO
// bytes for this long goes to the proxy now instead of waiting out the 10 s
// cap (Krack on 1.2.48: multimovies direct sat 10 s, total 15.9 s). A slow row
// that IS receiving bytes keeps the 10 s cap.
export const DIRECT_NO_BYTES_MS = 4000;

const failed = new Set();
const rowKey = (s) => `${s?.id ?? ''}|${s?.webDirectUrl ?? ''}`;

export function markDirectFailed(src) { failed.add(rowKey(src)); }
export function _resetDirectFailures() { failed.clear(); }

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
  if (!proxy) return plan('direct', direct, 'config-direct');
  if (failed.has(rowKey(src))) return { url: proxy, mode: 'proxy', reason: 'direct-failed-before' };
  return plan('direct', direct, 'config-direct');
}

// Only a FATAL error (hls.js gave up, or useHls escalated repeated manifest
// failures to fatal) counts. hls.js retries non-fatal load errors itself, and
// one transient fragment error must not pin the row to the proxy.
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
