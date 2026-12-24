// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';
import FX from '../mocks/admin-fixtures.json';
import AdminAnalyticsPage from '../app/admin/analytics/page';
import AnalyticsView from '../components/admin/analytics/AnalyticsView';
import { normAnalytics, normSeries } from '../components/admin/analytics/model';
import { replaceSearch } from '../lib/adminUrlState';

const H = 3600000;
const NOW = Date.UTC(2026, 11, 24, 12);

function series(n, step, fn) {
  return { step: step / 1000, points: Array.from({ length: n }, (_, i) => ({ ts: NOW - (n - 1 - i) * step, ...fn(i) })) };
}
const pt = (calls, ok, telugu = 0) => ({ calls, ok, empty: 0, error: calls - ok, timeout: 0, streams: calls, teluguRows: telugu, p50Ms: calls ? 500 : null, p95Ms: calls ? 2000 : null });

// 7d holds 24h plus 6 earlier days: 3600 of 6000 stream requests found Telugu then (60%).
const A7 = { ...FX.analytics, range: '7d', streamRequests: 10120, teluguHitRate: (3024 + 3600) / 10120,
  playback: { ...FX.analytics.playback, reports: 1611, failRate: 150 / 1611 } };
const A30 = { ...FX.analytics, range: '30d' };
const TS = {
  '24h': series(288, 300000, () => pt(2, 1, 1)),
  '7d': series(168, H, (i) => (i < 144 ? pt(10, 9, 3) : pt(10, 6, 5))),
  '30d': series(120, 6 * H, () => pt(40, 30, 10)),
};

function routeFetch(over = {}) {
  return vi.fn(async (url) => {
    const u = new URL(url, 'http://x');
    const range = u.searchParams.get('range');
    const key = `${u.pathname.split('/').pop()}:${range}`;
    if (over[key]) return over[key]();
    if (u.pathname === '/api/admin/analytics') return new Response(JSON.stringify({ '24h': FX.analytics, '7d': A7, '30d': A30 }[range]), { status: 200 });
    if (u.pathname === '/api/admin/timeseries') return new Response(JSON.stringify(TS[range]), { status: 200 });
    return new Response('{}', { status: 404 });
  });
}

beforeEach(() => { replaceSearch(''); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); replaceSearch(''); });

describe('admin analytics page', () => {
  it('shows Telugu first with its change, and every fact of the old page', async () => {
    const f = routeFetch();
    vi.stubGlobal('fetch', f);
    render(<AdminAnalyticsPage />);
    const hero = await screen.findByTestId('telugu-hit-rate');
    expect(hero.textContent).toBe('73.4%');
    const urls = f.mock.calls.map((c) => c[0]);
    expect(urls).toEqual(expect.arrayContaining([
      '/api/admin/analytics?range=24h', '/api/admin/analytics?range=7d',
      '/api/admin/timeseries?provider=all&range=24h', '/api/admin/timeseries?provider=all&range=7d',
    ]));
    await screen.findAllByText('Better');
    expect(screen.getAllByText('+13.4 pts').length).toBeGreaterThan(0);    // 73.4% vs 60%
    expect(screen.getAllByText('vs previous 6 days').length).toBeGreaterThan(0);
    expect(screen.getByText('3,024 of 4,120 stream requests found Telugu')).toBeTruthy();
    // The old page's facts: requests, stream requests, titles, cache reason, playback, share, gaps, notes.
    expect(screen.getByText('18,233')).toBeTruthy();
    expect(screen.getByText('4,120 for streams · 933 titles')).toBeTruthy();
    expect(screen.getByText(FX.analytics.cacheHitRateReason)).toBeTruthy();
    expect(screen.getAllByText('8.2%').length).toBeGreaterThan(0);
    expect(screen.getAllByText('2.0 s').length).toBeGreaterThan(0);
    expect(screen.getAllByText('8.0 s').length).toBeGreaterThan(0);
    expect(screen.getByText('37')).toBeTruthy();
    expect(screen.getByText('1,300 rows')).toBeTruthy();
    expect(screen.getAllByText('+31 pts').length).toBeGreaterThan(0);
    for (const n of FX.analytics.notes) expect(screen.getByText(n)).toBeTruthy();
    // Problems: netmirror's 31 point gap links to its page.
    const problems = screen.getByRole('list', { name: 'Needs attention' });
    expect(within(problems).getByRole('link', { name: 'netmirror' }).getAttribute('href')).toBe('/admin/providers/netmirror');
    // Provider success fell 90% to 60%: shown as worse.
    const changes = screen.getByRole('list', { name: 'Changes against the earlier period' });
    expect(within(changes).getByText('Provider success').closest('li').dataset.tone).toBe('bad');
  });

  it('loads the new range when the range changes; 30d has no earlier data', async () => {
    const f = routeFetch();
    vi.stubGlobal('fetch', f);
    render(<AdminAnalyticsPage />);
    await screen.findByTestId('telugu-hit-rate');
    act(() => replaceSearch('?range=7d'));
    await waitFor(() => expect(f.mock.calls.map((c) => c[0])).toContain('/api/admin/analytics?range=30d'));
    expect(screen.getAllByText(/previous 23 days/).length).toBeGreaterThan(0);
    act(() => replaceSearch('?range=30d'));
    await screen.findByText('No earlier data to compare.');
    expect(f.mock.calls.filter((c) => c[0].includes('range=30d')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Better')).toBeNull();
    expect(screen.getAllByText('No earlier data').length).toBeGreaterThan(4);
  });

  it('shows an error with Try again, then the data', async () => {
    let fail = true;
    const f = routeFetch({ 'analytics:24h': () => (fail
      ? new Response(JSON.stringify({ success: false, error: 'INTERNAL_ERROR' }), { status: 500 })
      : new Response(JSON.stringify(FX.analytics), { status: 200 })) });
    vi.stubGlobal('fetch', f);
    render(<AdminAnalyticsPage />);
    expect(await screen.findByText('Cannot load analytics.')).toBeTruthy();
    expect(screen.getAllByText('INTERNAL_ERROR (HTTP 500)').length).toBeGreaterThan(0);
    fail = false;
    fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);
    expect((await screen.findByTestId('telugu-hit-rate')).textContent).toBe('73.4%');
    expect(screen.queryByText('Cannot load analytics.')).toBeNull();
  });

  it('says why when there is nothing in range', async () => {
    const empty = { range: '24h', since: NOW - 86400000, requests: 0, streamRequests: 0, titles: 0, teluguHitRate: null, cacheHitRate: null,
      cacheHitRateReason: 'no /api/streams memo lookups in range (refresh=1 requests skip the memo)', providerShare: [],
      playback: { reports: 0, startupP50Ms: null, startupP95Ms: null, failRate: null, stalls: 0 }, deviceVsServer: [],
      history: { persistent: true, retentionDays: 30, lastFlushAt: null, lastFlushError: null, note: null }, notes: [] };
    const zero = series(288, 300000, () => pt(0, 0));
    vi.stubGlobal('fetch', routeFetch({
      'analytics:24h': () => new Response(JSON.stringify(empty), { status: 200 }),
      'analytics:7d': () => new Response(JSON.stringify({ ...empty, range: '7d' }), { status: 200 }),
      'timeseries:24h': () => new Response(JSON.stringify(zero), { status: 200 }),
      'timeseries:7d': () => new Response(JSON.stringify(series(168, H, () => pt(0, 0))), { status: 200 }),
    }));
    render(<AdminAnalyticsPage />);
    expect(await screen.findByText('No stream requests in this range.')).toBeTruthy();
    expect(screen.getByText('Nothing needs you.')).toBeTruthy();
    expect(screen.getAllByText('No stream rows in this range.')).toHaveLength(2);
    expect(screen.getByText('No device reports or provider calls in this range.')).toBeTruthy();
    expect(screen.getAllByText('No playback reports in this range.').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No provider calls in this range.').length).toBeGreaterThan(0);
    expect(screen.getByTestId('telugu-hit-rate').textContent).toBe('No data');
  });

  it('shows every provider on request', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ provider: `provider-with-a-long-name-${i}`, rows: 100 - i, share: (100 - i) / 1134 }));
    vi.stubGlobal('fetch', routeFetch({ 'analytics:24h': () => new Response(JSON.stringify({ ...FX.analytics, providerShare: many }), { status: 200 }) }));
    render(<AdminAnalyticsPage />);
    const btn = await screen.findByRole('button', { name: 'Show all 12 providers' });
    expect(screen.queryByText('provider-with-a-long-name-11')).toBeNull();
    fireEvent.click(btn);
    expect(screen.getByText('provider-with-a-long-name-11')).toBeTruthy();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('admin analytics view states', () => {
  const part = (over) => ({ data: null, error: null, at: null, pending: false, ...over });
  const ready = () => ({
    analytics: part({ data: normAnalytics(FX.analytics), at: NOW }),
    baseline: part({ data: normAnalytics(A7) }),
    chart: part({ data: normSeries(TS['24h']) }),
    trend: part({ data: normSeries(TS['7d']) }),
  });

  it('loading keeps the final layout with skeletons and no made-up numbers', () => {
    const p = part({ pending: true });
    render(<AnalyticsView range="24h" loads={{ analytics: p, baseline: p, chart: p, trend: p }} now={NOW} />);
    expect(document.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThan(8);
    expect(screen.queryByText('No data')).toBeNull();
    expect(screen.queryByText('Nothing needs you.')).toBeNull();
  });

  it('marks old data as stale and names the failed refresh', () => {
    const l = ready();
    l.analytics = { ...l.analytics, at: NOW - 3 * 60000, error: 'HTTP 502' };
    render(<AnalyticsView range="24h" loads={l} now={NOW} />);
    expect(screen.getByRole('status').textContent).toBe('Refresh failed: HTTP 502. Showing data from 3m ago.');
    expect(screen.getByTestId('telugu-hit-rate').textContent).toBe('73.4%');
  });

  it('is not stale within 60 s', () => {
    render(<AnalyticsView range="24h" loads={ready()} now={NOW + 30000} />);
    expect(screen.queryByText(/Showing data from/)).toBeNull();
  });

  it('a chart that fails keeps the rest of the page', () => {
    const l = ready();
    l.chart = part({ error: 'BAD_RANGE (HTTP 400)' });
    l.trend = part({ error: 'BAD_RANGE (HTTP 400)' });
    render(<AnalyticsView range="24h" loads={l} now={NOW} />);
    expect(screen.getAllByText('BAD_RANGE (HTTP 400)').length).toBeGreaterThan(2);
    expect(screen.getByTestId('telugu-hit-rate').textContent).toBe('73.4%');
  });

  it('names fields the server sent wrong, and shows them as No data', () => {
    const l = ready();
    l.analytics = part({ data: normAnalytics({ ...FX.analytics, requests: 'many', titles: undefined }), at: NOW });
    render(<AnalyticsView range="24h" loads={l} now={NOW} />);
    expect(screen.getByText('requests, titles')).toBeTruthy();
    expect(screen.getAllByText('No data').length).toBeGreaterThan(0);
  });

  it('history off is a problem and hides every change', () => {
    const l = ready();
    l.analytics = part({ data: normAnalytics({ ...FX.analytics, history: { persistent: false, note: 'store is not SQLite (JSON fallback or memory)' } }), at: NOW });
    render(<AnalyticsView range="24h" loads={l} now={NOW} />);
    expect(screen.getByText('Metrics history is off')).toBeTruthy();
    expect(screen.getByText('store is not SQLite (JSON fallback or memory)')).toBeTruthy();
    expect(screen.getByText('No earlier data to compare.')).toBeTruthy();
    expect(screen.getByText('Metrics history is off, so nothing earlier is kept.')).toBeTruthy();
  });
});
