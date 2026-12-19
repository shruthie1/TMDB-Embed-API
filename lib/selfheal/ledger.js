'use strict';
// Heal ledger: what self-heal has tried per provider, and when it may try
// again. One SQLite row per provider (utils/store.js "heal ledger" section),
// so a restart keeps the back-off and the quarantine.
//
// Prod VM1 2026-12-12..19 (docs/diagnostics/2026-12-19-selfheal-architecture.md):
// 537 canary fails and 0 heals; 151 request-path rediscovers and 1 adopt;
// vidrift rediscovered 103 times with its own probe saying "drift". The old
// guard was a fixed 30-min cooldown held in memory (utils/upstreamBase.js).
//
// States:
//   ok           last check passed (or nothing recorded yet)
//   drift        heal-needed: the host answers, the parser or catalogue does
//                not. No host rediscovery; the canary re-verifies on back-off.
//   failing      a heal or a re-verify failed; next try after back-off
//   healing      a heal was applied; ok only after a rerun of the check passes
//   throttled    the provider asked us to wait (429 / Retry-After); not a fail
//   quarantined  QUARANTINE_AFTER failed heals in a row with no real request
//                hit in between: out of the request fan-out
//                (providers/registry.js getProvider), still probed by the
//                canary on back-off, back after one verified pass. No alerts
//                (spec 2026-11-21 non-goal); visible on /api/health.
//
// Back-off: 30 min, 1 h, 2 h, ... capped at 24 h, the shape of
// lib/mmhub/canary.js backoffMs. Six failed heals take 30+60+120+240+480 min
// (15.5 h) after the first, so quarantine needs about a day of failure.
//
// Logs (greppable): `[heal] <name> ledger|quarantine|released|verified ...`.

const MIN = 60 * 1000;
const BASE_MS = 30 * MIN;
const CAP_MS = 24 * 60 * MIN;
const QUARANTINE_AFTER = 6;

// Kinds that are not a failed heal: the host answered, the parser or the
// catalogue did not (review 2026-12-19 finding 5). Only host, key, token and
// down (a timeout/reset routes to a host heal) count toward quarantine.
const NOT_A_HEAL_FAIL = new Set(['drift', 'notlisted', 'titleempty', 'empty']);
function countsTowardQuarantine(kind) {
    return !NOT_A_HEAL_FAIL.has(String(kind == null ? '' : kind).toLowerCase().replace(/[^a-z]/g, ''));
}

function backoffMs(failed) { return Math.min(CAP_MS, BASE_MS * 2 ** Math.max(0, failed - 1)); }

const lc = (v) => String(v == null ? '' : v).trim().toLowerCase();
const EMPTY = { state: 'ok', kind: null, attempts: 0, failed: 0, waits: 0, fail_since: null, last_result: null,
    last_error: null, last_attempt_at: null, next_allowed_at: null, last_ok_at: null, quarantined_at: null, heal_how: null };

// Never quarantine a provider the canary never runs: nothing could release it.
function defaultCanQuarantine(name) {
    try { return !require('./canary').EXCLUDED.has(name); } catch { return true; }
}

/**
 * store: utils/store.js (healLedgerGet/healLedgerAll/healLedgerPut, providerHealth)
 * now, log: test seams.
 */
function createLedger({ store, now = Date.now, log = (l) => console.warn(l), canQuarantine = defaultCanQuarantine }) {
    const cache = new Map();

    function get(name) {
        const key = lc(name);
        if (cache.has(key)) return cache.get(key);
        let row = null;
        try { row = store.healLedgerGet(key); } catch (e) { log(`[heal] ${key} ledger read failed: ${e.message}`); }
        const r = { ...EMPTY, ...(row || {}), provider: key };
        cache.set(key, r);
        return r;
    }

    function put(name, fields) {
        const key = lc(name);
        let row = { ...get(key), ...fields, provider: key };
        try { row = { ...EMPTY, ...store.healLedgerPut(row) }; } catch (e) { log(`[heal] ${key} ledger write failed: ${e.message}`); }
        cache.set(key, row);
        return row;
    }

    // The newest real request hit for name (provider_health.last_ok_at,
    // written by lib/runtime/metrics.js), or 0.
    function lastHit(name) {
        try { return Number(store.providerHealth(name)?.last_ok_at) || 0; } catch { return 0; }
    }

    function canAttempt(name) {
        const r = get(name);
        return r.next_allowed_at == null || now() >= Number(r.next_allowed_at);
    }

    function isQuarantined(name) { return get(name).state === 'quarantined'; }

    /** Heal-needed, no heal run. Writes only on a state change. */
    function noteDrift(name, { rule = null, error = null } = {}) {
        const r = get(name);
        if (r.state === 'drift' || r.state === 'quarantined' || r.state === 'failing') return r;
        log(`[heal] ${r.provider} ledger drift${rule ? ` rule=${rule}` : ''}: heal-needed, no host rediscovery`);
        return put(name, { state: 'drift', kind: 'drift', last_error: error ? String(error).slice(0, 300) : r.last_error });
    }

    /** A heal was applied (host, key or path). Not ok until a rerun passes. */
    function recordApplied(name, { how = null } = {}) {
        const r = get(name);
        const t = now();
        log(`[heal] ${r.provider} ledger applied${how ? ` how=${how}` : ''}; healing until a rerun passes`);
        return put(name, { state: 'healing', attempts: r.attempts + 1, last_result: 'applied', last_attempt_at: t,
            next_allowed_at: t + BASE_MS, heal_how: how || r.heal_how });
    }

    /**
     * A heal or a re-verify failed. attempt:false when the same attempt was
     * already counted (a rerun after recordApplied).
     */
    function recordFail(name, { kind = null, result = 'failed', error = null, attempt = true } = {}) {
        if (!countsTowardQuarantine(kind)) return recordDriftFail(name, { kind, result, error, attempt });
        const r = get(name);
        const t = now();
        let failed = r.failed;
        let since = r.fail_since;
        const hit = lastHit(r.provider);
        if (failed > 0 && hit && hit > (Number(since) || 0)) {
            log(`[heal] ${r.provider} ledger streak reset: a request hit at ${new Date(hit).toISOString()} after the streak began`);
            failed = 0;
        }
        failed += 1;
        if (failed === 1) since = t;
        const quarantine = failed >= QUARANTINE_AFTER && canQuarantine(r.provider);
        const next = t + backoffMs(failed);
        const state = quarantine ? 'quarantined' : (kind === 'drift' ? 'drift' : 'failing');
        if (quarantine && r.state !== 'quarantined') {
            log(`[heal] ${r.provider} quarantine after ${failed} failed heals: out of the request fan-out; canary re-probes at ${new Date(next).toISOString()}`);
        }
        log(`[heal] ${r.provider} ledger fail ${failed}/${QUARANTINE_AFTER} kind=${kind || '-'} result=${result} next=+${Math.round(backoffMs(failed) / MIN)}m`);
        return put(name, {
            state, kind: kind || r.kind, attempts: r.attempts + (attempt ? 1 : 0), failed, waits: 0, fail_since: since,
            last_result: result, last_error: error ? String(error).slice(0, 300) : r.last_error,
            last_attempt_at: t, next_allowed_at: next,
            quarantined_at: quarantine ? (r.quarantined_at || t) : null,
        });
    }

    /**
     * A parser or catalogue miss (drift, not listed): the host answered, so
     * no heal can fix it and it never counts toward quarantine (review
     * 2026-12-19 finding 5). Back-off is twice the drift's age (30 min, 1 h,
     * 3 h ... 24 h). A quarantined provider whose host answers again is released:
     * the quarantine was for its host, and the request hit streak reset can
     * only fire once it is back in the fan-out.
     */
    function recordDriftFail(name, { kind, result, error, attempt }) {
        const r = get(name);
        const t = now();
        const since = Number(r.fail_since) || t;
        const wait = Math.min(CAP_MS, Math.max(BASE_MS, 2 * (t - since)));
        const release = r.state === 'quarantined';
        if (release) log(`[heal] ${r.provider} released from quarantine (canary reached the host: ${kind || 'drift'})`);
        log(`[heal] ${r.provider} ledger drift-fail kind=${kind || '-'} result=${result} (not a failed heal) next=+${Math.round(wait / MIN)}m`);
        return put(name, {
            state: 'drift', kind: 'drift', attempts: r.attempts + (attempt ? 1 : 0),
            failed: release ? 0 : r.failed, fail_since: release ? t : since, waits: 0,
            last_result: result, last_error: error ? String(error).slice(0, 300) : r.last_error,
            last_attempt_at: t, next_allowed_at: t + wait, quarantined_at: null,
        });
    }

    /** The provider asked us to wait. until: its window end, when known. Not a fail. */
    function recordWait(name, { until = null, error = null } = {}) {
        const r = get(name);
        const t = now();
        const waits = (r.waits || 0) + 1;
        const next = Number(until) > t ? Number(until) : t + backoffMs(waits);
        return put(name, { state: r.state === 'quarantined' ? 'quarantined' : 'throttled', waits, next_allowed_at: next,
            last_result: 'throttled', last_error: error ? String(error).slice(0, 300) : r.last_error });
    }

    /**
     * A verified pass: the failing check reran and passed. source 'request'
     * (a real request returned rows) cannot release a quarantine; a canary
     * pass can. No write when nothing changes.
     */
    function recordOk(name, source = 'canary-pass') {
        const r = get(name);
        if (r.state === 'quarantined' && source === 'request') return r;
        if (r.state === 'ok' && !r.failed && !r.waits && r.next_allowed_at == null) return r;
        const t = now();
        if (r.state === 'quarantined') log(`[heal] ${r.provider} released from quarantine (${source})`);
        else log(`[heal] ${r.provider} verified ok (${source}; was ${r.state})`);
        return put(name, { state: 'ok', kind: null, failed: 0, waits: 0, fail_since: null, next_allowed_at: null,
            quarantined_at: null, last_ok_at: t, last_result: `verified:${source}` });
    }

    /** /api/health view: every ledger row, and the quarantined names. */
    function snapshot() {
        let rows = [];
        try { rows = store.healLedgerAll() || []; } catch (e) { return { error: e.message, quarantined: [], providers: {} }; }
        const iso = (v) => (v == null ? null : new Date(Number(v)).toISOString());
        const providers = {};
        for (const raw of rows) {
            const r = { ...EMPTY, ...raw, ...(cache.get(raw.provider) || {}) };
            providers[r.provider] = {
                state: r.state, kind: r.kind, failedHeals: r.failed, attempts: r.attempts, lastResult: r.last_result,
                lastError: r.last_error, lastAttemptAt: iso(r.last_attempt_at), nextAllowedAt: iso(r.next_allowed_at),
                lastOkAt: iso(r.last_ok_at), quarantinedAt: iso(r.quarantined_at), healHow: r.heal_how,
            };
        }
        return {
            quarantineAfter: QUARANTINE_AFTER,
            quarantined: Object.keys(providers).filter((n) => providers[n].state === 'quarantined'),
            providers,
        };
    }

    return { get, canAttempt, isQuarantined, noteDrift, recordApplied, recordFail, recordWait, recordOk, snapshot };
}

// The process-wide ledger over utils/store.js getStore(). Rebuilt when the
// store is swapped (tests).
let inst = null;
let instStore = null;
function ledger() {
    const s = require('../../utils/store').getStore();
    if (!inst || instStore !== s) { inst = createLedger({ store: s }); instStore = s; }
    return inst;
}
function _reset() { inst = null; instStore = null; }
// Test seam (utils/upstreamBase.js _reset): forget every heal attempt, as the
// old in-memory cooldown was forgotten. Rows are blanked, not deleted.
function _clear() {
    try {
        const s = require('../../utils/store').getStore();
        for (const r of s.healLedgerAll() || []) s.healLedgerPut({ ...EMPTY, provider: r.provider });
    } catch { /* no store in this test */ }
    _reset();
}

module.exports = { createLedger, ledger, backoffMs, QUARANTINE_AFTER, BASE_MS, CAP_MS, _reset, _clear };
