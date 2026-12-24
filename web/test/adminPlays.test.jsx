// @vitest-environment jsdom
// Admin Plays page (docs/admin-redesign.md section 2 "Plays"), inside the real
// shell so the range, Refresh and freshness work as they do in the browser.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('next/navigation', () => ({ usePathname: () => '/admin/plays' }));
import AdminShell from '../components/admin/AdminShell';
import AdminPlaysPage from '../app/admin/plays/page';

const NOW = Date.now();
const DAY = 86400000;
// GET /api/admin/plays (lib/plays/report.js playsAnswer).
const FX = {
  range: '24h', since: Math.floor((NOW - DAY) / DAY) * DAY,
  totals: { plays: 40, ok: 36, fails: 4, failRate: 0.1, teluguPlays: 27, knownLangPlays: 36, teluguShare: 0.75 },
  byLanguage: [{ key: 'Telugu', plays: 29, ok: 27, fails: 2 }, { key: 'Hindi', plays: 9, ok: 7, fails: 2 }, { key: '-', plays: 2, ok: 2, fails: 0 }],
  byClient: [{ key: 'apk', plays: 30, ok: 28, fails: 2 }, { key: 'web', plays: 10, ok: 8, fails: 2 }],
  byAppVersion: [{ key: '1.2.96', plays: 30, ok: 28, fails: 2 }, { key: '-', plays: 10, ok: 8, fails: 2 }],
  byResolvePath: [{ key: 'device', plays: 20, ok: 19, fails: 1 }, { key: '-', plays: 20, ok: 17, fails: 3 }],
  byProvider: [
    { key: 'castletv', plays: 25, ok: 24, fails: 1, failRate: 0.04 },
    { key: 'netmirror', plays: 10, ok: 8, fails: 2, failRate: 0.2 },
    { key: 'vidrock', plays: 5, ok: 4, fails: 1, failRate: 0.25 },
  ],
  top: [
    { type: 'movie', tmdbId: 579974, title: 'Ala Vaikunthapurramuloo', posterPath: '/a.jpg', year: 2020, plays: 12, ok: 11, fails: 1, lastAt: NOW - 120000, languages: ['Telugu', 'Hindi'], clients: ['apk', 'web'] },
    { type: 'tv', tmdbId: 1399, title: null, posterPath: null, year: null, plays: 5, ok: 5, fails: 0, lastAt: NOW - 3600000, languages: [], clients: ['web'], episodes: 3 },
    { type: 'movie', tmdbId: 822119, title: 'Pushpa 2', posterPath: null, year: 2024, plays: 3, ok: 3, fails: 0, lastAt: NOW - 7200000, languages: ['Hindi'], clients: ['apk'] },
  ],
  recent: [
    { type: 'tv', tmdbId: 1399, title: null, posterPath: null, year: null, plays: 5, ok: 5, fails: 0, lastAt: NOW - 60000, languages: [], clients: ['web'], episodes: 3 },
    { type: 'movie', tmdbId: 579974, title: 'Ala Vaikunthapurramuloo', posterPath: '/a.jpg', year: 2020, plays: 12, ok: 11, fails: 1, lastAt: NOW - 120000, languages: ['Telugu', 'Hindi'], clients: ['apk', 'web'] },
    { type: 'movie', tmdbId: 822119, title: 'Pushpa 2', posterPath: null, year: 2024, plays: 3, ok: 3, fails: 0, lastAt: NOW - 7200000, languages: ['Hindi'], clients: ['apk'] },
  ],
  titlesPending: 1, capped: 0, persistent: true, retentionDays: 30,
  notes: ['A play is one playback session: the first source that played, or the last source tried when none did.'],
};
const EMPTY = { ...FX, totals: { plays: 0, ok: 0, fails: 0, failRate: null, teluguPlays: 0, knownLangPlays: 0, teluguShare: null },
  byLanguage: [], byClient: [], byAppVersion: [], byResolvePath: [], byProvider: [], top: [], recent: [], titlesPending: 0 };

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
/** fetch for the shell's session check and the plays route. `plays` gets the URL. */
function stubFetch(plays) {
  const f = vi.fn(async (url) => {
    if (String(url).startsWith('/auth/session')) return json({ authenticated: true, username: 'ops' });
    return plays(String(url));
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const playsCalls = (f) => f.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/admin/plays'));
const page = () => render(<AdminShell><AdminPlaysPage /></AdminShell>);

beforeEach(() => { window.history.replaceState(null, '', '/admin/plays'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('admin plays', () => {
  it('shows a skeleton of the final size while loading, never "No data"', async () => {
    stubFetch(() => new Promise(() => {}));
    const { container } = page();
    expect(container.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThan(3);
    expect(screen.queryByText('No data')).toBeNull();
  });

  it('shows problems, tiles, breakdowns, providers, titles and notes', async () => {
    const f = stubFetch(() => json(FX));
    page();
    expect((await screen.findByTestId('plays-telugu-share')).textContent).toBe('75%');
    expect(playsCalls(f)[0]).toBe('/api/admin/plays?range=24h');
    expect(screen.getByText('27 of 36 played with a known language')).toBeTruthy();
    expect(screen.getByTestId('plays-total').textContent).toBe('40');
    expect(screen.getByTestId('plays-fail-rate').textContent).toContain('10%');
    expect(screen.getByTestId('plays-fail-rate').textContent).toContain('Raised');
    // 3 titles: both lists are shorter than 50, so the count is exact.
    expect(screen.getByTestId('plays-titles').textContent).toBe('3');

    // Problems: only providers over 20% (netmirror at exactly 20% is not).
    const att = screen.getByRole('list', { name: 'Needs attention' });
    expect(within(att).getByRole('link', { name: 'vidrock' }).getAttribute('href')).toBe('/admin/providers/vidrock');
    expect(within(att).getByText('1 of 5 plays failed on this provider.')).toBeTruthy();
    expect(within(att).queryByText('netmirror')).toBeNull();

    // "-" reads Unknown in every breakdown.
    const lang = screen.getByRole('figure', { name: 'Audio language' });
    expect(within(lang).getByText('Unknown')).toBeTruthy();
    expect(within(lang).getAllByText('2 failed', { exact: false })).toHaveLength(2);
    expect(within(screen.getByRole('figure', { name: 'App version' })).getByText('Unknown')).toBeTruthy();
    expect(within(screen.getByRole('figure', { name: 'Resolve path' })).getByText('Unknown')).toBeTruthy();
    expect(within(screen.getByRole('figure', { name: 'Client' })).getByText('APK')).toBeTruthy();

    const prov = screen.getByRole('table', { name: 'Plays by provider' });
    expect(within(prov).getByText('25%')).toBeTruthy();
    expect(within(prov).getByRole('link', { name: 'castletv' }).getAttribute('href')).toBe('/admin/providers/castletv');

    // Recent list first: the server order (most recent first).
    const table = screen.getByRole('table', { name: 'Recently played' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.getAttribute('data-key'))).toEqual(['tv:1399', 'movie:579974', 'movie:822119']);
    expect(within(table).getAllByText('TV 1399').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Unknown').length).toBeGreaterThan(0);
    expect(screen.getByText('1 title name is still loading from TMDB. It fills on a later refresh.')).toBeTruthy();
    expect(screen.getByText(FX.notes[0])).toBeTruthy();
    expect(screen.getByText('Days are UTC on the server. Times show in IST.')).toBeTruthy();
  });

  it('reads the range from the URL and refetches when it changes', async () => {
    window.history.replaceState(null, '', '/admin/plays?range=7d');
    const f = stubFetch((u) => json({ ...FX, range: new URL(u, 'http://x').searchParams.get('range') }));
    page();
    await screen.findByTestId('plays-telugu-share');
    expect(playsCalls(f).at(-1)).toBe('/api/admin/plays?range=7d');
    fireEvent.click(screen.getByRole('radio', { name: '30d' }));
    await waitFor(() => expect(playsCalls(f).at(-1)).toBe('/api/admin/plays?range=30d'));
    expect(window.location.search).toBe('?range=30d');
  });

  it('filters and searches the titles, and keeps both in the URL', async () => {
    stubFetch(() => json(FX));
    page();
    const table = await screen.findByRole('table', { name: 'Recently played' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'Telugu' } });
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(2));
    expect(window.location.search).toContain('lang=Telugu');
    expect(screen.getByText('1 of 3 shown')).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'unknown' } });
    await waitFor(() => expect(within(table).getAllByRole('row')[1].getAttribute('data-key')).toBe('tv:1399'));

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    const box = screen.getByRole('searchbox', { name: 'Search titles' });
    fireEvent.change(box, { target: { value: 'pushpa' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(2));
    expect(window.location.search).toContain('q=pushpa');

    fireEvent.change(box, { target: { value: 'nothing like this' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText('No title matches these filters.')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Outcome' }), { target: { value: 'failed' } });
    await waitFor(() => expect(within(table).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-key'))).toEqual(['movie:579974']));
  });

  it('switches to Most played and keeps the choice in the URL', async () => {
    stubFetch(() => json(FX));
    page();
    await screen.findByRole('table', { name: 'Recently played' });
    fireEvent.click(screen.getByRole('radio', { name: 'Most played' }));
    const top = await screen.findByRole('table', { name: 'Most played' });
    expect(within(top).getAllByRole('row')[1].getAttribute('data-key')).toBe('movie:579974');
    expect(window.location.search).toContain('list=top');
  });

  it('shows 20 titles at a time, sorted over the whole list before paging', async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ type: 'movie', tmdbId: 1000 + i, title: `Film ${i}`, posterPath: null, year: 2020,
      plays: i + 1, ok: i + 1, fails: 0, lastAt: NOW - i * 60000, languages: ['Telugu'], clients: ['apk'] }));
    stubFetch(() => json({ ...FX, top: [...many].reverse(), recent: many }));
    page();
    const table = await screen.findByRole('table', { name: 'Recently played' });
    expect(within(table).getAllByRole('row')).toHaveLength(21);
    expect(screen.getByText('Showing 20 of 50')).toBeTruthy();
    expect(screen.getByTestId('plays-titles').textContent).toBe('50+');
    // Sort by plays, most first: the top title is Film 49, which was on page 3.
    fireEvent.click(within(table).getByRole('button', { name: /Plays/ }));
    await waitFor(() => expect(within(table).getAllByRole('row')[1].getAttribute('data-key')).toBe('movie:1049'));
    fireEvent.click(screen.getByRole('button', { name: 'Show 20 more' }));
    expect(within(table).getAllByRole('row')).toHaveLength(41);
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(within(table).getAllByRole('row')).toHaveLength(51);
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
  });

  it('opens a row in a drawer with its languages, clients and counts, and closes on Escape', async () => {
    stubFetch(() => json(FX));
    page();
    const table = await screen.findByRole('table', { name: 'Recently played' });
    const row = within(table).getAllByRole('row').find((r) => r.getAttribute('data-key') === 'movie:579974');
    const link = within(row).getByRole('link');
    expect(link.getAttribute('href')).toContain('open=movie%3A579974');
    fireEvent.click(link);
    const dlg = await screen.findByRole('dialog', { name: 'Ala Vaikunthapurramuloo' });
    expect(window.location.search).toContain('open=movie%3A579974');
    expect(within(dlg).getByText('Movie · 2020')).toBeTruthy();
    expect(within(dlg).getByText('#1 of 3')).toBeTruthy();
    expect(within(dlg).getByText('30% of all plays')).toBeTruthy();
    expect(within(dlg).getByText('8.3%', { exact: false })).toBeTruthy();
    const langs = within(dlg).getByRole('list', { name: 'Audio languages' });
    expect(within(langs).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Telugu', 'Hindi']);
    expect(within(dlg).getByText('APK, Web')).toBeTruthy();
    expect(within(dlg).getByRole('link', { name: 'Open in Chitram' }).getAttribute('href')).toBe('/title/movie/579974');
    fireEvent.keyDown(dlg, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.search).not.toContain('open=');
  });

  it('opens the drawer from a link, also for a title without a TMDB name', async () => {
    window.history.replaceState(null, '', '/admin/plays?open=tv%3A1399');
    stubFetch(() => json(FX));
    page();
    const dlg = await screen.findByRole('dialog', { name: 'TV 1399' });
    expect(within(dlg).getByText('TV show · 3 episodes')).toBeTruthy();
    expect(within(dlg).getByText('No known audio language')).toBeTruthy();
    expect(within(dlg).getByText('3')).toBeTruthy();
  });

  it('says so when the linked title has no plays in this range', async () => {
    window.history.replaceState(null, '', '/admin/plays?open=movie%3A1');
    stubFetch(() => json(FX));
    page();
    const dlg = await screen.findByRole('dialog', { name: 'Title not in this range' });
    expect(within(dlg).getByText('No plays for this title in the last 24 hours.')).toBeTruthy();
  });

  it('shows plain empty states when nothing was played', async () => {
    stubFetch(() => json(EMPTY));
    page();
    expect((await screen.findAllByText('No plays in this range.')).length).toBeGreaterThan(1);
    expect(screen.getByTestId('plays-telugu-share').textContent).toBe('No data');
    expect(screen.getByTestId('plays-fail-rate').textContent).toBe('No data');
    expect(screen.getByTestId('plays-total').textContent).toBe('0');
    expect(screen.getAllByText('No plays in this range.').length).toBeGreaterThan(1);
    expect(screen.getByText('Nothing needs you.')).toBeTruthy();
  });

  it('shows the error with Try again, and loads on retry', async () => {
    let fail = true;
    const f = stubFetch(() => (fail ? json({ success: false, error: 'INTERNAL_ERROR' }, 500) : json(FX)));
    page();
    expect(await screen.findByText('Cannot load plays.')).toBeTruthy();
    expect(screen.getByText('INTERNAL_ERROR (HTTP 500)')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await screen.findByTestId('plays-telugu-share')).textContent).toBe('75%');
    expect(playsCalls(f)).toHaveLength(2);
  });

  it('keeps the last good data and names the problem when a refresh fails', async () => {
    let fail = false;
    stubFetch(() => (fail ? json({ success: false, error: 'INTERNAL_ERROR' }, 502) : json(FX)));
    page();
    await screen.findByTestId('plays-telugu-share');
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(/^Refresh failed: INTERNAL_ERROR \(HTTP 502\)\. Showing data from /)).toBeTruthy();
    expect(screen.getByTestId('plays-telugu-share').textContent).toBe('75%');
  });

  it('warns when the store keeps no plays, and when sessions were not counted', async () => {
    stubFetch(() => json({ ...EMPTY, persistent: false, capped: 4 }));
    page();
    const att = await screen.findByRole('list', { name: 'Needs attention' });
    expect(within(att).getByText('Play counts are off')).toBeTruthy();
    expect(within(att).getByText('4 sessions since the last restart: one IP went over its daily budget.')).toBeTruthy();
  });

  it('survives wrong and missing fields without inventing numbers', async () => {
    stubFetch(() => json({ range: '24h', totals: { plays: 'many', failRate: 7 }, byLanguage: 'x', top: [{ title: 'No id' }, null],
      recent: [{ type: 'movie', tmdbId: 5, title: 'Only id' }], notes: [42] }));
    page();
    expect((await screen.findByTestId('plays-total')).textContent).toBe('No data');
    expect(screen.getByTestId('plays-fail-rate').textContent).toBe('No data');
    expect(screen.getByTestId('plays-telugu-share').textContent).toBe('No data');
    const table = screen.getByRole('table', { name: 'Recently played' });
    expect(within(table).getAllByText('Only id').length).toBeGreaterThan(0);
    expect(screen.getByText('2 list entries had no TMDB id and are not shown.')).toBeTruthy();
    // Missing lists say No data, never "no plays" or "nothing failing".
    expect(within(screen.getByRole('figure', { name: 'Client' })).getByText('No data. The server sent no list for this.')).toBeTruthy();
    expect(screen.getByText('No provider numbers')).toBeTruthy();
    expect(screen.queryByText('Nothing needs you.')).toBeNull();
  });

  it('shows an answer that is not JSON as an error', async () => {
    stubFetch(() => new Response('[]', { status: 200 }));
    page();
    expect(await screen.findByText('Cannot load plays.')).toBeTruthy();
    expect(screen.getByText('The server answer is not a plays report.')).toBeTruthy();
  });

  it('is linked from the admin nav', async () => {
    stubFetch(() => json(FX));
    page();
    const link = screen.getByRole('link', { name: 'Plays' });
    expect(link.getAttribute('href')).toBe('/admin/plays');
    expect(link.getAttribute('aria-current')).toBe('page');
    await screen.findByTestId('plays-telugu-share');
  });
});
