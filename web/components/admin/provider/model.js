/**
 * Provider detail: the pure rules behind /admin/providers/[name]. The page
 * shows only what GET /api/admin/providers/:name sends (routes/admin.js
 * provider()). A missing or malformed field becomes null here, and the page
 * prints null as "No data", never as zero.
 */
import { fmtCount, fmtDuration, fmtPctValue, fmtRelative, fmtIST } from '../../../lib/adminFormat';
import { providerStatus, successRate, successTone, toMs } from '../../../lib/adminStatus';

const HOUR_MS = 3600000;
const DAY_MS = 86400000;

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : null);
const arr = (v) => (Array.isArray(v) ? v : null);
/** A finite number, or null. Numeric strings count; '' and junk do not. */
export const num = (v) => (v == null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v) => (v == null || v === '' ? null : String(v));

/** The 24h window: { calls, ok, empty, error, timeout, streams, teluguRows, p50Ms, p95Ms }, each a number or null. */
function windowOf(w) {
  const o = obj(w);
  if (!o) return null;
  const keys = ['calls', 'ok', 'empty', 'error', 'timeout', 'streams', 'teluguRows', 'p50Ms', 'p95Ms'];
  return Object.fromEntries(keys.map((k) => [k, num(o[k])]));
}

/** The detail sends the series as { step, points } (or, older, a bare array). */
export function pointsOf(ts) {
  const list = Array.isArray(ts) ? ts : arr(ts?.points);
  if (!list) return null;
  return list.filter((p) => isObj(p) && toMs(p.ts) != null);
}

/**
 * One safe shape for the page. Every section is null when the server did not
 * send it, so the page can say "No data" for that section only.
 */
export function normalizeDetail(raw, fallbackName = '') {
  const d = obj(raw) || {};
  const route = obj(d.route);
  const selfheal = obj(d.selfheal);
  const repairs = obj(d.repairs);
  return {
    name: str(d.name) || fallbackName,
    enabled: d.enabled !== false,
    quarantined: d.quarantined === true,
    breaker: obj(d.breaker),
    canary: obj(d.canary),
    heal: obj(d.heal),
    device: obj(d.device),
    window24h: windowOf(d.window24h),
    timeseries: pointsOf(d.timeseries),
    recentErrors: arr(d.recentErrors) ? d.recentErrors.filter(isObj) : null,
    route: route ? {
      web: str(route.web), apk: str(route.apk), proxyReason: str(route.proxyReason), checkedAt: str(route.checkedAt),
      stale: route.stale === true, staleAfterDays: num(route.staleAfterDays), segmentTimeoutMs: num(route.segmentTimeoutMs),
      hosts: isObj(route.hosts) ? Object.entries(route.hosts).filter(([, v]) => isObj(v)).map(([host, v]) => ({
        host, web: str(v.web), apk: str(v.apk), proxyReason: str(v.proxyReason), webReferrer: str(v.webReferrer),
      })) : [],
      hostPatterns: (arr(route.hostPatterns) || []).filter(isObj).map((x) => ({ re: str(x.re), web: str(x.web), apk: str(x.apk) })),
    } : null,
    selfheal: selfheal ? {
      drops: (arr(selfheal.drops) || []).filter(isObj),
      variants: (arr(selfheal.variants) || []).filter((v) => isObj(v) && v.variant != null),
    } : null,
    problem: obj(d.problem),
    repairs: repairs ? {
      current: (arr(repairs.current) || []).filter((h) => isObj(h) && str(h.field)),
      history: (arr(repairs.history) || []).filter(isObj),
      // App path repairs (AppRepairs.jsx): null for a provider that takes none.
      app: appOf(repairs.app),
    } : null,
  };
}

/** repairs.app: { mode, alerts, pending, shared }, rows without an id dropped; null when absent. */
function appOf(a) {
  if (!isObj(a)) return null;
  const rows = (x) => (arr(x) || []).filter((r) => isObj(r) && str(r.id) && isObj(r.paths));
  return { mode: str(a.mode) ? a.mode : null, alerts: (arr(a.alerts) || []).filter((x) => isObj(x) && str(x.text)),
    pending: rows(a.pending), shared: rows(a.shared) };
}

/** Success in percent (0..100, unrounded), or null with no calls. Shown through fmtPctValue. */
export const successPct = successRate;

/** Tone and its word for a success rate: the shared rule in lib/adminStatus. */
export { successTone };

/**
 * Last 24 hours against the 24 hours before, from the hourly 7d series
 * ({ step in seconds, points }): the last day of buckets against the day of
 * buckets before it. The earlier day counts only when it had calls: a day
 * with none (history off, or a fresh store) gives "No earlier data", never a
 * made-up change.
 */
export function previousDay(points7d, step) {
  const stepMs = (num(step) || 3600) * 1000;
  const n = Math.round(DAY_MS / stepMs);
  if (!points7d || n < 1 || points7d.length < 2 * n) return null;
  const sorted = [...points7d].sort((a, b) => toMs(a.ts) - toMs(b.ts));
  const sum = (list) => {
    const s = { calls: 0, ok: 0, teluguRows: 0, streams: 0 };
    for (const p of list) for (const k of Object.keys(s)) s[k] += num(p[k]) || 0;
    return s;
  };
  const cur = sum(sorted.slice(-n));
  const prev = sum(sorted.slice(-2 * n, -n));
  if (!prev.calls) return null;
  return { cur, prev };
}

/** Hourly sums of a 5-minute series, oldest first, for the sparklines. */
export function hourly(points, key, { rate = false } = {}) {
  if (!points || points.length < 2) return null;
  const by = new Map();
  for (const p of points) {
    const h = Math.floor(toMs(p.ts) / HOUR_MS);
    const b = by.get(h) || { v: 0, calls: 0, ok: 0, seen: false };
    const v = num(p[key]);
    if (v != null) { b.v += v; b.seen = true; }
    b.calls += num(p.calls) || 0;
    b.ok += num(p.ok) || 0;
    by.set(h, b);
  }
  const out = [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => {
    if (rate) return b.calls ? (100 * b.ok) / b.calls : null;
    return b.seen ? b.v : null;
  });
  return out.filter((v) => v != null).length > 1 ? out : null;
}

/** The status of the provider, with the problem's severity when the server sent one. */
export function statusOf(d) {
  const badge = providerStatus({ enabled: d.enabled, quarantined: d.quarantined, breaker: d.breaker || {}, canary: d.canary || {}, heal: d.heal || {}, window24h: d.window24h || {} });
  const p = d.problem || {};
  let severity = p.severity && ['act', 'watch', 'wait', 'ok', 'off'].includes(p.severity) ? p.severity : null;
  if (!d.enabled) severity = 'off';
  return { badge, severity };
}

const plural = (n, one, many = `${one}s`) => `${fmtCount(n)} ${n === 1 ? one : many}`;

/**
 * Short facts for the attention item: how bad, how long, what self-heal did.
 * Only facts the server sent; nothing is added for a missing field.
 */
export function problemFacts(d, now) {
  const p = d.problem || {};
  const w = d.window24h;
  const out = [];
  const pct = successPct(w);
  if (pct != null) out.push(`${fmtPctValue(pct)} of ${plural(w.calls, 'call')} ok in 24h`);
  else if (w && w.calls === 0) out.push('No calls in 24h');
  const runs = num(p.canaryRuns);
  if (runs) out.push(`${fmtCount(num(p.canaryFails) || 0)} of ${plural(runs, 'canary run')} failed`);
  const fails = num(p.consecutiveFails);
  if (fails) out.push(`${plural(fails, 'failed heal')} in a row`);
  const misses = num(p.requestMisses);
  if (misses) out.push(`${plural(misses, 'request miss', 'request misses')} in a row`);
  const next = toMs(p.nextAttemptAt ?? d.heal?.nextAllowedAt);
  if (next != null && now != null) out.push(next > now ? `Next heal try ${fmtRelative(next, now)}` : `Next heal try was due ${fmtRelative(next, now)}`);
  return out;
}

/** "applied base, https://a → https://b" for the attention item's last change. */
export function lastHealText(h) {
  if (!isObj(h) || !h.field) return null;
  return `${h.status || 'changed'} ${h.field}${h.new != null ? ` to ${h.new}` : ''}${h.how ? ` (${h.how})` : ''}`;
}

/** Healthy summary in one line: success, canary and Telugu. */
export function healthyLine(d, now) {
  const parts = [];
  const pct = successPct(d.window24h);
  if (pct != null) parts.push(`${fmtPctValue(pct)} of ${plural(d.window24h.calls, 'call')} ok in 24h.`);
  else if (d.window24h && d.window24h.calls === 0) parts.push('No calls in 24h.');
  const c = d.canary;
  if (c && c.state === 'ok') {
    const when = c.lastOk != null ? ` ${fmtRelative(c.lastOk, now)}` : '';
    parts.push(`Canary passed${when}${c.teluguOk === true ? ', Telugu found' : c.teluguOk === false ? ', no Telugu found' : ''}.`);
  } else if (c && c.state == null) {
    parts.push('Canary has not run yet.');
  }
  return parts.join(' ') || null;
}

/** Recent errors, newest first, and the most repeated message. */
export function errorSummary(list) {
  if (!list) return null;
  const rows = list.map((e, i) => ({
    id: `${toMs(e.ts) ?? 'x'}-${i}`, ts: toMs(e.ts), message: str(e.message), origin: str(e.origin),
  }));
  const count = new Map();
  for (const r of rows) if (r.message) count.set(r.message, (count.get(r.message) || 0) + 1);
  let top = null;
  for (const [message, n] of count) if (n > 1 && (!top || n > top.n)) top = { message, n };
  const origins = [...new Set(rows.map((r) => r.origin).filter(Boolean))];
  return { rows, top, origins, total: rows.length };
}

const STATUS = {
  applied: { tone: 'ok', word: 'Applied' },
  replaced: { tone: 'off', word: 'Replaced' },
  expired: { tone: 'off', word: 'Expired' },
  undone: { tone: 'warn', word: 'Undone' },
};

/** Repair history as Timeline events. */
/** A history proof as plain words: '{"played":579974,"nets":2}' -> 'played title 579974, 2 reports'. */
export function proofWords(proof) {
  const raw = str(proof);
  if (!raw || raw[0] !== '{') return raw;
  let o;
  try { o = JSON.parse(raw); } catch { return raw; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return raw;
  const out = [];
  for (const [k, v] of Object.entries(o)) {
    if (v == null || typeof v === 'object') continue;
    if (k === 'played') out.push(`played title ${v}`);
    else if (k === 'nets') out.push(`${v} report${Number(v) === 1 ? '' : 's'}`);
    else out.push(`${k} ${v}`);
  }
  return out.length ? out.join(', ') : null;
}

export function repairEvents(history) {
  return (history || []).map((h, i) => {
    const s = STATUS[h.status] || { tone: 'info', word: h.status ? String(h.status) : 'Changed' };
    const meta = [str(h.how), proofWords(h.proof), num(h.revision) != null ? `revision ${h.revision}` : null].filter(Boolean);
    return {
      id: h.id ?? `h${i}`,
      at: h.at,
      tone: s.tone,
      title: `${s.word} ${h.field || 'unknown field'}`,
      detail: `${h.old ?? 'none'} → ${h.new ?? 'none'}`,
      meta,
    };
  });
}

/** Live heal: the small facts under its value. */
export function liveHealMeta(h, now) {
  const out = [];
  if (h.how) out.push(String(h.how));
  if (toMs(h.at) != null) out.push(`set ${fmtRelative(h.at, now)}`);
  if (toMs(h.expiresAt) != null) out.push(toMs(h.expiresAt) > now ? `expires ${fmtRelative(h.expiresAt, now)}` : `expired ${fmtRelative(h.expiresAt, now)}`);
  if (h.legacy) out.push('legacy entry');
  return out;
}

/** The text of the undo confirm: provider, field, the value now and the value after. */
export function undoText(provider, h) {
  return {
    title: `Undo the ${provider} ${h.field} heal?`,
    now: h.value == null ? null : String(h.value),
    after: h.previous == null ? null : String(h.previous),
  };
}

/** One drop account in words: "Found 17, kept 1, usable 0". */
export function dropCounts(a) {
  const f = num(a.found);
  const k = num(a.kept);
  const u = num(a.usable);
  if (f == null && k == null && u == null) return null;
  const n = (v) => (v == null ? 'no data' : fmtCount(v));
  return `Found ${n(f)}, kept ${n(k)}, usable ${n(u)}`;
}

export function dropReasons(a) {
  const d = isObj(a.drops) ? a.drops : {};
  return Object.entries(d).filter(([, n]) => num(n) != null).map(([k, n]) => `${k} ${fmtCount(num(n))}`);
}

/** "14:05 IST, 3m ago", with the date when it is not today. */
export function whenText(ts, now) {
  const t = toMs(ts);
  if (t == null) return null;
  const rel = now != null ? fmtRelative(t, now) : null;
  const abs = fmtIST(t, { date: now == null || Math.abs(now - t) > 20 * HOUR_MS });
  return rel ? `${abs}, ${rel}` : abs;
}

export const ms = (v) => fmtDuration(num(v));
