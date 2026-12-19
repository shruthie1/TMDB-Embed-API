'use strict';

// Which providers the first /api/streams answer waits for, from measured data
// (owner, 2026-12-19). The static PRIMARY_PROVIDERS list (castletv,netmirror)
// was the only wait set: on 656908 Castle had no Telugu and NetMirror's breaker
// was open, so the "primaries" were done at +1.0 s, the rest got 1.5 s, and
// the first answer went out with Russian and Hindi rows only. MultiMovies'
// Telugu row came at +3.35 s.
//
// Data: metrics_minute (lib/metrics/history.js) over the last WINDOW_DAYS.
//   telugu_calls / telugu_hist  calls that returned >= 1 Telugu row, and their
//                               latency (migration v9).
//   A pre-v9 row (telugu_hist null) counts as one Telugu call when it has
//   telugu_rows > 0, timed by its all-calls histogram.
//
// Plan:
//   fast      providers with >= MIN_CALLS calls and >= 1 Telugu call, ranked by
//             value = Telugu hit rate x share of Telugu calls done within
//             TARGET_MS; the top TOP_K with value >= MIN_VALUE.
//   noTelugu  providers with >= NO_TELUGU_MIN_CALLS calls and 0 Telugu calls.
//             With no Telugu row in hand, the answer does not wait for these.
//   source    'data', or 'seed' (fewer than MIN_TOTAL_CALLS calls in the
//             window): then fast = the env seed (PRIMARY_PROVIDERS) and
//             noTelugu is empty, so nothing is cut on a guess.
// The plan is cached TTL_MS so a request never scans SQLite.

const B = require('../metrics/buckets');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULTS = Object.freeze({
    windowDays: 7,
    ttlMs: 10 * 60 * 1000,
    minCalls: 3,
    minTotalCalls: 20,
    noTeluguMinCalls: 20,
    targetMs: 6000,
    topK: 4,
    minValue: 0.05,
});

/** Share of a histogram's samples at or under ms (bucket upper bounds). */
function shareWithin(hist, ms) {
    if (!Array.isArray(hist)) return 0;
    const total = hist.reduce((s, n) => s + (Number(n) || 0), 0);
    if (!total) return 0;
    let within = 0;
    for (let i = 0; i < B.BOUNDS_MS.length && i < hist.length; i++) {
        if (B.BOUNDS_MS[i] <= ms) within += Number(hist[i]) || 0;
    }
    return within / total;
}

/** metrics_minute rows -> Map provider -> { calls, teluguCalls, teluguHist }. */
function profilesFromRows(rows) {
    const per = new Map();
    for (const r of rows || []) {
        const name = String(r.provider || '').toLowerCase();
        if (!name) continue;
        const p = per.get(name) || { calls: 0, teluguCalls: 0, teluguHist: B.emptyHist() };
        p.calls += Number(r.calls) || 0;
        if (Array.isArray(r.telugu_hist)) {
            p.teluguCalls += Number(r.telugu_calls) || 0;
            p.teluguHist = B.mergeHist(p.teluguHist, r.telugu_hist);
        } else if ((Number(r.telugu_rows) || 0) > 0) {
            // Pre-v9 minute: at least one call had Telugu. Its time is the
            // minute's all-calls histogram, scaled to one sample.
            p.teluguCalls += 1;
            const h = Array.isArray(r.hist) ? r.hist : null;
            const p50 = B.percentile(h, 0.5);
            if (p50 != null) B.addSample(p.teluguHist, p50);
        }
        per.set(name, p);
    }
    return per;
}

function computePlan(rows, { seed = [], ...opts } = {}) {
    const o = { ...DEFAULTS, ...opts };
    const per = profilesFromRows(rows);
    const total = [...per.values()].reduce((s, p) => s + p.calls, 0);
    const profiles = [...per].map(([provider, p]) => {
        const rate = p.calls ? Math.min(1, p.teluguCalls / p.calls) : 0;
        return {
            provider, calls: p.calls, teluguCalls: p.teluguCalls, rate,
            p50Ms: B.percentile(p.teluguHist, 0.5), p90Ms: B.percentile(p.teluguHist, 0.9),
            value: rate * shareWithin(p.teluguHist, o.targetMs),
        };
    }).sort((a, b) => b.value - a.value || b.rate - a.rate || a.provider.localeCompare(b.provider));
    const seedList = (seed || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    if (total < o.minTotalCalls) {
        return { source: 'seed', fast: seedList, noTelugu: new Set(), profiles, totalCalls: total };
    }
    const fast = profiles.filter((p) => p.calls >= o.minCalls && p.teluguCalls > 0 && p.value >= o.minValue)
        .slice(0, o.topK).map((p) => p.provider);
    const noTelugu = new Set(profiles.filter((p) => p.calls >= o.noTeluguMinCalls && p.teluguCalls === 0)
        .map((p) => p.provider));
    if (!fast.length) return { source: 'seed', fast: seedList, noTelugu, profiles, totalCalls: total };
    return { source: 'data', fast, noTelugu, profiles, totalCalls: total };
}

/**
 * readRows(from, to) -> metrics_minute rows (history().minuteRows).
 * lkgFor(title) -> last-known-good Telugu rows of the title ([{ provider }]).
 */
function createTeluguWait({ readRows, lkgFor = () => [], seed = [], now = Date.now, ...opts } = {}) {
    const o = { ...DEFAULTS, ...opts };
    let cached = null;
    let cachedAt = -Infinity;
    function plan() {
        const t = now();
        if (cached && t - cachedAt < o.ttlMs) return cached;
        let rows = [];
        try { rows = readRows(t - o.windowDays * DAY_MS, t + 1) || []; } catch (e) {
            console.warn(`[telugu-wait] metrics read failed: ${e.message}`);
        }
        cached = computePlan(rows, { ...o, seed });
        cachedAt = t;
        return cached;
    }
    /**
     * The wait set for one request: the fast providers plus any provider that
     * gave this title a Telugu row before (per-title memory), minus providers
     * whose breaker is open or that are throttled (they answer [] at once).
     */
    function forRequest(title, { skip = () => false, selected = null } = {}) {
        const p = plan();
        let memory = [];
        try { memory = [...new Set((lkgFor(title) || []).map((r) => String(r.provider || '').toLowerCase()).filter(Boolean))]; } catch { memory = []; }
        const inSel = (n) => !selected || selected.includes(n);
        const wait = [...new Set([...memory, ...p.fast])].filter((n) => inSel(n) && !skip(n));
        // A provider that gave this title Telugu is never cut as non-Telugu.
        const noTelugu = new Set([...p.noTelugu].filter((n) => !memory.includes(n)));
        return { wait: new Set(wait), order: wait, memory: new Set(memory), noTelugu, source: p.source, plan: p };
    }
    function reset() { cached = null; cachedAt = -Infinity; }
    return { plan, forRequest, reset };
}

/**
 * How long the answer waits once the wait phase is over (apiServer).
 * Telugu in hand: FIRST_ANSWER_GRACE_MS, but not before EARLY_ANSWER_FLOOR_MS
 * from request start, unless the Telugu row came from a provider that gave
 * this title Telugu before (repeatHit) or from one whose measured playback is
 * fast and reliable (priorGood, lib/runtime/providerPrior.js). Web 2026-12-19:
 * HubCloud Telugu at +1463 ms waited for the 2500 ms floor.
 * No Telugu in hand: SECONDARY_GRACE_MS, as before.
 */
function answerGraceMs({ teluguInHand, repeatHit = false, priorGood = false, elapsedMs, graceMs, floorMs, secondaryMs }) {
    if (!teluguInHand) return secondaryMs;
    if (repeatHit || priorGood) return graceMs;
    return Math.max(graceMs, floorMs - elapsedMs);
}

module.exports = { createTeluguWait, computePlan, profilesFromRows, shareWithin, answerGraceMs, DEFAULTS };
