'use strict';

// Fixed latency buckets for provider-call percentiles.
//
// A minute row stores counts per bucket, not raw samples, so any range can be
// merged by adding arrays. A percentile is the upper bound of the bucket that
// holds it: p95 = 5000 means "95% of calls finished in 5 s or less". The last
// bucket is open; a percentile that lands there reports OVERFLOW_MS (the
// provider deadline is 20 s, so only a hung call lands past 30 s).
//
// Bounds follow measured provider timings (providers/registry.js comments):
// onetouchtv ~100 ms, castletv 0.5-1.5 s, mapple 1-3 s, netmirror cold 7-9 s.

const BOUNDS_MS = [50, 100, 250, 500, 1000, 2000, 3000, 5000, 8000, 12000, 20000, 30000];
const OVERFLOW_MS = 30000;
const SIZE = BOUNDS_MS.length + 1;

function emptyHist() { return new Array(SIZE).fill(0); }

function bucketOf(ms) {
    const v = Number(ms);
    if (!Number.isFinite(v) || v < 0) return -1;
    for (let i = 0; i < BOUNDS_MS.length; i++) if (v <= BOUNDS_MS[i]) return i;
    return BOUNDS_MS.length;
}

function addSample(hist, ms) {
    const i = bucketOf(ms);
    if (i >= 0) hist[i]++;
    return hist;
}

/** Element-wise sum; either side may be null or a shorter (older) array. */
function mergeHist(a, b) {
    const out = emptyHist();
    for (const h of [a, b]) {
        if (!Array.isArray(h)) continue;
        for (let i = 0; i < SIZE && i < h.length; i++) out[i] += Number(h[i]) || 0;
    }
    return out;
}

/** q in (0,1]. Null when the histogram holds no samples. */
function percentile(hist, q) {
    if (!Array.isArray(hist)) return null;
    const total = hist.reduce((s, n) => s + (Number(n) || 0), 0);
    if (!total) return null;
    const target = Math.ceil(q * total);
    let seen = 0;
    for (let i = 0; i < hist.length; i++) {
        seen += Number(hist[i]) || 0;
        if (seen >= target) return i < BOUNDS_MS.length ? BOUNDS_MS[i] : OVERFLOW_MS;
    }
    return OVERFLOW_MS;
}

/** Exact percentile of raw values (nearest-rank). Null for an empty list. */
function percentileOf(values, q) {
    const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (!v.length) return null;
    return v[Math.max(0, Math.ceil(q * v.length) - 1)];
}

module.exports = { BOUNDS_MS, OVERFLOW_MS, SIZE, emptyHist, bucketOf, addSample, mergeHist, percentile, percentileOf };
