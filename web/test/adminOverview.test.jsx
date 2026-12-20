// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import FX from '../mocks/admin-fixtures.json';
import { providerStatus, mergeLiveOverview } from '../lib/adminStatus';
import AdminOverviewPage from '../app/admin/page';

function mockApi() {
  return vi.fn(async (url) => {
    const body = url === '/api/admin/overview' ? FX.overview : url === '/api/admin/system' ? FX.system : null;
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response('{}', { status: 404 });
  });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('admin overview', () => {
  it('badge rules give the expected label for every fixture provider', () => {
    for (const p of FX.overview.providers) expect([p.name, providerStatus(p).label]).toEqual([p.name, FX.expectedBadges[p.name]]);
  });

  it('renders one row per provider with the right badge, rate and latency', async () => {
    vi.stubGlobal('fetch', mockApi());
    vi.stubGlobal('EventSource', undefined);   // forces the polling path
    const { container } = render(<AdminOverviewPage />);
    await screen.findByText('vidrock');
    const rows = container.querySelectorAll('tr[data-provider]');
    expect(rows).toHaveLength(FX.overview.providers.length);
    for (const row of rows) {
      const name = row.getAttribute('data-provider');
      expect(row.querySelector('.ops-badge').getAttribute('data-status')).toBe(FX.expectedBadges[name]);
    }
    const mm = within(container.querySelector('tr[data-provider="multimovies"]'));
    expect(mm.getByText('30%')).toBeTruthy();            // 96 / 320
    expect(mm.getByText('8.0 s')).toBeTruthy();          // p50
    expect(mm.getByText('20.0 s')).toBeTruthy();         // p95
    expect(mm.getByText('HTTP 429 from VidBolt server 3')).toBeTruthy();
    expect(within(container.querySelector('tr[data-provider="vidrock"]')).getByText('210')).toBeTruthy();  // Telugu rows
    expect(await screen.findByText('412 MB')).toBeTruthy();   // memory strip
    expect(await screen.findByText('0.42 / 4 cpu')).toBeTruthy();
    expect(screen.getByText('polling every 5 s')).toBeTruthy();
    expect(screen.getByText('sqlite v8')).toBeTruthy();
    expect(screen.getByText('v1.0.0')).toBeTruthy();          // system.versions.api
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
});
