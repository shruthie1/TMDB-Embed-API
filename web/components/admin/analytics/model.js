/**
 * Analytics page logic (docs/admin-redesign.md, Analytics). Pure; tested in
 * test/adminAnalyticsModel.test.jsx.
 *
 * Shapes come from routes/admin.js: GET /api/admin/analytics?range= and
 * GET /api/admin/timeseries?provider=all&range=. Nothing here invents a
 * number: a missing or wrong field becomes null ("No data"), and a change is
 * shown only when a real earlier value exists.
 *
 * Earlier values, all from real server numbers:
 *   - Rates from /analytics (Telugu hit rate, playback fail rate): the longer
 *     range minus this one gives the days before (24h vs the 6 days before,
 *     7d vs the 23 days before). Counts are rebuilt as rate x denominator.
 *   - Provider calls, success and Telugu rows: the longer /timeseries split
 *     into this window and the window before it, both the same length.
 *   - 30d is all the history the server keeps (RETENTION_DAYS): no change.
 */
import { failTone, toMs } from '../../../lib/adminStatus';
import { changeVs, fmtCount, fmtDuration, fmtPctValue } from '../../../lib/adminFormat';

const H = 3600000;
const D = 24 * H;

export const RANGES = ['24h', '7d', '30d'];

export const PLAN = {
  '24h': { span: D, trend: '7d', trendStepMs: H, baseline: '7d', baselineLabel: 'previous 6 days', compareLabel: 'previous 24h' },
  '7d': { span: 7 * D, trend: '30d', trendStepMs: 6 * H, baseline: '30d', baselineLabel: 'previous 23 days', compareLabel: 'previous 7d' },
  '30d': { span: 30 * D, trend: null, trendStepMs: null, baseline: null, baselineLabel: null, compareLabel: null },
};

const STEP_WORDS = { 300000: '5 minute steps', [H]: 'Hourly', [6 * H]: '6 hour steps' };
export const stepWords = (ms) => STEP_WORDS[ms] || null;

export function pathsFor(range) {
  const p = PLAN[range] || PLAN['24h'];
  const r = PLAN[range] ? range : '24h';
  return {
    analytics: `/api/admin/analytics?range=${r}`,
    baseline: p.baseline ? `/api/admin/analytics?range=${p.baseline}` : null,
    chart: `/api/admin/timeseries?provider=all&range=${r}`,
    trend: p.trend ? `/api/admin/timeseries?provider=all&range=${p.trend}` : null,
  };
}

// ── Field readers: a wrong type is null, never 0 ──
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const count = (v) => { const n = num(v); return n != null && n >= 0 ? n : null; };
const rate = (v) => { const n = num(v); return n != null && n >= 0 && n <= 1 ? n : null; };
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100);
const pct = (v) => (v == null ? null : r2(v * 100));

/** Read a field; note it when absent, or present but not the expected type. */
function reader(obj, issues, prefix = '') {
  return (key, fn, { nullable = false } = {}) => {
    const raw = obj ? obj[key] : undefined;
    const v = fn(raw);
    if (v == null && (raw === undefined || raw !== null || !nullable)) issues.push(prefix + key);
    return v;
  };
}

export function normAnalytics(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Bad response: analytics is not an object');
  const issues = [];
  const get = reader(raw, issues);

  let share = [];
  if (Array.isArray(raw.providerShare)) {
    const rows = raw.providerShare.filter((r) => r && text(r.provider));
    if (rows.length !== raw.providerShare.length) issues.push('providerShare');
    const total = rows.reduce((s, r) => s + (count(r.rows) || 0), 0);
    share = rows.map((r) => {
      const n = count(r.rows) ?? 0;
      return { provider: text(r.provider), rows: n, share: rate(r.share) ?? (total ? n / total : 0) };
    }).sort((a, b) => b.rows - a.rows || a.provider.localeCompare(b.provider));
  } else issues.push('providerShare');

  let device = [];
  if (Array.isArray(raw.deviceVsServer)) {
    const rows = raw.deviceVsServer.filter((r) => r && text(r.provider));
    if (rows.length !== raw.deviceVsServer.length) issues.push('deviceVsServer');
    device = rows.map((r) => {
      const d = rate(r.deviceOkRate);
      const s = rate(r.serverOkRate);
      return { provider: text(r.provider), deviceOkRate: d, serverOkRate: s, gapPts: d != null && s != null ? (d - s) * 100 : null };
    });
  } else issues.push('deviceVsServer');

  const pb = raw.playback && typeof raw.playback === 'object' ? raw.playback : null;
  if (!pb) issues.push('playback');
  const pget = reader(pb, pb ? issues : [], 'playback.');
  const playback = {
    reports: pget('reports', count),
    startupP50Ms: pget('startupP50Ms', count, { nullable: true }),
    startupP95Ms: pget('startupP95Ms', count, { nullable: true }),
    failRate: pget('failRate', rate, { nullable: true }),
    stalls: pget('stalls', count),
  };

  const h = raw.history && typeof raw.history === 'object' ? raw.history : null;
  if (!h) issues.push('history');
  const history = h ? {
    persistent: typeof h.persistent === 'boolean' ? h.persistent : null,
    retentionDays: count(h.retentionDays),
    lastFlushAt: toMs(h.lastFlushAt),
    lastFlushError: text(h.lastFlushError),
    note: text(h.note),
  } : null;

  return {
    range: text(raw.range),
    since: toMs(raw.since),
    requests: get('requests', count),
    streamRequests: get('streamRequests', count),
    titles: get('titles', count),
    teluguHitRate: get('teluguHitRate', rate, { nullable: true }),
    cacheHitRate: get('cacheHitRate', rate, { nullable: true }),
    cacheHitRateReason: text(raw.cacheHitRateReason),
    providerShare: share,
    playback,
    deviceVsServer: device,
    history,
    notes: Array.isArray(raw.notes) ? raw.notes.filter((n) => text(n)).map((n) => n.trim()) : [],
    issues,
  };
}

const SERIES_KEYS = ['calls', 'ok', 'empty', 'error', 'timeout', 'streams', 'teluguRows'];

export function normSeries(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.points)) throw new Error('Bad response: timeseries has no points');
  const seen = new Set();
  const points = raw.points
    .map((p) => ({ p, ts: p && toMs(p.ts) }))
    .filter((x) => x.ts != null && !seen.has(x.ts) && seen.add(x.ts))
    .sort((a, b) => a.ts - b.ts)
    .map(({ p, ts }) => {
      const o = { ts };
      for (const k of SERIES_KEYS) o[k] = count(p[k]) ?? 0;
      o.p50Ms = count(p.p50Ms);
      o.p95Ms = count(p.p95Ms);
      o.okPct = o.calls ? r2((o.ok / o.calls) * 100) : null;
      o.teluguPct = o.streams ? r2((o.teluguRows / o.streams) * 100) : null;
      return o;
    });
  const step = count(raw.step);
  return { stepMs: step ? step * 1000 : null, points };
}

export function sumWindow(points = []) {
  const t = { calls: 0, ok: 0, empty: 0, error: 0, timeout: 0, streams: 0, teluguRows: 0, nonEmpty: 0 };
  for (const p of points) {
    for (const k of SERIES_KEYS) t[k] += p[k] || 0;
    if (p.calls > 0) t.nonEmpty += 1;
  }
  return t;
}

/**
 * The rate in the longer range minus this one: (bigRate x bigDen - curRate x
 * curDen) / (bigDen - curDen). Null when the longer range adds nothing or the
 * two do not add up.
 */
export function restRate(curRate, curDen, bigRate, bigDen) {
  if ([curRate, curDen, bigRate, bigDen].some((v) => v == null)) return null;
  const den = bigDen - curDen;
  if (!(den > 0)) return null;
  const hits = Math.round(bigRate * bigDen) - Math.round(curRate * curDen);
  if (hits < 0 || hits > den) return null;
  return hits / den;
}

/**
 * The last n points against the n before them. `previous` is null when the
 * earlier window has no calls at all. `previousCovers` says history reaches
 * back to the start of the earlier window, which a count needs (a rate does not).
 */
export function compareWindows(points, n) {
  const len = points.length;
  const current = sumWindow(points.slice(Math.max(0, len - n)));
  if (!n || len < 2 * n) return { current, previous: null, previousCovers: false };
  const prevPts = points.slice(len - 2 * n, len - n);
  const previous = sumWindow(prevPts);
  if (!previous.calls) return { current, previous: null, previousCovers: false };
  const tol = Math.max(1, Math.ceil(n * 0.1));
  const first = points.findIndex((p) => p.calls > 0);
  return { current, previous, previousCovers: first >= 0 && first < len - 2 * n + tol };
}

const rateOf = (a, b) => (b > 0 ? r2((a / b) * 100) : null);

/**
 * Everything the page shows, from the four loads ({ data, error } each).
 * Tiles carry { value, delta, compareLabel, hint, spark, tone, toneLabel }.
 */
export function buildView(range, { analytics, baseline, chart, trend }) {
  const plan = PLAN[range] || PLAN['24h'];
  const a = analytics?.data || null;
  const kept = a?.history?.persistent !== false;
  const b = kept && baseline?.data && baseline.data.history?.persistent !== false ? baseline.data : null;
  const cs = chart?.data || null;
  const ts = kept && trend?.data ? trend.data : null;

  // Provider calls: this window and the one before from the longer series;
  // the chart series alone when there is no longer one.
  const n = plan.trendStepMs ? Math.round(plan.span / plan.trendStepMs) : 0;
  const cmp = ts && n ? compareWindows(ts.points, n) : null;
  const cur = cmp ? cmp.current : cs ? sumWindow(cs.points) : null;
  const prev = cmp?.previous || null;

  const tHits = a && a.teluguHitRate != null && a.streamRequests != null ? Math.round(a.teluguHitRate * a.streamRequests) : null;
  const teluguPrev = a && b ? restRate(a.teluguHitRate, a.streamRequests, b.teluguHitRate, b.streamRequests) : null;
  const pb = a?.playback || {};
  const fails = pb.failRate != null && pb.reports != null ? Math.round(pb.failRate * pb.reports) : null;
  const failPrev = a && b ? restRate(pb.failRate, pb.reports, b.playback.failRate, b.playback.reports) : null;

  const tileDelta = (current, previous, kind, better) => ({ current, previous: current == null ? null : previous, kind, better });
  const sparkOf = (key) => (cs ? cs.points.map((p) => p[key]) : null);

  const teluguValue = pct(a?.teluguHitRate ?? null);
  const telugu = {
    value: fmtPctValue(teluguValue),
    delta: tileDelta(teluguValue, pct(teluguPrev), 'rate', 'up'),
    compareLabel: plan.baselineLabel,
    hint: !a ? null : a.streamRequests === 0 ? 'No stream requests in this range.'
      : tHits != null ? `${fmtCount(tHits)} of ${fmtCount(a.streamRequests)} stream requests found Telugu` : null,
  };

  const tRows = cur ? rateOf(cur.teluguRows, cur.streams) : null;
  const teluguRows = {
    value: fmtPctValue(tRows),
    delta: tileDelta(tRows, prev ? rateOf(prev.teluguRows, prev.streams) : null, 'rate', 'up'),
    compareLabel: plan.compareLabel,
    hint: !cur ? null : cur.streams ? `${fmtCount(cur.teluguRows)} of ${fmtCount(cur.streams)} stream rows` : 'No stream rows in this range.',
    spark: sparkOf('teluguPct'),
  };

  const okRate = cur ? rateOf(cur.ok, cur.calls) : null;
  const success = {
    value: fmtPctValue(okRate),
    delta: tileDelta(okRate, prev ? rateOf(prev.ok, prev.calls) : null, 'rate', 'up'),
    compareLabel: plan.compareLabel,
    hint: !cur ? null : cur.calls ? `${fmtCount(cur.ok)} of ${fmtCount(cur.calls)} calls found streams` : 'No provider calls in this range.',
    spark: sparkOf('okPct'),
  };

  const calls = {
    value: cur ? fmtCount(cur.calls) : null,
    delta: tileDelta(cur ? cur.calls : null, prev && cmp.previousCovers ? prev.calls : null, 'count', 'none'),
    compareLabel: plan.compareLabel,
    hint: cur && cur.calls ? `${fmtCount(cur.error + cur.timeout)} failed or timed out` : null,
    spark: sparkOf('calls'),
  };

  const noEarlier = (current) => tileDelta(current, null, 'count', 'none');
  const requests = {
    value: a ? fmtCount(a.requests) : null,
    delta: noEarlier(a?.requests ?? null),
    hint: a && (a.streamRequests != null || a.titles != null)
      ? [a.streamRequests != null && `${fmtCount(a.streamRequests)} for streams`, a.titles != null && `${fmtCount(a.titles)} titles`].filter(Boolean).join(' · ')
      : null,
  };

  const cacheValue = pct(a?.cacheHitRate ?? null);
  const cache = {
    value: fmtPctValue(cacheValue),
    delta: noEarlier(cacheValue),
    hint: a && cacheValue == null ? (a.cacheHitRateReason || 'The server gave no reason.') : null,
  };

  const reportsHint = !a ? null : pb.reports === 0 ? 'No playback reports in this range.' : pb.reports != null ? `From ${fmtCount(pb.reports)} playback reports` : null;
  const p50 = { value: fmtDuration(pb.startupP50Ms), delta: noEarlier(pb.startupP50Ms ?? null), hint: reportsHint };
  const p95 = { value: fmtDuration(pb.startupP95Ms), delta: noEarlier(pb.startupP95Ms ?? null), hint: reportsHint };

  const failValue = pct(pb.failRate ?? null);
  const fTone = failTone(failValue == null ? null : failValue / 100);
  const failToneName = fTone && fTone.tone !== 'ok' ? fTone.tone : null;
  const failRate = {
    value: fmtPctValue(failValue),
    delta: tileDelta(failValue, pct(failPrev), 'rate', 'down'),
    compareLabel: plan.baselineLabel,
    hint: !a ? null : pb.reports === 0 ? 'No playback reports in this range.' : fails != null ? `${fmtCount(fails)} of ${fmtCount(pb.reports)} sources failed` : null,
    tone: failToneName,
    toneLabel: failToneName ? fTone.label : null,
  };

  const stalls = {
    value: a ? fmtCount(pb.stalls) : null,
    delta: noEarlier(pb.stalls ?? null),
    hint: pb.reports ? `In ${fmtCount(pb.reports)} reports` : null,
  };

  const share = a ? a.providerShare.map((r) => ({ key: r.provider, label: r.provider, value: r.rows })) : [];
  const deviceRows = a ? a.deviceVsServer : [];

  return {
    range, plan, analytics: a, history: a?.history || null, kept,
    telugu, teluguRows, success, calls, requests, cache, p50, p95, failRate, stalls,
    share, shareTotal: share.reduce((s, r) => s + r.value, 0), deviceRows,
    series: cs, tHits,
    teluguPrevPct: pct(teluguPrev), failPrevPct: pct(failPrev),
  };
}

export const GAP_PTS = 20;
export const TELUGU_FALL_PTS = 5;
export const FAIL_RISE_PTS = 5;

/** Problems first: what needs the owner, then what to watch. */
export function problemsOf(v) {
  const out = [];
  const h = v.history;
  if (h && h.persistent === false) {
    out.push({ key: 'history-off', severity: 'act', title: 'Metrics history is off', cause: h.note,
      facts: ['Trends and changes cannot be shown'] });
  }
  if (h && h.lastFlushError) {
    out.push({ key: 'flush', severity: 'act', title: 'Saving metrics history failed', cause: h.lastFlushError,
      facts: h.lastFlushAt ? [] : ['No save has worked since the server started'], lastFlushAt: h.lastFlushAt });
  }
  const t = v.telugu.delta;
  if (t.current != null && t.previous != null && t.previous - t.current >= TELUGU_FALL_PTS) {
    out.push({ key: 'telugu-fell', severity: 'watch', title: 'Telugu hit rate fell',
      facts: [`${fmtPctValue(t.current)} now`, `${fmtPctValue(t.previous)} in the ${v.plan.baselineLabel}`] });
  }
  const f = v.failRate.delta;
  if (f.current != null && f.previous != null && f.current - f.previous >= FAIL_RISE_PTS) {
    out.push({ key: 'fail-rose', severity: 'watch', title: 'Source fail rate rose',
      facts: [`${fmtPctValue(f.current)} now`, `${fmtPctValue(f.previous)} in the ${v.plan.baselineLabel}`] });
  }
  const gaps = v.deviceRows.filter((r) => r.gapPts != null && Math.abs(r.gapPts) > GAP_PTS)
    .sort((x, y) => Math.abs(y.gapPts) - Math.abs(x.gapPts));
  for (const r of gaps) {
    out.push({ key: `gap-${r.provider}`, severity: 'watch', title: r.provider, provider: r.provider,
      state: r.gapPts > 0 ? 'device ahead' : 'server ahead',
      facts: [`Devices ${fmtPctValue(pct(r.deviceOkRate))} ok, all time`, `Server ${fmtPctValue(pct(r.serverOkRate))} ok, last ${v.range}`,
        `${Math.round(Math.abs(r.gapPts))} pts apart`] });
  }
  const order = { act: 0, watch: 1, wait: 2 };
  return out.sort((x, y) => order[x.severity] - order[y.severity]);
}

/** Every tile with a real earlier value, Telugu first: what got better or worse. */
export function changesOf(v) {
  const rows = [
    ['Telugu hit rate', v.telugu], ['Telugu rows', v.teluguRows], ['Provider success', v.success],
    ['Source fail rate', v.failRate], ['Provider calls', v.calls],
  ];
  return rows
    .filter(([, t]) => t.delta.current != null && t.delta.previous != null)
    .map(([label, t]) => {
      const ch = changeVs(t.delta.current, t.delta.previous, t.delta);
      const fmt = t.delta.kind === 'rate' ? fmtPctValue : fmtCount;
      return { label, ...ch, now: fmt(t.delta.current), previous: fmt(t.delta.previous), compareLabel: t.compareLabel };
    });
}
