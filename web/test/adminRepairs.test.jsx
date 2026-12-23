// @vitest-environment jsdom
// Provider problems and repair history on the admin pages (2026-12-23). No
// alerts or messages: the admin page is where trouble shows (owner rule).
// Prod VM1 2026-12-23: nexus was quarantined with 683 failed canary runs and
// nobody saw it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import FX from '../mocks/admin-fixtures.json';
import AdminOverviewPage from '../app/admin/page';
import AdminProviderPage from '../app/admin/providers/[name]/page';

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
  it('shows nexus quarantined, its 683 failed canary runs and what to do', async () => {
    vi.stubGlobal('fetch', api());
    vi.stubGlobal('EventSource', undefined);
    const { container } = render(<AdminOverviewPage />);
    const panel = await screen.findByRole('region', { name: 'Needs attention' });
    const row = within(container.querySelector('[data-problem="nexus"]'));
    expect(row.getByText('quarantined')).toBeTruthy();
    expect(row.getByText(/683 of 700 canary runs failed/)).toBeTruthy();
    expect(row.getByText(/6 failed heals in a row/)).toBeTruthy();
    expect(row.getByText(/failing since/)).toBeTruthy();
    expect(row.getByText(nexus.action)).toBeTruthy();
    expect(row.getByText('getaddrinfo ENOTFOUND www.moviesnexus.fun')).toBeTruthy();
    expect(within(container.querySelector('[data-problem="castletv"]')).getByText(/^blocked: Cloudflare/)).toBeTruthy();
    // A healthy provider is not listed.
    expect(panel.querySelector('[data-problem="vidrift"]')).toBeNull();
  });

  it('says so when nothing needs a human', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/heals': { now: NOW, providers: [vidrift], history: [] } }));
    vi.stubGlobal('EventSource', undefined);
    render(<AdminOverviewPage />);
    expect(await screen.findByText('Nothing needs a human.')).toBeTruthy();
  });
});

const detail = (repairs, problem = vidrift) => ({ name: 'vidrift', window24h: {}, timeseries: { step: 300, points: [] }, recentErrors: [], route: {}, selfheal: { drops: [], variants: [] }, problem, repairs });

describe('admin provider repairs panel', () => {
  it('lists live heals and the history, and undo posts JSON and reloads', async () => {
    let undone = false;
    const repairs = () => (undone
      ? { current: [], history: [{ id: '2', status: 'undone', field: 'base', old: 'https://embed.vidrift.in', new: 'https://embed.vidrift.net', how: 'undo by admin', at: NOW }, { id: '1', status: 'applied', field: 'base', old: 'https://embed.vidrift.net', new: 'https://embed.vidrift.in', how: 'redirect', proof: 'own resolve + title proof', revision: 170, at: NOW - 7200000 }] }
      : { current: [{ field: 'base', value: 'https://embed.vidrift.in', how: 'redirect', at: NOW - 7200000, previous: 'https://embed.vidrift.net', live: true }, { field: 'key', value: 'sha256:0123456789ab', how: 'bundle', at: NOW - 3600000, live: true }],
        history: [{ id: '1', status: 'applied', field: 'base', old: 'https://embed.vidrift.net', new: 'https://embed.vidrift.in', how: 'redirect', proof: 'own resolve + title proof', revision: 170, at: NOW - 7200000 }] });
    const posts = [];
    const fetchMock = api({
      '/api/admin/providers/vidrift': () => detail(repairs()),
      '/api/admin/heals/undo': (opts) => { posts.push(opts); undone = true; return { success: true, ok: true, restored: 'https://embed.vidrift.net' }; },
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('confirm', vi.fn(() => true));
    const { container } = render(<AdminProviderPage params={{ name: 'vidrift' }} />);
    const panel = await screen.findByRole('region', { name: 'Repairs' });
    expect(within(panel).getAllByText('https://embed.vidrift.in').length).toBeGreaterThan(0);
    expect(within(panel).getByText('sha256:0123456789ab')).toBeTruthy();
    expect(within(panel).getByText(/own resolve \+ title proof/)).toBeTruthy();
    const btn = container.querySelector('button[data-undo="base"]');
    expect(btn.className).toContain('st-mini');
    fireEvent.click(btn);
    await screen.findByText('undone');
    expect(posts).toHaveLength(1);
    expect(posts[0].method).toBe('POST');
    expect(posts[0].headers['content-type']).toBe('application/json');
    expect(JSON.parse(posts[0].body)).toEqual({ provider: 'vidrift', field: 'base' });
    expect(await screen.findByText(/Restored https:\/\/embed\.vidrift\.net/)).toBeTruthy();
  });

  it('does nothing when the undo is not confirmed', async () => {
    const fetchMock = api({ '/api/admin/providers/vidrift': () => detail({ current: [{ field: 'base', value: 'https://a.example', live: true }], history: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('confirm', vi.fn(() => false));
    const { container } = render(<AdminProviderPage params={{ name: 'vidrift' }} />);
    await screen.findByRole('region', { name: 'Repairs' });
    fireEvent.click(container.querySelector('button[data-undo="base"]'));
    expect(fetchMock.mock.calls.some(([u]) => u === '/api/admin/heals/undo')).toBe(false);
  });

  it('shows the problem and what a human must do on the provider page', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/providers/nexus': { ...detail({ current: [], history: [] }, nexus), name: 'nexus' } }));
    render(<AdminProviderPage params={{ name: 'nexus' }} />);
    const panel = await screen.findByRole('region', { name: 'Repairs' });
    expect(within(panel).getByText(nexus.action)).toBeTruthy();
    expect(within(panel).getByText('683 / 700')).toBeTruthy();
    expect(within(panel).getByText('No repairs recorded.')).toBeTruthy();
  });
});
