'use strict';
// The own side's head start on the web host (fix3-own, 2026-12-30, R3: our server is only the
// fallback). The VM is asked at once while a gap exists, but its answer is held until the own run
// hands over its early answer (the engine's per-call early answer, budget = the head start), or
// until the head start plus the hand-over allowance is over; then the VM's rows go out. The clock
// is scaled down (head start 200 ms) with real timers. Fakes only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnStreams } = require('../lib/web/ownStreams');

const wait = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const row = (provider, n, lang = 'Telugu', extra = {}) => ({ provider, title: `${provider} ${n} ${lang}`, quality: '1080p', languages: [lang],
  url: `https://media.silverlinehub.org/${provider}/${n}/${lang}/master.m3u8`, container: 'hls', ...extra });
const vmRow = (provider, n, lang) => row(provider, n, lang, { url: `https://vm.example/m3u8-proxy?url=${provider}${n}${lang}`, title: `${provider} vm ${n} ${lang}` });
const answer = (streams, extra = {}) => ({ status: 200, headers: {}, text: JSON.stringify({ streams }),
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams, ...extra } });
const teluguFirst = (rows) => [...rows].sort((a, b) => Number(!a.languages.includes('Telugu')) - Number(!b.languages.includes('Telugu')));
const titles = (r) => r.body.streams.map((s) => s.title);

function make({ own, vm, ids = ['silverline', 'vidout'], gaps = ['castletv'] }) {
  const calls = { own: [], vm: [] };
  const b = createOwnStreams({
    runOwnAggregate: async (a) => { calls.own.push(a); return own(a, calls.own.length); },
    runOwnProvider: async () => null,
    fetchVm: async (p) => { calls.vm.push(p); return vm(p); },
    ownIds: () => new Set(ids), gapIds: () => new Set(gaps),
    sort: teluguFirst, log: () => {}, ownTimeoutMs: 3000, totalBudgetMs: 5000, headStartMs: 200, handoverMs: 100,
  });
  const agg = async (query = {}) => {
    const t0 = Date.now();
    const search = Object.keys(query).length ? `?${new URLSearchParams(query)}` : '';
    const r = await b.handle({ segments: ['movie', '1'], query, search, host: 'web.example', protocol: 'https' });
    return { r, ms: Date.now() - t0 };
  };
  return { calls, agg };
}

test('own Telugu at 100 ms, VM at 40 ms: the own row leads and the list goes out at about 100 ms', async () => {
  const { agg, calls } = make({ own: () => wait(100, answer([row('silverline', 1)])), vm: () => wait(40, answer([vmRow('castletv', 1, 'Hindi')])) });
  const { r, ms } = await agg();
  assert.ok(ms >= 95 && ms < 180, `out at ${ms} ms`);
  assert.deepEqual(titles(r), ['silverline 1 Telugu', 'castletv vm 1 Hindi']);
  assert.equal(calls.vm.length, 1, 'the VM is still asked at once');
  assert.equal(calls.own[0].headStartMs, 200, 'the own run is told to hand over by the head start');
});

test('own nothing by the head start: the VM rows go out then, partial, and the own rows follow in full=1', async () => {
  const { agg } = make({ own: () => wait(1500, answer([row('silverline', 1)])), vm: () => wait(40, answer([vmRow('castletv', 1, 'Telugu')])) });
  const { r, ms } = await agg();
  // The own run has no rows by the head start: the hold ends there (review 3), not after the hand-over.
  assert.ok(ms >= 190 && ms < 290, `out at ${ms} ms (head start 200)`);
  assert.deepEqual(titles(r), ['castletv vm 1 Telugu']);
  assert.equal(r.body.partial, true);
  assert.match(r.headers['x-own-streams'], /^own=late/);
});

test('VM down: the own rows go out as soon as the own run hands them over', async () => {
  const { agg } = make({ own: () => wait(100, answer([row('silverline', 1)])), vm: () => wait(20, { status: 502, headers: {}, body: null }) });
  const { r, ms } = await agg();
  assert.ok(ms < 180, `out at ${ms} ms`);
  assert.deepEqual(titles(r), ['silverline 1 Telugu']);
  assert.equal(r.body.partial, true);
});

test('VM empty and the own hand-over has no rows yet: the own run is asked for the rest, never "no sources" while it runs', async () => {
  const own = (a, n) => (n === 1
    ? wait(200, answer([], { partial: true, providerTimings: {} }))
    : wait(150, answer([row('vidout', 1, 'Hindi')])));
  const { agg, calls } = make({ own, vm: () => wait(20, answer([])) });
  const { r } = await agg();
  assert.deepEqual(titles(r), ['vidout 1 Hindi']);
  assert.equal(calls.own.length, 2);
  assert.ok(calls.own[1].headStartMs > 2000, 'the second ask gets what is left of the own cap');
});

test('own has only non-Telugu rows, the VM has Telugu: the VM Telugu row leads (R10)', async () => {
  const { agg } = make({ own: () => wait(100, answer([row('silverline', 1, 'Hindi')])), vm: () => wait(40, answer([vmRow('castletv', 1, 'Telugu')])) });
  const { r } = await agg();
  assert.deepEqual(titles(r), ['castletv vm 1 Telugu', 'silverline 1 Hindi']);
});

test('full=1 has no head start: the own run is not cut (the engine joins runs still going, test/engineEarlyPerCall.test.js)', async () => {
  const { agg, calls } = make({ own: () => wait(50, answer([row('silverline', 1)])), vm: () => wait(20, answer([])) });
  await agg({ full: '1' });
  assert.equal(calls.own[0].headStartMs, 0);
});

test('no row is lost across the partial first list and the full=1 follow-up', async () => {
  // First list: silverline settled, vidout still running in the own run; the VM has castletv and vidout.
  const firstOwn = answer([row('silverline', 1)], { partial: true, providerTimings: { silverline: 300 } });
  const fullOwn = answer([row('vidout', 2, 'Hindi')]);
  const vmFirst = answer([vmRow('castletv', 1, 'Telugu'), vmRow('vidout', 9, 'Tamil')], { partial: true });
  const vmFull = answer([vmRow('castletv', 1, 'Telugu'), vmRow('castletv', 2, 'Hindi'), vmRow('silverline', 5, 'Kannada'), vmRow('vidout', 9, 'Tamil')]);
  const { agg, calls } = make({ own: (a) => wait(60, a.query.full === '1' ? fullOwn : firstOwn), vm: (p) => wait(20, /full=1/.test(p) ? vmFull : vmFirst) });
  const first = (await agg()).r;
  assert.equal(first.body.partial, true, 'vidout is still running: the client must ask full=1');
  assert.deepEqual(first.body.ownSettled, ['silverline']);
  const full = (await agg({ full: '1', settled: first.body.ownSettled.join(',') })).r;
  assert.deepEqual([...calls.own[1].only].sort(), ['vidout'], 'the settled server is not run again');
  const union = new Set([...titles(first), ...titles(full)]);
  for (const t of ['silverline 1 Telugu', 'vidout 2 Hindi', 'castletv vm 1 Telugu', 'castletv vm 2 Hindi', 'vidout vm 9 Tamil']) {
    assert.ok(union.has(t), `${t} lost`);
  }
  // The VM's silverline row is left out of full=1 (settled-kept): the client keeps the first answer's rows.
  assert.deepEqual(full.body.ownSettledKept, ['silverline']);
});

test('a VM answer that lands after the head start, no own rows yet: it goes out at once', async () => {
  const { agg } = make({ own: () => wait(1500, answer([row('silverline', 1)])), vm: () => wait(250, answer([vmRow('castletv', 1, 'Telugu')])) });
  const { r, ms } = await agg();
  assert.ok(ms >= 240 && ms < 340, `out at ${ms} ms (the VM landed at 250, past the head start)`);
  assert.deepEqual(titles(r), ['castletv vm 1 Telugu']);
});

test('own rows landed in the engine by the head start: the hold runs on through the hand-over and the own row leads', async () => {
  const own = (a) => { setTimeout(() => a.onRows && a.onRows(), 150); return wait(260, answer([row('silverline', 1)])); };
  const { agg } = make({ own, vm: () => wait(40, answer([vmRow('castletv', 1, 'Hindi')])) });
  const { r, ms } = await agg();
  assert.ok(ms >= 255 && ms < 340, `out at ${ms} ms`);
  assert.deepEqual(titles(r), ['silverline 1 Telugu', 'castletv vm 1 Hindi']);
});

test('own rows landed but the engine is past the hand-over too: the VM rows go out at head start + hand-over', async () => {
  const own = (a) => { setTimeout(() => a.onRows && a.onRows(), 100); return wait(1500, answer([row('silverline', 1)])); };
  const { agg } = make({ own, vm: () => wait(40, answer([vmRow('castletv', 1, 'Telugu')])) });
  const { r, ms } = await agg();
  assert.ok(ms >= 290 && ms < 420, `out at ${ms} ms (head start 200 + hand-over 100)`);
  assert.match(r.headers['x-own-streams'], /^own=late/);
});
