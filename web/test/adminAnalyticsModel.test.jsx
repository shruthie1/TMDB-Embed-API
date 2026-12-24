import { describe, it, expect } from 'vitest';
import FX from '../mocks/admin-fixtures.json';
import {
  PLAN, pathsFor, normAnalytics, normSeries, restRate, compareWindows, buildView, problemsOf, changesOf, sumWindow,
} from '../components/admin/analytics/model';

const H = 3600000;
const END = Date.UTC(2026, 11, 24, 12);

/** A series of n points ending at END, step ms apart; fn(i) gives the counts. */
function series(n, step, fn) {
  return { step: step / 1000, points: Array.from({ length: n }, (_, i) => ({ ts: END - (n - 1 - i) * step, ...fn(i) })) };
}
const pt = (calls, ok, extra = {}) => ({ calls, ok, empty: 0, error: calls - ok, timeout: 0, streams: calls, teluguRows: 0, p50Ms: calls ? 500 : null, p95Ms: calls ? 2000 : null, ...extra });

describe('analytics model: ranges', () => {
  it('asks for the range, a longer baseline and a longer trend', () => {
    expect(pathsFor('24h')).toEqual({
      analytics: '/api/admin/analytics?range=24h', baseline: '/api/admin/analytics?range=7d',
      chart: '/api/admin/timeseries?provider=all&range=24h', trend: '/api/admin/timeseries?provider=all&range=7d',
    });
    expect(pathsFor('7d').baseline).toBe('/api/admin/analytics?range=30d');
    expect(pathsFor('7d').trend).toBe('/api/admin/timeseries?provider=all&range=30d');
    // 30 days is all the history kept: nothing earlier to compare with.
    expect(pathsFor('30d')).toMatchObject({ baseline: null, trend: null, chart: '/api/admin/timeseries?provider=all&range=30d' });
    expect(PLAN['24h'].baselineLabel).toBe('previous 6 days');
    expect(PLAN['7d'].baselineLabel).toBe('previous 23 days');
    expect(PLAN['24h'].compareLabel).toBe('previous 24h');
    expect(PLAN['7d'].compareLabel).toBe('previous 7d');
  });
});

describe('analytics model: normalising /analytics', () => {
  it('keeps every field of the real shape', () => {
    const a = normAnalytics(FX.analytics);
    expect(a.requests).toBe(18233);
    expect(a.teluguHitRate).toBe(0.734);
    expect(a.cacheHitRate).toBeNull();
    expect(a.cacheHitRateReason).toMatch(/memo lookups/);
    expect(a.providerShare[0]).toEqual({ provider: 'vidrock', rows: 1300, share: 1300 / 2449 });
    expect(a.playback).toEqual({ reports: 611, startupP50Ms: 2000, startupP95Ms: 8000, failRate: 0.082, stalls: 37 });
    expect(a.deviceVsServer.find((r) => r.provider === 'netmirror').gapPts).toBeCloseTo(31);
    expect(a.deviceVsServer.find((r) => r.provider === 'mapple').gapPts).toBeNull();
    expect(a.history.persistent).toBe(true);
    expect(a.notes).toHaveLength(3);
    expect(a.issues).toEqual([]);
  });

  it('turns wrong or missing fields into null, never zero, and names them', () => {
    const a = normAnalytics({
      requests: 'lots', streamRequests: -4, teluguHitRate: 1.7, cacheHitRate: 'x',
      providerShare: 'nope', playback: { reports: 3, failRate: null }, deviceVsServer: [{ provider: '' }, { provider: 'ok1', deviceOkRate: 0.5 }],
    });
    expect(a.requests).toBeNull();
    expect(a.streamRequests).toBeNull();
    expect(a.titles).toBeNull();
    expect(a.teluguHitRate).toBeNull();
    expect(a.cacheHitRate).toBeNull();
    expect(a.providerShare).toEqual([]);
    expect(a.playback.startupP50Ms).toBeNull();
    expect(a.deviceVsServer).toHaveLength(1);
    expect(a.history).toBeNull();
    expect(a.issues).toEqual(expect.arrayContaining(['requests', 'streamRequests', 'titles', 'teluguHitRate', 'cacheHitRate', 'providerShare', 'deviceVsServer', 'history']));
  });

  it('works out the share when the server sends rows only', () => {
    const a = normAnalytics({ ...FX.analytics, providerShare: [{ provider: 'a', rows: 3 }, { provider: 'b', rows: 1 }] });
    expect(a.providerShare.map((r) => r.share)).toEqual([0.75, 0.25]);
  });

  it('refuses a body that is not an object', () => {
    expect(() => normAnalytics(null)).toThrow(/Bad response/);
    expect(() => normAnalytics([1])).toThrow(/Bad response/);
  });
});

describe('analytics model: normalising /timeseries', () => {
  it('sorts points, drops bad times and keeps gaps as null', () => {
    const s = normSeries({ step: 3600, points: [{ ts: END, calls: 2, ok: 1 }, { ts: 'bad', calls: 9 }, { ts: END - H, calls: 0, ok: 0, p50Ms: null }] });
    expect(s.points.map((p) => p.ts)).toEqual([END - H, END]);
    expect(s.points[0].okPct).toBeNull();          // no calls: no rate, a gap in the line
    expect(s.points[1].okPct).toBe(50);
    expect(s.points[1].p50Ms).toBeNull();
    expect(s.stepMs).toBe(H);
  });
  it('refuses a body without points', () => {
    expect(() => normSeries({ step: 60 })).toThrow(/Bad response/);
  });
});

describe('analytics model: earlier values', () => {
  it('works out the rate of the days before from the longer range', () => {
    // 24h: 100 of 200 stream requests; 7d: 400 of 1000. So the 6 days before: 300 of 800.
    expect(restRate(0.5, 200, 0.4, 1000)).toBeCloseTo(0.375);
  });
  it('gives null when the longer range holds nothing more, or is inconsistent', () => {
    expect(restRate(0.5, 200, 0.5, 200)).toBeNull();
    expect(restRate(0.5, 200, null, 1000)).toBeNull();
    expect(restRate(0.9, 200, 0.01, 300)).toBeNull();
  });

  it('compares the last window with the one before only when that one has data', () => {
    const full = normSeries(series(48, H, (i) => (i < 24 ? pt(10, 5) : pt(10, 8))));
    const c = compareWindows(full.points, 24);
    expect(c.current.calls).toBe(240);
    expect(c.previous.calls).toBe(240);
    expect(c.previous.ok).toBe(120);
    expect(c.previousCovers).toBe(true);

    const empty = normSeries(series(48, H, (i) => (i < 24 ? pt(0, 0) : pt(10, 8))));
    expect(compareWindows(empty.points, 24).previous).toBeNull();

    // History began halfway through the earlier window: rates compare, counts do not.
    const half = normSeries(series(48, H, (i) => (i < 12 ? pt(0, 0) : pt(10, 8))));
    const h = compareWindows(half.points, 24);
    expect(h.previous.calls).toBe(120);
    expect(h.previousCovers).toBe(false);

    expect(compareWindows(full.points.slice(0, 30), 24).previous).toBeNull();
  });

  it('sums a window', () => {
    const s = normSeries(series(3, H, () => pt(4, 3, { teluguRows: 2 })));
    expect(sumWindow(s.points)).toMatchObject({ calls: 12, ok: 9, streams: 12, teluguRows: 6, nonEmpty: 3 });
  });
});

const good = (over = {}) => ({ data: null, error: null, at: null, ...over });

function inputs(range, { analytics = FX.analytics, baseline, chart, trend } = {}) {
  return {
    analytics: good({ data: analytics && normAnalytics(analytics), at: END }),
    baseline: good({ data: baseline && normAnalytics(baseline) }),
    chart: good({ data: chart && normSeries(chart) }),
    trend: good({ data: trend && normSeries(trend) }),
  };
}

describe('analytics model: the view', () => {
  const base7d = { ...FX.analytics, range: '7d', streamRequests: 4120 + 6000, teluguHitRate: (3024 + 0.6 * 6000) / 10120,
    playback: { ...FX.analytics.playback, reports: 611 + 1000, failRate: (50 + 100) / 1611 } };
  const trend = series(168, H, (i) => (i < 144 ? pt(10, 9, { teluguRows: 3 }) : pt(10, 6, { teluguRows: 5 })));
  const chart = series(288, 5 * 60000, (i) => (i % 50 === 0 ? pt(0, 0) : pt(2, 1, { teluguRows: 1 })));

  it('shows the Telugu hit rate with its change against the days before', () => {
    const v = buildView('24h', inputs('24h', { baseline: base7d, chart, trend }));
    expect(v.telugu.value).toBe('73.4%');
    // 3024 of 4120 now; 3600 of 6000 before.
    expect(v.telugu.delta).toEqual({ current: 73.4, previous: 60, kind: 'rate', better: 'up' });
    expect(v.telugu.compareLabel).toBe('previous 6 days');
    expect(v.telugu.hint).toBe('3,024 of 4,120 stream requests found Telugu');
    // Telugu rows from the provider calls: 5 of 10 now, 3 of 10 the 24h before.
    expect(v.teluguRows.value).toBe('50%');
    expect(v.teluguRows.delta).toMatchObject({ current: 50, previous: 30 });
    expect(v.teluguRows.compareLabel).toBe('previous 24h');
    // Provider success fell: 60% now, 90% before.
    expect(v.success.delta).toMatchObject({ current: 60, previous: 90, better: 'up' });
    expect(v.calls.delta).toMatchObject({ current: 240, previous: 240 });
    // Fail rate: 50 of 611 now (8.2%), 100 of 1000 before.
    expect(v.failRate.delta.previous).toBeCloseTo(10);
  });

  it('never shows a change for 30d: no earlier data is kept', () => {
    const v = buildView('30d', inputs('30d', { chart: series(120, 6 * H, () => pt(3, 3)) }));
    for (const t of [v.telugu, v.teluguRows, v.success, v.calls, v.failRate, v.requests]) expect(t.delta.previous).toBeNull();
    expect(changesOf(v)).toEqual([]);
  });

  it('gives the reason when a rate is null', () => {
    const v = buildView('24h', inputs('24h', { analytics: { ...FX.analytics, streamRequests: 0, teluguHitRate: null } }));
    expect(v.telugu.value).toBeNull();
    expect(v.telugu.hint).toBe('No stream requests in this range.');
    expect(v.cache.value).toBeNull();
    expect(v.cache.hint).toBe(FX.analytics.cacheHitRateReason);
    const z = buildView('24h', inputs('24h', { analytics: { ...FX.analytics, playback: { reports: 0, startupP50Ms: null, startupP95Ms: null, failRate: null, stalls: 0 } } }));
    expect(z.failRate.value).toBeNull();
    expect(z.failRate.hint).toBe('No playback reports in this range.');
    expect(z.p50.value).toBeNull();
  });

  it('keeps counts without a change when history began inside the earlier window', () => {
    const half = series(168, H, (i) => (i < 132 ? pt(0, 0) : pt(10, 8)));
    const v = buildView('24h', inputs('24h', { trend: half, chart }));
    expect(v.calls.delta.previous).toBeNull();
    expect(v.success.delta.previous).toBe(80);
  });

  it('shows no change when history is not kept', () => {
    const off = { ...FX.analytics, history: { persistent: false, note: 'store is not SQLite' } };
    const v = buildView('24h', inputs('24h', { analytics: off, baseline: base7d, chart, trend }));
    expect(v.telugu.delta.previous).toBeNull();
    expect(v.success.delta.previous).toBeNull();
  });

  it('lists the problems: big device gaps, history, falling Telugu', () => {
    const off = { ...FX.analytics, history: { persistent: false, lastFlushError: 'SQLITE_FULL', lastFlushAt: END - H, note: 'store is not SQLite' } };
    const v = buildView('24h', inputs('24h', { analytics: off, baseline: base7d, chart, trend }));
    const p = problemsOf(v);
    const keys = p.map((x) => x.key);
    expect(keys).toContain('history-off');
    expect(keys).toContain('flush');
    expect(keys).toContain('gap-netmirror');      // 81 vs 50: 31 pts
    expect(keys).not.toContain('gap-vidrock');    // 1 pt
    expect(keys).not.toContain('gap-multimovies'); // 10 pts
    expect(p[0].severity).toBe('act');
    const real = buildView('24h', inputs('24h', { baseline: { ...base7d, teluguHitRate: (3024 + 0.9 * 6000) / 10120 }, chart, trend }));
    expect(problemsOf(real).map((x) => x.key)).toContain('telugu-fell');
  });

  it('lists what got better and worse, Telugu first', () => {
    const v = buildView('24h', inputs('24h', { baseline: base7d, chart, trend }));
    const c = changesOf(v);
    expect(c[0].label).toBe('Telugu hit rate');
    expect(c[0].tone).toBe('good');
    expect(c.find((x) => x.label === 'Provider success').tone).toBe('bad');
    expect(c.every((x) => x.previous != null)).toBe(true);
  });

  it('builds the provider share and the device table', () => {
    const v = buildView('24h', inputs('24h'));
    expect(v.share[0]).toMatchObject({ key: 'vidrock', value: 1300 });
    expect(v.deviceRows.find((r) => r.provider === 'netmirror').gapPts).toBeCloseTo(31);
  });
});
