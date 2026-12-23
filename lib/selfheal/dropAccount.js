'use strict';
// Drop accounting (2026-12-19 false-dead review,
// docs/diagnostics/2026-12-19-selfheal-false-dead.md).
//
// Every resolver that filters what its upstream listed says how many
// candidates it found, how many rows it kept, and why each other one went.
// VidBolt 2026-12-19: the upstream listed 12 mp4 files and 4 vega playlists
// that play; our parser dropped all 16 and kept one refused row, and the
// provider was reported dead. With an account that answer reads
// `found=17 kept=1 usable=0 state=dropped-all drops=unsupported-kind:12,no-variants:4`.
//
// States:
//   ok           at least one usable row (drops, if any, are listed)
//   empty        the upstream listed nothing (found 0)
//   dropped-all  found > 0, no usable row, and at least one drop was OUR
//                choice (parser, shape, policy). Our side is broken or the
//                upstream shape changed: never upstream-empty, never dead,
//                never a breaker miss.
//   refused      found > 0, no usable row, every drop or kept row was the
//                upstream's refusal (HTTP 4xx, dead segments)
//   slow         found > 0, nothing usable, and only timeouts in the way
//
// A label drop (a Telugu claim left unverified) is counted apart: the row
// stays, only its tag went. Never drop a row or a label to make a state ok.

const REASON_CLASS = {
    'unsupported-kind': 'ours', 'no-variants': 'ours', parse: 'ours', shape: 'ours', policy: 'ours', hevc: 'ours',
    http: 'upstream', refused: 'upstream', 'dead-segments': 'upstream', disguised: 'upstream', placeholder: 'upstream', 'master-http': 'upstream',
    timeout: 'slow', network: 'slow', budget: 'slow', 'master-unreadable': 'slow',
    label: 'label',
};
// A reason nobody classed yet is a filter of ours until shown otherwise.
const reasonClass = (r) => REASON_CLASS[r] || 'ours';
const REASON_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;

function createDropAccount(provider, { tmdbId = null } = {}) {
    let found = 0;
    const drops = {};
    const variants = {};
    const v = (name) => (variants[name || '-'] ||= { found: 0, kept: 0, usable: 0, drops: {} });
    return {
        /** n candidates the upstream listed (under `variant`, e.g. a server or source name). */
        found(n = 1, variant = null) { found += n; v(variant).found += n; },
        /** One candidate not turned into a row, and why. */
        drop(reason, variant = null, n = 1) {
            const r = REASON_RE.test(String(reason)) ? String(reason) : 'other';
            drops[r] = (drops[r] || 0) + n;
            const x = v(variant);
            x.drops[r] = (x.drops[r] || 0) + n;
        },
        /** One row kept under `variant`. */
        keep(row, variant = null) {
            const x = v(variant);
            x.kept += 1;
            if (usable(row)) x.usable += 1;
        },
        /** The account for the rows the call returns. */
        summary(rows = []) { return summarise(provider, tmdbId, found, drops, variants, Array.isArray(rows) ? rows : []); },
    };
}

/**
 * A kept row the provider's own byte check proved dead is kept but not
 * usable. A timeout, network error, 5xx or 429 proves nothing (segmentVerify
 * provenDead, the shared rule; review 2026-12-20).
 */
function usable(row) { return Boolean(row) && !require('../media/segmentVerify').provenDead(row.byteCheck); }

function summarise(provider, tmdbId, found, drops, variants, rows) {
    const kept = rows.length;
    const ok = rows.filter(usable).length;
    let ours = 0; let upstream = 0; let slow = 0; let labels = 0;
    for (const [r, n] of Object.entries(drops)) {
        const c = reasonClass(r);
        if (c === 'ours') ours += n; else if (c === 'upstream') upstream += n; else if (c === 'slow') slow += n; else labels += n;
    }
    let state;
    if (!found && !kept) state = 'empty';
    else if (ok > 0) state = 'ok';
    else if (ours > 0) state = 'dropped-all';
    else if (kept > 0 || upstream > 0) state = 'refused';
    else if (slow > 0) state = 'slow';
    else state = 'empty';
    return {
        provider: String(provider || '').toLowerCase(), tmdbId: tmdbId == null ? null : String(tmdbId),
        found: Math.max(found, kept), kept, usable: ok, drops: { ...drops }, labelDrops: labels,
        variants: JSON.parse(JSON.stringify(variants)), state,
    };
}

/** One greppable line: `[selfheal] drops <provider> <tmdb> found= kept= usable= state= drops=r:n,...`. */
function line(s) {
    const d = Object.entries(s.drops || {}).map(([k, n]) => `${k}:${n}`).join(',') || '-';
    return `[selfheal] drops ${s.provider} ${s.tmdbId || '-'} found=${s.found} kept=${s.kept} usable=${s.usable} state=${s.state} drops=${d}`;
}

/** Puts the account on the rows the provider returns (same pattern as upstreamError). */
function attach(rows, s) {
    // Non-enumerable: callers that compare or spread the row list see the
    // same array as before; registry and canary read rows.drops directly.
    if (Array.isArray(rows) && s) Object.defineProperty(rows, 'drops', { value: s, enumerable: false, configurable: true, writable: true });
    return rows;
}

/**
 * Log and store one account. Logged when something was dropped or the state
 * is not ok; stored when the upstream listed anything (the admin provider
 * page shows the latest per provider and source: server or apk).
 */
function record(s, { source = 'server', store = null, log = (l) => console.log(l), now = Date.now } = {}) {
    if (!s) return s;
    const dropped = Object.keys(s.drops || {}).length > 0;
    if (dropped || s.state !== 'ok') log(`${line(s)}${source === 'server' ? '' : ` source=${source}`}`);
    if (s.state === 'dropped-all') log(`[selfheal] dropped-all ${s.provider} ${s.tmdbId || '-'} source=${source}: upstream listed ${s.found}, we kept no usable row. Our parser or the upstream shape; not upstream-empty, not dead, no breaker miss`);
    if (!s.found) return s;
    try {
        const st = store || require('../../utils/store').getStore();
        if (st && typeof st.selfhealDropsPut === 'function') st.selfhealDropsPut({ ...s, source, at: now() });
    } catch (e) { log(`[selfheal] drops store failed: ${e.message}`); }
    return s;
}

/**
 * The APK's account from a `provider` event (docs/api/events.md `drops`).
 * Counts are clamped; unknown keys are ignored. Null when malformed.
 */
function fromEvent(provider, d, tmdbId = null) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    const int = (x) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Math.min(10000, Math.trunc(Number(x))) : null);
    const found = int(d.found); const kept = int(d.kept);
    if (found == null || kept == null) return null;
    const drops = {};
    if (d.reasons && typeof d.reasons === 'object' && !Array.isArray(d.reasons)) {
        for (const [k, n] of Object.entries(d.reasons).slice(0, 8)) {
            if (REASON_RE.test(k) && int(n) != null) drops[k] = int(n);
        }
    }
    const usableN = int(d.usable);
    const rows = Array.from({ length: kept }, (_, i) => (usableN != null && i >= usableN ? { byteCheck: { ok: false } } : {}));
    return summarise(provider, tmdbId, found, drops, {}, rows);
}

module.exports = { createDropAccount, summarise, line, attach, record, fromEvent, reasonClass, usable, REASON_CLASS };
