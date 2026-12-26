// @vitest-environment jsdom
// json-source admin form (docs/provider-engine-spec.md sections 2 and 7, review F7): record ->
// form -> record gives the same record for the shipped Atlantic and Silverline
// records and for a two-request record; hooks come from the server list; a
// server error shows at the field its path names; the test shows film and
// series side by side; "Turn on" waits for both passes; broken rows are listed.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, screen, cleanup, within, fireEvent, act, waitFor } from '@testing-library/react';
import ProviderForm from '../components/admin/providerAdmin/ProviderForm';
import ProviderRows from '../components/admin/providerAdmin/ProviderRows';
import TestView from '../components/admin/providerAdmin/TestView';
import {
  brokenRows, errorText, formToJsonRecord, formToJsonSource, jsonRecordToForm, jsonSourceToForm, lastTestOf, placeholderHelp, ProviderApiError,
  testGate, titleForApi, turnOnBlock, DEFAULT_TEST_TITLE,
} from '../lib/adminProviders';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const shippedFile = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../lib/providers/records.json'), 'utf8'));
const shippedRecord = (id) => shippedFile.providers.find((p) => p.id === id);
const jsonParts = (r) => ({ source: r.source, hostRoutes: r.hostRoutes, checks: r.checks });

/** Made-up two-request record: search by id, then the files, with POST body, secrets, hooks and a subtitle request. */
const TWO_STEP = {
  id: 'twostep', type: 'json-source',
  hostRoutes: [{ host: 'cdn.example.org', needsProxy: { web: false, apk: false }, why: 'made up' }],
  checks: { runtime: false },
  source: {
    engine: 2,
    accepts: { movie: true, tv: true, id: 'imdb' },
    base: 'https://api.example.org',
    requests: [
      {
        name: 'search', method: 'POST', url: '{base}/search', headers: { 'X-Key': '{secret.apiKey}' },
        body: { type: 'json', fields: { q: '{imdb}', page: 1, exact: true } },
        choose: { list: 'results', where: [{ path: 'imdb_id', equals: '{imdb}' }] },
        take: { dir: 'path', slug: 'slug' },
      },
      {
        name: 'files', url: { movie: '{base}/m/{v.slug}', tv: '{base}/t/{v.slug}/{season}/{episode}' },
        extract: { from: 'pattern', pattern: 'data = (\\{.*\\});' },
      },
    ],
    pick: { item: 'catalogue.S{season}E{episode}', titleId: 'imdb_id' },
    output: 'files',
    fields: {
      list: 'groups', each: 'files', url: 'src', quality: 'q', language: 'lang',
      parent: { language: 'audio', quality: 'res' }, languageValue: 'Telugu', urlBase: '{v.dir}/',
    },
    subtitles: {
      list: 'subs', url: ['file', 'url'], language: ['code'], idPrefix: 'two-sub', urlBase: 'answer',
      request: { method: 'GET', url: '{base}/subs/{v.slug}', headers: { Accept: 'application/json' } },
    },
    originalAudio: ['original', 'orig'],
    playbackHeaders: { Referer: '{base}/' },
    statuses: { notListed: [404, 410], throttled: [429, 503], expired: [403] },
    expiry: { param: 'exp' },
    secrets: { apiKey: 'TWOSTEP_KEY' },
    hooks: { decode: 'rot13' },
  },
};

const MASTER_LIST = {
  source: {
    engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://m.example.org',
    requests: [{ name: 'main', url: '{base}/p/{tmdb}' }],
    pick: { item: 'player' }, output: 'master',
    fields: { list: 'sources', url: 'file', language: 'lang', label: 'name', urlBase: 'answer' },
  },
};

describe('json-source form conversion', () => {
  it('Atlantic: record -> form -> record is the same', () => {
    const r = shippedRecord('atlantic');
    expect(r.type).toBe('json-source');
    expect(formToJsonRecord(jsonRecordToForm(r))).toEqual(jsonParts(r));
  });

  it('Silverline: record -> form -> record is the same', () => {
    const r = shippedRecord('silverline');
    expect(r.type).toBe('json-source');
    expect(formToJsonRecord(jsonRecordToForm(r))).toEqual(jsonParts(r));
  });

  it('a two-request record and a several-masters record come back the same', () => {
    expect(formToJsonRecord(jsonRecordToForm(TWO_STEP))).toEqual(jsonParts(TWO_STEP));
    expect(formToJsonRecord(jsonRecordToForm(MASTER_LIST))).toEqual({ source: MASTER_LIST.source });
  });

  it('the form is plain values: no JSON text anywhere', () => {
    const f = jsonRecordToForm(TWO_STEP);
    const texts = [];
    const walk = (v) => { if (typeof v === 'string') texts.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
    walk({ ...f, rest: undefined });
    expect(texts.some((t) => /^\s*[[{]\s*"/.test(t))).toBe(false);
    expect(f.requests[0].bodyFields).toEqual([
      { key: 'q', kind: 'text', value: '{imdb}' }, { key: 'page', kind: 'number', value: '1' }, { key: 'exact', kind: 'boolean', value: 'true' },
    ]);
  });

  it('a header with a value and no name is named by its path', () => {
    const f = jsonSourceToForm(TWO_STEP.source);
    f.requests[1].headers = [{ name: '', value: 'x' }];
    expect(() => formToJsonSource(f)).toThrow(expect.objectContaining({ field: 'source.requests.1.headers.0' }));
  });

  it('placeholder help: the server list, values of earlier steps only, and secrets where allowed', () => {
    const f = jsonSourceToForm(TWO_STEP.source);
    const js = { placeholders: ['base', 'tmdb', '{imdb}'] };
    expect(placeholderHelp(js, f, { at: 0, secrets: true })).toEqual(['{base}', '{tmdb}', '{imdb}', '{secret.apiKey}']);
    expect(placeholderHelp(js, f, { at: 1 })).toEqual(['{base}', '{tmdb}', '{imdb}', '{v.dir}', '{v.slug}']);
  });
});

describe('turning on needs film and series passes', () => {
  const part = (over = {}) => ({ passed: true, videoBytes: true, languages: ['te'], qualities: ['720p'], proof: 'id', steps: [], ...over });
  const p = (lastTest, tv = true) => ({ state: 'off', record: { source: { accepts: { movie: true, tv } } }, lastTest });

  it('names the missing part', () => {
    expect(turnOnBlock(p({ passed: false, fresh: true, film: part(), series: null }))).toMatch(/No series test/);
    expect(turnOnBlock(p({ passed: false, fresh: true, film: part({ passed: false }), series: part() }))).toMatch(/film test failed/);
    expect(turnOnBlock(p({ passed: false, fresh: true, film: part(), series: part({ videoBytes: false }) }))).toMatch(/series test read no real video/);
    expect(turnOnBlock(p({ passed: true, fresh: false, film: part(), series: part() }))).toMatch(/older than 24 hours/);
    expect(turnOnBlock(p({ passed: true, fresh: true, film: part(), series: part() }))).toBeNull();
    expect(turnOnBlock(p({ passed: true, fresh: true, film: part(), series: null }, false))).toBeNull();
    expect(testGate({ film: part(), series: null }, { acceptsTv: true })).toMatch(/series/);
  });

  it('last test label and the 409 text name the part', () => {
    expect(lastTestOf({ lastTest: { passed: false, film: part(), series: part({ passed: false }) } }).label).toMatch(/Failed \(series\)/);
    expect(errorText(new ProviderApiError(409, { error: 'TEST_REQUIRED', message: 'series test missing' }))).toMatch(/series test missing/);
  });

  it('the untouched default title goes as no title, so the server runs film and series', () => {
    expect(titleForApi(DEFAULT_TEST_TITLE)).toBeNull();
    expect(titleForApi({ tmdbId: '1399', type: 'tv', season: '1', episode: '1' })).toEqual({ tmdbId: '1399', type: 'tv', season: 1, episode: 1 });
  });
});

describe('test view', () => {
  it('shows film and series side by side, Telugu marked, proof, video and the turn-on reason', () => {
    render(<TestView acceptsTv test={{
      passed: false,
      film: { passed: true, videoBytes: true, languages: ['te', 'hi'], qualities: ['1080p'], proof: 'runtime', steps: [{ step: 'resolve', ok: true, rows: 2 }], title: { tmdbId: '579974', type: 'movie' } },
      series: { passed: false, videoBytes: false, languages: ['hi'], qualities: [], proof: 'none', steps: [{ step: 'resolve', ok: false, error: 'no match in search' }], title: { tmdbId: '1399', type: 'tv', season: 1, episode: 1 } },
    }} />);
    const film = screen.getByRole('region', { name: 'Film test' });
    const series = screen.getByRole('region', { name: 'Series test' });
    expect(within(film).getByText('Telugu').tagName).toBe('MARK');
    expect(within(film).getByText(/length matches TMDB/)).toBeTruthy();
    expect(within(film).getByText('Read real video bytes.')).toBeTruthy();
    expect(within(series).getByText(/No Telugu audio/)).toBeTruthy();
    expect(within(series).getByText(/Not proved/)).toBeTruthy();
    expect(within(series).getByText('Read no real video.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/Turn on stays off: The series test failed/);
  });
});

describe('broken rows', () => {
  it('lists each broken stored row with its error', () => {
    expect(brokenRows([{ id: 'old', error: 'newer schema 3', schemaVersion: 3 }])).toEqual([{ id: 'old', text: 'newer schema 3.', p: null }]);
    render(<ProviderRows providers={[]} now={Date.now()} on={{}} broken={[{ id: 'old', error: 'source.pick: unknown field', schemaVersion: 1 }]} />);
    const r = document.querySelector('tr[data-provider="old"]');
    expect(r.getAttribute('data-state')).toBe('broken');
    expect(within(r).getByText('Pick: this type has no such field.')).toBeTruthy();
  });
});

describe('json-source form in the page drawer', () => {
  const JS_INFO = {
    engine: 2,
    hooks: { buildRequest: [], find: [], decode: [{ name: 'rot13', about: 'Turns rot13 text back.' }, { name: 'b64', about: 'Base64 text.' }], extract: [], pick: [], label: [] },
    placeholders: ['{base}', '{tmdb}', '{imdb}', '{season}', '{episode}', '{timestamp}'],
  };
  const provider = () => ({
    id: 'twostep', custom: true, deleted: false, type: 'json-source', state: 'off', revision: 2,
    record: { id: 'twostep', label: 'Two Step', group: null, type: 'json-source', state: 'off', order: null, favourite: false,
      surfaces: { server: true, web: true, apk: true }, needsProxy: { web: false, apk: false }, proxyReason: null, ...TWO_STEP },
    editable: ['label', 'group', 'state', 'order', 'favourite', 'needsProxy', 'proxyReason', 'surfaces', 'limits', 'checks', 'source', 'hostRoutes'],
  });
  const apiStub = (over = {}) => ({
    list: vi.fn(async () => ({ success: true, providers: [], jsonSource: JS_INFO })),
    testChanges: vi.fn(), testSaved: vi.fn(), testDraft: vi.fn(), ...over,
  });

  it('hooks are a select from the server list; no JSON box; a save sends only what changed', async () => {
    const api = apiStub();
    const onSave = vi.fn();
    render(<ProviderForm mode="edit" provider={provider()} api={api} onSave={onSave} />);
    const hook = screen.getByRole('combobox', { name: 'Hook decode' });
    await waitFor(() => expect(within(hook).getByRole('option', { name: 'b64' })).toBeTruthy());
    expect(within(hook).getByRole('option', { name: 'Default' })).toBeTruthy();
    expect(screen.getByText('Turns rot13 text back.')).toBeTruthy();
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getAllByText(/\{v\.dir\} \{v\.slug\}/).length).toBeGreaterThan(0);
    fireEvent.change(hook, { target: { value: 'b64' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Step 2 address, series' }), { target: { value: '{base}/s/{v.slug}/{season}/{episode}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const body = onSave.mock.calls[0][0];
    expect(Object.keys(body).sort()).toEqual(['source']);
    expect(body.source.hooks).toEqual({ decode: 'b64' });
    expect(body.source.requests[1].url).toEqual({ movie: '{base}/m/{v.slug}', tv: '{base}/s/{v.slug}/{season}/{episode}' });
    expect(Object.keys(body.source).sort()).toEqual(['hooks', 'requests']);
  });

  it('a server error shows next to the field its path names, not in the list below', () => {
    render(<ProviderForm mode="edit" provider={provider()} api={apiStub()} onSave={vi.fn()}
                         fieldErrors={[{ field: 'source.requests.1.url', error: 'must give https' }, { field: 'source.hooks.decode', error: 'unknown hook' }]} />);
    const step2 = screen.getByRole('group', { name: /Step 2/ });
    expect(within(step2).getByText('must give https.')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Hook decode' }).parentElement.textContent).toMatch(/unknown hook/);
    expect(document.querySelector('.con-pa-errs')).toBeNull();
  });

  it('runtime check, host routes and a third step go out as fields', () => {
    const onSave = vi.fn();
    render(<ProviderForm mode="edit" provider={provider()} api={apiStub()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Check the film length/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Host 1' }), { target: { value: 'CDN2.example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    expect(screen.getByRole('button', { name: 'Add step' }).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Step 3 address' }), { target: { value: '{base}/x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const body = onSave.mock.calls[0][0];
    expect(body.checks).toEqual({ runtime: true });
    expect(body.hostRoutes).toEqual([{ host: 'cdn2.example.org', needsProxy: { web: false, apk: false }, why: 'made up' }]);
    expect(body.source.requests[2]).toEqual({ name: 'step3', method: 'GET', url: '{base}/x' });
  });

  it('the test sends no title by default and shows both results with the turn-on reason', async () => {
    const api = apiStub({
      testSaved: vi.fn(async () => ({ success: true, test: {
        passed: true,
        film: { passed: true, videoBytes: true, languages: ['te'], qualities: ['720p'], proof: 'id', steps: [] },
        series: { passed: true, videoBytes: true, languages: ['te'], qualities: ['720p'], proof: 'id', steps: [] },
      } })),
    });
    render(<ProviderForm mode="edit" provider={provider()} api={api} onSave={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test these values' })); });
    expect(api.testSaved).toHaveBeenCalledWith('twostep', null);
    expect(screen.getByRole('region', { name: 'Film test' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Series test' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/Turn on is allowed after save/);
  });
});
