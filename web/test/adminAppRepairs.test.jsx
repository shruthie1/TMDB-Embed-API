// @vitest-environment jsdom
// App failures and app path repairs on the admin pages (client self-heal
// 2026-12-26, lib/selfheal/deviceRepair.js): an Attention row on the
// overview, and an "App repairs" block with Accept, Reject and Undo on the
// provider page. In-page only (owner rule: no messages).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent } from '@testing-library/react';
import FX from '../mocks/admin-fixtures.json';
import AdminOverviewPage from '../app/admin/page';
import AdminProviderPage from '../app/admin/providers/[name]/page';
import { ShellCtx } from '../components/admin/ShellContext';
import { appAttentionItems, verdict } from '../components/admin/overview/model';

const NOW = Date.now();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function api(routes) {
  return vi.fn(async (url, opts = {}) => {
    const path = String(url);
    const key = Object.keys(routes).find((k) => path === k || path.startsWith(`${k}?`) || (k.endsWith('*') && path.startsWith(k.slice(0, -1))));
    if (!key) return json({ success: false, error: 'NOT_STUBBED' }, 404);
    const hit = typeof routes[key] === 'function' ? await routes[key](opts, path) : routes[key];
    return hit instanceof Response ? hit : json(hit);
  });
}

const ALERT = { kind: 'alert', provider: 'mapple', severity: 'act', state: 'app path', text: 'Apps: mapple fails at session (HTTP 403) on 2 networks',
  step: 'session', code: 403, cls: 'path', errors: 4, nets: 2, since: NOW - 3600000,
  action: 'apps on 2 networks fail here. Open the provider page: an app path repair shows there when an app proves one.' };
const PENDING_ROW = { kind: 'repair', id: 'dr-0123456789ab', provider: 'mapple', severity: 'act', state: 'app repair', reporters: 1, since: NOW - 600000,
  text: 'App repair for mapple: sessionPath /api/ui/session to /api/ui/bootstrap',
  action: 'Accept or Reject on the mapple page. 1 network reported it (mode review: nothing is shared without Accept).' };
const HEALS = { now: NOW, providers: [{ name: 'vidrift', enabled: true, state: 'ok', severity: 'ok', action: null }], history: [],
  apps: { mode: 'review', rows: [ALERT, PENDING_ROW] } };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('app rows on the overview', () => {
  it('model: app rows sort act first and turn the verdict bad', () => {
    const rows = appAttentionItems({ apps: { rows: [{ ...ALERT, severity: 'watch' }, PENDING_ROW, { severity: 'act' }] } });
    expect(rows.map((r) => r.kind)).toEqual(['repair', 'alert']);
    const v = verdict({ heals: HEALS, plays: null, providers: [] });
    expect(v.tone).toBe('bad');
    expect(v.title).toBe('2 app problems need you');
    expect(appAttentionItems({})).toEqual([]);
  });

  it('shows the app alert and the pending repair in Needs attention', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/overview': FX.overview, '/api/admin/system': FX.system, '/api/admin/heals': HEALS }));
    vi.stubGlobal('EventSource', undefined);
    render(<AdminOverviewPage />);
    const panel = await screen.findByRole('region', { name: 'Needs attention' });
    const alert = (await within(panel).findByText(ALERT.text)).closest('li');
    expect(alert.dataset.severity).toBe('act');
    expect(within(alert).getByText('Needs you: apps failing')).toBeTruthy();
    expect(within(alert).getByRole('link', { name: 'mapple' }).getAttribute('href')).toBe('/admin/providers/mapple#repairs');
    const rep = within(panel).getByText(PENDING_ROW.text).closest('li');
    expect(within(rep).getByText('Needs you: app repair')).toBeTruthy();
    expect(within(rep).getByText(/Accept or Reject on the mapple page/)).toBeTruthy();
    expect(screen.queryByText('Nothing needs you')).toBeNull();
  });
});

const PENDING = { id: 'dr-0123456789ab', provider: 'mapple', paths: { sessionPath: '/api/ui/bootstrap' }, was: { sessionPath: '/api/ui/session' },
  state: 'pending', reporters: 1, conflict: false, proofTitle: 579974, firstAt: NOW - 600000, lastAt: NOW - 600000, sharedAt: null, decidedBy: null, live: false };
const SHARED = { ...PENDING, id: 'dr-ba9876543210', paths: { encryptPath: '/api/media/prepare' }, was: { encryptPath: '/api/encrypt' },
  state: 'shared', reporters: 2, sharedAt: NOW - 300000, decidedBy: 'admin:admin', live: true };

const detail = (app) => ({
  name: 'mapple', enabled: true, quarantined: false,
  breaker: { open: false, misses: 0, trips: 0, throttles: 0 },
  canary: { state: null, lastRun: null, lastOk: null, lastError: null, teluguOk: null, runs: 0, fails: 0 },
  heal: { state: 'ok', attempts: 0, failed: 0, nextAllowedAt: null, quarantinedAt: null },
  device: { ok: 1, empty: 0, error: 4, timeout: 0, lastAt: NOW - 60000 },
  window24h: { calls: 0, ok: 0, empty: 0, error: 0, timeout: 0, streams: 0, teluguRows: 0, p50Ms: null, p95Ms: null },
  recentErrors: [], timeseries: { step: 300, points: [] }, route: null, selfheal: { drops: [], variants: [] },
  problem: { name: 'mapple', enabled: true, state: 'ok', severity: 'ok', action: null },
  repairs: { current: [], history: [], app },
});

function renderPage(name) {
  return render(<ShellCtx.Provider value={{ setHeader: () => {} }}><AdminProviderPage params={{ name }} /></ShellCtx.Provider>);
}

describe('App repairs block on the provider page', () => {
  beforeEach(() => { window.history.replaceState(null, '', '/admin/providers/mapple'); });

  function setup() {
    const posts = [];
    let app = { mode: 'review', alerts: [{ ...ALERT }], pending: [PENDING], shared: [SHARED], history: [], deviceFields: ['sessionPath'] };
    const fetchMock = api({
      '/api/admin/providers/mapple': () => detail(app),
      '/api/admin/timeseries*': { step: 3600, points: [] },
      '/api/admin/repairs/*': (opts, path) => {
        posts.push({ path, body: JSON.parse(opts.body), method: opts.method, type: opts.headers['content-type'] });
        app = { ...app, pending: [], shared: [{ ...PENDING, state: 'shared', live: true, decidedBy: 'admin:admin', sharedAt: NOW }, SHARED] };
        return { success: true, ok: true, state: 'shared' };
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    return { posts, fetchMock };
  }

  it('lists the alert, the pending set with its change, and the shared set', async () => {
    setup();
    renderPage('mapple');
    const block = await screen.findByText('App repairs');
    const box = within(block.closest('[data-app-repairs]'));
    expect(box.getByText(ALERT.text)).toBeTruthy();
    expect(box.getByText('Review: nothing is shared without Accept.')).toBeTruthy();
    const p = box.getByText('/api/ui/bootstrap').closest('li[data-app-repair]');
    expect(p.dataset.state).toBe('pending');
    expect(within(p).getByText('/api/ui/session')).toBeTruthy();
    expect(within(p).getByText(/1 report, not verified, played title 579974/)).toBeTruthy();
    const s = box.getByText('/api/media/prepare').closest('li[data-app-repair]');
    expect(s.dataset.state).toBe('shared');
    expect(within(s).getByRole('button', { name: `Undo the app repair ${SHARED.id}` })).toBeTruthy();
  });

  it('Accept asks first (focus on Cancel), posts JSON once, then reloads', async () => {
    const { posts, fetchMock } = setup();
    renderPage('mapple');
    const btn = await screen.findByRole('button', { name: `Accept the app repair ${PENDING.id}` });
    fireEvent.click(btn);
    const dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByText('Share this repair with every app?')).toBeTruthy();
    expect(document.activeElement.textContent).toBe('Cancel');
    const before = fetchMock.mock.calls.filter(([u]) => u === '/api/admin/providers/mapple').length;
    await act(async () => {
      const ok = within(dlg).getByRole('button', { name: 'Accept' });
      fireEvent.click(ok);
      fireEvent.click(ok);
    });
    expect(posts).toEqual([{ path: '/api/admin/repairs/accept', body: { id: PENDING.id }, method: 'POST', type: 'application/json' }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/admin/providers/mapple').length).toBeGreaterThan(before);
  });

  it('Reject and Undo post their own action; a refusal shows the server error', async () => {
    const posts = [];
    const app = { mode: 'auto', alerts: [], pending: [PENDING], shared: [SHARED], history: [], deviceFields: ['sessionPath'] };
    vi.stubGlobal('fetch', api({
      '/api/admin/providers/mapple': () => detail(app),
      '/api/admin/timeseries*': { step: 3600, points: [] },
      '/api/admin/repairs/*': (opts, path) => { posts.push(path); return json({ success: false, error: 'STALE' }, 409); },
    }));
    renderPage('mapple');
    fireEvent.click(await screen.findByRole('button', { name: `Reject the app repair ${PENDING.id}` }));
    let dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByText(/refused for 30 days/)).toBeTruthy();
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Reject' })); });
    expect(within(screen.getByRole('alertdialog')).getByRole('alert').textContent).toMatch(/Reject failed: STALE \(HTTP 409\)/);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: `Undo the app repair ${SHARED.id}` }));
    dlg = screen.getByRole('alertdialog');
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Undo' })); });
    expect(posts).toEqual(['/api/admin/repairs/reject', '/api/admin/repairs/undo']);
  });

  it('an accepted repair shows once, with one Undo; history reads as plain words', async () => {
    const app = { mode: 'review', alerts: [], pending: [], shared: [SHARED], history: [], deviceFields: ['encryptPath'] };
    const d = detail(app);
    d.repairs.current = [
      { field: 'encryptPath', value: '/api/media/prepare', how: 'device-repair admin-accepted', at: NOW - 300000, expiresAt: NOW + 6 * 86400000 },
      { field: 'bases', value: 'https://mapple.example', how: 'server heal', at: NOW - 300000, expiresAt: NOW + 6 * 86400000 },
    ];
    d.repairs.history = [{ id: 1, status: 'applied', field: 'encryptPath', old: null, new: '/api/media/prepare', how: 'device-repair admin-accepted',
      proof: '{"played":579974,"nets":2}', at: NOW - 300000 }];
    vi.stubGlobal('fetch', api({ '/api/admin/providers/mapple': d, '/api/admin/timeseries*': { step: 3600, points: [] } }));
    renderPage('mapple');
    await screen.findByText('App repairs');
    expect(screen.getAllByRole('button', { name: /Undo/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Undo the bases heal', `Undo the app repair ${SHARED.id}`]);
    expect(screen.queryByText(/\{"played"/)).toBeNull();
    expect(screen.getByText(/played title 579974, 2 reports/)).toBeTruthy();
  });

  it('a provider that takes no app repairs shows no block', async () => {
    vi.stubGlobal('fetch', api({ '/api/admin/providers/mapple': () => detail(null), '/api/admin/timeseries*': { step: 3600, points: [] } }));
    renderPage('mapple');
    await screen.findByRole('region', { name: 'Repairs' });
    expect(screen.queryByText('App repairs')).toBeNull();
  });
});

describe('phone tab bar', () => {
  it('controls scrolled into view stop above the fixed tab bar (review 2026-12-26)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(path.resolve(process.cwd(), 'app/admin/console.css'), 'utf8');
    const phone = css.slice(css.indexOf('@media (max-width:719px){\n  .con-frame'));
    expect(phone).toMatch(/\.con :is\(button,a\[href\][^)]*\)\{scroll-margin-bottom:calc\(var\(--con-tabbar-h\) \+ env\(safe-area-inset-bottom\)/);
  });
});
