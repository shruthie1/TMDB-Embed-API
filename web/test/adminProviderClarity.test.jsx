// @vitest-environment jsdom
// Provider admin page in words an owner reads without the code (2026-12-26):
// (1) field errors name the form's field in plain words, never a path or a pattern;
// (2) the test drawer says when it plays the film and the series;
// (3) the title check of a series says why it is not compared;
// (4) audio lists each language once and never drops one;
// (5) "In use" shows a custom provider's site address;
// (6) create offers host routes, direct by default, the proxy only by choice.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent } from '@testing-library/react';
import AdminProvidersPage from '../app/admin/providers/page';
import TestView from '../components/admin/providerAdmin/TestView';
import ProviderRows from '../components/admin/providerAdmin/ProviderRows';
import { ShellCtx } from '../components/admin/ShellContext';
import { audioLanguages, errorWords, fieldName, inUseOf, stepText, testPlanText } from '../lib/adminProviders';

const NOW = Date.now();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const base = (over = {}) => ({
  id: 'myembed', custom: true, deleted: false, type: 'embed-hls', state: 'off', revision: 3,
  record: { id: 'myembed', label: 'My Embed', group: null, type: 'embed-hls', state: 'off', order: 4, favourite: false,
    surfaces: { server: true, web: true, apk: true }, needsProxy: { web: false, apk: false }, proxyReason: null,
    source: { base: 'https://embed.example.com', pageUrls: { movie: '{base}/e/{imdb}' } } },
  shipped: null, changes: {}, settings: [], editable: ['label', 'group', 'state', 'order', 'favourite', 'needsProxy', 'proxyReason', 'surfaces', 'limits', 'checks', 'source', 'hostRoutes'],
  lastTest: null, health: null, ...over,
});
const jsonRow = (accepts) => base({
  id: 'myjson', type: 'json-source',
  record: { ...base().record, id: 'myjson', label: 'My Json', type: 'json-source',
    source: { engine: 2, accepts, base: 'https://api.myjson.example', requests: [{ name: 'main', method: 'GET', url: { movie: '{base}/m/{tmdb}' } }], fields: { list: 'files', url: 'url' } } },
});
const listBody = (providers) => ({
  success: true, providers, storage: { backend: 'sqlite', supabase: 'on', note: null }, revision: 1,
  reasons: ['referer_required', 'user_agent_bound', 'cors_blocked', 'ip_bound', 'needs_repackaging'], types: ['embed-hls', 'catalogue-hls', 'linked'],
});
function stubApi(routes) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    const key = `${opts.method || 'GET'} ${String(url)}`;
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ key, body });
    const hit = routes[key];
    if (hit === undefined) return json({ success: false, error: 'NOT_STUBBED' }, 404);
    const v = typeof hit === 'function' ? await hit(body) : hit;
    return v instanceof Response ? v : json(v);
  }));
  return { calls };
}
const renderPage = () => render(<ShellCtx.Provider value={{ setHeader: () => {} }}><AdminProvidersPage /></ShellCtx.Provider>);
async function row(id) { await screen.findByText(id); return document.querySelector(`tr[data-provider="${id}"]`); }
async function giveReason(text, label) {
  const dlg = screen.getAllByRole('dialog').at(-1);
  fireEvent.change(within(dlg).getByRole('textbox'), { target: { value: text } });
  await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: label })); });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('1. field errors in the form\'s own words', () => {
  it('names the field as the form does, in plain words, with no path or pattern', () => {
    expect(fieldName('source.requests.0.url.movie', 'json-source')).toBe('Step 1 address, film');
    expect(fieldName('source.pageUrls.tv', 'embed-hls')).toBe('Embed page, series');
    expect(fieldName('hostRoutes.1.host')).toBe('Host 2');
    expect(fieldName('id')).toBe('Id');
    const id = errorWords({ field: 'id', error: 'must match ^[a-z0-9]{2,30}$' });
    expect(id).toBe('Id: use 2 to 30 small letters (a to z) or digits, with no spaces.');
    const url = errorWords({ field: 'source.requests.0.url.movie', error: 'must start with {base}, {v.<name>} or https://' }, { at: 'source.requests.0.url', type: 'json-source' });
    expect(url).toBe('Film: start it with {base}, a value from an earlier step, or https://.');
    for (const t of [id, url]) { expect(t).not.toMatch(/source\.|\^|\$|<name>/); }
  });

  it('a refused create shows each error next to its field, never "source.x.y: must ..."', async () => {
    stubApi({
      'GET /api/admin/providers': listBody([base()]),
      'POST /api/admin/providers': json({ success: false, error: 'INVALID', errors: [
        { field: 'id', error: 'must match ^[a-z0-9]{2,30}$' },
        { field: 'source.pageUrls.movie', error: 'must start with {base} or https://' },
      ] }, 400),
    });
    renderPage();
    await row('myembed');
    fireEvent.click(screen.getByRole('button', { name: 'New provider' }));
    const d = screen.getByRole('dialog');
    fireEvent.change(within(d).getByPlaceholderText('myembed'), { target: { value: 'Bad Id' } });
    fireEvent.change(within(d).getByPlaceholderText('My Embed'), { target: { value: 'X' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Create (starts off)' }));
    await giveReason('try', 'Create');
    const drawer = screen.getByRole('dialog');
    expect(drawer.textContent).not.toMatch(/source\.pageUrls|\^\[a-z0-9\]|id: must/);
    const idField = within(drawer).getByPlaceholderText('myembed').closest('label');
    expect(idField.textContent).toMatch(/use 2 to 30 small letters \(a to z\) or digits, with no spaces/);
    const pageField = within(drawer).getByLabelText('Embed page, movie').closest('.con-pa-grid');
    expect(pageField.textContent).toMatch(/Film: start it with \{base\} or https:\/\//);
  });
});

describe('2. the test drawer says what it plays', () => {
  it('a json-source that serves series: the film and the series', async () => {
    expect(testPlanText(jsonRow({ movie: true, tv: true, id: 'tmdb' }))).toMatch(/film RRR .* and the series Dhootha S1E1/);
    expect(testPlanText(base())).toMatch(/plays one title/);
    stubApi({ 'GET /api/admin/providers': listBody([jsonRow({ movie: true, tv: true, id: 'tmdb' })]) });
    renderPage();
    fireEvent.click(within(await row('myjson')).getByRole('button', { name: 'Test' }));
    const d = screen.getByRole('dialog');
    expect(d.textContent).toMatch(/plays two titles/);
    expect(d.textContent).not.toMatch(/plays one title/);
  });
});

describe('3. the title check in plain words', () => {
  it('a series says why length is not compared, with no internal note', () => {
    const t = stepText({ step: 'title', ok: true, verdict: 'unknown', note: 'series: runtime not compared' }, { kind: 'tv' });
    expect(t).not.toMatch(/runtime not compared|series:/);
    expect(t).toMatch(/Not checked: only films are compared with the TMDB length/);
    render(<TestView test={{ passed: true, film: null, series: { passed: true, videoBytes: true, title: { tmdbId: '200946', type: 'tv', season: 1, episode: 1 },
      steps: [{ step: 'title', ok: true, verdict: 'unknown', note: 'series: runtime not compared' }] } }} acceptsTv />);
    const series = screen.getByRole('region', { name: 'Series test' });
    expect(series.textContent).toMatch(/Right episode\./);
    expect(series.textContent).not.toMatch(/Right film/);
  });
});

describe('4. audio lists each language once', () => {
  it('names and codes of one language show once; an unknown one is kept', () => {
    expect(audioLanguages(['Telugu', 'Hindi', 'tel', 'hin'])).toEqual(['Telugu', 'Hindi']);
    expect(audioLanguages(['te', 'Klingon', 'klingon', 'und'])).toEqual(['Telugu', 'Klingon', 'und']);
    render(<TestView test={{ passed: true, videoBytes: true, steps: [], languages: ['Telugu', 'Hindi', 'tel', 'hin'] }} />);
    const r = screen.getByRole('region', { name: 'Test result' });
    expect(r.textContent).toMatch(/Audio: Telugu, Hindi\./);
    expect(r.textContent).not.toMatch(/\(Telugu\)|tel|hin\b/);
  });
});

describe('5. In use shows the custom provider\'s site address', () => {
  it('reads the address from the source when there are no settings', async () => {
    expect(inUseOf(jsonRow({ movie: true }))).toMatchObject({ host: 'api.myjson.example' });
    stubApi({ 'GET /api/admin/providers': listBody([jsonRow({ movie: true })]) });
    renderPage();
    const r = await row('myjson');
    const cell = r.querySelector('td[data-label="In use"]');
    expect(cell.textContent).toBe('api.myjson.example');
  });
});

describe('6. host routes on create: direct unless chosen', () => {
  it('adds a host, direct by default, the app through the proxy by choice, and sends hostRoutes', async () => {
    const { calls } = stubApi({ 'GET /api/admin/providers': listBody([base()]), 'POST /api/admin/providers': json({ success: true, provider: {} }, 201) });
    renderPage();
    await row('myembed');
    fireEvent.click(screen.getByRole('button', { name: 'New provider' }));
    const d = screen.getByRole('dialog');
    fireEvent.change(within(d).getByPlaceholderText('myembed'), { target: { value: 'newembed' } });
    fireEvent.change(within(d).getByPlaceholderText('My Embed'), { target: { value: 'New' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Add host' }));
    fireEvent.change(within(d).getByLabelText('Host 1'), { target: { value: 'CDN.X.example' } });
    expect(within(d).getByLabelText('Host 1, web').value).toBe('direct');
    expect(within(d).getByLabelText('Host 1, app').value).toBe('direct');
    fireEvent.change(within(d).getByLabelText('Host 1, app'), { target: { value: 'proxy' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Create (starts off)' }));
    await giveReason('new', 'Create');
    const post = calls.find((c) => c.key === 'POST /api/admin/providers');
    expect(post.body.hostRoutes).toEqual([{ host: 'cdn.x.example', needsProxy: { web: false, apk: true } }]);
  });
});

describe('7. a broken record shows once, with its reason and only the actions that work', () => {
  const err = 'source: source.requests.0.url.movie: unknown placeholder: {nope} in template {base}/x?id={nope}';
  const brokenEntry = { id: 'brokentest', error: err, schemaVersion: 1 };
  const brokenRow = () => ({ ...jsonRow({ movie: true }), id: 'brokentest', revision: 2, broken: brokenEntry, buildError: null,
    record: { ...jsonRow({ movie: true }).record, id: 'brokentest', label: 'Broken Test' } });
  it.each([
    ['listed only in broken, with its provider row (what the server sends)', [], () => [{ ...brokenEntry, provider: brokenRow() }]],
    ['listed in providers and in broken (an older server)', [brokenRow()], () => [brokenEntry]],
    ['listed in providers only', [brokenRow()], () => []],
  ])('%s', (_, providers, broken) => {
    const on = { test: vi.fn(), setState: vi.fn(), edit: vi.fn(), undo: vi.fn(), remove: vi.fn(), history: vi.fn(), favourite: vi.fn() };
    render(<ProviderRows providers={providers} broken={broken()} now={NOW} on={on} />);
    const rows = document.querySelectorAll('tr[data-provider="brokentest"]');
    expect(rows.length).toBe(1);
    const r = rows[0];
    expect(r.getAttribute('data-state')).toBe('broken');
    expect(within(r).queryByRole('button', { name: 'Test' })).toBeNull();
    expect(within(r).queryByRole('button', { name: 'Turn on' })).toBeNull();
    expect(within(r).queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(r.textContent).toMatch(/Step 1 address, film: there is no \{nope\} placeholder/);
    expect(r.textContent).not.toMatch(/source\.requests/);
    fireEvent.click(within(r).getByRole('button', { name: 'Undo last change' }));
    expect(on.undo).toHaveBeenCalledWith(expect.objectContaining({ id: 'brokentest', revision: 2 }));
    expect(within(r).getByRole('button', { name: 'History' })).toBeTruthy();
    fireEvent.click(within(r).getByRole('button', { name: 'Delete' }));
    expect(on.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'brokentest', revision: 2 }));
  });

  it('a broken shipped row has no Delete: a shipped provider is never deleted', () => {
    const on = { undo: vi.fn(), remove: vi.fn(), history: vi.fn() };
    const shipped = { ...brokenRow(), custom: false };
    render(<ProviderRows providers={[]} broken={[{ ...brokenEntry, provider: shipped }]} now={NOW} on={on} />);
    const r = document.querySelector('tr[data-provider="brokentest"]');
    expect(within(r).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(within(r).getByRole('button', { name: 'Undo last change' })).toBeTruthy();
  });
});
