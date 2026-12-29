// @vitest-environment jsdom
// Provider detail page (2026-12-24 redesign, docs/admin-redesign.md section 2):
// does it work, why not, is it fixing itself, what can I do. Every state:
// loading, healthy, failing, disabled, unknown, error, stale, empty, and
// missing or wrong fields (which read "No data", never zero).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, act, waitFor, fireEvent } from '@testing-library/react';
import AdminProviderPage from '../app/admin/providers/[name]/page';
import { ShellCtx } from '../components/admin/ShellContext';

const NOW = Date.now();
const HOUR = 3600000;

const series = (n = 24, step = 300000, f = (i) => ({ calls: 10, ok: 9, error: 1, timeout: 0, empty: 0, streams: 30, teluguRows: 6, p50Ms: 800 + i, p95Ms: 2400 })) =>
  ({ step: step / 1000, points: Array.from({ length: n }, (_, i) => ({ ts: NOW - (n - i) * step, ...f(i) })) });

const base = (over = {}) => ({
  name: 'vidrock', enabled: true, quarantined: false,
  breaker: { open: false, misses: 0, trips: 2, throttles: 1 },
  canary: { state: 'ok', lastRun: NOW - 300000, lastOk: NOW - 300000, lastError: null, teluguOk: true, runs: 40, fails: 1 },
  heal: { state: 'ok', attempts: 0, failed: 0, nextAllowedAt: null, quarantinedAt: null },
  device: { ok: 120, empty: 4, error: 2, timeout: 1, lastAt: NOW - 600000 },
  window24h: { calls: 1000, ok: 950, empty: 20, error: 25, timeout: 5, streams: 4000, teluguRows: 900, p50Ms: 820, p95Ms: 2600 },
  recentErrors: [{ ts: NOW - 60000, message: 'HTTP 502 from upstream', origin: 'server' }],
  timeseries: series(288),
  route: { web: 'proxy', apk: 'direct', proxyReason: 'needs Referer', checkedAt: '2026-12-19', stale: false, staleAfterDays: 14 },
  selfheal: { drops: [], variants: [] },
  problem: { name: 'vidrock', enabled: true, state: 'ok', severity: 'ok', action: null, consecutiveFails: 0, requestMisses: 0, canaryRuns: 40, canaryFails: 1 },
  repairs: { current: [], history: [] },
  ...over,
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** fetch stub: routes by path; a function gets (opts) and returns a Response or a body. */
function api(routes) {
  return vi.fn(async (url, opts = {}) => {
    const path = String(url);
    const key = Object.keys(routes).find((k) => path === k || path.startsWith(`${k}?`) || (k.endsWith('*') && path.startsWith(k.slice(0, -1))));
    if (!key) return json({ success: false, error: 'NOT_STUBBED' }, 404);
    const hit = typeof routes[key] === 'function' ? await routes[key](opts, path) : routes[key];
    return hit instanceof Response ? hit : json(hit);
  });
}

const TS7 = { '/api/admin/timeseries*': series(168, HOUR) };

/** Render inside a shell context that records the header the page registers. */
function renderPage(name) {
  const header = { current: null };
  const setHeader = (h) => { header.current = h; };
  const utils = render(<ShellCtx.Provider value={{ setHeader }}><AdminProviderPage params={{ name }} /></ShellCtx.Provider>);
  return { ...utils, header };
}

beforeEach(() => { window.history.replaceState(null, '', '/admin/providers/x'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('provider page states', () => {
  it('shows a skeleton of the final size while loading', async () => {
    let release;
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': () => new Promise((r) => { release = r; }), ...TS7 }));
    const { container } = renderPage('vidrock');
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    await act(async () => { release(json(base())); });
    expect(await screen.findByText('Healthy')).toBeTruthy();
  });

  it('healthy: badge, summary, tiles and the header crumb', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': base(), ...TS7 }));
    const { header } = renderPage('vidrock');
    expect(await screen.findByText(/95% of 1,000 calls ok in 24h\./)).toBeTruthy();
    expect(screen.getByText(/Canary passed .*Telugu found/)).toBeTruthy();
    const tiles = screen.getByRole('region', { name: 'Last 24 hours' });
    expect(within(tiles).getByText('1,000')).toBeTruthy();
    expect(within(tiles).getByText('95%')).toBeTruthy();
    expect(within(tiles).getByText('820 ms')).toBeTruthy();
    expect(within(tiles).getByText('2.6 s')).toBeTruthy();
    expect(within(tiles).getByText('900')).toBeTruthy();
    expect(within(tiles).getByText(/of 4,000 rows/)).toBeTruthy();
    expect(screen.queryByText('Needs you')).toBeNull();
    expect(header.current.title).toBe('vidrock');
    expect(header.current.crumb).toEqual([{ href: '/admin', label: 'Overview' }]);
    expect(typeof header.current.onRefresh).toBe('function');
    await waitFor(() => expect(header.current.updatedAt).toBeGreaterThan(0));
  });

  it('failing: the attention item says who acts, why, since when and the next step', async () => {
    const problem = {
      name: 'nexus', enabled: true, state: 'quarantined', severity: 'act',
      action: 'quarantined: no candidate host passed. Add a host to the provider candidates in resolve-config, or disable it.',
      failingSince: NOW - 3 * 86400000, consecutiveFails: 6, requestMisses: 0, canaryRuns: 700, canaryFails: 683,
      lastError: 'getaddrinfo ENOTFOUND www.moviesnexus.fun', nextAttemptAt: NOW + HOUR, lastHeal: null,
    };
    vi.stubGlobal('fetch', api({ '/api/admin/providers/nexus': base({ name: 'nexus', quarantined: true, heal: { state: 'quarantined' }, problem, window24h: { calls: 40, ok: 2, empty: 0, error: 38, timeout: 0, streams: 2, teluguRows: 0, p50Ms: null, p95Ms: null } }), ...TS7 }));
    const { container } = renderPage('nexus');
    const item = await waitFor(() => { const el = container.querySelector('[data-severity="act"]'); if (!el) throw new Error('no item'); return el; });
    const w = within(item);
    expect(w.getByText('Needs you')).toBeTruthy();
    expect(w.getByText('quarantined')).toBeTruthy();
    expect(w.getByText(problem.action)).toBeTruthy();
    expect(w.getByText(problem.lastError)).toBeTruthy();
    expect(w.getByText(/683 of 700 canary runs failed/)).toBeTruthy();
    expect(w.getByText(/6 failed heals in a row/)).toBeTruthy();
    expect(w.getByText(/5% of 40 calls ok in 24h/)).toBeTruthy();
    expect(w.getByText(/since 3d ago/)).toBeTruthy();
    expect(screen.getAllByText('Quarantined').length).toBeGreaterThan(0);
    // p50 and p95 are null: "No data", never zero.
    const tiles = screen.getByRole('region', { name: 'Last 24 hours' });
    expect(within(tiles).getAllByText('No data').length).toBe(2);
    expect(within(tiles).getByText('Failing')).toBeTruthy();
  });

  it('self-heal working and waiting read as such', async () => {
    // A fixed clock: under a loaded full run the page rendered long enough after NOW to read 11m.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const p = { severity: 'watch', state: 'healing', action: 'healing: a heal was applied; the canary re-checks it.', nextAttemptAt: NOW + 12 * 60000 };
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': base({ problem: p, heal: { state: 'healing', attempts: 2 } }), ...TS7 }));
    const { container } = renderPage('vidrock');
    await screen.findByText('Self-heal working');
    expect(within(container.querySelector('[data-severity="watch"]')).getByText(/Next heal try in 12m/)).toBeTruthy();
  });

  it('unknown provider: says so and links back to the overview', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/providers/ghost': json({ success: false, error: 'PROVIDER_NOT_FOUND' }, 404), ...TS7 }));
    const { header } = renderPage('ghost');
    expect(await screen.findByText('No provider named ghost.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to overview' }).getAttribute('href')).toBe('/admin');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(header.current.title).toBe('ghost');
  });

  it('server error: shows the server words and retries', async () => {
    let fail = true;
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': () => (fail ? json({ success: false, error: 'INTERNAL_ERROR' }, 500) : base()), ...TS7 }));
    renderPage('vidrock');
    expect(await screen.findByText('Cannot load vidrock.')).toBeTruthy();
    expect(screen.getByText('INTERNAL_ERROR (HTTP 500)')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Healthy')).toBeTruthy();
  });

  it('disabled provider: says it is off and shows no attention item', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/providers/showsst': base({ name: 'showsst', enabled: false, problem: { severity: 'off', state: 'disabled', action: null }, window24h: { calls: 0, ok: 0, empty: 0, error: 0, timeout: 0, streams: 0, teluguRows: 0, p50Ms: null, p95Ms: null } }), ...TS7 }));
    const { container } = renderPage('showsst');
    expect(await screen.findByText('Disabled')).toBeTruthy();
    expect(screen.getByText(/Turned off in config/)).toBeTruthy();
    expect(container.querySelector('[data-severity]')).toBeNull();
    const tiles = screen.getByRole('region', { name: 'Last 24 hours' });
    expect(within(tiles).getByText('No calls in 24h')).toBeTruthy();
  });

  it('stale: a failed refresh keeps the last good data and names the problem', async () => {
    let fail = false;
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': () => (fail ? json({ success: false, error: 'INTERNAL_ERROR' }, 502) : base()), ...TS7 }));
    const { header } = renderPage('vidrock');
    await screen.findByText('Healthy');
    fail = true;
    await act(async () => { header.current.onRefresh(); });
    expect(await screen.findByText(/Refresh failed: INTERNAL_ERROR \(HTTP 502\)\. Showing data from/)).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(header.current.error).toBe('INTERNAL_ERROR (HTTP 502)');
  });

  it('empty: no errors, no live heals, no repairs, no self-heal data', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': base({ recentErrors: [] }), ...TS7 }));
    renderPage('vidrock');
    expect(await screen.findByText('No errors since the last restart.')).toBeTruthy();
    expect(screen.getByText('No live heals.')).toBeTruthy();
    expect(screen.getByText('No repairs recorded.')).toBeTruthy();
    expect(screen.getByText('No self-heal data yet.')).toBeTruthy();
  });

  it('wrong or missing fields read "No data" and never crash', async () => {
    const odd = {
      name: 'oddball', enabled: true, window24h: 'junk', timeseries: null, recentErrors: 'x', route: null, selfheal: 5,
      breaker: null, canary: { state: null, runs: 'many' }, heal: [], device: undefined, problem: 'bad', repairs: { current: 'no', history: [null, 3] },
    };
    vi.stubGlobal('fetch', api({ '/api/admin/providers/oddball': odd, '/api/admin/timeseries*': json({ success: false, error: 'BAD_RANGE' }, 400) }));
    renderPage('oddball');
    const tiles = await screen.findByRole('region', { name: 'Last 24 hours' });
    expect(within(tiles).getAllByText('No data').length).toBe(6);
    expect(screen.getByText('The server sent no recent errors.')).toBeTruthy();
    expect(screen.getByText('The server sent no route.')).toBeTruthy();
    expect(screen.getByText('No repairs recorded.')).toBeTruthy();
    expect(screen.getByText('Not checked')).toBeTruthy();
    expect(screen.queryByText('0%')).toBeNull();
  });

  it('a provider with no canary and no calls reads Not checked, never Healthy (mapple on real data)', async () => {
    const d = base({ canary: { state: null }, window24h: { calls: 0, ok: 0, empty: 0, error: 0, timeout: 0, streams: 0, teluguRows: 0, p50Ms: null, p95Ms: null },
      problem: { severity: 'ok', state: 'unknown' } });
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': d, ...TS7 }));
    renderPage('vidrock');
    expect(await screen.findByText('Not checked')).toBeTruthy();
    expect(screen.queryByText('Healthy')).toBeNull();
  });

  it('a missing repairs block reads "No data", not "no repairs"', async () => {
    const d = base();
    delete d.repairs;
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': d, ...TS7 }));
    renderPage('vidrock');
    expect(await screen.findByText('The server sent no repair data.')).toBeTruthy();
    expect(screen.queryByText('No repairs recorded.')).toBeNull();
  });

  it('recent errors: a table with time, origin and message, and the most repeated message', async () => {
    const long = `ECONNRESET ${'x'.repeat(180)}`;
    const recentErrors = [
      { ts: NOW - 60000, message: long, origin: 'server' },
      { ts: NOW - 120000, message: long, origin: 'apk' },
      { ts: NOW - 180000, message: 'HTTP 403', origin: null },
    ];
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': base({ recentErrors }), ...TS7 }));
    renderPage('vidrock');
    const table = await screen.findByRole('table', { name: 'Recent errors' });
    expect(within(table).getAllByText(long)).toHaveLength(2);
    expect(within(table).getByText('apk')).toBeTruthy();
    expect(screen.getByText(/Most repeated, 2 of 3:/)).toBeTruthy();
  });

  it('shows the previous 24h change only when the earlier day had calls', async () => {
    const pts = series(48, HOUR, (i) => (i < 24 ? { calls: 0, ok: 0, teluguRows: 0, streams: 0 } : { calls: 10, ok: 9, teluguRows: 3, streams: 10 }));
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': base(), '/api/admin/timeseries*': pts }));
    renderPage('vidrock');
    await screen.findByText('Healthy');
    await waitFor(() => expect(screen.getAllByText('No earlier data').length).toBeGreaterThan(0));
    expect(screen.queryByText(/vs previous 24h/)).toBeNull();
  });

  it('shows the change against the previous 24h when that day had calls', async () => {
    const pts = series(48, HOUR, (i) => (i < 24 ? { calls: 10, ok: 5, teluguRows: 2, streams: 10 } : { calls: 20, ok: 18, teluguRows: 3, streams: 10 }));
    vi.stubGlobal('fetch', api({ '/api/admin/providers/vidrock': base(), '/api/admin/timeseries*': pts }));
    renderPage('vidrock');
    const tiles = await screen.findByRole('region', { name: 'Last 24 hours' });
    // Calls 240 vs 480: +100%; success 50% vs 90%: +40 pts; Telugu 48 vs 72: +50%.
    expect(await within(tiles).findByText('+100%')).toBeTruthy();
    expect(within(tiles).getByText('+40 pts')).toBeTruthy();
    expect(within(tiles).getByText('+50%')).toBeTruthy();
    expect(within(tiles).getAllByText('vs previous 24h')).toHaveLength(3);
  });
});
