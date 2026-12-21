'use strict';

// Per-provider prior for rows in the preferred language (Telugu), from what
// real players reported (owner, 2026-12-19). Inside the Telugu group a fast
// and reliable provider should rank first, and its Telugu row may answer
// without the EARLY_ANSWER_FLOOR_MS wait.
//
// Data: source_stats rows (POST /api/playback-report) updated in the last
// WINDOW_DAYS whose audio_lang is the preferred language. One row per title,
// provider and file: its latest state.
//   ok    played_ok_at set and play_fails 0
//   fail  play_fails > 0
//   p50   median startup_ms of the ok rows
// Below MIN_SAMPLES decided rows (ok + fail) a provider has no prior (null):
// its rows rank exactly as before.
//
// VM copy 2026-12-19, 7 days, Telugu: castletv 16 ok / 6 fail, netmirror
// 8/1, vidout 4/1, vidrock 3/1, multimovies 2/1, hubcloud 2/0.
//
// score = (reliability - 0.5) + (speed - 0.5), in [-1, 1]
//   reliability = (ok + 1) / (ok + fail + 2)
//   speed       = clamp((10000 - p50) / 8000, 0, 1)
// The speed scale was (30000 - p50) / 27000 until 2026-12-21. On it 2.5 s
// and 5.5 s scored 1.0 and 0.9, so reliability alone decided: on the VM copy
// of 2026-12-21 netmirror (12 ok / 1 fail, p50 5513) scored 0.77 and outranked
// castletv (22 / 8, p50 2499) at 0.72. The goal is a Telugu first frame under
// 3 s, so the scale now spans 2-10 s: castletv 0.66, netmirror 0.43.
// good: reliability >= GOOD_RELIABILITY and p50 <= GOOD_P50_MS.
// Cached TTL_MS so a request never scans SQLite.

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULTS = Object.freeze({
    windowDays: 7,
    ttlMs: 10 * 60 * 1000,
    minSamples: 5,
    goodReliability: 0.65,
    goodP50Ms: 6000,
    language: 'Telugu',
});

function median(xs) {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

const SPEED_FAST_MS = 2000;
const SPEED_SLOW_MS = 10000;
function speedOf(ms) {
    return ms == null ? 0 : Math.max(0, Math.min(1, (SPEED_SLOW_MS - ms) / (SPEED_SLOW_MS - SPEED_FAST_MS)));
}

/** source_stats rows -> Map provider -> prior (only providers at minSamples). */
function computePriors(rows, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const lang = String(o.language || '').toLowerCase();
    const per = new Map();
    for (const r of rows || []) {
        if (String(r.audio_lang || '').toLowerCase() !== lang) continue;
        const name = String(r.provider || '').toLowerCase();
        if (!name) continue;
        const p = per.get(name) || { ok: 0, fail: 0, startups: [] };
        const fails = Number(r.play_fails) || 0;
        if (fails > 0) p.fail += 1;
        else if (r.played_ok_at != null) {
            p.ok += 1;
            const st = Number(r.startup_ms);
            if (Number.isFinite(st) && st >= 0) p.startups.push(st);
        }
        per.set(name, p);
    }
    const out = new Map();
    for (const [provider, p] of per) {
        const n = p.ok + p.fail;
        if (n < o.minSamples) continue;
        const reliability = (p.ok + 1) / (n + 2);
        const p50Ms = median(p.startups);
        const score = (reliability - 0.5) + (speedOf(p50Ms) - 0.5);
        const good = reliability >= o.goodReliability && p50Ms != null && p50Ms <= o.goodP50Ms;
        out.set(provider, { provider, ok: p.ok, fail: p.fail, n, reliability, p50Ms, score, good });
    }
    return out;
}

/** readRows(since) -> source_stats rows (store.playbackSince). */
function createProviderPrior({ readRows, now = Date.now, ...opts } = {}) {
    const o = { ...DEFAULTS, ...opts };
    let cached = null;
    let cachedAt = -Infinity;
    function all() {
        const t = now();
        if (cached && t - cachedAt < o.ttlMs) return cached;
        let rows = [];
        try { rows = readRows(t - o.windowDays * DAY_MS) || []; } catch (e) {
            console.warn(`[provider-prior] playback read failed: ${e.message}`);
        }
        cached = computePriors(rows, o);
        cachedAt = t;
        return cached;
    }
    const get = (provider) => all().get(String(provider || '').toLowerCase()) || null;
    return {
        all,
        get,
        /** Ranking term for a preferred-language row; 0 without a prior. */
        score: (provider) => { const p = get(provider); return p ? p.score : 0; },
        /** A measured fast and reliable provider (floor relaxation). */
        good: (provider) => Boolean(get(provider)?.good),
        reset: () => { cached = null; cachedAt = -Infinity; },
    };
}

module.exports = { createProviderPrior, computePriors, speedOf, DEFAULTS };
