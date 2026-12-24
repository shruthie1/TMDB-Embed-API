/**
 * Geometry for the admin charts: hand-made SVG, no chart library. Pure;
 * test/adminChart.test.js. A missing value breaks the line: it is never
 * drawn as zero.
 */
import { toMs } from './adminStatus';

const IST_OFFSET_MS = 330 * 60000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ok = (v) => v != null && v !== '' && Number.isFinite(Number(v));

/** The next "nice" number at or above v: 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10 x 10^n. */
export function niceMax(v) {
  if (!(v > 0)) return 1;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const f = steps.find((s) => s * base >= v - 1e-9) ?? 10;
  return Number((f * base).toPrecision(12));
}

export function yTicks(max, count = 4) {
  return Array.from({ length: count + 1 }, (_, i) => Number(((max * i) / count).toPrecision(12)));
}

/**
 * Y ticks whose labels all differ once formatted: drops to fewer ticks until
 * no two read the same ("1 ms, 1 ms"). Falls back to the top alone.
 */
export function axisTicks(max, format = String, count = 4) {
  for (let c = count; c >= 1; c -= 1) {
    const ticks = yTicks(max, c);
    const labels = ticks.map((v) => String(format(v)));
    if (new Set(labels).size === labels.length) return ticks;
  }
  return [max];
}

function runs(values) {
  const out = [];
  let cur = null;
  values.forEach((v, i) => {
    if (ok(v)) { if (!cur) { cur = []; out.push(cur); } cur.push([i, Number(v)]); } else cur = null;
  });
  return out;
}

const r1 = (n) => Math.round(n * 10) / 10;

/** Points with no neighbour on either side: a line cannot show them, so the chart draws a dot. */
export function lonePoints(values) {
  return runs(values).filter((r) => r.length === 1).map(([[i, v]]) => [i, v]);
}
export function linePath(values, x, y) {
  return runs(values).map((run) => run.map(([i, v], k) => `${k ? 'L' : 'M'}${r1(x(i))},${r1(y(v))}`).join('')).join('');
}

export function areaPath(values, x, y, base) {
  return runs(values).map((run) => {
    const [i0] = run[0];
    const [iN] = run[run.length - 1];
    return `M${r1(x(i0))},${r1(base)}${run.map(([i, v]) => `L${r1(x(i))},${r1(y(v))}`).join('')}L${r1(x(iN))},${r1(base)}Z`;
  }).join('');
}

/** Index of the timestamp nearest t, by binary search; -1 for none. */
export function nearestIndex(ts, t) {
  if (!ts.length) return -1;
  let lo = 0;
  let hi = ts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid; else hi = mid;
  }
  return Math.abs(ts[lo] - t) <= Math.abs(ts[hi] - t) ? lo : hi;
}

/** IST labels: clock times for a range up to two days, dates beyond. */
export function istTickLabel(ms, spanMs) {
  const d = new Date(ms + IST_OFFSET_MS);
  if (spanMs > 2 * 86400000) return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

export function timeTicks(t0, t1, count = 4) {
  const span = Math.max(1, t1 - t0);
  if (count < 2) return [{ t: t0, label: istTickLabel(t0, span) }];
  return Array.from({ length: count }, (_, i) => {
    const t = t0 + (span * i) / (count - 1);
    return { t, label: istTickLabel(t, span) };
  });
}

/** A sparkline path in a w x h box, min at the bottom, max at the top. */
export function sparkPath(values, w, h) {
  const vals = values.map((v) => (ok(v) ? Number(v) : null));
  const real = vals.filter((v) => v != null);
  if (vals.length < 2 || real.length < 2) return '';
  const lo = Math.min(...real);
  const hi = Math.max(...real);
  const x = (i) => (i * w) / (vals.length - 1);
  const y = (v) => (hi === lo ? h / 2 : h - ((v - lo) / (hi - lo)) * h);
  return linePath(vals, x, y);
}

/**
 * Normalise chart input: points [{ ts, [key]: number|null }] sorted by time,
 * bad timestamps dropped. Returns { ts, values: {key: [...]}, max }.
 */
export function chartModel(points = [], series = [], { stacked = false } = {}) {
  const pts = points
    .map((p) => ({ p, t: toMs(p.ts) }))
    .filter((x) => x.t != null)
    .sort((a, b) => a.t - b.t);
  const values = {};
  for (const s of series) values[s.key] = pts.map(({ p }) => (ok(p[s.key]) ? Number(p[s.key]) : null));
  let max = 0;
  pts.forEach((_, i) => {
    if (stacked) max = Math.max(max, series.reduce((sum, s) => sum + (values[s.key][i] || 0), 0));
    else for (const s of series) max = Math.max(max, values[s.key][i] ?? 0);
  });
  return { ts: pts.map((x) => x.t), values, max };
}
