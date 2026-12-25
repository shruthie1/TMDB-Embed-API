'use strict';
// Weighted order (docs/provider-architecture.md, section 6).
//
// Input is a list already in base order, best first. A row with lift (direct,
// favourite, admin order) moves up past a row above it while the lift it has
// over that row is more than the cost of the gap between them. It stops at the
// first row it cannot pass, and always at the edge of its language group.
// With every lift at zero the list comes back unchanged.
//
// The same rules run in web/lib/player/lift.js and the APK's Lift.kt. All three
// run test/fixtures/order-cases.json.

const DEFAULTS = Object.freeze(require('./defaults.json'));
const MAX_WEIGHT = 10;
/** A fresh known-bad mark costs this many points: more than all lifts together. */
const BAD_FULL = 5;
const BAD_HALF_LIFE_MS = 24 * 3600 * 1000;
const STEPS = [480, 720, 1080, 1440, 2160];

/** Safe weights: a missing or unusable value is the default, the rest is held to 0..10. */
function weightsOf(raw) {
    const out = {};
    for (const [k, d] of Object.entries(DEFAULTS)) {
        const v = raw && raw[k];
        out[k] = typeof v === 'number' && Number.isFinite(v) ? Math.min(MAX_WEIGHT, Math.max(0, v)) : d;
    }
    return out;
}

/** 0 below 480p or unknown, then one step for each of 480, 720, 1080, 1440, 2160. */
const qualityStep = (height) => STEPS.filter((h) => Number(height) >= h).length;

/** Known-bad points. A play failure halves every 24 h; a wrong or dead file does not fade. */
function badPoints({ permanent = false, failedAt = null, failing = false, now = Date.now() } = {}) {
    if (permanent) return BAD_FULL;
    if (!failing) return 0;
    if (!(failedAt > 0)) return BAD_FULL;
    return Math.round(BAD_FULL * 0.5 ** (Math.max(0, now - failedAt) / BAD_HALF_LIFE_MS) * 100) / 100;
}

/** What `row` pays to pass `above`. Being better at something earns nothing back. */
function cost(row, above, w) {
    const gap = (k) => (typeof row[k] === 'number' && typeof above[k] === 'number' ? Math.max(0, k === 'bad' ? row[k] - above[k] : above[k] - row[k]) : 0);
    return gap('bad') * w.bad + gap('learned') * w.learned + gap('step') * w.quality;
}

/**
 * items: [{ group, lift, facts: { bad, learned, step } }] in base order.
 * Returns the indexes in their new order.
 */
function order(items, weights) {
    const w = weightsOf(weights);
    const out = [];
    items.forEach((row, i) => {
        let at = out.length;
        while (at > 0) {
            const above = items[out[at - 1]];
            if (above.group !== row.group || !(row.lift - above.lift > cost(row.facts || {}, above.facts || {}, w) + 1e-9)) break;
            at -= 1;
        }
        out.splice(at, 0, i);
    });
    return out;
}

/** Admin lift by provider id: the first gets the full weight, the last the least, no order gets none. */
function adminLifts(list, weights) {
    const w = weightsOf(weights);
    const ordered = list.filter((r) => typeof r.order === 'number' && Number.isFinite(r.order)).sort((a, b) => a.order - b.order);
    return new Map(ordered.map((r, i) => [r.id, w.admin * (ordered.length - i) / ordered.length]));
}

module.exports = { DEFAULTS, BAD_FULL, weightsOf, qualityStep, badPoints, cost, order, adminLifts };
