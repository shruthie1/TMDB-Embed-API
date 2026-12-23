'use strict';

// Metrics history for the admin API (docs/api/admin.md).
//
// Provider calls (providers/registry.js createFetchFunction, via
// wrapProviderFetch) and HTTP requests (lib/runtime/metrics.js requestCounter,
// via noteHttpRequest) land in in-memory minute buckets. Every 60 s, and on
// shutdown, the buckets go to SQLite (migration v8). Rows older than 30 days
// are pruned hourly. Reads merge the stored rows with the unflushed buckets,
// so a call shows up in the admin view at once, not a minute later.
//
// On the JSON store fallback nothing is stored (store.metricsHistory false):
// reads cover only the current process's unflushed minute and say so in
// `history.note`.
//
// Only request-path calls are counted. A canary probe (lib/selfheal/canary.js
// calls fetch with no `filters` in ctx) is still streamed live as a `call`
// event with origin 'canary', but stays out of the history: canary health has
// its own table (provider_canary), and counting probes would inflate "calls"
// and "rows per provider" for titles no viewer asked for.

const { EventEmitter } = require('events');
const B = require('./buckets');

const MINUTE_MS = 60000;
const DAY_MS = 86400000;
const RETENTION_DAYS = Number(process.env.METRICS_RETENTION_DAYS) || 30;
const FLUSH_MS = 60000;
const PRUNE_MS = 3600000;
const RANGES = {
    '1h': { span: 3600000, step: MINUTE_MS },
    '24h': { span: DAY_MS, step: 5 * MINUTE_MS },
    '7d': { span: 7 * DAY_MS, step: 3600000 },
    '30d': { span: 30 * DAY_MS, step: 6 * 3600000 },
};
const RECENT_ERRORS = 20;

const minuteOf = (ms) => Math.floor(ms / MINUTE_MS) * MINUTE_MS;
const dayOf = (ms) => Math.floor(ms / DAY_MS) * DAY_MS;

function emptyCounts() {
    return { calls: 0, ok: 0, empty: 0, error: 0, timeout: 0, streams: 0, telugu_rows: 0, ms_sum: 0, hist: B.emptyHist(),
        telugu_calls: 0, telugu_hist: B.emptyHist() };
}
function addCounts(into, r) {
    for (const k of ['calls', 'ok', 'empty', 'error', 'timeout', 'streams', 'telugu_rows', 'ms_sum', 'telugu_calls']) into[k] += Number(r[k]) || 0;
    into.hist = B.mergeHist(into.hist, r.hist);
    into.telugu_hist = B.mergeHist(into.telugu_hist, r.telugu_hist);
    return into;
}
function publicCounts(c) {
    return {
        calls: c.calls, ok: c.ok, empty: c.empty, error: c.error, timeout: c.timeout, streams: c.streams,
        teluguRows: c.telugu_rows,
        p50Ms: B.percentile(c.hist, 0.5), p95Ms: B.percentile(c.hist, 0.95),
    };
}

function createHistory({ store: storeArg = null, now = Date.now } = {}) {
    const storeOf = () => storeArg || require('../../utils/store').getStore();
    const calls = new Map();      // `${ts_min}|${provider}` -> counts
    const requests = new Map();   // ts_min -> request counters
    const titles = new Map();     // `${day}|${title}` -> hits
    const recentErrors = new Map(); // provider -> [{ ts, message }]
    const events = new EventEmitter();
    events.setMaxListeners(50);
    let flushTimer = null;
    let pruneTimer = null;
    let lastFlushAt = null;
    let lastFlushError = null;

    function persistent() {
        try { return storeOf().metricsHistory === true; } catch { return false; }
    }

    /**
     * One provider call. outcome: ok | empty | error | timeout.
     * origin 'request' is counted; any other origin is only streamed live.
     */
    function recordCall({ provider, outcome, ms = null, streams = 0, telugu = 0, origin = 'request', error = null, ts = now() }) {
        const name = String(provider || '').toLowerCase();
        if (!name || !['ok', 'empty', 'error', 'timeout'].includes(outcome)) return;
        if (origin === 'request') {
            const key = `${minuteOf(ts)}|${name}`;
            const c = calls.get(key) || emptyCounts();
            c.calls++;
            c[outcome]++;
            c.streams += Number(streams) || 0;
            c.telugu_rows += Number(telugu) || 0;
            if (Number.isFinite(ms) && ms >= 0) { c.ms_sum += Math.round(ms); B.addSample(c.hist, ms); }
            if (Number(telugu) > 0) {
                c.telugu_calls++;
                if (Number.isFinite(ms) && ms >= 0) B.addSample(c.telugu_hist, ms);
            }
            calls.set(key, c);
        }
        if (outcome === 'error' && error) {
            const list = recentErrors.get(name) || [];
            list.push({ ts, message: String(error).slice(0, 200), origin });
            if (list.length > RECENT_ERRORS) list.splice(0, list.length - RECENT_ERRORS);
            recentErrors.set(name, list);
        }
        events.emit('call', { ts, provider: name, outcome, ms: Number.isFinite(ms) ? Math.round(ms) : null,
            streams: Number(streams) || 0, telugu: Number(telugu) || 0, origin });
    }

    /** One HTTP request; `stream` details only for /api/streams/:type/:tmdbId answers. */
    function recordRequest({ stream = false, teluguHit = false, cacheLookup = false, cacheHit = false, title = null, ts = now() } = {}) {
        const m = minuteOf(ts);
        const r = requests.get(m) || { requests: 0, stream_requests: 0, telugu_hits: 0, cache_hits: 0, cache_lookups: 0 };
        r.requests++;
        if (stream) {
            r.stream_requests++;
            if (teluguHit) r.telugu_hits++;
            if (cacheLookup) r.cache_lookups++;
            if (cacheHit) r.cache_hits++;
            if (title) {
                const k = `${dayOf(ts)}|${title}`;
                titles.set(k, (titles.get(k) || 0) + 1);
            }
        }
        requests.set(m, r);
    }

    /** Write every bucket to the store. Never throws. Returns rows written. */
    function flush() {
        if (!calls.size && !requests.size && !titles.size) return 0;
        const minuteRows = [...calls].map(([k, c]) => {
            const i = k.indexOf('|');
            return { ts_min: Number(k.slice(0, i)), provider: k.slice(i + 1), ...c };
        });
        const reqRows = [...requests].map(([ts_min, r]) => ({ ts_min, ...r }));
        const titleRows = [...titles].map(([k, hits]) => {
            const i = k.indexOf('|');
            return { day: Number(k.slice(0, i)), title: k.slice(i + 1), hits };
        });
        if (!persistent()) {
            // Nothing to write to. Keep only the current minute so reads still
            // show live numbers without growing without bound.
            const cur = minuteOf(now());
            for (const k of [...calls.keys()]) if (Number(k.split('|')[0]) < cur) calls.delete(k);
            for (const k of [...requests.keys()]) if (k < cur) requests.delete(k);
            titles.clear();
            return 0;
        }
        try {
            const s = storeOf();
            s.metricsMinuteAdd(minuteRows);
            s.requestsMinuteAdd(reqRows);
            s.requestTitlesAdd(titleRows);
            calls.clear(); requests.clear(); titles.clear();
            lastFlushAt = now();
            lastFlushError = null;
            return minuteRows.length + reqRows.length + titleRows.length;
        } catch (e) {
            // Kept in memory for the next flush; the buckets are bounded by
            // minutes x providers, and a persistent failure is reported.
            lastFlushError = String(e && e.message || e).slice(0, 200);
            console.warn(`[metrics] history flush failed: ${lastFlushError}`);
            return 0;
        }
    }

    function prune(at = now()) {
        if (!persistent()) return 0;
        try {
            const cutoff = at - RETENTION_DAYS * DAY_MS;
            const s = storeOf();
            // Play counts (lib/plays) share the 30-day retention and this hourly
            // run, in their own try: a play prune failure never skips the metrics
            // prune (review 2026-12-19 L6).
            let plays = 0;
            try { plays = s.playsHistory === true ? s.playsPrune(dayOf(cutoff)) : 0; } catch (e) {
                console.warn(`[plays] prune failed: ${e.message}`);
            }
            return s.metricsPrune(minuteOf(cutoff), dayOf(cutoff)) + plays;
        } catch (e) {
            console.warn(`[metrics] history prune failed: ${e.message}`);
            return 0;
        }
    }

    function start() {
        if (flushTimer) return;
        flushTimer = setInterval(flush, FLUSH_MS); flushTimer.unref?.();
        pruneTimer = setInterval(() => prune(), PRUNE_MS); pruneTimer.unref?.();
        prune();
    }
    function stop() {
        clearInterval(flushTimer); clearInterval(pruneTimer);
        flushTimer = pruneTimer = null;
        flush();
    }

    // ---- reads ---------------------------------------------------------

    /** Stored + unflushed minute rows in [from, to), optionally one provider. */
    function minuteRows(from, to, provider = null) {
        const name = provider ? String(provider).toLowerCase() : null;
        let rows = [];
        if (persistent()) {
            try { rows = storeOf().metricsMinuteRange(from, to, name); } catch { rows = []; }
        }
        for (const [k, c] of calls) {
            const i = k.indexOf('|');
            const ts = Number(k.slice(0, i)); const p = k.slice(i + 1);
            if (ts >= from && ts < to && (!name || p === name)) rows.push({ ts_min: ts, provider: p, ...c });
        }
        return rows;
    }

    function requestRows(from, to) {
        let rows = [];
        if (persistent()) {
            try { rows = storeOf().requestsMinuteRange(from, to); } catch { rows = []; }
        }
        for (const [ts, r] of requests) if (ts >= from && ts < to) rows.push({ ts_min: ts, ...r });
        return rows;
    }

    /** Totals per provider since `since`: { name: publicCounts }. */
    function providerWindows(since, at = now()) {
        const per = new Map();
        for (const r of minuteRows(minuteOf(since), at + 1)) {
            per.set(r.provider, addCounts(per.get(r.provider) || emptyCounts(), r));
        }
        return Object.fromEntries([...per].map(([p, c]) => [p, publicCounts(c)]));
    }

    function emptyWindow() { return publicCounts(emptyCounts()); }

    /** { step, points } for provider (name or 'all') over a named range. */
    function timeseries({ provider = 'all', range = '24h', at = now() } = {}) {
        const spec = RANGES[range];
        if (!spec) throw Object.assign(new Error(`range must be one of ${Object.keys(RANGES).join(', ')}`), { code: 'BAD_RANGE' });
        const end = Math.floor(at / spec.step) * spec.step + spec.step;
        const start = end - spec.span;
        const name = provider && provider !== 'all' ? provider : null;
        const slots = new Map();
        for (let t = start; t < end; t += spec.step) slots.set(t, emptyCounts());
        for (const r of minuteRows(start, end, name)) {
            const t = Math.floor(r.ts_min / spec.step) * spec.step;
            const slot = slots.get(t);
            if (slot) addCounts(slot, r);
        }
        return { step: spec.step / 1000, points: [...slots].map(([ts, c]) => ({ ts, ...publicCounts(c) })) };
    }

    /** Request totals since `since`. */
    function requestTotals(since, at = now()) {
        const t = { requests: 0, stream_requests: 0, telugu_hits: 0, cache_hits: 0, cache_lookups: 0 };
        for (const r of requestRows(minuteOf(since), at + 1)) for (const k of Object.keys(t)) t[k] += Number(r[k]) || 0;
        return t;
    }

    /** Distinct titles asked for since `since` (UTC-day granularity). */
    function titleCount(since) {
        const fromDay = dayOf(since);
        if (persistent()) {
            // Write the unflushed titles first: a distinct count cannot be
            // merged from two halves without listing both.
            try {
                if (titles.size) {
                    storeOf().requestTitlesAdd([...titles].map(([k, hits]) => {
                        const i = k.indexOf('|');
                        return { day: Number(k.slice(0, i)), title: k.slice(i + 1), hits };
                    }));
                    titles.clear();
                }
                return storeOf().requestTitlesCount(fromDay);
            } catch { /* fall through to the in-memory count */ }
        }
        const keys = new Set();
        for (const k of titles.keys()) {
            const i = k.indexOf('|');
            if (Number(k.slice(0, i)) >= fromDay) keys.add(k.slice(i + 1));
        }
        return keys.size;
    }

    function status() {
        const p = persistent();
        return {
            persistent: p,
            retentionDays: RETENTION_DAYS,
            lastFlushAt,
            lastFlushError,
            note: p ? null : 'store is not SQLite (JSON fallback or memory): no history is kept; numbers cover the current minute of this process only',
        };
    }

    return {
        recordCall, recordRequest, flush, prune, start, stop,
        minuteRows, providerWindows, emptyWindow, timeseries, requestTotals, titleCount,
        recentErrors: (name) => (recentErrors.get(String(name).toLowerCase()) || []).slice().reverse(),
        onCall: (fn) => { events.on('call', fn); return () => events.off('call', fn); },
        listenerCount: () => events.listenerCount('call'),
        status,
        _pending: () => ({ calls: calls.size, requests: requests.size, titles: titles.size }),
    };
}

// ---- process-wide instance and hooks ---------------------------------------

let singleton = null;
function history() {
    if (!singleton) singleton = createHistory();
    return singleton;
}

let teluguOf = null;
function countTelugu(rows) {
    if (!Array.isArray(rows) || !rows.length) return 0;
    if (!teluguOf) teluguOf = require('../mmhub/lastKnownGood').isTelugu;
    let n = 0;
    for (const r of rows) { try { if (teluguOf(r)) n++; } catch { /* untagged row */ } }
    return n;
}

/**
 * Wrap a provider fetch so every call is counted. Behaviour of the wrapped
 * function is unchanged: same result, same rejection. ctx.filters marks a
 * request-path call (apiServer.js fetchProviderShared, the MM hub canary);
 * the self-heal canary passes none.
 */
function wrapProviderFetch(name, fn) {
    return async function (ctx) {
        const t0 = Date.now();
        const origin = ctx && ctx.filters !== undefined ? 'request' : 'canary';
        let r;
        try {
            r = await fn(ctx);
        } catch (e) {
            try {
                const outcome = require('../mmhub/upstreamFailure').isTitleMiss(e) ? 'empty' : 'error';
                history().recordCall({ provider: name, outcome, ms: Date.now() - t0, origin, error: e && e.message || e });
            }
            catch { /* metrics must never break a fetch */ }
            throw e;
        }
        try {
            const n = Array.isArray(r) ? r.length : 0;
            const outcome = r && r.timedOut ? 'timeout' : n > 0 ? 'ok' : 'empty';
            history().recordCall({ provider: name, outcome, ms: Date.now() - t0, streams: n,
                telugu: n ? countTelugu(r) : 0, origin });
        } catch { /* metrics must never break a fetch */ }
        return r;
    };
}

const STREAMS_PATH = /^\/api\/streams\/(movie|series)\/(\d+)$/;

/**
 * Count one HTTP request. For /api/streams/:type/:tmdbId, look at the JSON
 * answer when it goes out: Telugu row present, memo cache hit (body.cached).
 * Never throws and never changes the response.
 */
function noteHttpRequest(req, res) {
    try {
        const m = req.method === 'GET' && STREAMS_PATH.exec(req.path || '');
        if (!m) { history().recordRequest({}); return; }
        const origJson = res.json;
        let counted = false;
        res.json = function (body) {
            if (!counted) {
                counted = true;
                try {
                    const ok = body && Array.isArray(body.streams);
                    const q = req.query || {};
                    history().recordRequest({
                        stream: Boolean(ok),
                        teluguHit: ok && countTelugu(body.streams) > 0,
                        cacheLookup: ok && q.refresh !== '1',
                        cacheHit: ok && body.cached === true,
                        title: ok ? `${m[1]}:${m[2]}:${q.season || ''}:${q.episode || ''}` : null,
                    });
                } catch { /* metrics only */ }
            }
            return origJson.call(this, body);
        };
        res.on('close', () => { if (!counted) { counted = true; try { history().recordRequest({}); } catch { /* metrics only */ } } });
    } catch { /* metrics only */ }
}

module.exports = {
    createHistory, history, wrapProviderFetch, noteHttpRequest, countTelugu,
    RANGES, RETENTION_DAYS, MINUTE_MS, DAY_MS,
    _setHistory: (h) => { singleton = h; },
};
