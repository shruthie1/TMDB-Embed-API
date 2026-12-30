'use strict';
// An own server that lists nothing says why, on the REAL routes
// (lib/pipeline/streamsRoutes.js): the provider route's `notListed`, the
// aggregate's `providersNotListed`, and the own host's x-own-streams part
// `own-not-listed=`. Before, the web test copy (2026-12-30) answered
// `own=;vm=silverline` with no reason. Fake provider, no network.
process.env.REQUEST_BUDGET_MS = '2000';
process.env.PRIMARY_PROVIDERS = '';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function stub(rel, exports) {
  const id = require.resolve(path.join(__dirname, '..', rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const SEEN = 'request HTTP 200, 9067 bytes, no "playback"';
const NAME = 'silverline';
const fake = { name: NAME, enabled: true, fetch: async () => Object.assign([], { notListed: true, why: 'not in its answer', seen: SEEN }) };
stub('providers/registry.js', {
  listProviders: () => [{ name: NAME, enabled: true }],
  getProvider: (n) => (String(n).toLowerCase() === NAME ? fake : null),
  PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
stub('utils/tmdb.js', { ...require('../utils/tmdb'), resolveImdbId: async () => null });

const app = require('../apiServer');
const { callRoute } = require('../lib/pipeline/callRoute');
const { createOwnStreams } = require('../lib/web/ownStreams');
const routes = app.locals.streamsRoutes;

const vmRow = { provider: NAME, name: NAME, title: 'vm 1', quality: '720p', url: 'https://media.silverlinehub.org/m/1/master.m3u8', type: 'hls', languages: ['Telugu'] };
const vmAnswer = { status: 200, headers: {}, body: { success: true, tmdbId: '1', count: 1, providerTimings: { [NAME]: 500 }, streams: [vmRow] } };
const own = () => createOwnStreams({
  runOwnAggregate: ({ params, query, host, protocol, only }) => callRoute(routes.aggregate, { params, query, host, protocol }, { only }),
  runOwnProvider: ({ params, query, host, protocol }) => callRoute(routes.provider, { params, query, host, protocol }),
  fetchVm: async () => vmAnswer,
  ownIds: () => new Set([NAME]), gapIds: () => new Set(),
  sort: routes.sortStreamsCanonically, log: () => {},
});
const WHY = `not in its answer; ${SEEN}`;

test('provider route: a not-listed answer carries its reason', async () => {
  const r = await callRoute(routes.provider, { params: { provider: NAME, type: 'movie', tmdbId: '81' }, query: { client: 'web', refresh: '1' }, host: 'web.example', protocol: 'https' });
  assert.equal(r.body.count, 0);
  assert.equal(r.body.notListed, WHY);
});

test('own host, one server: the fallback names why the own run listed nothing', async () => {
  const r = await own().handle({ segments: [NAME, 'movie', '82'], query: { client: 'web', refresh: '1' }, search: '?client=web&refresh=1', host: 'web.example', protocol: 'https' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['vm 1']);
  assert.equal(r.headers['x-own-streams'], `own=;vm=${NAME};own-not-listed=${NAME}:not in its answer  request HTTP 200  9067 bytes  no "playback"`);
});

test('own host, aggregate: the answer and the header name why', async () => {
  const agg = await callRoute(routes.aggregate, { params: { type: 'movie', tmdbId: '83' }, query: { client: 'web', refresh: '1' }, host: 'web.example', protocol: 'https' }, { only: new Set([NAME]) });
  assert.deepEqual(agg.body.providersNotListed, { [NAME]: WHY });
  const r = await own().handle({ segments: ['movie', '84'], query: { client: 'web', refresh: '1' }, search: '?client=web&refresh=1', host: 'web.example', protocol: 'https' });
  assert.match(String(r.headers['x-own-streams']), new RegExp(`;own-not-listed=${NAME}:not in its answer `));
});
