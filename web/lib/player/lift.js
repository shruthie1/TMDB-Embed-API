// Weighted order (docs/provider-architecture.md, section 6). The web's own
// copy of lib/ordering/lift.js: the web app deploys from web/ alone. Same
// rules as the server and the APK's Lift.kt; all three run
// test/fixtures/order-cases.json (web/test/lift.test.js).
//
// Input is a list already in base order, best first. A row with lift (direct,
// favourite) moves up past a row above it while the lift it has over that row
// is more than the cost of the gap between them. It stops at the first row it
// cannot pass, and always at the edge of its group. With every lift at zero
// the list comes back unchanged.

/** Same values as lib/ordering/defaults.json (guarded by web/test/lift.test.js). */
export const DEFAULTS = Object.freeze({ favourite: 2, direct: 1.5, admin: 1, bad: 1, learned: 0.5, quality: 1 });
const MAX_WEIGHT = 10;
/** A fresh known-bad mark costs this many points: more than all lifts together. */
export const BAD_FULL = 5;
const STEPS = [480, 720, 1080, 1440, 2160];

/** Safe weights: a missing or unusable value is the default, the rest is held to 0..10. */
export function weightsOf(raw) {
  const out = {};
  for (const [k, d] of Object.entries(DEFAULTS)) {
    const v = raw && raw[k];
    out[k] = typeof v === 'number' && Number.isFinite(v) ? Math.min(MAX_WEIGHT, Math.max(0, v)) : d;
  }
  return out;
}

/** 0 below 480p or unknown, then one step for each of 480, 720, 1080, 1440, 2160. */
export const qualityStep = (height) => STEPS.filter((h) => Number(height) >= h).length;

/** What `row` pays to pass `above`. Being better at something earns nothing back. */
export function cost(row, above, w) {
  const gap = (k) => (typeof row[k] === 'number' && typeof above[k] === 'number' ? Math.max(0, k === 'bad' ? row[k] - above[k] : above[k] - row[k]) : 0);
  return gap('bad') * w.bad + gap('learned') * w.learned + gap('step') * w.quality;
}

/**
 * items: [{ group, lift, facts: { bad, learned, step } }] in base order.
 * Returns the indexes in their new order.
 *
 * `extra(row, above)` (web only, optional): a fixed cost the device adds for
 * keys it sorts on that are not facts (Telugu tier, HLS over progressive).
 * Without it this is the server's `order` exactly.
 */
export function order(items, weights, extra = null) {
  const w = weightsOf(weights);
  const out = [];
  items.forEach((row, i) => {
    let at = out.length;
    while (at > 0) {
      const above = items[out[at - 1]];
      const more = extra ? extra(row, above) : 0;
      if (above.group !== row.group || !(row.lift - above.lift > cost(row.facts || {}, above.facts || {}, w) + more + 1e-9)) break;
      at -= 1;
    }
    out.splice(at, 0, i);
  });
  return out;
}

/**
 * Admin order as a share of the `admin` weight, by provider id: the first gets
 * 1, the last 1/n, no order none. The server's adminLifts divided by the
 * weight; the device multiplies it back (weightedOrder rowLift).
 */
export function adminShares(list) {
  const ordered = (Array.isArray(list) ? list : []).filter((r) => r && typeof r.order === 'number' && Number.isFinite(r.order))
    .sort((a, b) => a.order - b.order);
  return new Map(ordered.map((r, i) => [r.id, (ordered.length - i) / ordered.length]));
}
