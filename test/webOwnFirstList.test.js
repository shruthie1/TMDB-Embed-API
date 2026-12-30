'use strict';
// The first list on the web's own host (fix3-own, 2026-12-30). Measured locally (Leo, 3 runs):
// our server answered at 0.4-1.1 s, the own run at 9.4-11.6 s, and the first list waited for the
// own run whenever a server is a gap (castletv always is), so it went out at 9.4-11.6 s. The live
// site sends our server's first list at 1.4 s. Now the first side with rows answers; the client's
// full=1 follow-up brings the rest, and own rows lead their server then. Since the own head start
// (test/webOwnHeadStart.test.js) the VM rows wait for it first. Fakes only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnStreams } = require('../lib/web/ownStreams');

const wait = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const row = (provider, n, lang = 'Telugu', extra = {}) => ({ provider, title: `${provider} ${n}`, quality: '1080p', languages: [lang],
  url: `https://media.silverlinehub.org/${provider}/${n}/master.m3u8`, container: 'hls', ...extra });
const answer = (streams, extra = {}) => ({ status: 200, headers: { 'cache-control': 'private, max-age=300' }, text: JSON.stringify({ streams }),
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams, ...extra } });
// Telugu first, then the rest in the order given (a stand-in for the engine's ranking).
const teluguFirst = (rows) => [...rows].sort((a, b) => Number(!a.languages.includes('Telugu')) - Number(!b.languages.includes('Telugu')));

function make({ own, vm, gaps = ['castletv'] }) {
  const calls = { own: [], vm: [] };
  const b = createOwnStreams({
    runOwnAggregate: async (a) => { calls.own.push(a); return own(a); },
    runOwnProvider: async () => null,
    fetchVm: async (p) => { calls.vm.push(p); return vm(p); },
    ownIds: () => new Set(['silverline']), gapIds: () => new Set(gaps),
    sort: teluguFirst, log: () => {}, ownTimeoutMs: 2000, vmStartMs: 1000, totalBudgetMs: 3000,
    // A short own head start (test/webOwnHeadStart.test.js): the VM rows go out at 100 ms, the own run answers at 400.
    headStartMs: 50, handoverMs: 50,
  });
  const agg = async (query = {}) => {
    const t0 = Date.now();
    const r = await b.handle({ segments: ['movie', '1'], query, search: query.full ? '?full=1' : '', host: 'web.example', protocol: 'https' });
    return { r, ms: Date.now() - t0 };
  };
  return { calls, agg };
}

const vmRows = () => [row('castletv', 1), row('silverline', 9, 'Tamil', { url: 'https://vm.example/m3u8-proxy?url=s', title: 'silverline vm' })];

test('a gap exists and our server answers first with rows: its list goes out at once, partial', async () => {
  const { agg } = make({ own: () => wait(400, answer([row('silverline', 1)])), vm: () => wait(5, answer(vmRows())) });
  const { r, ms } = await agg();
  assert.ok(ms < 250, `first list took ${ms} ms: it waited for the own run`);
  assert.deepEqual(r.body.streams.map((s) => s.title), ['castletv 1', 'silverline vm'], 'our server\'s order (its ranking) is kept');
  assert.equal(r.body.partial, true, 'without partial the client never asks full=1 and the own rows never come');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.match(r.headers['x-own-streams'], /^own=late/);
  assert.equal(r.text, undefined, 'the route sends text before body');
});

test('a gap exists, full=1: the own run is waited for and its rows lead their server; every row comes', async () => {
  const { agg } = make({ own: () => wait(150, answer([row('silverline', 1)])), vm: () => wait(5, answer(vmRows())) });
  const { r } = await agg({ full: '1' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['castletv 1', 'silverline 1', 'silverline vm']);
  assert.equal(r.body.streams.find((s) => s.title === 'silverline 1').playRoute, 'direct');
});

test('a gap exists and our server answers with no rows: the own run is waited for', async () => {
  const { agg } = make({ own: () => wait(100, answer([row('silverline', 1)])), vm: () => wait(5, answer([])) });
  const { r } = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 1']);
});

test('a gap exists and our server fails: the own rows still go out', async () => {
  const { agg } = make({ own: () => wait(100, answer([row('silverline', 1)])), vm: () => wait(5, { status: 502, headers: {}, body: null }) });
  const { r } = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 1']);
  assert.equal(r.body.partial, true);
});

test('a gap exists and the own run answers first: the gap rows are waited for, Telugu first', async () => {
  const own = () => answer([row('silverline', 1, 'Hindi')]);
  const { agg } = make({ own, vm: () => wait(80, answer([row('castletv', 1)])) });
  const { r } = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), ['castletv 1', 'silverline 1'], 'the Telugu gap row leads');
});
