// @vitest-environment jsdom
// Selfheal (2026-12-19): the provider page shows the server and APK drop
// accounts side by side, so "dropped-all" (our filter kept nothing) is not
// read as a dead provider, and the learned variant order.
// Rewritten for the 2026-12-24 redesign: same facts, new layout.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import AdminProviderPage from '../app/admin/providers/[name]/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const detail = (selfheal) => ({ name: 'multimovies', window24h: {}, timeseries: { step: 300, points: [] }, recentErrors: [], route: {}, selfheal });
const stub = (body) => vi.stubGlobal('fetch', vi.fn(async (url) => new Response(JSON.stringify(String(url).startsWith('/api/admin/providers/') ? body : { step: 3600, points: [] }), { status: 200 })));

describe('admin provider self-heal panel', () => {
  it('shows server and apk drop accounts and the learned variants', async () => {
    stub(detail({
      drops: [
        { provider: 'multimovies', source: 'server', tmdbId: '1384528', found: 17, kept: 1, usable: 0, drops: { 'unsupported-kind': 12, 'no-variants': 4 }, state: 'dropped-all', droppedAllCount: 3, at: Date.now() },
        { provider: 'multimovies', source: 'apk', tmdbId: '1384528', found: 17, kept: 13, usable: 13, drops: { 'no-variants': 4 }, state: 'ok', droppedAllCount: 0, at: Date.now() },
      ],
      variants: [{ variant: 'vega', ok: 4, fail: 0, streak_fail: 0, promoted_at: Date.now(), demoted_until: null, last_reason: 'canary bytes ts' }],
    }));
    const { container } = render(<AdminProviderPage params={{ name: 'multimovies' }} />);
    const panel = await screen.findByRole('region', { name: 'Self-heal' });
    const server = within(container.querySelector('[data-drop="server"]'));
    expect(server.getByText('dropped-all')).toBeTruthy();
    expect(server.getByText('Found 17, kept 1, usable 0')).toBeTruthy();
    expect(server.getByText('unsupported-kind 12')).toBeTruthy();
    expect(server.getByText(/Dropped all 3 times · Title 1384528/)).toBeTruthy();
    const apk = within(container.querySelector('[data-drop="apk"]'));
    expect(apk.getByText('Found 17, kept 13, usable 13')).toBeTruthy();
    expect(apk.getByText('no-variants 4')).toBeTruthy();
    expect(within(panel).getByText(/not a dead provider/)).toBeTruthy();
    const vt = within(panel).getByRole('table', { name: 'Learned variants' });
    expect(within(vt).getByText('vega')).toBeTruthy();
    expect(within(vt).getByText('Promoted')).toBeTruthy();
    expect(within(vt).getByText('canary bytes ts')).toBeTruthy();
  });

  it('says so when the server has no self-heal data yet', async () => {
    stub(detail({ drops: [], variants: [] }));
    render(<AdminProviderPage params={{ name: 'multimovies' }} />);
    const panel = await screen.findByRole('region', { name: 'Self-heal' });
    expect(within(panel).getByText('No self-heal data yet.')).toBeTruthy();
    expect(within(panel).queryByRole('table')).toBeNull();
  });
});
