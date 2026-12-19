// @vitest-environment jsdom
// Selfheal (2026-12-19): the provider page shows the server and APK drop
// accounts side by side, so "dropped-all" (our filter kept nothing) is not
// read as a dead provider, and the learned variant order.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import AdminProviderPage from '../app/admin/providers/[name]/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const detail = (selfheal) => ({ name: 'multimovies', window24h: {}, timeseries: { step: 300, points: [] }, recentErrors: [], route: {}, selfheal });

describe('admin provider self-heal panel', () => {
  it('shows server and apk drop accounts and the learned variants', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(detail({
      drops: [
        { provider: 'multimovies', source: 'server', tmdbId: '1384528', found: 17, kept: 1, usable: 0, drops: { 'unsupported-kind': 12, 'no-variants': 4 }, state: 'dropped-all', droppedAllCount: 3, at: Date.now() },
        { provider: 'multimovies', source: 'apk', tmdbId: '1384528', found: 17, kept: 13, usable: 13, drops: { 'no-variants': 4 }, state: 'ok', droppedAllCount: 0, at: Date.now() },
      ],
      variants: [{ variant: 'vega', ok: 4, fail: 0, streak_fail: 0, promoted_at: Date.now(), demoted_until: null, last_reason: 'canary bytes ts' }],
    })), { status: 200 })));
    render(<AdminProviderPage params={{ name: 'multimovies' }} />);
    expect(await screen.findByText('Self-heal')).toBeTruthy();
    expect(screen.getByText('dropped-all: found 17, kept 1, usable 0 (unsupported-kind 12, no-variants 4), 3 times')).toBeTruthy();
    expect(screen.getByText('ok: found 17, kept 13, usable 13 (no-variants 4)')).toBeTruthy();
    expect(screen.getByText('vega (promoted) ok 4 / fail 0')).toBeTruthy();
  });

  it('hides the panel when the server sends no self-heal data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(detail({ drops: [], variants: [] })), { status: 200 })));
    render(<AdminProviderPage params={{ name: 'multimovies' }} />);
    expect(await screen.findByText('Canary')).toBeTruthy();
    expect(screen.queryByText('Self-heal')).toBeNull();
  });
});
