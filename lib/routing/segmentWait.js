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
// The value is `<ms>.<sig>`, signed with a one-way key and bound to the
// upstream host, so a client cannot raise the limit for any other url or pick
// its own number. The key is HMAC(SEGMENT_WAIT_KEY, label) when that setting
// has 32+ characters: the web host writes the value on its rows' proxy urls and
// the VM's /ts-proxy checks it, so both hosts hold the same setting. Without
// it the VM (and the root project) derive the key from the session secret with
// the same label, as at 7647b6b: a value survives a restart and older values
// still verify. The web host calls useSettingKeyOnly() and never reads the
// session secret: without the setting it signs with a random key of its own
// process, and /ts-proxy keeps its base limits for those rows. The server writes it on the row's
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

const KEY_MIN_CHARS = 32;
const LABEL = 'proxy-segment-wait/v1';
let key = null;
let settingOnly = false;
/** The web host: only SEGMENT_WAIT_KEY signs, never a key from the session secret. */
function useSettingKeyOnly() {
    settingOnly = true;
    key = null;
}
function keyOf() {
    if (key) return key;
    const set = String(process.env.SEGMENT_WAIT_KEY || '').trim();
    if (set.length >= KEY_MIN_CHARS) {
        key = crypto.createHmac('sha256', set).update(`chitram-key|${LABEL}`).digest();
        return key;
    }
    if (set) console.warn(`[segment-wait] SEGMENT_WAIT_KEY is shorter than ${KEY_MIN_CHARS} characters; ignored`);
    if (settingOnly) {
        console.warn('[segment-wait] no SEGMENT_WAIT_KEY: segment limits are signed with a key of this process only');
        key = crypto.randomBytes(32);
    } else {
        key = require('../../utils/auth').hmacKey(LABEL);
    }
    return key;
}

/**
 * A key for another signature, derived one-way from SEGMENT_WAIT_KEY with its own label
 * (the web host's thumbnail urls use 'thumbs/v1'). null when the setting is unset or short.
 */
function settingKeyFor(label) {
    const set = String(process.env.SEGMENT_WAIT_KEY || '').trim();
    return set.length >= KEY_MIN_CHARS ? crypto.createHmac('sha256', set).update(`chitram-key|${label}`).digest() : null;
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

module.exports = { useSettingKeyOnly, settingKeyFor, signWait, verifyWait, waitParam, proxyDeadlines, SEGMENT_WAIT_CAP_MS, SEGMENT_WAIT_MARGIN_MS };
