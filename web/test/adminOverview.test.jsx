// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { render, screen, cleanup, within, waitFor } from '@testing-library/react';
import FX from '../mocks/admin-fixtures.json';
import { providerStatus, mergeLiveOverview } from '../lib/adminStatus';
import AdminOverviewPage from '../app/admin/page';

const H = 3600000;
const NOW = Date.now();
const HEALS = { now: NOW, history: [], providers: [
  { name: 'vidrift', enabled: true, severity: 'wait', state: 'throttled', action: 'waiting: rate limited. Nothing to do.', canaryRuns: 0 },
  { name: 'showsst', enabled: true, severity: 'watch', state: 'healing', action: 'healing: a heal was applied; the canary re-checks it.', failingSince: NOW - H },
  { name: 'castletv', enabled: true, severity: 'act', state: 'quarantined', lastError: 'master returned 403', failingSince: NOW - 30 * H,
    action: 'quarantined: no candidate host passed. Add a host to the provider candidates in resolve-config, or disable it.',
    consecutiveFails: 6, canaryRuns: 288, canaryFails: 280, lastHeal: { status: 'applied', field: 'base', new: 'https://x.example', at: NOW - 2 * H } },
  { name: 'vidrock', enabled: true, severity: 'ok', state: 'ok', action: null },
  { name: 'vidout', enabled: false, severity: 'off', state: 'disabled', action: null },
] };
const PLAYS = { range: '24h', persistent: true, totals: { plays: 120, ok: 108, fails: 12, failRate: 0.1, teluguPlays: 60, knownLangPlays: 80, teluguShare: 0.75 } };
const series = (step, n) => ({ step: step / 1000, points: Array.from({ length: n }, (_, i) => {
  const ts = Math.floor(NOW / step) * step - (n - 1 - i) * step;
  return { ts, calls: 10, ok: 8, empty: 1, error: 1, timeout: 0, teluguRows: 2, p50Ms: 900, p95Ms: 3000 + (i % 3) * 100 };
}) });
const BODIES = {
  '/api/admin/overview': FX.overview, '/api/admin/system': FX.system, '/api/admin/heals': HEALS,
  '/api/admin/plays?range=24h': PLAYS,
  '/api/admin/timeseries?provider=all&range=24h': series(5 * 60000, 288),
  '/api/admin/timeseries?provider=all&range=7d': series(H, 168),
};

/** fetch stub: overrides by url; a function answers per call; 'hang' never resolves. */
function mockApi(over = {}) {
  return vi.fn(async (url, init = {}) => {
    const o = Object.hasOwn(over, url) ? over[url] : undefined;
    // Like real fetch: a hanging request still rejects when its signal aborts.
    if (o === 'hang') return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    if (o && o.status) return new Response(JSON.stringify(o.body ?? { success: false, error: 'INTERNAL_ERROR' }), { status: o.status });
    const body = o !== undefined ? o : BODIES[url];
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response('{}', { status: 404 });
  });
}
function renderWith(over) {
  vi.stubGlobal('fetch', mockApi(over));
  vi.stubGlobal('EventSource', undefined);   // forces the polling path
  return render(<AdminOverviewPage />);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('admin overview', () => {
  it('badge rules give the expected label for every fixture provider', () => {
    for (const p of FX.overview.providers) expect([p.name, providerStatus(p).label]).toEqual([p.name, FX.expectedBadges[p.name]]);
  });

  it('any canary state other than ok is failing and shows its kind', () => {
    const base = { enabled: true, canary: { state: 'ok', teluguOk: true }, heal: { state: null }, window24h: { calls: 5, ok: 5 } };
    for (const kind of ['down', 'blocked', 'host', 'key', 'token', 'drift', 'some-new-kind']) {
      const s = providerStatus({ ...base, canary: { state: kind } });
      expect([kind, s.label, s.tone]).toEqual([kind, `Canary: ${kind}`, 'warn']);
    }
    expect(providerStatus(base).label).toBe('Healthy');
    expect(providerStatus({ ...base, heal: { state: 'throttled' } }).label).toBe('Throttled');
    expect(providerStatus({ ...base, heal: { state: 'healing' } }).label).toBe('Healing');
    expect(providerStatus({ ...base, heal: { state: 'quarantined' } }).label).toBe('Quarantined');
    expect(providerStatus({ ...base, heal: { state: 'drift' } }).label).toBe('Heal: drift');
    // null heal is no badge, not "idle"; null canary with calls is still healthy.
    expect(providerStatus({ ...base, canary: { state: null } }).label).toBe('Healthy');
    expect(providerStatus({ ...base, canary: { state: null }, window24h: { calls: 0 } }).label).toBe('Not checked');
    // netmirror on the harness copy: no canary, 1 of 13 calls found streams.
    expect(providerStatus({ ...base, canary: null, window24h: { calls: 13, ok: 1 } })).toMatchObject({ tone: 'warn', label: 'Low success' });
    expect(providerStatus({ ...base, canary: null, window24h: { calls: 0, ok: 0 } })).toMatchObject({ tone: 'off', label: 'Not checked' });
  });

  it('merges the compact SSE overview without losing detail fields', () => {
    const full = FX.overview;
    const compact = {
      now: full.now + 5000, uptimeSec: full.uptimeSec + 5, memory: full.memory, totals: full.totals,
      providers: full.providers.map(p => ({
        name: p.name, enabled: p.enabled, quarantined: p.quarantined, breakerOpen: p.name === 'vidrock',
        canaryState: p.name === 'vidrock' ? 'host' : p.canary.state, healState: p.heal.state,
        window24h: { calls: p.window24h.calls + 1, ok: p.window24h.ok, error: p.window24h.error,
          timeout: p.window24h.timeout, teluguRows: p.window24h.teluguRows, p95Ms: p.window24h.p95Ms },
      })),
    };
    const m = mergeLiveOverview(full, compact);
    const vr = m.providers.find(p => p.name === 'vidrock');
    expect(vr.breaker).toEqual({ ...full.providers[0].breaker, open: true });
    expect(vr.canary.state).toBe('host');
    expect(vr.canary.runs).toBe(288);                 // kept from the full shape
    expect(vr.window24h.calls).toBe(501);
    expect(vr.window24h.p50Ms).toBe(2000);            // not in the event, kept
    expect(m.store).toEqual(full.store);
    const mm = m.providers.find(p => p.name === 'multimovies');
    expect(mm.canary.lastError).toBe('HTTP 429 from VidBolt server 3');
    expect(providerStatus(vr).label).toBe('Breaker open');
  });

  it('normal: verdict, worst-first attention, one row per provider, tiles and system', async () => {
    const { container } = renderWith();
    expect(await screen.findByRole('heading', { name: '1 provider needs you' })).toBeTruthy();
    const att = container.querySelectorAll('#ov-attention [data-severity]');
    expect([...att].map((li) => li.getAttribute('data-severity'))).toEqual(['act', 'watch', 'wait']);
    expect(within(att[0]).getByText('master returned 403')).toBeTruthy();
    expect(within(att[0]).getByText(/6 failed heals in a row/)).toBeTruthy();
    expect(within(att[0]).getByText(/applied base: https:\/\/x.example/)).toBeTruthy();

    await screen.findByText('vidrock');
    const rows = container.querySelectorAll('#ov-providers tbody tr[data-key]');
    expect(rows).toHaveLength(FX.overview.providers.length);
    for (const row of rows) {
      const name = row.getAttribute('data-key');
      expect(row.querySelector('.con-badge').getAttribute('data-status')).toBe(FX.expectedBadges[name]);
    }
    // Worst first: failing rows (breaker open, quarantined) lead, disabled and unchecked trail.
    expect(['multimovies', 'castletv']).toContain(rows[0].getAttribute('data-key'));
    expect(['vidout', 'mapple']).toContain(rows[rows.length - 1].getAttribute('data-key'));
    const mm = within(container.querySelector('tr[data-key="multimovies"]'));
    expect(mm.getByText('30%')).toBeTruthy();            // 96 / 320
    expect(mm.getByText('96 of 320')).toBeTruthy();
    expect(mm.getByText('8.0 s')).toBeTruthy();          // p50
    expect(mm.getByText('20.0 s')).toBeTruthy();         // p95
    expect(mm.getByText('HTTP 429 from VidBolt server 3')).toBeTruthy();
    expect(within(container.querySelector('tr[data-key="vidrock"]')).getByText('210')).toBeTruthy();  // Telugu rows

    await waitFor(() => expect(screen.getByTestId('ov-plays').textContent).toBe('120'));
    expect(screen.getByTestId('ov-fail').textContent).toContain('10%');
    expect(screen.getByTestId('ov-telugu').textContent).toBe('75%');
    await waitFor(() => expect(screen.getByTestId('ov-p95').textContent).toBe('3.1 s'));
    expect(await screen.findByText('412 MB')).toBeTruthy();
    expect(await screen.findByText('0.42 on 4 CPUs')).toBeTruthy();
    expect(screen.getAllByText('sqlite v8').length).toBeGreaterThan(0);
    expect(screen.getByText('v1.0.0')).toBeTruthy();
    expect(screen.getByText('18,233')).toBeTruthy();     // requests since restart
    expect(screen.getByText('Polling every 5 s')).toBeTruthy();
    expect(screen.getByText('No call events while polling.')).toBeTruthy();
  });

  it('loading: every section shows a skeleton of its size, no numbers', () => {
    const hang = Object.fromEntries(Object.keys(BODIES).map((k) => [k, 'hang']));
    const { container } = renderWith(hang);
    expect(container.querySelector('.con-ov-verdict[aria-busy="true"]')).toBeTruthy();
    expect(container.querySelector('#ov-attention [aria-busy="true"]')).toBeTruthy();
    expect(container.querySelectorAll('.con-ov-tiles [aria-busy="true"]')).toHaveLength(6);
    expect(container.querySelector('#ov-providers table[aria-busy="true"]')).toBeTruthy();
    expect(screen.queryByText('No data')).toBeNull();
    expect(screen.queryByText(/shown$/)).toBeNull();
  });

  it('loading survives the dev double mount (an aborted first request must not end loading)', async () => {
    const hang = Object.fromEntries(Object.keys(BODIES).map((k) => [k, 'hang']));
    vi.stubGlobal('fetch', mockApi(hang));
    vi.stubGlobal('EventSource', undefined);
    const { container } = render(<StrictMode><AdminOverviewPage /></StrictMode>);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.querySelector('#ov-attention [aria-busy="true"]')).toBeTruthy();
    expect(screen.queryByText('Nothing needs you.')).toBeNull();
    expect(container.querySelectorAll('.con-ov-tiles [aria-busy="true"]')).toHaveLength(6);
  });

  it('error: each failed source says so with Try again; the rest still shows', async () => {
    renderWith({ '/api/admin/overview': { status: 500 }, '/api/admin/heals': { status: 502, body: {} }, '/api/admin/system': { status: 500 } });
    expect(await screen.findByText('Cannot load needs attention.')).toBeTruthy();
    expect(screen.getByText('HTTP 502')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText('INTERNAL_ERROR (HTTP 500)').length).toBeGreaterThan(0));
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText(/Not loaded: problems, providers/)).toBeTruthy();
    // Plays still loaded: the fail rate decides the line.
    expect(screen.getByRole('heading', { name: 'More plays than usual are failing' })).toBeTruthy();
  });

  it('empty: all clear, no providers, no plays, no calls', async () => {
    renderWith({
      '/api/admin/overview': { ...FX.overview, providers: [] },
      '/api/admin/heals': { now: NOW, history: [], providers: [{ name: 'a', severity: 'ok' }] },
      '/api/admin/plays?range=24h': { persistent: true, totals: { plays: 0, ok: 0, fails: 0, failRate: null, teluguPlays: 0, knownLangPlays: 0, teluguShare: null } },
      '/api/admin/timeseries?provider=all&range=24h': { step: 300, points: [] },
      '/api/admin/timeseries?provider=all&range=7d': { step: 3600, points: [] },
    });
    expect(await screen.findByRole('heading', { name: 'Nothing needs you' })).toBeTruthy();
    expect(screen.getByText('Nothing needs you.')).toBeTruthy();
    expect(await screen.findByText('No providers reported.')).toBeTruthy();
    expect(screen.getByText('No provider calls in the last 24 hours.')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('ov-plays').textContent).toBe('0'));
    expect(screen.getByTestId('ov-fail').textContent).toBe('No data');
    expect(screen.getByTestId('ov-telugu').textContent).toBe('No data');
    expect(screen.getByTestId('ov-p95').textContent).toBe('No data');
  });

  it('wrong or missing fields read No data, never zero, and do not crash', async () => {
    const odd = { ...FX.overview, memory: undefined, store: null, totals: {},
      providers: [{ name: 'bare' }, { name: 'x'.repeat(80), enabled: true, window24h: { calls: '7', ok: null } }, { window24h: {} }, null] };
    const { container } = renderWith({ '/api/admin/overview': odd, '/api/admin/system': {}, '/api/admin/plays?range=24h': { totals: null } });
    await screen.findByText('bare');
    const bare = within(container.querySelector('tr[data-key="bare"]'));
    expect(bare.getAllByText('No data').length).toBeGreaterThanOrEqual(4);
    const long = within(container.querySelector(`tr[data-key="${'x'.repeat(80)}"]`));
    expect(long.getByText('0%')).toBeTruthy();
    expect(container.querySelectorAll('#ov-providers tbody tr[data-key]')).toHaveLength(2);
    await waitFor(() => expect(screen.getByTestId('ov-plays').textContent).toBe('No data'));
  });

  it('play counts not kept: plays tiles say so instead of showing zero', async () => {
    renderWith({ '/api/admin/plays?range=24h': { persistent: false, totals: { plays: 0, ok: 0, fails: 0, failRate: null, teluguShare: null } } });
    await waitFor(() => expect(screen.getAllByText('Play counts are not kept on this store.')).toHaveLength(3));
    expect(screen.getByTestId('ov-plays').textContent).toBe('No data');
  });
});
