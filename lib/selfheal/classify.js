'use strict';
// Failure -> heal kind. Pure; first matching rule wins.
//
//   blocked  Cloudflare challenge, cf-mitigated, vaplayer rateLimited:true.
//            Never a move: no rediscover for it.
//   host     DNS / refused / certificate errors, 404/410 on the base path,
//            an HTML page where an API answer was expected.
//   key      decrypt failed (GCM tag, CBC padding, garbage after decrypt).
//   token    page answered, its token was missing (vaplayer apiToken).
//   host/moved  a 301/302/307/308, or "moved to <host>" (redirectMove.js
//            describe): the host moved. `to` names the new host when known,
//            `approval` is true when the move was refused (other brand/path).
//   drift    404 on a path while the host root answers (path change), or a
//            2xx without the expected object; also the catch-all.
//   down     timeouts, resets, 5xx, 429/throttle, hosting quota (e.g. 1027).
//            A 403 without a quota response is blocked.
//
// Spec: docs/superpowers/specs/2026-11-21-provider-selfheal-design.md section 4.

const BLOCKED_RE = /Just a moment|cf-mitigated|"?rateLimited"?\s*:\s*true/i;
const HOST_RE = /ENOTFOUND|ECONNREFUSED|EAI_AGAIN|certificate|CERT_|ERR_TLS/i;
const KEY_RE = /bad decrypt|unable to authenticate data|decrypted value is not a URL|decrypt[\s\S]*JSON|JSON[\s\S]*decrypt/i;
const TOKEN_RE = /no apiToken/i;
// An HTML page where an API answer (JSON, ciphertext) was expected: a parked
// or moved host. Checked on the message only, after blocked (a Cloudflare
// challenge is HTML too). Keeps selfhealKeys I1 (onetouchtv HTML-200 heals).
const HTML_RE = /\(html\b|Unexpected token '?<'?|<!DOCTYPE html/i;
const DOWN_RE = /timeout|timed out|aborted|ETIMEDOUT/i;
const RESET_RE = /ECONNRESET|socket hang up|other side closed|EPIPE/i;
const QUOTA_RE = /\bquota\b|\b(?:error|code)\s*[:#]?\s*1027\b|owner has reached (?:their|the) plan limits|daily.{0,20}limit|limit.{0,10}exceed/i;

// lib/selfheal/redirectMove.js describe(): "HTTP 301 moved to <host>[, needs approval (...)]".
const MOVED_RE = /\bmoved to ([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i;

const BODY_SCAN = 65536;
// A plan limit that resets at 00:00 UTC (Cloudflare Workers 1027, "daily").
const DAILY_RE = /\b(?:error|code)\s*[:#]?\s*1027\b|owner has reached (?:their|the) plan limits|daily.{0,20}(?:limit|quota)/i;

/** Epoch ms of the next 00:00 UTC after `now`. */
function nextUtcMidnight(now = Date.now()) {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** True when a failed answer is a daily plan limit (wait to 00:00 UTC). */
function isDailyQuota(input = {}) {
    const status = Number(input.status) || 0;
    if (status >= 200 && status < 300) return false;
    return DAILY_RE.test(`${String(input.message || '')}\n${String(input.body || '').slice(0, BODY_SCAN)}`);
}

function header(headers, name) {
    if (!headers) return null;
    if (typeof headers.get === 'function') return headers.get(name);
    const k = Object.keys(headers).find((h) => h.toLowerCase() === name);
    return k ? headers[k] : null;
}

/**
 * input: { message, status, body, headers, base, hostAlive }
 *   base       true when the failed request was on the provider's base path
 *   hostAlive  true when `<host>/` answered 2xx/3xx while the path failed
 * A status inside the message (`HTTP 403`, `api HTTP 521 for ...`) counts as
 * the status when none is given. Returns { kind, rule }.
 *
 * Rulings (coordinator, 2026-11-21 review I1): 403 -> blocked; 429 -> down
 * rule throttle; 5xx -> down rule 5xx; transport timeouts and resets -> down
 * rule timeout|reset, which still may start a heal (a sinkholed host times
 * out). shouldHeal() is that gate.
 */
function explain(input = {}) {
    const message = String(input.message || '');
    // 64 KB: Cloudflare's 1027 page puts the error text past the first 4 KB
    // (Nexus 2026-12-19 read it as a 900 s throttle instead of a daily quota).
    const body = String(input.body || '').slice(0, BODY_SCAN);
    const inMsg = /\bHTTP (\d{3})\b/.exec(message);
    const status = Number(input.status) || (inMsg ? Number(inMsg[1]) : 0);
    const text = `${message}\n${body}`;
    // A 2xx body is page content (scripts often say "throttle"/"quota"); only
    // a failed response's body may signal quota or throttling.
    const ok = status >= 200 && status < 300;
    const failText = ok ? message : text;
    if (input.rule === 'quota' || QUOTA_RE.test(failText)) return { kind: 'down', rule: 'quota' };
    if (BLOCKED_RE.test(text) || header(input.headers, 'cf-mitigated')) return { kind: 'blocked', rule: 'cloudflare' };
    if (status === 403) return { kind: 'blocked', rule: 'http-403' };
    if (status === 429 || /rate.?limit|throttl/i.test(failText)) return { kind: 'down', rule: 'throttle' };
    if (status >= 500 && status < 600) return { kind: 'down', rule: '5xx' };
    // 2026-12-23: a 301 read as parser drift ("the page changed") for 7 h.
    const moved = MOVED_RE.exec(message);
    if (moved || [301, 302, 307, 308].includes(status)) {
        return { kind: 'host', rule: 'moved', to: moved ? moved[1].toLowerCase() : null, approval: /needs approval/i.test(message) };
    }
    if (HOST_RE.test(message)) return { kind: 'host', rule: 'dns' };
    if ((status === 404 || status === 410) && input.base && input.hostAlive !== true) return { kind: 'host', rule: 'base-404' };
    if (KEY_RE.test(message)) return { kind: 'key', rule: 'decrypt' };
    if (TOKEN_RE.test(message)) return { kind: 'token', rule: 'token-miss' };
    if (status === 404 && input.hostAlive === true) return { kind: 'drift', rule: 'path-404' };
    if (RESET_RE.test(message)) return { kind: 'down', rule: 'reset' };
    if (DOWN_RE.test(message)) return { kind: 'down', rule: 'timeout' };
    if (HTML_RE.test(message)) return { kind: 'host', rule: 'html' };
    return { kind: 'drift', rule: 'unexpected' };
}

/**
 * The one heal route for a classified failure. The request path
 * (providers/registry.js noteUpstream) and the canary (canary.js) both use it.
 *   host   host rediscovery: host, token, and a timeout or reset (a sinkholed
 *          host times out; coordinator ruling 2026-11-21 I1)
 *   key    key heal (providers with keyHeal), else host rediscovery
 *   path   drift with the host root alive and the path 404: the provider's
 *          own path trail (vidrift title page) can fix it
 *   drift  the host answers, its answer does not parse or holds nothing: no
 *          rediscovery can fix a parser. Recorded heal-needed (ledger) and
 *          re-verified on back-off. Prod 2026-12-12..19: vidrift ran 103 host
 *          rediscovers on this, 0 adopted.
 *   wait   blocked, quota, throttle, 5xx, partial: a new host cannot fix it;
 *          also empty (canary rule upstream-empty: the host answered JSON with
 *          no source on two mainstream titles, ShowsSt 2026-12-19)
 */
function healRoute(r) {
    if (r.kind === 'blocked' || r.kind === 'empty') return 'wait';
    // partial (canary): rows came back, part of the upstream failed.
    if (r.kind === 'down' && (r.rule === 'quota' || r.rule === 'throttle' || r.rule === '5xx' || r.rule === 'partial' || r.rule === 'slow')) return 'wait';
    if (r.kind === 'drift') return r.rule === 'path-404' ? 'path' : 'drift';
    if (r.kind === 'key') return 'key';
    return 'host';
}

/** True when a heal run can help: route host, key or path. */
function shouldHeal(r) {
    const route = healRoute(r);
    return route === 'host' || route === 'key' || route === 'path';
}

function classify(input) { return explain(input).kind; }

/**
 * One media fetch (segment, file, playlist) -> what it says about the row.
 *   ok        2xx
 *   quota     a daily plan limit (Cloudflare 1027): `until` is the next 00:00 UTC
 *   throttle  429: `until` from Retry-After when given (rule retry-after)
 *   refused   403 / 404 / 410: the host will not serve it
 *   slow      timeout, reset, network error, 5xx (an origin that answers
 *             late, 524 / 504): never refused. OneTouchTV 2026-12-19: a cold
 *             segment came back in 30.3 s.
 *   unknown   anything else
 * input: { status, message, headers, body, now }.
 */
function segmentVerdict(input = {}) {
    const now = Number(input.now) || Date.now();
    const status = Number(input.status) || 0;
    if (status >= 200 && status < 300) return { verdict: 'ok', rule: 'http-2xx' };
    if (isDailyQuota(input)) return { verdict: 'quota', rule: 'daily', until: nextUtcMidnight(now) };
    if (status === 429) {
        const ra = header(input.headers, 'retry-after');
        const secs = ra == null ? null : (/^\d+$/.test(String(ra).trim()) ? Number(ra) : Math.ceil((Date.parse(ra) - now) / 1000));
        if (Number.isFinite(secs) && secs > 0) return { verdict: 'throttle', rule: 'retry-after', until: now + secs * 1000 };
        return { verdict: 'throttle', rule: 'http-429' };
    }
    if (status === 403 || status === 404 || status === 410) return { verdict: 'refused', rule: `http-${status}` };
    if (status >= 500 && status < 600) return { verdict: 'slow', rule: `http-${status}` };
    const message = String(input.message || '');
    if (DOWN_RE.test(message) || RESET_RE.test(message) || /fetch failed|network|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(message)) return { verdict: 'slow', rule: 'network' };
    return { verdict: 'unknown', rule: status ? `http-${status}` : 'none' };
}

/** classify, plus one `[selfheal] classify <provider> <kind> rule=<rule>` line. */
function classifyAndLog(provider, input, { full = false } = {}) {
    const r = explain(input);
    console.warn(`[selfheal] classify ${provider} ${r.kind} rule=${r.rule} msg=${String((input && input.message) || '').slice(0, 120)}`);
    return full ? r : r.kind;
}

module.exports = { classify, explain, classifyAndLog, shouldHeal, healRoute, segmentVerdict, isDailyQuota, nextUtcMidnight };
