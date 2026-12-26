/**
 * Pure rules for the admin Overview (docs/admin-redesign.md section 2).
 * Every number here comes from a server field; a missing field gives null,
 * which the page shows as "No data". test/adminOverviewModel.test.jsx.
 *
 * Sources (routes/admin.js):
 *   /overview     providers[].window24h, breaker, canary, heal; totals since restart
 *   /heals        providers[] { name, severity, state, action, lastError, failingSince, ... }
 *   /plays        totals { plays, ok, fails, failRate, teluguPlays, knownLangPlays, teluguShare }
 *   /timeseries   { step (s), points: [{ ts, calls, ok, empty, error, timeout, teluguRows, p50Ms, p95Ms }] }
 */
import { fmtCount, fmtPctValue, fmtRelative } from '../../../lib/adminFormat';
import { failTone, failedCalls, providerStatus, successRate, toMs } from '../../../lib/adminStatus';

const HOUR = 3600000;
const DAY = 86400000;

export const STALE_MS = 60000;
export const LIVE_MAX = 20;

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const plural = (n, one, many = `${one}s`) => `${fmtCount(n)} ${n === 1 ? one : many}`;
const named = (p) => p && typeof p.name === 'string' && p.name.trim() !== '';

/** A useAdminData source still waiting for its first answer for its current path. */
export const isPending = (d) => !d || (d.data == null && !d.error);

/* ── Attention ─────────────────────────────────────────────────────────── */

export const SEV_RANK = { act: 0, watch: 1, wait: 2 };

/**
 * heals.providers that need a look: act, then watch, then wait. Inside a
 * severity, the one failing longest comes first, then by name. ok, off,
 * unknown severities and rows without a name are left out.
 */
export function attentionItems(heals) {
  const list = Array.isArray(heals?.providers) ? heals.providers : [];
  const since = (p) => toMs(p.failingSince) ?? Infinity;
  return list
    .filter((p) => named(p) && Object.hasOwn(SEV_RANK, p.severity))
    .sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || since(a) - since(b) || a.name.localeCompare(b.name));
}

/**
 * App failure alerts and app path repairs waiting for a decision
 * (heals.apps.rows, lib/selfheal/needs.js appRows): act first, then watch.
 */
export function appAttentionItems(heals) {
  const list = Array.isArray(heals?.apps?.rows) ? heals.apps.rows : [];
  return list
    .filter((r) => r && typeof r.provider === 'string' && r.provider && Object.hasOwn(SEV_RANK, r.severity))
    .sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || (toMs(a.since) ?? Infinity) - (toMs(b.since) ?? Infinity));
}

/** How many providers sit in each severity. null when the heals answer is missing. */
export function severityCounts(heals) {
  if (!Array.isArray(heals?.providers)) return null;
  const c = { act: 0, watch: 0, wait: 0, ok: 0, unchecked: 0, off: 0, total: 0 };
  for (const p of heals.providers) {
    if (!named(p)) continue;
    c.total += 1;
    // The server files a provider it has never checked (state unknown) under ok; it is not "Healthy".
    if (p.severity === 'ok' && p.state === 'unknown') c.unchecked += 1;
    else if (Object.hasOwn(c, p.severity) && p.severity !== 'total' && p.severity !== 'unchecked') c[p.severity] += 1;
  }
  return c;
}

/** The short facts under an attention item, all from the heals row. */
export function attentionFacts(p, now) {
  const out = [];
  const fails = num(p.consecutiveFails);
  const runs = num(p.canaryRuns);
  const misses = num(p.requestMisses);
  if (fails) out.push(`${plural(fails, 'failed heal')} in a row`);
  if (runs) out.push(`${fmtCount(num(p.canaryFails) ?? 0)} of ${fmtCount(runs)} canary runs failed`);
  if (misses) out.push(`${plural(misses, 'request miss', 'request misses')} in a row`);
  const next = toMs(p.nextAttemptAt);
  if (next != null && now != null && next > now) out.push(`Next try ${fmtRelative(next, now)}`);
  return out;
}

/** The last repair, as "applied base: https://x (dns)". */
export function lastChangeOf(p) {
  const h = p?.lastHeal;
  if (!h || !h.status || !h.field) return null;
  return { text: `${h.status} ${h.field}${h.new ? `: ${h.new}` : ''}${h.how ? ` (${h.how})` : ''}`, at: h.at ?? null };
}

/* ── Providers table ───────────────────────────────────────────────────── */

const TONE_RANK = { bad: 0, warn: 1, ok: 2, off: 3 };

/** One row per provider, with the badge rule from lib/adminStatus.js. */
export function providerRows(providers) {
  if (!Array.isArray(providers)) return [];
  return providers.filter(named).map((p) => {
    const w = p.window24h && typeof p.window24h === 'object' ? p.window24h : null;
    const s = providerStatus(p);
    return {
      name: p.name,
      href: `/admin/providers/${encodeURIComponent(p.name)}`,
      enabled: p.enabled === false ? 'no' : 'yes',
      tone: s.tone,
      label: s.label,
      reasons: s.reasons,
      rank: TONE_RANK[s.tone] ?? 4,
      calls: w ? num(w.calls) : null,
      ok: w ? num(w.ok) : null,
      rate: w ? successRate({ calls: num(w.calls), ok: num(w.ok) }) : null,
      // From the live counts: the live event does not send `empty`.
      failed: w ? failedCalls(w) : null,
      p50: w ? num(w.p50Ms) : null,
      p95: w ? num(w.p95Ms) : null,
      telugu: w ? num(w.teluguRows) : null,
      // undefined: the server did not send the field (the live event carries no canary error), shown as No data.
      lastError: p.canary && Object.hasOwn(p.canary, 'lastError') ? (p.canary.lastError || null) : undefined,
      lastErrorAt: p.canary?.lastError ? (p.canary?.lastRun ?? null) : null,
      provider: p,
    };
  });
}

/** Sum of window24h over every provider: { calls, ok, empty, error, timeout, telugu, rate }. */
export function totals24h(providers) {
  const rows = (Array.isArray(providers) ? providers : []).filter((p) => p && p.window24h && num(p.window24h.calls) != null);
  if (!rows.length) return null;
  const t = { calls: 0, ok: 0, empty: 0, error: 0, timeout: 0, telugu: 0 };
  for (const p of rows) {
    const w = p.window24h;
    t.calls += num(w.calls) || 0;
    t.ok += num(w.ok) || 0;
    t.empty += num(w.empty) || 0;
    t.error += num(w.error) || 0;
    t.timeout += num(w.timeout) || 0;
    t.telugu += num(w.teluguRows) || 0;
  }
  return { ...t, rate: t.calls ? (100 * t.ok) / t.calls : null };
}

/** Counts of open breakers and quarantined providers, enabled ones only. */
export function breakerCounts(providers) {
  if (!Array.isArray(providers)) return null;
  const on = providers.filter((p) => named(p) && p.enabled !== false);
  return {
    open: on.filter((p) => p.breaker?.open).length,
    quarantined: on.filter((p) => p.quarantined || p.heal?.state === 'quarantined').length,
  };
}

/* ── Time series ───────────────────────────────────────────────────────── */

const COUNT_KEYS = ['calls', 'ok', 'empty', 'error', 'timeout', 'teluguRows'];

/** Valid points only, oldest first. */
export function cleanPoints(ts) {
  const pts = Array.isArray(ts?.points) ? ts.points : [];
  return pts.map((p) => ({ ...p, ts: toMs(p?.ts) })).filter((p) => p.ts != null).sort((a, b) => a.ts - b.ts);
}

/** Fold points into hours: counts are summed; percentiles cannot be, so they are left out. */
export function toHourly(ts) {
  const m = new Map();
  for (const p of cleanPoints(ts)) {
    const h = Math.floor(p.ts / HOUR) * HOUR;
    const e = m.get(h) || { ts: h, calls: 0, ok: 0, empty: 0, error: 0, timeout: 0, teluguRows: 0 };
    for (const k of COUNT_KEYS) e[k] += num(p[k]) || 0;
    m.set(h, e);
  }
  return [...m.values()].sort((a, b) => a.ts - b.ts);
}

const median = (vals) => {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Points of the last 24 h and of the 24 h before, from the 7d series. */
function splitDays(ts7d, now) {
  const pts = cleanPoints(ts7d);
  return {
    cur: pts.filter((p) => p.ts >= now - DAY && p.ts <= now),
    prev: pts.filter((p) => p.ts >= now - 2 * DAY && p.ts < now - DAY),
  };
}

/**
 * p95 across providers. The server has no all-provider p95 for a window, and
 * percentiles do not add up, so this is the median of the hourly p95 values
 * (hours with calls only). Same rule for both days, so the change is fair.
 */
export function latencyCompare(ts7d, now) {
  if (!ts7d || now == null) return null;
  const { cur, prev } = splitDays(ts7d, now);
  const p95s = (list) => list.filter((p) => num(p.calls) > 0 && num(p.p95Ms) != null).map((p) => num(p.p95Ms));
  return {
    current: median(p95s(cur)),
    previous: median(p95s(prev)),
    spark: cur.map((p) => (num(p.calls) > 0 ? num(p.p95Ms) : null)),
  };
}

/** Provider success (ok / calls, in %) for the 24 h before, and an hourly line for the last 24 h. */
export function successCompare(ts7d, now) {
  if (!ts7d || now == null) return null;
  const { cur, prev } = splitDays(ts7d, now);
  const rate = (list) => {
    const calls = list.reduce((s, p) => s + (num(p.calls) || 0), 0);
    return calls ? (100 * list.reduce((s, p) => s + (num(p.ok) || 0), 0)) / calls : null;
  };
  return {
    current: rate(cur),
    previous: rate(prev),
    spark: cur.map((p) => (num(p.calls) > 0 ? (100 * (num(p.ok) || 0)) / num(p.calls) : null)),
    callSpark: cur.map((p) => num(p.calls)),
    callsPrevious: prev.length ? prev.reduce((s, p) => s + (num(p.calls) || 0), 0) : null,
  };
}

/* ── Plays ─────────────────────────────────────────────────────────────── */

/** The /plays totals, checked. null fields stay null. */
export function playFacts(plays) {
  const t = plays?.totals;
  if (!t || typeof t !== 'object') return null;
  const rate = num(t.failRate);
  const share = num(t.teluguShare);
  return {
    plays: num(t.plays),
    ok: num(t.ok),
    fails: num(t.fails),
    failRate: rate,
    failPct: rate == null ? null : rate * 100,
    failTone: failTone(rate)?.tone ?? null,
    teluguPct: share == null ? null : share * 100,
    teluguPlays: num(t.teluguPlays),
    knownLangPlays: num(t.knownLangPlays),
    persistent: plays.persistent !== false,
  };
}

/* ── Verdict: does a viewer have a problem now, and what needs me ──────── */

/**
 * The one line at the top. Worst first:
 *   providers that need a decision (heals act)       bad
 *   play fail rate over 20% (failTone High)          bad
 *   self-heal working (watch)                        warn
 *   play fail rate over 5% (failTone Raised)         warn
 *   every source missing                             off, "No data"
 *   problems list missing                            warn, never all clear
 *   otherwise                                        ok
 * facts: what the line rests on, each from one field.
 */
export function verdict({ heals, plays, providers }) {
  const counts = severityCounts(heals);
  const pf = playFacts(plays);
  const br = breakerCounts(providers);
  const facts = [];
  if (pf?.failPct != null) facts.push({ key: 'fail', tone: pf.failTone, text: `${fmtPctValue(pf.failPct)} of ${plural(pf.plays ?? 0, 'play')} failed` });
  if (br?.open) facts.push({ key: 'breaker', tone: 'bad', text: `${plural(br.open, 'breaker')} open` });
  if (br?.quarantined) facts.push({ key: 'quar', tone: 'bad', text: `${fmtCount(br.quarantined)} quarantined` });
  if (counts?.wait) facts.push({ key: 'wait', tone: 'info', text: `${fmtCount(counts.wait)} waiting, nothing to do` });

  const appAct = appAttentionItems(heals).filter((r) => r.severity === 'act').length;
  if (appAct) facts.push({ key: 'apps', tone: 'bad', text: `${plural(appAct, 'app problem')} on the list` });
  if (counts?.act) {
    return { tone: 'bad', title: `${plural(counts.act, 'provider')} ${counts.act === 1 ? 'needs' : 'need'} you`, facts, counts };
  }
  if (appAct) return { tone: 'bad', title: `${plural(appAct, 'app problem')} ${appAct === 1 ? 'needs' : 'need'} you`, facts, counts };
  if (pf?.failTone === 'bad') return { tone: 'bad', title: 'Viewers are seeing failed plays', facts, counts };
  if (counts?.watch) {
    return { tone: 'warn', title: `Self-heal is working on ${plural(counts.watch, 'provider')}`, facts, counts };
  }
  if (pf?.failTone === 'warn') return { tone: 'warn', title: 'More plays than usual are failing', facts, counts };
  if (!counts && !pf && !br) return { tone: 'off', title: 'No data', facts, counts };
  // All clear needs the problems list: without it, nothing can be said about providers.
  if (!counts) return { tone: 'warn', title: 'Cannot check providers now', facts, counts };
  return { tone: 'ok', title: 'Nothing needs you', facts, counts };
}


/* ── Live calls ────────────────────────────────────────────────────────── */

const OUTCOMES = { ok: { tone: 'ok', label: 'Found' }, empty: { tone: 'off', label: 'Empty' }, error: { tone: 'bad', label: 'Error' }, timeout: { tone: 'warn', label: 'Timeout' } };
export const outcomeOf = (o) => OUTCOMES[o] || { tone: 'off', label: o ? String(o) : 'Unknown' };

/** Add one SSE `call` event to the front; malformed events are dropped. */
export function addCall(list, c, max = LIVE_MAX) {
  if (!c || typeof c !== 'object' || typeof c.provider !== 'string' || !c.provider || toMs(c.ts) == null) return list;
  return [c, ...list].slice(0, max);
}

/** "12 found, 3 empty, 1 error" over the calls shown. */
export function callMix(calls) {
  const m = { ok: 0, empty: 0, error: 0, timeout: 0 };
  for (const c of calls) if (Object.hasOwn(m, c.outcome)) m[c.outcome] += 1;
  return m;
}

/* ── System ────────────────────────────────────────────────────────────── */


/** "3 (1 uncaught, 2 unhandled)" from processErrorsDetail, any keys. */
export function processErrorsText(system) {
  const n = num(system?.processErrors);
  if (n == null) return null;
  const d = system?.processErrorsDetail;
  const parts = d && typeof d === 'object'
    ? Object.entries(d).filter(([, v]) => num(v) > 0).map(([k, v]) => `${fmtCount(num(v))} ${k.replace(/([A-Z])/g, ' $1').toLowerCase()}`)
    : [];
  return parts.length ? `${fmtCount(n)} (${parts.join(', ')})` : fmtCount(n);
}

/** Memory, load and store facts. Each value is a string, or null for "No data". */
export function systemFacts(overview, system, now) {
  const m = overview?.memory || system?.memory || {};
  const mb = (v) => (num(v) == null ? null : `${fmtCount(Math.round(num(v)))} MB`);
  const load = Array.isArray(system?.loadavg) ? num(system.loadavg[0]) : null;
  const cpus = num(system?.cpuCount);
  const store = overview?.store || system?.store;
  const h = overview?.history || system?.history;
  let history = null;
  if (h) {
    if (h.persistent === false) history = 'Not kept';
    else if (h.lastFlushError) history = 'Flush failed';
    else if (toMs(h.lastFlushAt) != null) history = `Saved ${fmtRelative(h.lastFlushAt, now)}`;
    else history = 'Kept';
    if (h.persistent !== false && num(h.retentionDays)) history += `, ${fmtCount(num(h.retentionDays))} days`;
  }
  return {
    uptime: num(overview?.uptimeSec),
    rows: [
      { key: 'rss', label: 'Memory (RSS)', value: mb(m.rssMB) },
      { key: 'heap', label: 'Heap used', value: mb(m.heapUsedMB) },
      { key: 'ext', label: 'External', value: mb(m.externalMB) },
      { key: 'load', label: 'Load (1 min)', value: load == null ? null : `${load.toFixed(2)}${cpus ? ` on ${cpus} CPUs` : ''}`,
        tone: load != null && cpus && load > cpus ? 'warn' : null },
      { key: 'perr', label: 'Process errors', value: processErrorsText(system), tone: num(system?.processErrors) > 0 ? 'warn' : null },
      { key: 'store', label: 'Store', value: store?.mode ? `${store.mode}${store.schemaVersion != null ? ` v${store.schemaVersion}` : ''}` : null,
        tone: store?.mode && store.mode !== 'sqlite' ? 'warn' : null },
      { key: 'hist', label: 'Metrics history', value: history, tone: h && (h.persistent === false || h.lastFlushError) ? 'warn' : null },
      { key: 'api', label: 'API', value: system?.versions?.api ? `v${system.versions.api}` : null },
      { key: 'node', label: 'Node', value: system?.nodeVersion || null },
      { key: 'cfg', label: 'Config revision', value: system?.configRevision != null ? String(system.configRevision) : null },
    ],
    warning: h && h.persistent === false ? (h.note || 'Metrics history is not kept.')
      : h?.lastFlushError ? `History flush failed: ${h.lastFlushError}` : null,
  };
}

/** Totals since the API process started (they reset on restart). */
export function sinceRestart(overview) {
  const t = overview?.totals || {};
  return [
    { key: 'req', label: 'Requests', value: num(t.requests) },
    { key: 'sreq', label: 'Stream requests', value: num(t.streamRequests) },
    { key: 'calls', label: 'Provider calls', value: num(t.providerCalls) },
    { key: 'prov', label: 'Providers', value: Array.isArray(overview?.providers) ? overview.providers.length : null },
  ];
}

