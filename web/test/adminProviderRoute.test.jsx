// @vitest-environment jsdom
// Centralised routes (2026-12-19): the provider page shows the route from
// lib/routing/providerRoutes.js and flags a checkedAt over 14 days old.
// Rewritten for the 2026-12-24 redesign: same facts, new layout.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import AdminProviderPage from '../app/admin/providers/[name]/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const detail = (route) => ({ name: 'vidrock', window24h: {}, timeseries: { step: 300, points: [] }, recentErrors: [], route });
const stub = (body) => vi.stubGlobal('fetch', vi.fn(async (url) => new Response(JSON.stringify(String(url).startsWith('/api/admin/providers/') ? body : { step: 3600, points: [] }), { status: 200 })));

describe('admin provider route', () => {
  it('shows web, apk, hosts, reason and a fresh checkedAt', async () => {
    stub(detail({
      web: 'proxy', apk: 'direct', proxyReason: 'needs Referer', checkedAt: '2026-12-19', stale: false, staleAfterDays: 14,
      hosts: { 'vercetti.org': { web: 'proxy', apk: 'proxy', proxyReason: 'Referer-gated' } },
    }));
    render(<AdminProviderPage params={{ name: 'vidrock' }} />);
    const panel = await screen.findByRole('region', { name: 'Route' });
    const w = within(panel);
    expect(w.getByText('direct')).toBeTruthy();
    expect(w.getByText('needs Referer')).toBeTruthy();
    expect(w.getByText('2026-12-19')).toBeTruthy();
    const hosts = w.getByRole('table', { name: 'Route hosts' });
    expect(within(hosts).getByText('vercetti.org')).toBeTruthy();
    expect(within(hosts).getByText('Referer-gated')).toBeTruthy();
    expect(w.queryByText(/Check the route/)).toBeNull();
  });

  it('flags a stale checkedAt', async () => {
    stub(detail({ web: 'proxy', apk: 'direct', proxyReason: null, checkedAt: '2026-11-01', stale: true, staleAfterDays: 14 }));
    render(<AdminProviderPage params={{ name: 'vidrock' }} />);
    const panel = await screen.findByRole('region', { name: 'Route' });
    expect(within(panel).getByText('Checked 2026-11-01, over 14 days ago. Check the route again.')).toBeTruthy();
  });

  it('flags a route that was never checked', async () => {
    stub(detail({ web: 'direct', apk: 'device', proxyReason: null, checkedAt: null, stale: true, staleAfterDays: 14 }));
    render(<AdminProviderPage params={{ name: 'vidrock' }} />);
    const panel = await screen.findByRole('region', { name: 'Route' });
    expect(within(panel).getByText('Never checked. Check the route.')).toBeTruthy();
  });
});
