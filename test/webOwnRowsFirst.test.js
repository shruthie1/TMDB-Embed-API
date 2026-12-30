'use strict';
// R3 (fix3-own, 2026-12-30): when the web host's own run and our server both find a
// server, the own rows win and the server's rows are only the fallback. Before, an own
// run past vmStartMs lost to a VM answer passed "as is": the own rows never reached the
// viewer. Fakes only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnStreams } = require('../lib/web/ownStreams');

const wait = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const row = (provider, n, extra = {}) => ({ provider, title: `${provider} ${n}`, quality: '1080p', languages: ['Telugu'],
  url: `https://media.silverlinehub.org/${provider}/${n}/master.m3u8`, container: 'hls', ...extra });
const answer = (streams, extra = {}) => ({ status: 200, headers: {}, text: JSON.stringify({ streams }),
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams, ...extra } });

function make({ own, vm }) {
  const calls = { own: [], vm: [] };
  const b = createOwnStreams({
    runOwnAggregate: async (a) => { calls.own.push(a); return own(a); },
    runOwnProvider: async () => null,
    fetchVm: async (p) => { calls.vm.push(p); return vm(p); },
    ownIds: () => new Set(['silverline']), gapIds: () => new Set(),
    sort: (x) => x, log: () => {}, ownTimeoutMs: 2000, vmStartMs: 40, totalBudgetMs: 3000,
  });
  const agg = (query = {}) => b.handle({ segments: ['movie', '1'], query, search: query.full ? '?full=1' : '', host: 'web.example', protocol: 'https' });
  return { calls, agg };
}

// The VM's silverline row: the same file played through our server.
const vmRow = row('silverline', 1, { url: 'https://vm.example/m3u8-proxy?url=x', title: 'silverline vm' });

test('server first: the VM answer goes out at once and asks the client for the full list', async () => {
  const { agg } = make({ own: () => wait(200, answer([row('silverline', 1)])), vm: () => wait(5, answer([vmRow])) });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline vm']);
  assert.equal(r.body.partial, true, 'no full=1 follow-up: the own rows would never reach the viewer');
  assert.equal(r.text, undefined, 'the route sends text before body');
});

test('server first on the full=1 follow-up: the own rows are waited for and lead; a VM row they lack stays', async () => {
  const tamil = row('silverline', 2, { url: 'https://vm.example/m3u8-proxy?url=y', title: 'silverline vm tamil', languages: ['Tamil'] });
  const { agg } = make({ own: () => wait(200, answer([row('silverline', 1)])), vm: () => wait(5, answer([vmRow, tamil])) });
  const r = await agg({ full: '1' });
  // The VM row that is the same for the viewer is left out here (mergeServer); the client still
  // holds it from the first answer, behind the own row (web/lib/player/ownRows.js).
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 1', 'silverline vm tamil']);
  assert.equal(r.body.streams[0].playRoute, 'direct');
});

// ---- review W1, W2 (ported from the reviewer's zzReviewOwn) ----------------

test('W1: the VM-first partial answer is no-store, like every other partial answer', async () => {
  const vmCached = () => wait(5, { ...answer([vmRow]), headers: { 'cache-control': 'private, max-age=300' } });
  const { agg } = make({ own: () => wait(200, answer([row('silverline', 1)])), vm: vmCached });
  const r = await agg();
  assert.equal(r.body.partial, true);
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('W2: a VM answer with no rows does not win over the own run still going', async () => {
  const { agg } = make({ own: () => wait(200, answer([row('silverline', 1)])), vm: () => wait(5, answer([])) });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 1']);
  assert.equal(r.body.streams[0].playRoute, 'direct');
});

test('W2: the own run fails after an empty VM answer: the VM answer goes out', async () => {
  const { agg } = make({ own: () => wait(100, { status: 500, headers: {}, body: null }), vm: () => wait(5, answer([])) });
  const r = await agg();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.streams, []);
});
