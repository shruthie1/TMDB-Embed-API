'use strict';
// A late own server on the REAL aggregate (lib/pipeline/streamsRoutes.js): the
// request budget cuts it, the own host finishes it in the same call by joining
// the running provider (no second upstream run). Fake providers, no network.
process.env.REQUEST_BUDGET_MS = '300';
process.env.PRIMARY_PROVIDERS = '';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function stub(rel, exports) {
  const id = require.resolve(path.join(__dirname, '..', rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const calls = {};
const SLOW_MS = 900;
const row = (provider, n, extra = {}) => ({ provider, name: provider, title: `${provider} ${n}`, quality: '1080p',
  url: `https://media.silverlinehub.org/${provider}/${n}/master.m3u8`, type: 'hls', languages: ['Telugu'], ...extra });
const ROWS = {
  silverline: async () => [row('silverline', 1)],
  // Past the request budget, under the registry deadline: late, then lands.
  gdmirror: async () => { await new Promise((r) => setTimeout(r, SLOW_MS)); return [row('gdmirror', 1, { url: 'https://bcdnt.hakunaymatata.com/f/1.mp4', type: 'mp4' })]; },
};
const NAMES = Object.keys(ROWS);
const fake = Object.fromEntries(NAMES.map((name) => [name, { name, enabled: true,
  fetch: async () => { calls[name] = (calls[name] || 0) + 1; return ROWS[name](); } }]));
stub('providers/registry.js', {
  listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
  getProvider: (n) => fake[String(n).toLowerCase()] || null,
  PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });

const app = require('../apiServer');
const { callRoute } = require('../lib/pipeline/callRoute');
const { createOwnStreams } = require('../lib/web/ownStreams');
const routes = app.locals.streamsRoutes;

function own(seen) {
  return createOwnStreams({
    runOwnAggregate: ({ params, query, host, protocol, only }) => { seen.push({ query, only: [...only].sort() }); return callRoute(routes.aggregate, { params, query, host, protocol }, { only }); },
    runOwnProvider: () => null,
    fetchVm: async () => { throw new Error('VM not asked in this test'); },
    ownIds: () => new Set(NAMES), gapIds: () => new Set(),
    sort: routes.sortStreamsCanonically, log: () => {},
  });
}

// Review F7 + F8 (2026-12-29): the first answer goes out at the request budget,
// partial, naming the server that finished; the client's full=1 follow-up
// (settled=) runs only the late one, which joins the run still in flight.
test('real aggregate: partial first answer at the budget, then the follow-up lists the late server; each ran once', async () => {
  const seen = [];
  const b = own(seen);
  const t0 = Date.now();
  const r = await b.handle({ segments: ['movie', '91'], query: { client: 'web' }, search: '?client=web', host: 'web.example', protocol: 'https' });
  const ms = Date.now() - t0;
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.streams.map((s) => s.provider), ['silverline']);
  assert.equal(r.body.partial, true);
  assert.deepEqual(r.body.ownSettled, ['silverline']);
  assert.ok(ms < SLOW_MS - 200, `first answer took ${ms}ms`);
  assert.equal(seen.length, 1);

  const settled = r.body.ownSettled.join(',');
  const r2 = await b.handle({ segments: ['movie', '91'], query: { client: 'web', full: '1', settled }, search: `?client=web&full=1&settled=${settled}`, host: 'web.example', protocol: 'https' });
  assert.deepEqual(seen[1].only, ['gdmirror']);
  assert.deepEqual(r2.body.streams.map((s) => s.provider), ['gdmirror']);
  assert.notEqual(r2.body.partial, true);
  assert.deepEqual(r2.body.ownSettledKept, ['silverline']);
  assert.equal(calls.gdmirror, 1, 'gdmirror ran twice');
  assert.equal(calls.silverline, 1, 'silverline ran twice');
});
