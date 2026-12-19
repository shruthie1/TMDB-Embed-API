'use strict';
// Header profiles per media host (false-dead review 2026-12-19,
// docs/diagnostics/2026-12-19-selfheal-false-dead.md).
//
// Some CDNs judge the request headers, not the client: VidBolt's file CDN
// (bcdnt.hakunaymatata.com) answered 429 to a Referer and 206 with MP4 bytes
// without one (docs/diagnostics/2026-12-19-vidbolt-revive.md rows 4, 5, 16,
// 17). A 403 or 429 on a media fetch therefore tries ONE alternate profile:
//
//   referer     the row's own headers (Referer and Origin as the provider set them)
//   no-referer  the same headers without Referer and Origin
//
// When the alternate answers 2xx the host's profile is learned (SQLite,
// lib/selfheal/storeSection.js) and used first next time. When both fail the
// first answer stands and nothing is learned. Never more than one extra
// request per fetch. One log line per learned host:
// `[selfheal] header-profile <host> learned <profile> (<status> with <other>, <status> with it)`.

const HEADER_SENSITIVE = new Set([403, 429]);
const PROFILES = ['referer', 'no-referer'];

const isRefHeader = (k) => /^(referer|origin)$/i.test(k);
function strip(headers) {
    const out = {};
    for (const [k, v] of Object.entries(headers || {})) if (!isRefHeader(k)) out[k] = v;
    return out;
}
const hasReferer = (h) => Object.keys(h || {}).some(isRefHeader);
function hostOf(url) { try { return new URL(url).host.toLowerCase(); } catch { return null; } }

/** The headers for `profile`. `referer` needs `refererHeaders` when `headers` has none. */
function headersFor(profile, headers, refererHeaders = null) {
    if (profile === 'no-referer') return strip(headers);
    if (hasReferer(headers) || !refererHeaders) return { ...headers };
    return { ...headers, ...Object.fromEntries(Object.entries(refererHeaders).filter(([k]) => isRefHeader(k))) };
}

function createHeaderBook({ store = null, now = Date.now, log = (l) => console.log(l) } = {}) {
    const st = () => store || require('../../utils/store').getStore();
    function profileFor(host) {
        if (!host) return null;
        try { const r = st().selfhealHeaderGet(host); return r && PROFILES.includes(r.profile) ? r.profile : null; } catch { return null; }
    }
    function learn(host, profile, why) {
        if (!host || !PROFILES.includes(profile) || profileFor(host) === profile) return;
        log(`[selfheal] header-profile ${host} learned ${profile} (${why})`);
        try { st().selfhealHeaderPut({ host, profile, why: String(why || '').slice(0, 200), learned_at: now() }); } catch (e) { log(`[selfheal] header-profile store failed: ${e.message}`); }
    }
    /** The row headers as the host's learned profile wants them (unchanged when none is learned). */
    function apply(url, headers, refererHeaders = null) {
        const p = profileFor(hostOf(url));
        return p ? headersFor(p, headers, refererHeaders) : { ...headers };
    }
    return { profileFor, learn, apply };
}

/**
 * fetch(url) with the learned profile first; on a 403 or 429, ONE retry with
 * the other profile. Returns { res, headers, profile, learned }. `init` is
 * merged into each request (its headers on top, e.g. Range). The first
 * response's body is cancelled when the alternate is tried.
 */
async function fetchProfiled(fetchImpl, url, headers, { book = headerBook(), init = {}, refererHeaders = null } = {}) {
    const host = hostOf(url);
    const own = hasReferer(headers) ? 'referer' : 'no-referer';
    const first = book.profileFor(host) || own;
    const call = (h) => fetchImpl(url, { ...init, headers: { ...h, ...((init && init.headers) || {}) } });
    const h1 = headersFor(first, headers, refererHeaders);
    const res = await call(h1);
    if (!HEADER_SENSITIVE.has(res.status)) return { res, headers: h1, profile: first, learned: false };
    const other = first === 'referer' ? 'no-referer' : 'referer';
    const h2 = headersFor(other, headers, refererHeaders);
    // Nothing to vary (no Referer to drop and none to add): the answer stands.
    if (JSON.stringify(h2) === JSON.stringify(h1)) return { res, headers: h1, profile: first, learned: false };
    if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
    const alt = await call(h2);
    if (alt.ok) {
        book.learn(host, other, `${res.status} with ${first}, ${alt.status} with ${other}`);
        return { res: alt, headers: h2, profile: other, learned: true };
    }
    if (alt.body && typeof alt.body.cancel === 'function') alt.body.cancel().catch(() => {});
    return { res, headers: h1, profile: first, learned: false, altStatus: alt.status };
}

let shared = null;
function headerBook() { return shared || (shared = createHeaderBook()); }

module.exports = { createHeaderBook, headerBook, fetchProfiled, headersFor, strip, hostOf, HEADER_SENSITIVE, PROFILES };
