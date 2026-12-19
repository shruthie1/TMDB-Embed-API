// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import AdminPlaysPage from '../app/admin/plays/page';

vi.mock('next/navigation', () => ({ usePathname: () => '/admin/plays' }));
import AdminShell from '../components/admin/AdminShell';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const NOW = Date.now();
// GET /api/admin/plays (docs/api/admin.md "Plays").
const FX = {
  range: '24h', since: Math.floor((NOW - 86400000) / 86400000) * 86400000,
  totals: { plays: 40, ok: 36, fails: 4, failRate: 0.1, teluguPlays: 27, knownLangPlays: 36, teluguShare: 0.75 },
  byLanguage: [{ key: 'Telugu', plays: 29, ok: 27, fails: 2 }, { key: 'Hindi', plays: 11, ok: 9, fails: 2 }],
  byClient: [{ key: 'apk', plays: 30, ok: 28, fails: 2 }, { key: 'web', plays: 10, ok: 8, fails: 2 }],
  byAppVersion: [{ key: '1.2.79', plays: 30, ok: 28, fails: 2 }, { key: '-', plays: 10, ok: 8, fails: 2 }],
  byResolvePath: [{ key: 'device', plays: 20, ok: 19, fails: 1 }, { key: 'server', plays: 10, ok: 9, fails: 1 }],
  byProvider: [{ key: 'castletv', plays: 25, ok: 24, fails: 1, failRate: 0.04 }, { key: 'netmirror', plays: 15, ok: 12, fails: 3, failRate: 0.2 }],
  top: [
    { type: 'movie', tmdbId: 579974, title: 'Ala Vaikunthapurramuloo', posterPath: '/a.jpg', year: 2020, plays: 12, ok: 11, fails: 1, lastAt: NOW - 120000, languages: ['Telugu'], clients: ['apk', 'web'] },
    { type: 'tv', tmdbId: 1399, title: null, posterPath: null, year: null, plays: 5, ok: 5, fails: 0, lastAt: NOW - 3600000, languages: ['Hindi'], clients: ['web'], episodes: 3 },
  ],
  recent: [
    { type: 'tv', tmdbId: 1399, title: null, posterPath: null, year: null, plays: 5, ok: 5, fails: 0, lastAt: NOW - 60000, languages: ['Hindi'], clients: ['web'], episodes: 3 },
  ],
  titlesPending: 1, persistent: true, retentionDays: 30,
  notes: ['A play is one playback session: the first source that played, or the last source tried when none did.'],
};

describe('admin plays', () => {
  it('shows the Telugu share first, the totals, the lists and the breakdowns', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(FX), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AdminPlaysPage />);
    const hero = await screen.findByTestId('telugu-share');
    expect(hero.textContent).toBe('75%');
    // Review 2026-12-19 L2/L3: the real start (rows are per UTC day) and the known-language base.
    expect(screen.getByText(`Telugu share of plays since ${new Date(FX.since).toISOString().slice(0, 10)} (UTC)`)).toBeTruthy();
    expect(screen.getByText('27 of 36 played sessions with a known audio language had Telugu audio.')).toBeTruthy();
    expect(screen.getByTestId('plays-total').textContent).toBe('40');
    expect(screen.getByTestId('plays-fail-rate').textContent).toBe('10%');
    const top = screen.getByRole('table', { name: 'Most played' });
    expect(within(top).getByText('Ala Vaikunthapurramuloo')).toBeTruthy();
    expect(within(top).getByText('2020')).toBeTruthy();
    // Unresolved title: the TMDB id stands in until the cache fills.
    expect(within(top).getByText('TV 1399')).toBeTruthy();
    const recent = screen.getByRole('table', { name: 'Recently played' });
    expect(within(recent).getByText('1m ago')).toBeTruthy();
    expect(screen.getByText('1 title name still loading from TMDB.')).toBeTruthy();
    const prov = screen.getByRole('table', { name: 'By provider' });
    expect(within(prov).getByText('20%')).toBeTruthy();       // netmirror fail rate
    expect(screen.getByRole('table', { name: 'By app version' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'By resolve path' })).toBeTruthy();
    expect(screen.getByText(FX.notes[0])).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/plays?range=24h');
    fireEvent.click(screen.getByRole('button', { name: '30d' }));
    await waitFor(() => expect(fetchMock.mock.calls.at(-1)[0]).toBe('/api/admin/plays?range=30d'));
  });

  it('says so when nothing was played', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...FX,
      totals: { plays: 0, ok: 0, fails: 0, failRate: null, teluguPlays: 0, teluguShare: null },
      byLanguage: [], byClient: [], byAppVersion: [], byResolvePath: [], byProvider: [], top: [], recent: [], titlesPending: 0 }), { status: 200 })));
    render(<AdminPlaysPage />);
    expect((await screen.findByTestId('telugu-share')).textContent).toBe('-');
    expect(screen.getAllByText('No plays in this range.').length).toBeGreaterThan(0);
  });

  it('is linked from the admin nav', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":true,"username":"ops"}', { status: 200 })));
    render(<AdminShell><p>child</p></AdminShell>);
    const link = screen.getByRole('link', { name: 'Plays' });
    expect(link.getAttribute('href')).toBe('/admin/plays');
    expect(link.getAttribute('aria-current')).toBe('page');
  });
});
