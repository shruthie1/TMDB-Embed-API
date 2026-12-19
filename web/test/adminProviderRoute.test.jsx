// @vitest-environment jsdom
// Centralised routes (2026-12-19): the provider page shows the route row from
// lib/routing/providerRoutes.js and flags a checkedAt over 14 days old.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import AdminProviderPage from '../app/admin/providers/[name]/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const detail = (route) => ({ name: 'vidrock', window24h: {}, timeseries: { step: 300, points: [] }, recentErrors: [], route });

describe('admin provider route', () => {
  it('shows web/apk, hosts, reason and a fresh checkedAt', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(detail({
      web: 'proxy', apk: 'direct', proxyReason: 'needs Referer', checkedAt: '2026-12-19', stale: false, staleAfterDays: 14,
      hosts: { 'vercetti.org': { web: 'proxy', apk: 'proxy' } },
    })), { status: 200 })));
    render(<AdminProviderPage params={{ name: 'vidrock' }} />);
    expect(await screen.findByText('proxy / direct')).toBeTruthy();
    expect(screen.getByText('vercetti.org: proxy / proxy')).toBeTruthy();
    expect(screen.getByText('needs Referer')).toBeTruthy();
    expect(screen.getByText('2026-12-19')).toBeTruthy();
  });

  it('flags a stale checkedAt', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(detail({
      web: 'proxy', apk: 'direct', proxyReason: null, checkedAt: '2026-11-01', stale: true, staleAfterDays: 14,
    })), { status: 200 })));
    render(<AdminProviderPage params={{ name: 'vidrock' }} />);
    expect(await screen.findByText('2026-11-01 (over 14 days, recheck)')).toBeTruthy();
  });
});
