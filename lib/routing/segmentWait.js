'use strict';
// A server's own segment limit (its record's segmentTimeoutMs, OneTouchTV
// 35 s) carried through the proxy as a signed value.
//
// The proxy cut a slow segment before that limit: 500 at 30.02 s when headers
// came at 33 s (PROXY_BODY_TIMEOUT_MS 30 s), 502 at 25.05 s when the body
// paused 28 s (PROXY_BODY_STALL_MS 25 s), measured 2026-12-27. Raising
// both for every row would hold pool slots longer for every dead CDN (the
// 2026-09-22 pool wedge), so only that server's rows get the longer wait.
//
// The value is `<ms>.<sig>`, signed with a key derived from the session
// secret and bound to the upstream host, so a client cannot raise the limit
// for any other url or pick its own number. The server writes it on the row's
// proxied url (providerRoutes.routeStreams); /m3u8-proxy carries it onto every
// line it rewrites; /ts-proxy waits max(base, limit + SEGMENT_WAIT_MARGIN_MS),
// never more than SEGMENT_WAIT_CAP_MS. The margin lets the player's own limit
// (the same segmentTimeoutMs) decide first.

const crypto = require('crypto');

const SEGMENT_WAIT_CAP_MS = 60000;      // record maximum (lib/providers/schema.js LIMITS)
const SEGMENT_WAIT_MIN_MS = 5000;       // record minimum
const SEGMENT_WAIT_MARGIN_MS = 5000;
const SIG_LEN = 22;
const TOKEN_RE = /^(\d{1,9})\.([A-Za-z0-9_-]{22})$/;

let key = null;
function keyOf() {
    if (!key) key = require('../../utils/auth').hmacKey('proxy-segment-wait/v1');
    return key;
}

function hostOf(url) {
    try { return new URL(String(url)).host.toLowerCase(); } catch { return null; }
}

const clampMs = (ms) => Math.min(SEGMENT_WAIT_CAP_MS, Math.max(SEGMENT_WAIT_MIN_MS, Math.round(ms)));

function sigFor(ms, host) {
    return crypto.createHmac('sha256', keyOf()).update(`${ms}|${host}`).digest('base64url').slice(0, SIG_LEN);
}

/** `<ms>.<sig>` for `url`'s host, or '' when there is no limit or no host. */
function signWait(ms, url) {
    const n = Number(ms);
    const host = hostOf(url);
    if (!Number.isFinite(n) || n <= 0 || !host) return '';
    const v = clampMs(n);
    return `${v}.${sigFor(v, host)}`;
}

/** The limit in ms when `token` was signed by this server for `url`'s host, else null. */
function verifyWait(token, url) {
    const m = TOKEN_RE.exec(String(token == null ? '' : token));
    const host = hostOf(url);
    if (!m || !host) return null;
    const want = Buffer.from(sigFor(m[1], host));
    const got = Buffer.from(m[2]);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    return clampMs(Number(m[1]));
}

/** `&wait=<token>` for a proxy url to `url`, or ''. */
function waitParam(ms, url) {
    const t = ms ? signWait(ms, url) : '';
    return t ? `&wait=${t}` : '';
}

/** ts-proxy deadlines: the bases, or max(base, limit + margin) capped, for a verified value. */
function proxyDeadlines(token, url, { headerMs, stallMs }) {
    const seg = verifyWait(token, url);
    if (seg == null) return { headerMs, stallMs, segmentMs: null };
    const want = Math.min(SEGMENT_WAIT_CAP_MS, seg + SEGMENT_WAIT_MARGIN_MS);
    return { headerMs: Math.max(headerMs, want), stallMs: Math.max(stallMs, want), segmentMs: seg };
}

module.exports = { signWait, verifyWait, waitParam, proxyDeadlines, SEGMENT_WAIT_CAP_MS, SEGMENT_WAIT_MARGIN_MS };
