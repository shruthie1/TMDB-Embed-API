// @vitest-environment jsdom
// Provider admin page (/admin/providers): rows, reasons on every write (in the
// page, never window.confirm), "Turn on" held until a passing test, escaped
// server text, a revision conflict reloads, the storage warning, the create
// form for the three data types, and the test steps in words.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within, act, fireEvent, waitFor } from '@testing-library/react';
import AdminProvidersPage from '../app/admin/providers/page';
import { ShellCtx } from '../components/admin/ShellContext';
import { diffChanges, formToSource, limitKeys, limitsExample, sourceToForm, stepText, storageWarning, turnOnBlock } from '../lib/adminProviders';

const NOW = Date.now();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

const PASS = { passed: true, videoBytes: true, fresh: true, at: NOW - 60000, steps: [], languages: ['te'], qualities: ['720p'], advice: null };
const shipped = (over = {}) => ({
  id: 'castletv', custom: false, deleted: false, type: 'code', state: 'on', revision: 0,
  record: { id: 'castletv', label: 'CastleTV', group: null, type: 'code', state: 'on', order: null, surfaces: { server: true, web: true, apk: true }, needsProxy: { web: false, apk: false }, proxyReason: null },
  shipped: {}, changes: {}, editable: ['label', 'group', 'state', 'order', 'favourite', 'needsProxy', 'proxyReason', 'surfaces', 'limits'],
  lastTest: null, health: { serving: true, quarantined: false, breakerOpen: false, misses: 0 }, ...over,
});
const custom = (over = {}) => ({
  id: 'myembed', custom: true, deleted: false, type: 'embed-hls', state: 'off', revision: 3,
  record: { id: 'myembed', label: 'My Embed', group: 'Tests', type: 'embed-hls', state: 'off', order: 4, favourite: false,
    surfaces: { server: true, web: true, apk: true }, needsProxy: { web: false, apk: false }, proxyReason: null,
    source: { base: 'https://embed.example.com', pageUrls: { movie: '{base}/e/{imdb}' } } },
  shipped: null, changes: {}, editable: ['label', 'group', 'state', 'order', 'favourite', 'needsProxy', 'proxyReason', 'surfaces', 'limits', 'checks', 'source'],
  lastTest: null, health: null, ...over,
});
const listBody = (providers, storage = { backend: 'sqlite', supabase: 'on', note: null }) => ({
  success: true, providers, storage, revision: 1, reasons: ['referer_required', 'user_agent_bound', 'cors_blocked', 'ip_bound', 'needs_repackaging'],
  types: ['embed-hls', 'catalogue-hls', 'linked'],
});

/** fetch stub: `routes` maps "METHOD path" to a body, a Response, or a function of (body). */
function stubApi(routes) {
  const calls = [];
  const f = vi.fn(async (url, opts = {}) => {
    const key = `${opts.method || 'GET'} ${String(url)}`;
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ key, body });
    const hit = routes[key];
    if (hit === undefined) return json({ success: false, error: 'NOT_STUBBED' }, 404);
    const v = typeof hit === 'function' ? await hit(body) : hit;
    return v instanceof Response ? v : json(v);
  });
  vi.stubGlobal('fetch', f);
  const confirmSpy = vi.fn(() => true);
  vi.stubGlobal('confirm', confirmSpy);
  vi.stubGlobal('alert', vi.fn());
  return { calls, confirmSpy };
}

const renderPage = () => render(<ShellCtx.Provider value={{ setHeader: () => {} }}><AdminProvidersPage /></ShellCtx.Provider>);
const row = async (id) => {
  await screen.findByText(id);
  return document.querySelector(`tr[data-provider="${id}"]`);
};
async function giveReason(text, label) {
  const dlg = screen.getAllByRole('dialog').at(-1); // the reason dialog sits over any open drawer
  const submit = within(dlg).getByRole('button', { name: label });
  expect(submit.disabled).toBe(true);
  fireEvent.change(within(dlg).getByRole('textbox'), { target: { value: text } });
  expect(submit.disabled).toBe(false);
  await act(async () => { fireEvent.click(submit); });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('provider admin page', () => {
  it('lists each provider with label, id, state, favourite switch, order, health and last test', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([shipped(), custom({ lastTest: PASS })]) });
    renderPage();
    const r = await row('myembed');
    expect(within(r).getByText('My Embed')).toBeTruthy();
    expect(within(r).getByText('Off')).toBeTruthy();
    expect(within(r).getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(within(r).getByText('4')).toBeTruthy();
    expect(within(r).getByText('No data')).toBeTruthy();
    expect(within(r).getByText(/^Passed/)).toBeTruthy();
    const s = await row('castletv');
    expect(within(s).getByText('Serving')).toBeTruthy();
    expect(within(s).getByText('Not tested')).toBeTruthy();
    expect(within(s).getByText('Auto')).toBeTruthy();
  });

  it('a shipped provider has "Turn off" and no Delete; a custom one has Delete', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([shipped(), custom()]) });
    renderPage();
    const s = await row('castletv');
    expect(within(s).getByRole('button', { name: 'Turn off' })).toBeTruthy();
    expect(within(s).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(within(await row('myembed')).getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('"Turn on" stays disabled with the reason shown until a test passed', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([custom(), custom({ id: 'tested', record: { ...custom().record, id: 'tested', label: 'Tested' }, lastTest: PASS })]) });
    renderPage();
    const r = await row('myembed');
    const btn = within(r).getByRole('button', { name: 'Turn on' });
    expect(btn.disabled).toBe(true);
    const why = within(r).getByText(/Test it first/);
    expect(btn.getAttribute('aria-describedby')).toBe(why.id);
    expect(within(await row('tested')).getByRole('button', { name: 'Turn on' }).disabled).toBe(false);
  });

  it('server text is shown as text, never as HTML', async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    stubApi({ 'GET /api/admin/providers': listBody([custom({ record: { ...custom().record, label: evil, group: '<b>g</b>' } })]) });
    renderPage();
    const r = await row('myembed');
    expect(within(r).getByText(evil)).toBeTruthy();
    expect(document.querySelector('tr[data-provider="myembed"] img')).toBeNull();
    expect(document.querySelector('tr[data-provider="myembed"] b:not([class])')).toBeNull();
  });

  it('favourite: asks for the reason in the page, sends revision and reason, then reloads', async () => {
    let fav = false;
    const { calls, confirmSpy } = stubApi({
      'GET /api/admin/providers': () => listBody([custom({ revision: fav ? 4 : 3, record: { ...custom().record, favourite: fav } })]),
      'PATCH /api/admin/providers/myembed': () => { fav = true; return { success: true, provider: {} }; },
    });
    renderPage();
    fireEvent.click(within(await row('myembed')).getByRole('switch'));
    expect(screen.getByRole('dialog').textContent).toMatch(/Viewers never see them/);
    await giveReason('owner pick', 'Mark favourite');
    const patch = calls.find((c) => c.key === 'PATCH /api/admin/providers/myembed');
    expect(patch.body).toEqual({ revision: 3, reason: 'owner pick', changes: { favourite: true } });
    await waitFor(() => expect(within(document.querySelector('tr[data-provider="myembed"]')).getByRole('switch').getAttribute('aria-checked')).toBe('true'));
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('a revision conflict reloads the list and says so', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([shipped({ revision: 2 })]),
      'PATCH /api/admin/providers/castletv': json({ success: false, error: 'REVISION_CONFLICT', revision: 5 }, 409),
    });
    renderPage();
    fireEvent.click(within(await row('castletv')).getByRole('button', { name: 'Turn off' }));
    const gets = () => calls.filter((c) => c.key === 'GET /api/admin/providers').length;
    const before = gets();
    await giveReason('stop it', 'Turn off');
    expect(gets()).toBe(before + 1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/Someone changed this provider.*reloaded/);
  });

  it('delete is confirmed in the page with a reason (never window.confirm), and undo brings it back', async () => {
    let deleted = false;
    const { calls, confirmSpy } = stubApi({
      'GET /api/admin/providers': () => listBody([custom({ deleted, revision: deleted ? 4 : 3 })]),
      'DELETE /api/admin/providers/myembed': () => { deleted = true; return { success: true, provider: {} }; },
      'POST /api/admin/providers/myembed/undo': () => { deleted = false; return { success: true, provider: {} }; },
    });
    renderPage();
    fireEvent.click(within(await row('myembed')).getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog').textContent).toMatch(/Delete My Embed\?/);
    await giveReason('not needed', 'Delete');
    expect(calls.find((c) => c.key === 'DELETE /api/admin/providers/myembed').body).toEqual({ revision: 3, reason: 'not needed' });
    const undo = await within(document.querySelector('tr[data-provider="myembed"]')).findByRole('button', { name: 'Undo delete' });
    fireEvent.click(undo);
    await giveReason('needed after all', 'Undo delete');
    expect(calls.find((c) => c.key === 'POST /api/admin/providers/myembed/undo').body).toEqual({ revision: 4, reason: 'needed after all' });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('says when changes are saved only on this server because the tables are missing', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([shipped()], { backend: 'sqlite', supabase: 'missing', note: 'x' }) });
    renderPage();
    expect(await screen.findByText(/saved only on this server: the database tables are missing/)).toBeTruthy();
  });

  it('create form: the three data types, a filled example, and a POST with revision 0 and the reason', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([shipped()]),
      'POST /api/admin/providers': json({ success: true, provider: {} }, 201),
    });
    renderPage();
    await row('castletv');
    fireEvent.click(screen.getByRole('button', { name: 'New provider' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getAllByRole('radio').map((r) => r.value)).toEqual(['embed-hls', 'catalogue-hls', 'linked']);
    fireEvent.click(within(drawer).getByRole('radio', { name: /catalogue-hls/ }));
    expect(within(drawer).getByDisplayValue('https://catalogue.example.com/api')).toBeTruthy();
    fireEvent.change(within(drawer).getByPlaceholderText('myembed'), { target: { value: 'newcat' } });
    fireEvent.change(within(drawer).getByPlaceholderText('My Embed'), { target: { value: 'New Cat' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Create (starts off)' }));
    await giveReason('first catalogue', 'Create');
    const post = calls.find((c) => c.key === 'POST /api/admin/providers');
    expect(post.body).toMatchObject({ id: 'newcat', label: 'New Cat', type: 'catalogue-hls', revision: 0, reason: 'first catalogue' });
    expect(post.body.source).toMatchObject({ catalogue: 'https://catalogue.example.com/api', entryUrls: { movie: '{base}/movie/{tmdb}' }, masterHeaders: { Referer: '{base}/' } });
  });

  it('create form: linked picks its listing page from a list and sends cataloguePage', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([shipped()]),
      'POST /api/admin/providers': json({ success: true, provider: {} }, 201),
    });
    renderPage();
    await row('castletv');
    fireEvent.click(screen.getByRole('button', { name: 'New provider' }));
    const drawer = screen.getByRole('dialog');
    fireEvent.click(within(drawer).getByRole('radio', { name: /linked/ }));
    const page = within(drawer).getByRole('combobox', { name: 'Listing page' });
    expect(page.value).toBe('multimovies');
    expect([...page.options].map((o) => o.value)).toEqual(['multimovies']);
    expect(within(drawer).getByPlaceholderText('{"budgetMs": 16000}').value).toBe(''); // no raw JSON needed
    fireEvent.change(within(drawer).getByPlaceholderText('myembed'), { target: { value: 'newlink' } });
    fireEvent.change(within(drawer).getByPlaceholderText('My Embed'), { target: { value: 'New Link' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Create (starts off)' }));
    await giveReason('first linked', 'Create');
    const post = calls.find((c) => c.key === 'POST /api/admin/providers');
    expect(post.body).toMatchObject({ id: 'newlink', type: 'linked' });
    expect(post.body.source).toMatchObject({ base: 'https://links.example.com', linkFinderServer: '^example mirror$', cataloguePage: 'multimovies' });
  });

  it('edit form: a linked record shows its stored listing page, and an unknown one is kept as is', async () => {
    const linked = (page) => custom({ id: 'mylink', type: 'linked', record: { ...custom().record, id: 'mylink', label: 'My Link', type: 'linked',
      source: { base: 'https://links.example.com', directUrls: { movie: '{base}/e/{imdb}' }, linkFinderServer: '^x$', cataloguePage: page } } });
    stubApi({ 'GET /api/admin/providers': listBody([linked('multimovies')]) });
    renderPage();
    fireEvent.click(within(await row('mylink')).getByRole('button', { name: 'Edit' }));
    expect(within(screen.getByRole('dialog')).getByRole('combobox', { name: 'Listing page' }).value).toBe('multimovies');
    cleanup();
    stubApi({ 'GET /api/admin/providers': listBody([linked('otherpage')]) });
    renderPage();
    fireEvent.click(within(await row('mylink')).getByRole('button', { name: 'Edit' }));
    expect(within(screen.getByRole('dialog')).getByRole('combobox', { name: 'Listing page' }).value).toBe('otherpage');
  });

  it('create form: json-source opens with engine 2 as real fields, with no JSON box', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': { ...listBody([shipped()]), types: ['embed-hls', 'catalogue-hls', 'linked', 'json-source'] },
      'POST /api/admin/providers': json({ success: true, provider: {} }, 201),
    });
    renderPage();
    await row('castletv');
    fireEvent.click(screen.getByRole('button', { name: 'New provider' }));
    const drawer = screen.getByRole('dialog');
    fireEvent.click(within(drawer).getByRole('radio', { name: /json-source/ }));
    expect(within(drawer).getByText(/answer is JSON/)).toBeTruthy();
    expect(within(drawer).getByDisplayValue('https://api.example.com')).toBeTruthy();
    expect(within(drawer).getByDisplayValue('{base}/movie?tmdb={tmdb}')).toBeTruthy();
    expect(within(drawer).queryByText(/More source fields/)).toBeNull();
    expect(within(drawer).queryByText(/Limits \(JSON\)/)).toBeNull();
    fireEvent.change(within(drawer).getByPlaceholderText('myembed'), { target: { value: 'newjson' } });
    fireEvent.change(within(drawer).getByPlaceholderText('My Embed'), { target: { value: 'New Json' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Create (starts off)' }));
    await giveReason('record only', 'Create');
    const post = calls.find((c) => c.key === 'POST /api/admin/providers');
    expect(post.body).toMatchObject({ id: 'newjson', type: 'json-source' });
    expect(post.body.source).toMatchObject({
      engine: 2, accepts: { movie: true, tv: true, id: 'tmdb' }, base: 'https://api.example.com',
      requests: [{ name: 'main', method: 'GET', url: { movie: '{base}/movie?tmdb={tmdb}' }, headers: { Accept: 'application/json' } }],
      output: 'files', fields: { list: 'files', url: 'url' },
    });
    expect(post.body.source.requestUrls).toBeUndefined();
  });

  it('a shipped provider edit shows no source fields', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([shipped()]) });
    renderPage();
    fireEvent.click(within(await row('castletv')).getByRole('button', { name: 'Edit' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByText('Addresses and paths')).toBeTruthy();
    expect(within(drawer).queryByText(/Source fields|Playlist patterns/)).toBeNull();
  });

  it('the test shows each step in plain words', async () => {
    const steps = [
      { step: 'resolve', ok: true, rows: 2, ms: 1200 },
      { step: 'master', ok: true, at: 'cdn.example.com/master.m3u8', status: 200, variants: 3, languages: ['te', 'hi'] },
      { step: 'variant', ok: false, at: 'cdn.example.com/*', status: 403 },
    ];
    stubApi({
      'GET /api/admin/providers': listBody([custom()]),
      'POST /api/admin/providers/myembed/test': { success: true, test: { passed: false, videoBytes: false, steps, title: { tmdbId: '579974', type: 'movie' }, at: NOW } },
    });
    renderPage();
    fireEvent.click(within(await row('myembed')).getByRole('button', { name: 'Test' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run test' })); });
    const result = await screen.findByRole('region', { name: 'Test result' });
    expect(result.textContent).toMatch(/Found 2 playable links in 1.2 s/);
    expect(result.textContent).toMatch(/3 qualities, audio Telugu, Hindi/);
    expect(result.textContent).toMatch(/Could not read the quality playlist at cdn.example.com\/\* \(HTTP 403\)/);
    expect(result.textContent).toMatch(/Video segment\. Not run: an earlier step failed/);
  });

  it('SAVE_UNKNOWN: says the change may or may not be saved, reloads, and offers no retry', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([custom()]),
      'PATCH /api/admin/providers/myembed': json({ success: false, error: 'SAVE_UNKNOWN', message: 'no answer' }, 503),
    });
    renderPage();
    fireEvent.click(within(await row('myembed')).getByRole('switch'));
    const gets = () => calls.filter((c) => c.key === 'GET /api/admin/providers').length;
    const before = gets();
    await giveReason('owner pick', 'Mark favourite');
    expect(gets()).toBe(before + 1);
    expect(screen.queryByRole('dialog')).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/may or may not be saved/);
    expect(alert.textContent).toMatch(/reloaded/);
    expect(within(alert).queryByRole('button')).toBeNull();
    expect(calls.filter((c) => c.key === 'PATCH /api/admin/providers/myembed')).toHaveLength(1);
  });

  it('SAVE_UNKNOWN on a form save closes the form, so nothing is sent twice by a blind retry', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([custom()]),
      'PATCH /api/admin/providers/myembed': json({ success: false, error: 'SAVE_UNKNOWN' }, 503),
    });
    renderPage();
    fireEvent.click(within(await row('myembed')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(screen.getByRole('dialog')).getByPlaceholderText('My Embed'), { target: { value: 'Renamed' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await giveReason('rename', 'Save');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/may or may not be saved/);
    expect(calls.filter((c) => c.key === 'PATCH /api/admin/providers/myembed')).toHaveLength(1);
  });

  it('undo RESTORED_OFF: shows the notice with Test as the next step', async () => {
    stubApi({
      'GET /api/admin/providers': listBody([custom({ revision: 5 })]),
      'POST /api/admin/providers/myembed/undo': { success: true, provider: {}, notice: { code: 'RESTORED_OFF', message: 'restored with state off', contentHash: 'h' } },
    });
    renderPage();
    fireEvent.click(within(await row('myembed')).getByRole('button', { name: 'Undo last change' }));
    await giveReason('go back', 'Undo change');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Restored, but off.*Test it, then turn it on/);
    fireEvent.click(within(alert).getByRole('button', { name: 'Test My Embed' }));
    expect(screen.getByRole('dialog').textContent).toMatch(/Test: My Embed/);
    expect(screen.getByRole('button', { name: 'Run test' })).toBeTruthy();
  });

  it('NetMirror: Test warns in the page first, then allows one test only', async () => {
    const nm = shipped({ id: 'netmirror', record: { ...shipped().record, id: 'netmirror', label: 'NetMirror' } });
    const { calls, confirmSpy } = stubApi({
      'GET /api/admin/providers': listBody([nm]),
      'POST /api/admin/providers/netmirror/test': { success: true, test: { passed: true, videoBytes: true, steps: [{ step: 'resolve', ok: true, rows: 1, ms: 10 }], at: NOW } },
    });
    renderPage();
    fireEvent.click(within(await row('netmirror')).getByRole('button', { name: 'Test' }));
    const warn = screen.getByRole('alertdialog');
    expect(warn.textContent).toMatch('One test only. Repeated requests make NetMirror block us.');
    expect(screen.queryByRole('button', { name: 'Run test' })).toBeNull();
    fireEvent.click(within(warn).getByRole('button', { name: 'Open the test' }));
    const run = screen.getByRole('button', { name: 'Run test' });
    await act(async () => { fireEvent.click(run); });
    await screen.findByRole('region', { name: 'Test result' });
    expect(screen.getByRole('button', { name: 'Run test' }).disabled).toBe(true);
    expect(calls.filter((c) => c.key === 'POST /api/admin/providers/netmirror/test')).toHaveLength(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('another provider opens its test without the NetMirror warning', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([shipped()]) });
    renderPage();
    fireEvent.click(within(await row('castletv')).getByRole('button', { name: 'Test' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Run test' })).toBeTruthy();
  });

  it('limits: a code provider shows only the segment time limit; a custom one names what it reads', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([shipped(), custom()]) });
    renderPage();
    fireEvent.click(within(await row('castletv')).getByRole('button', { name: 'Edit' }));
    let d = screen.getByRole('dialog');
    expect(within(d).getByLabelText(/Video segment time limit/)).toBeTruthy();
    expect(within(d).queryByLabelText(/Total time limit|Step time limit/)).toBeNull();
    expect(d.textContent).not.toMatch(/cooldownMs/);
    fireEvent.click(within(d).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(await row('myembed')).getByRole('button', { name: 'Edit' }));
    d = screen.getByRole('dialog');
    expect(d.textContent).toMatch(/reads budgetMs, stepTimeoutMs, segmentTimeoutMs/);
    expect(d.textContent).not.toMatch(/cooldownMs/);
  });

  // ---- settings of existing providers (owner 2026-12-26) ----
  const BASES = { key: 'bases', kind: 'origins', label: 'API addresses', help: 'The first one is used.', in: 'config', max: 10, min: null, placeholders: null, single: false };
  const withSettings = (over = {}) => shipped({
    settings: [{ ...BASES, shipped: ['https://api.ship.example'], value: ['https://api.ship.example'], edited: false, healed: null }],
    health: { serving: true, quarantined: false, breakerOpen: false, misses: 2, lastOkAt: NOW - 3600000, lastError: 'HTTP 403 from api.ship.example/*', lastMs: 900 },
    ...over,
  });

  it('rows show the address in use and health in words', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([withSettings(), custom()]) });
    renderPage();
    const r = await row('castletv');
    expect(within(r).getByText('api.ship.example')).toBeTruthy();
    expect(within(r).getByText(/^Last good answer/)).toBeTruthy();
    expect(within(r).getByText('Last error: HTTP 403 from api.ship.example/*')).toBeTruthy();
  });

  it('edit an address: add, reorder, test the draft, then save with a reason; on needs a passing test first', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([withSettings()]),
      'POST /api/admin/providers/test': { success: true, test: { ...PASS, steps: [{ step: 'resolve', ok: true, rows: 1 }] } },
      'PATCH /api/admin/providers/castletv': { success: true, provider: {} },
    });
    renderPage();
    fireEvent.click(within(await row('castletv')).getByRole('button', { name: 'Edit' }));
    const d = screen.getByRole('dialog');
    const field = d.querySelector('[data-setting="bases"]');
    expect(within(field).getByText('As shipped')).toBeTruthy();
    fireEvent.click(within(field).getByRole('button', { name: 'Add address' }));
    fireEvent.change(within(field).getByLabelText('API addresses 2'), { target: { value: 'https://api.moved.example' } });
    fireEvent.click(within(field).getByRole('button', { name: 'Move API addresses 2 up' }));
    const save = within(d).getByRole('button', { name: 'Save changes' });
    expect(save.disabled).toBe(true);
    expect(d.textContent).toMatch(/test this draft and see it pass before you save/);
    await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Test this draft' })); });
    const t = calls.find((c) => c.key === 'POST /api/admin/providers/test');
    expect(t.body.id).toBe('castletv');
    expect(t.body.changes).toEqual({ config: { bases: ['https://api.moved.example', 'https://api.ship.example'] } });
    await waitFor(() => expect(within(d).getByRole('button', { name: 'Save changes' }).disabled).toBe(false));
    fireEvent.click(within(d).getByRole('button', { name: 'Save changes' }));
    expect(screen.getAllByRole('dialog').at(-1).textContent).toMatch(/Changes: bases/);
    await giveReason('site moved', 'Save');
    const patch = calls.find((c) => c.key === 'PATCH /api/admin/providers/castletv');
    expect(patch.body).toEqual({ revision: 0, reason: 'site moved', changes: { config: { bases: ['https://api.moved.example', 'https://api.ship.example'] } } });
  });

  it('an edited address shows where it comes from, a self-heal over it, and resets to shipped with null', async () => {
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([withSettings({ state: 'off', record: { ...shipped().record, state: 'off' }, changes: { config: { bases: ['https://api.mine.example'] } },
        settings: [{ ...BASES, shipped: ['https://api.ship.example'], value: ['https://api.mine.example'], edited: true,
          healed: { value: 'https://api.healed.example', at: NOW - 60000, how: 'host heal', host: true } }] })]),
      'PATCH /api/admin/providers/castletv': { success: true, provider: {} },
    });
    renderPage();
    const r = await row('castletv');
    expect(within(r).getByText('api.healed.example')).toBeTruthy();
    expect(within(r).getByText('set by self-heal')).toBeTruthy();
    fireEvent.click(within(r).getByRole('button', { name: 'Edit' }));
    const d = screen.getByRole('dialog');
    const field = d.querySelector('[data-setting="bases"]');
    expect(within(field).getByText('Edited')).toBeTruthy();
    expect(field.textContent).toMatch(/Self-heal set https:\/\/api\.healed\.example/);
    expect(d.textContent).toMatch(/A saved value wins over an older self-heal/);
    fireEvent.click(within(field).getByRole('button', { name: 'Reset to shipped' }));
    expect(within(field).getByText('Back to shipped on save')).toBeTruthy();
    // Off: no test needed to save.
    fireEvent.click(within(d).getByRole('button', { name: 'Save changes' }));
    expect(screen.getAllByRole('dialog').at(-1).textContent).toMatch(/bases back to shipped/);
    await giveReason('back to shipped', 'Save');
    const patch = calls.find((c) => c.key === 'PATCH /api/admin/providers/castletv');
    expect(patch.body.changes).toEqual({ config: { bases: null } });
  });

  it('host routes: add a host with web through the VM; pattern routes are shown fixed', async () => {
    const rec = { ...shipped().record, state: 'off', hostRoutes: [{ hostPattern: '^a\\.example$', needsProxy: { web: false, apk: false } }] };
    const { calls } = stubApi({
      'GET /api/admin/providers': listBody([withSettings({ state: 'off', record: rec })]),
      'PATCH /api/admin/providers/castletv': { success: true, provider: {} },
    });
    renderPage();
    fireEvent.click(within(await row('castletv')).getByRole('button', { name: 'Edit' }));
    const d = screen.getByRole('dialog');
    expect(d.textContent).toMatch(/Pattern routes stay as shipped/);
    fireEvent.click(within(d).getByRole('button', { name: 'Add host route' }));
    fireEvent.change(within(d).getByLabelText('Host 2'), { target: { value: 'CDN.New.example' } });
    fireEvent.change(within(d).getByLabelText('Host 2, web'), { target: { value: 'proxy' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Save changes' }));
    await giveReason('cdn needs referer', 'Save');
    const patch = calls.find((c) => c.key === 'PATCH /api/admin/providers/castletv');
    expect(patch.body.changes).toEqual({ hostRoutes: [rec.hostRoutes[0], { host: 'cdn.new.example', needsProxy: { web: true, apk: false } }] });
  });

  it('netmirror says why its addresses are not editable', async () => {
    stubApi({ 'GET /api/admin/providers': listBody([shipped({ id: 'netmirror', record: { ...shipped().record, id: 'netmirror', label: 'NetMirror' }, settings: [],
      settingsLocked: 'Addresses are not editable here: a test would send requests to NetMirror, and repeated requests get us blocked.' })]) });
    renderPage();
    fireEvent.click(within(await row('netmirror')).getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('dialog').textContent).toMatch(/a test would send requests to NetMirror/);
  });
});

describe('admin sidebar', () => {
  it('scrolls itself when its links and Sign out do not fit the window', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(path.resolve(process.cwd(), 'app/admin/console.css'), 'utf8');
    const wide = css.slice(css.indexOf('@media (min-width:1100px)'));
    const side = /\.con-side\{[^}]*\}/.exec(wide)[0];
    expect(side).toMatch(/height:100dvh/);
    expect(side).toMatch(/overflow-y:auto/);
  });
});

describe('provider admin rules', () => {
  it('turnOnBlock needs a fresh passing test that read video', () => {
    expect(turnOnBlock({ state: 'off', lastTest: null })).toMatch(/Test it first/);
    expect(turnOnBlock({ state: 'off', lastTest: { ...PASS, fresh: false } })).toMatch(/older than 24 hours/);
    expect(turnOnBlock({ state: 'off', lastTest: { ...PASS, videoBytes: false } })).toMatch(/no real video/);
    expect(turnOnBlock({ state: 'off', lastTest: PASS })).toBeNull();
  });
  it('stepText words a mismatch', () => {
    expect(stepText({ step: 'title', ok: false, verdict: 'mismatch', rowMinutes: 10, tmdbMinutes: 160 })).toBe('Wrong film: the playlist runs 10 min, TMDB says 160 min.');
  });
  it('source form round trip, header lines and bad JSON', () => {
    const src = { catalogue: 'https://c.example.com', base: 'https://p.example.com', entryUrls: { movie: '{base}/m/{tmdb}' }, masterHeaders: { Referer: '{base}/' }, primaryFolder: 'hls' };
    expect(formToSource('catalogue-hls', sourceToForm('catalogue-hls', src))).toEqual(src);
    expect(() => formToSource('catalogue-hls', { ...sourceToForm('catalogue-hls', src), masterHeaders: 'no colon' })).toThrow(/Name: value/);
    expect(() => formToSource('catalogue-hls', { ...sourceToForm('catalogue-hls', src), extra: '{bad' })).toThrow(/JSON object/);
    const linkedSrc = { base: 'https://l.example.com', directUrls: { movie: '{base}/m/{imdb}' }, linkFinderServer: '^x$', cataloguePage: 'multimovies' };
    expect(sourceToForm('linked', linkedSrc)).toMatchObject({ cataloguePage: 'multimovies', extra: '' });
    expect(formToSource('linked', sourceToForm('linked', linkedSrc))).toEqual(linkedSrc);
  });
  it('diffChanges keeps only what differs', () => {
    const rec = custom().record;
    expect(diffChanges(rec, { label: 'My Embed', order: 5, favourite: false, surfaces: { server: true, web: true, apk: true } })).toEqual({ order: 5 });
  });
  it('limit keys per kind of provider; no example names cooldownMs', () => {
    expect(limitKeys('code')).toEqual(['segmentTimeoutMs']);
    expect(limitKeys('linked')).toEqual(['budgetMs', 'stepTimeoutMs', 'segmentTimeoutMs']);
    expect(limitKeys('json-source')).toEqual(['budgetMs', 'stepTimeoutMs', 'segmentTimeoutMs']);
    for (const t of ['code', 'embed-hls', 'catalogue-hls', 'linked', 'json-source']) {
      const ex = JSON.parse(limitsExample(t));
      expect(Object.keys(ex).filter((k) => k !== 'why').every((k) => limitKeys(t).includes(k))).toBe(true);
    }
  });
  it('storageWarning is null when the database is on', () => {
    expect(storageWarning({ supabase: 'on' })).toBeNull();
    expect(storageWarning({ supabase: 'unconfigured' })).toMatch(/only on this server/);
  });
});
