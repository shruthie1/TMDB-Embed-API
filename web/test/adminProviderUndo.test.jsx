// @vitest-environment jsdom
// Undo a live heal from the provider page. It changes live self-heal state,
// so: the same request the old Repairs.jsx sent, a ConfirmDialog (never
// window.confirm) that names provider, field, the value now and the value
// after, one request however often the button is pressed, and the server's
// error text on failure.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent, waitFor } from '@testing-library/react';
import AdminProviderPage from '../app/admin/providers/[name]/page';
import { ShellCtx } from '../components/admin/ShellContext';

// Same helpers as adminProviderPage.test.jsx (a test file cannot import another).
const NOW = Date.now();

const series = (n = 24, step = 300000, f = (i) => ({ calls: 10, ok: 9, error: 1, timeout: 0, empty: 0, streams: 30, teluguRows: 6, p50Ms: 800 + i, p95Ms: 2400 })) =>
  ({ step: step / 1000, points: Array.from({ length: n }, (_, i) => ({ ts: NOW - (n - i) * step, ...f(i) })) });

const base = (over = {}) => ({
  name: 'vidrock', enabled: true, quarantined: false,
  breaker: { open: false, misses: 0, trips: 2, throttles: 1 },
  canary: { state: 'ok', lastRun: NOW - 300000, lastOk: NOW - 300000, lastError: null, teluguOk: true, runs: 40, fails: 1 },
  heal: { state: 'ok', attempts: 0, failed: 0, nextAllowedAt: null, quarantinedAt: null },
  device: { ok: 120, empty: 4, error: 2, timeout: 1, lastAt: NOW - 600000 },
  window24h: { calls: 1000, ok: 950, empty: 20, error: 25, timeout: 5, streams: 4000, teluguRows: 900, p50Ms: 820, p95Ms: 2600 },
  recentErrors: [{ ts: NOW - 60000, message: 'HTTP 502 from upstream', origin: 'server' }],
  timeseries: series(288),
  route: { web: 'proxy', apk: 'direct', proxyReason: 'needs Referer', checkedAt: '2026-12-19', stale: false, staleAfterDays: 14 },
  selfheal: { drops: [], variants: [] },
  problem: { name: 'vidrock', enabled: true, state: 'ok', severity: 'ok', action: null, consecutiveFails: 0, requestMisses: 0, canaryRuns: 40, canaryFails: 1 },
  repairs: { current: [], history: [] },
  ...over,
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** fetch stub: routes by path; a function gets (opts) and returns a Response or a body. */
function api(routes) {
  return vi.fn(async (url, opts = {}) => {
    const path = String(url);
    const key = Object.keys(routes).find((k) => path === k || path.startsWith(`${k}?`) || (k.endsWith('*') && path.startsWith(k.slice(0, -1))));
    if (!key) return json({ success: false, error: 'NOT_STUBBED' }, 404);
    const hit = typeof routes[key] === 'function' ? await routes[key](opts, path) : routes[key];
    return hit instanceof Response ? hit : json(hit);
  });
}


/** Render inside a shell context that records the header the page registers. */
function renderPage(name) {
  const header = { current: null };
  const setHeader = (h) => { header.current = h; };
  const utils = render(<ShellCtx.Provider value={{ setHeader }}><AdminProviderPage params={{ name }} /></ShellCtx.Provider>);
  return { ...utils, header };
}

const LIVE = [
  { field: 'base', value: 'https://embed.vidrift.in', how: 'redirect', at: NOW - 7200000, previous: 'https://embed.vidrift.net', live: true },
  { field: 'key', value: 'sha256:0123456789ab', how: 'bundle', at: NOW - 3600000, previous: null, live: false },
];
const HIST = [{ id: '1', status: 'applied', field: 'base', old: 'https://embed.vidrift.net', new: 'https://embed.vidrift.in', how: 'redirect', proof: 'own resolve + title proof', revision: 170, at: NOW - 7200000 }];

function setup({ undo } = {}) {
  let undone = false;
  const posts = [];
  const detail = () => base({
    name: 'vidrift',
    repairs: undone
      ? { current: LIVE.slice(1), history: [{ id: '2', status: 'undone', field: 'base', old: LIVE[0].value, new: LIVE[0].previous, how: 'undo by admin', at: NOW }, ...HIST] }
      : { current: LIVE, history: HIST },
  });
  const fetchMock = api({
    '/api/admin/providers/vidrift': detail,
    '/api/admin/timeseries*': { step: 3600, points: [] },
    '/api/admin/heals/undo': (opts) => {
      posts.push(opts);
      if (undo) return undo(opts);
      undone = true;
      return { success: true, ok: true, restored: 'https://embed.vidrift.net' };
    },
  });
  vi.stubGlobal('fetch', fetchMock);
  const confirmSpy = vi.fn(() => true);
  vi.stubGlobal('confirm', confirmSpy);
  return { posts, fetchMock, confirmSpy };
}

const undoButton = async (field) => {
  const panel = await screen.findByRole('region', { name: 'Repairs' });
  return within(panel).getByRole('button', { name: `Undo the ${field} heal` });
};

beforeEach(() => { window.history.replaceState(null, '', '/admin/providers/vidrift'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('provider undo', () => {
  it('lists live heals with their value, how, what they replaced and whether they are served', async () => {
    setup();
    renderPage('vidrift');
    const panel = await screen.findByRole('region', { name: 'Repairs' });
    expect(within(panel).getAllByText('https://embed.vidrift.in').length).toBeGreaterThan(0);
    expect(within(panel).getByText('sha256:0123456789ab')).toBeTruthy();
    expect(within(panel).getByText('Not served')).toBeTruthy();
    expect(within(panel).getByText(/own resolve \+ title proof/)).toBeTruthy();
  });

  it('confirm: names provider, field, both values; posts the same JSON once; reloads; says what came back', async () => {
    const { posts, fetchMock, confirmSpy } = setup();
    renderPage('vidrift');
    fireEvent.click(await undoButton('base'));
    const dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByText('Undo the vidrift base heal?')).toBeTruthy();
    expect(within(dlg).getByText('https://embed.vidrift.in')).toBeTruthy();
    expect(within(dlg).getByText('https://embed.vidrift.net')).toBeTruthy();
    expect(within(dlg).getByText(/refused for 30 days/)).toBeTruthy();
    // Focus starts on Cancel, the safe choice.
    expect(document.activeElement.textContent).toBe('Cancel');
    const before = fetchMock.mock.calls.filter(([u]) => u === '/api/admin/providers/vidrift').length;
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Undo heal' })); });
    expect(posts).toHaveLength(1);
    expect(posts[0].method).toBe('POST');
    expect(posts[0].headers['content-type']).toBe('application/json');
    expect(JSON.parse(posts[0].body)).toEqual({ provider: 'vidrift', field: 'base' });
    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText('Restored https://embed.vidrift.net for base.')).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/admin/providers/vidrift').length).toBeGreaterThan(before));
    expect(await screen.findByText('Undone base')).toBeTruthy();
  });

  it('a heal with no earlier value says so in the dialog', async () => {
    setup();
    renderPage('vidrift');
    fireEvent.click(await undoButton('key'));
    const dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByText('Undo the vidrift key heal?')).toBeTruthy();
    expect(within(dlg).getByText('sha256:0123456789ab')).toBeTruthy();
    expect(within(dlg).getByText(/The server did not send the earlier value/)).toBeTruthy();
  });

  it('cancel: no request, the dialog closes, focus goes back to the button', async () => {
    const { posts } = setup();
    renderPage('vidrift');
    const btn = await undoButton('base');
    btn.focus();
    fireEvent.click(btn);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(posts).toHaveLength(0);
    expect(document.activeElement).toBe(btn);
  });

  it('Escape cancels too', async () => {
    const { posts } = setup();
    renderPage('vidrift');
    fireEvent.click(await undoButton('base'));
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it('failure: the dialog stays open with the server error and can be tried again', async () => {
    let fail = true;
    const { posts } = setup({ undo: () => (fail ? new Response(JSON.stringify({ success: false, error: 'NO_HEAL' }), { status: 404 }) : { success: true, restored: 'https://embed.vidrift.net' }) });
    renderPage('vidrift');
    fireEvent.click(await undoButton('base'));
    const dlg = screen.getByRole('alertdialog');
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Undo heal' })); });
    expect(await within(dlg).findByText(/Undo failed: NO_HEAL \(HTTP 404\)/)).toBeTruthy();
    const again = within(dlg).getByRole('button', { name: 'Undo heal' });
    expect(again.disabled).toBe(false);
    fail = false;
    await act(async () => { fireEvent.click(again); });
    expect(posts).toHaveLength(2);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('double click sends one request', async () => {
    let release;
    const { posts } = setup({ undo: () => new Promise((r) => { release = r; }) });
    renderPage('vidrift');
    fireEvent.click(await undoButton('base'));
    const btn = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Undo heal' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(posts).toHaveLength(1);
    // While it runs: both buttons are off and Escape does nothing.
    const dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByRole('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    // Other undo buttons are off while one runs.
    const panel = screen.getByRole('region', { name: 'Repairs' });
    expect(within(panel).getByRole('button', { name: 'Undo the key heal' }).disabled).toBe(true);
    await act(async () => { release({ success: true, restored: 'https://embed.vidrift.net' }); });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(posts).toHaveLength(1);
  });
});
