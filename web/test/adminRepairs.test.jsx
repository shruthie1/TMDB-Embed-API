// @vitest-environment jsdom
// Provider problems and repair history on the admin pages (2026-12-23). No
// alerts or messages: the admin page is where trouble shows (owner rule).
// Prod VM1 2026-12-23: nexus was quarantined with 683 failed canary runs and
// nobody saw it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import FX from '../mocks/admin-fixtures.json';
import AdminOverviewPage from '../app/admin/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const NOW = Date.now();
const nexus = {
  name: 'nexus', enabled: true, state: 'quarantined', severity: 'act',
  action: 'quarantined: no candidate host passed. Add a host to the provider candidates in resolve-config, or disable it.',
  failingSince: NOW - 3 * 86400000, consecutiveFails: 6, requestMisses: 0, canaryRuns: 700, canaryFails: 683,
  canaryState: 'host', lastError: 'getaddrinfo ENOTFOUND www.moviesnexus.fun', lastRunAt: NOW - 600000,
  nextAttemptAt: NOW + 3600000, quarantinedAt: NOW - 86400000, lastHeal: null,
};
const castle = {
  name: 'castletv', enabled: true, state: 'blocked', severity: 'act', action: 'blocked: Cloudflare. Play it on the APK, or route it through a proxy.',
  failingSince: NOW - 3600000, consecutiveFails: 1, canaryRuns: 20, canaryFails: 3, lastError: 'HTTP 403 Just a moment...', lastHeal: null,
};
const vidrift = {
  name: 'vidrift', enabled: true, state: 'ok', severity: 'ok', action: null, consecutiveFails: 0, canaryRuns: 40, canaryFails: 1,
  lastHeal: { status: 'applied', field: 'base', old: 'https://embed.vidrift.net', new: 'https://embed.vidrift.in', how: 'redirect', at: NOW - 7200000 },
};
const HEALS = { now: NOW, providers: [nexus, castle, vidrift], history: [] };

function api(extra = {}) {
  return vi.fn(async (url, opts = {}) => {
    const routes = { '/api/admin/overview': FX.overview, '/api/admin/system': FX.system, '/api/admin/heals': HEALS, ...extra };
    const hit = typeof routes[url] === 'function' ? routes[url](opts) : routes[url];
    return hit ? new Response(JSON.stringify(hit), { status: 200 }) : new Response('{}', { status: 404 });
  });
}

describe('admin needs-attention panel', () => {
  // 2026-12-24 overview redesign: items are AttentionItems (li[data-severity])
  // named by their provider link; the empty line reads "Nothing needs you."
  const item = (panel, name) => within(panel).getByRole('link', { name }).closest('li');

  it('shows nexus quarantined, its 683 failed canary runs and what to do', async () => {
    vi.stubGlobal('fetch', api());
    vi.stubGlobal('EventSource', undefined);
    render(<AdminOverviewPage />);
    const panel = await screen.findByRole('region', { name: 'Needs attention' });
    const nx = await within(panel).findByRole('link', { name: 'nexus' });
    const row = within(nx.closest('li'));
    expect(nx.closest('li').dataset.severity).toBe('act');
    expect(row.getByText('quarantined')).toBeTruthy();
    expect(row.getByText(/683 of 700 canary runs failed/)).toBeTruthy();
    expect(row.getByText(/6 failed heals in a row/)).toBeTruthy();
    expect(row.getByText(/^since /)).toBeTruthy();
    expect(row.getByText(nexus.action)).toBeTruthy();
    expect(row.getByText('getaddrinfo ENOTFOUND www.moviesnexus.fun')).toBeTruthy();
    expect(within(item(panel, 'castletv')).getByText(/^blocked: Cloudflare/)).toBeTruthy();
    // A healthy provider is not listed.
    expect(within(panel).queryByRole('link', { name: 'vidrift' })).toBeNull();
  });

  it('says so when nothing needs a human', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/heals': { now: NOW, providers: [vidrift], history: [] } }));
    vi.stubGlobal('EventSource', undefined);
    render(<AdminOverviewPage />);
    const panel = await screen.findByRole('region', { name: 'Needs attention' });
    expect(await within(panel).findByText('Nothing needs you.')).toBeTruthy();
  });
});

// The provider page repairs and undo tests moved to adminProviderUndo.test.jsx
// and adminProviderPage.test.jsx (2026-12-24 redesign: ConfirmDialog in place
// of window.confirm).
