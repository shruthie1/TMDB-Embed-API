'use strict';
// The in-call tag marker (`__tagsUnread`, lib/media/tagHost.js markUnread) must
// reach the web host's own code in process and never reach a browser: not from
// the own path (lib/web/ownStreams.js strips it) and not from the VM path (every
// HTTP answer of lib/pipeline/streamsRoutes.js drops it). Fake providers; the
// "VM" is this same apiServer on 127.0.0.1. No outbound request.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function stub(rel, exports) {
  const id = require.resolve(path.join(__dirname, '..', rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const MARK = 'atlantic:audio';
const row = (provider, n, extra = {}) => ({ provider, name: provider, title: `${provider} ${n}`, quality: '1080p',
  url: `https://media.silverlinehub.org/${provider}/${n}/master.m3u8`, type: 'hls', ...extra });
const ROWS = {
  atlantic: () => [row('atlantic', 1, { __tagsUnread: MARK }), row('atlantic', 2, { languages: ['Telugu'] })],
  silverline: () => [row('silverline', 1, { languages: ['Telugu'] })],
};
const NAMES = Object.keys(ROWS);
const fake = Object.fromEntries(NAMES.map((name) => [name, { name, enabled: true, fetch: async () => ROWS[name]() }]));
stub('providers/registry.js', {
  listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
  getProvider: (n) => fake[String(n).toLowerCase()] || null,
  PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
process.env.PRIMARY_PROVIDERS = '';

const { normaliseStream } = require('../utils/streamSchema');
const app = require('../apiServer');
const { callRoute } = require('../lib/pipeline/callRoute');
const { createOwnStreams, createVmFetch } = require('../lib/web/ownStreams');
const routes = app.locals.streamsRoutes;

let server; let base;
before(() => new Promise((r) => { server = app.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
after(() => new Promise((r) => server.close(r)));

const hasMark = (body) => JSON.stringify(body).includes('__tagsUnread');
const getJson = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('normaliseStream keeps the marker, so the own host can read it after normalisation', () => {
  const s = normaliseStream({ ...row('atlantic', 1), __tagsUnread: MARK });
  assert.equal(s.__tagsUnread, MARK);
  assert.equal(normaliseStream(row('atlantic', 1)).__tagsUnread, undefined);
  assert.equal(normaliseStream({ ...row('atlantic', 1), __tagsUnread: { x: 1 } }).__tagsUnread, undefined, 'only a string passes');
});

test('in process (callRoute) the aggregate answer still carries the marker', async () => {
  const r = await callRoute(routes.aggregate, { params: { type: 'movie', tmdbId: '71' }, query: { client: 'web', refresh: '1' }, host: 'web.example', protocol: 'https' });
  assert.equal(r.status, 200);
  const marked = r.body.streams.filter((s) => s.__tagsUnread);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].provider, 'atlantic');
});

test('VM path: no HTTP answer carries the marker (aggregate fresh, aggregate memo hit, one provider)', async () => {
  const fresh = await getJson('/api/streams/movie/72?client=web&refresh=1');
  assert.equal(fresh.status, 200);
  assert.ok(fresh.body.streams.some((s) => s.provider === 'atlantic'), 'the marked row itself is still sent');
  assert.equal(hasMark(fresh.body), false);
  const memo = await getJson('/api/streams/movie/72?client=web');
  assert.equal(memo.status, 200);
  assert.equal(hasMark(memo.body), false);
  const one = await getJson('/api/streams/atlantic/movie/72?client=web');
  assert.equal(one.status, 200);
  assert.ok(one.body.streams.length >= 1);
  assert.equal(hasMark(one.body), false);
});

function own(origin) {
  return createOwnStreams({
    runOwnAggregate: ({ params, query, host, protocol, only }) => callRoute(routes.aggregate, { params, query, host, protocol }, { only }),
    runOwnProvider: ({ params, query, host, protocol }) => callRoute(routes.provider, { params, query, host, protocol }),
    fetchVm: createVmFetch({ origin, timeoutMs: 3000 }),
    ownIds: () => new Set(NAMES), gapIds: () => [],
    sort: routes.sortStreamsCanonically,
    log: () => {},
  });
}

test('own path: the marked server takes the VM rows; the browser body has no marker; the header counts it', async () => {
  const r = await own(base).handle({ segments: ['movie', '73'], query: { client: 'web', refresh: '1' }, search: '?client=web&refresh=1', host: 'web.example', protocol: 'https' });
  assert.equal(r.status, 200);
  const body = typeof r.body === 'string' ? JSON.parse(r.body) : r.body;
  assert.equal(hasMark(body), false);
  assert.match(String(r.headers['x-own-streams']), /tags-unread=1/);
  assert.match(String(r.headers['x-own-streams']), /vm=[^;]*atlantic/);
});

test('own path, VM down: own rows stay, language unknown, marker stripped', async () => {
  const r = await own('http://127.0.0.1:9').handle({ segments: ['movie', '74'], query: { client: 'web', refresh: '1' }, search: '?client=web&refresh=1', host: 'web.example', protocol: 'https' });
  assert.equal(r.status, 200);
  const body = typeof r.body === 'string' ? JSON.parse(r.body) : r.body;
  assert.equal(hasMark(body), false);
  assert.ok(body.streams.some((s) => s.provider === 'atlantic'));
  assert.match(String(r.headers['x-own-streams']), /tags-unread=1/);
});

test('own path, one provider: marked rows go to the VM, and the answer has no marker', async () => {
  const r = await own(base).handle({ segments: ['atlantic', 'movie', '75'], query: { client: 'web' }, search: '?client=web', host: 'web.example', protocol: 'https' });
  assert.equal(r.status, 200);
  const body = typeof r.body === 'string' ? JSON.parse(r.body) : r.body;
  assert.equal(hasMark(body), false);
  assert.ok(body.streams.length >= 1);
});
