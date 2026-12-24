/**
 * Admin wording for time, change and freshness. Pure; test/adminFormat.test.js.
 *
 * Every admin time shows in IST with the zone named ("14:05 IST"), next to a
 * relative time ("3m ago"). Changes compare with the previous period only when
 * both numbers exist: a missing number gives null, never a made-up zero.
 */
import { toMs } from './adminStatus';

const TZ = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');

/** IST has no daylight saving, so a fixed offset is exact and needs no Intl. */
function istParts(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), wd: d.getUTCDay() };
}

/** "14:05 IST", or "24 Dec, 14:05 IST" with { date: true }. */
export function fmtIST(ts, { date = false } = {}) {
  const t = toMs(ts);
  if (t == null) return null;
  const p = istParts(t);
  const clock = `${pad(p.h)}:${pad(p.mi)} IST`;
  return date ? `${p.d} ${MONTHS[p.mo]}, ${clock}` : clock;
}

/** "just now", "45s ago", "3m ago", "2h ago", "3d ago", "in 5m". */
export function fmtRelative(ts, now = Date.now()) {
  const t = toMs(ts);
  if (t == null) return null;
  const diff = Math.round((now - t) / 1000);
  const s = Math.abs(diff);
  if (s < 10) return 'just now';
  const span = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
  return diff >= 0 ? `${span} ago` : `in ${span}`;
}

/** Everything a <time> element needs: { abs, rel, iso }, or null. */
export function fmtWhen(ts, now = Date.now()) {
  const t = toMs(ts);
  if (t == null) return null;
  return { abs: fmtIST(t, { date: true }), rel: fmtRelative(t, now), iso: new Date(t).toISOString() };
}

/** The IST calendar day as YYYY-MM-DD, for grouping a timeline. */
export function istDayKey(ts) {
  const t = toMs(ts);
  if (t == null) return null;
  const p = istParts(t);
  return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}`;
}

/** "Today", "Yesterday", else "Sun 20 Dec". */
export function istDayLabel(key, now = Date.now()) {
  if (key === istDayKey(now)) return 'Today';
  if (key === istDayKey(now - 86400000)) return 'Yesterday';
  const [y, m, d] = key.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[wd]} ${d} ${MONTHS[m - 1]}`;
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Change of `cur` against `prev`, the previous period of the same length.
 *   kind  'count' | 'ms' (percent change) or 'rate' (values already in %,
 *         change in points).
 *   better 'up' | 'down' | 'none': which direction is good news.
 * Returns { dir: up|down|flat, tone: good|bad|neutral, text } or null when
 * either number is missing.
 */
export function changeVs(cur, prev, { kind = 'count', better = 'up' } = {}) {
  const c = num(cur);
  const p = num(prev);
  if (c == null || p == null) return null;
  const toneOf = (dir) => (dir === 'flat' || better === 'none' ? 'neutral' : (dir === better ? 'good' : 'bad'));
  if (kind === 'rate') {
    const d = Math.round((c - p) * 10) / 10;
    const dir = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
    return { dir, tone: toneOf(dir), text: dir === 'flat' ? 'No change' : `${d > 0 ? '+' : ''}${d} pts` };
  }
  if (p === 0) {
    const dir = c > 0 ? 'up' : c < 0 ? 'down' : 'flat';
    return { dir, tone: toneOf(dir), text: dir === 'flat' ? 'No change' : 'New' };
  }
  const pct = Math.round(((c - p) / Math.abs(p)) * 100);
  const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  return { dir, tone: toneOf(dir), text: dir === 'flat' ? 'No change' : `${pct > 0 ? '+' : ''}${pct}%` };
}

/**
 * How fresh the page's data is.
 *   live  updated within staleAfterMs
 *   stale older than that (the stream or poll has stopped)
 *   error the last refresh failed (the shown data is the last good copy)
 *   never nothing loaded yet
 */
export function freshness(updatedAt, now = Date.now(), { staleAfterMs = 60000, error = null } = {}) {
  const t = toMs(updatedAt);
  if (t == null) return { state: error ? 'error' : 'never', rel: null, abs: null };
  const rel = fmtRelative(t, now);
  const abs = fmtIST(t);
  if (error) return { state: 'error', rel, abs };
  return { state: now - t > staleAfterMs ? 'stale' : 'live', rel, abs };
}

export const fmtCount = (n) => (num(n) == null ? null : num(n).toLocaleString('en-IN'));

/** A value already in percent (0..100). */
export const fmtPctValue = (n) => (num(n) == null ? null : `${Math.round(num(n) * 10) / 10}%`);

/** ms to "850 ms", "1.3 s", "2m 5s". */
export function fmtDuration(ms) {
  const n = num(ms);
  if (n == null) return null;
  if (n < 1000) return `${Math.round(n)} ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)} s`;
  const s = Math.round(n / 1000);
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

export { TZ as IST_ZONE };

/**
 * The one stale note every admin page shows above its data, or null.
 * A failed refresh with data on screen: "Refresh failed: X. Showing data from 5m ago."
 * Old data, no error: "Data is from 5m ago. Refresh to update it."
 */
export function staleText({ error, updatedAt, now, staleAfterMs = 60000 }) {
  const rel = fmtRelative(updatedAt, now ?? Date.now());
  if (error) return `Refresh failed: ${error}. Showing data from ${rel || 'earlier'}.`;
  if (rel && now != null && now - toMs(updatedAt) > staleAfterMs) return `Data is from ${rel}. Refresh to update it.`;
  return null;
}
