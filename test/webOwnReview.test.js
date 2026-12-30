'use strict';
// Review fixes (~/.chitram-fixtures/work/rev-web/REVIEW.md, round 3, W1): the
// merge and timing layer of the web's own streams backend
// (lib/web/ownStreams.js). Fakes only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const records = require('../lib/providers/records');
const own = require('../lib/web/ownStreams');
const { createOwnStreams, createVmFetch, notOwnBecause, ownServerIds, vmGapIds } = own;

const OWN = 'https://web.example';
const wait = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const row = (provider, n, extra = {}) => ({ provider, title: `${provider} ${n}`, quality: '1080p', languages: ['Telugu'],
  url: `https://cdn.example/${provider}/${n}.m3u8`, container: 'hls', ...extra });
const answer = (streams, extra = {}, ms = 300) => ({ status: 200, headers: {},
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, ms])), streams, ...extra } });

function make(o = {}) {
  const calls = { own: [], ownProvider: [], vm: [], vmAt: [], vmOpts: [] };
  const t0 = Date.now();
  const b = createOwnStreams({
    runOwnAggregate: async (a) => { calls.own.push(a); return typeof o.own === 'function' ? o.own(a) : o.own; },
    runOwnProvider: async (a) => { calls.ownProvider.push(a); return typeof o.ownProvider === 'function' ? o.ownProvider(a) : o.ownProvider; },
    fetchVm: async (p, opts) => { calls.vm.push(p); calls.vmAt.push(Date.now() - t0); calls.vmOpts.push(opts || {}); return typeof o.vm === 'function' ? o.vm(p) : o.vm; },
    ownIds: () => new Set(o.ids || ['silverline', 'vidout']),
    gapIds: () => new Set(o.gaps || ['showsst']),
    sort: o.sort || ((x) => x),
    log: () => {},
    ...(o.opts || {}),
  });
  const agg = (query = {}, search = '') => b.handle({ segments: ['movie', '1'], query, search, host: 'web.example', protocol: 'https' });
  return { b, calls, agg, t0 };
}

// ---- F1: only the two streams route shapes reach a server address ----------

test('F1: a decoded path that is not a streams route shape answers 400 and asks nobody', async () => {
  const bad = [
    ['movie', '../../admin/providers'], ['..', 'movie', '../status'], ['movie', '..'], ['..', '..'],
    ['tv', '1'], ['movie', '1a'], ['movie', ''], ['movie', '1', 'x', 'y'], ['movie'], [],
    ['../x', 'movie', '1'], ['net mirror', 'movie', '1'], ['a', 'movie', '1'], ['vidout', 'tv', '1'], ['vidout', 'movie', '../1'],
    ['movie', '1%2F..'], ['.', 'movie', '1'],
  ];
  for (const segments of bad) {
    const { b, calls } = make({ own: answer([]), vm: answer([]), ownProvider: answer([]) });
    const r = await b.handle({ segments, query: {}, search: '' });
    assert.equal(r.status, 400, JSON.stringify(segments));
    assert.equal(r.body.success, false);
    assert.equal(calls.vm.length + calls.own.length + calls.ownProvider.length, 0, JSON.stringify(segments));
  }
});

test('F1: the valid shapes still reach the VM, encoded, under /api/streams only', async () => {
  const { b, calls } = make({ own: answer([]), vm: answer([]), ownProvider: answer([]) });
  await b.handle({ segments: ['series', '1399'], query: { season: '1' }, search: '?season=1' });
  await b.handle({ segments: ['netmirror', 'movie', '27205'], query: {}, search: '?client=web' });
  assert.deepEqual(calls.vm, ['/api/streams/series/1399?season=1', '/api/streams/netmirror/movie/27205?client=web']);
});

test('F1: createVmFetch refuses any path outside the two streams shapes, before any request', async () => {
  const asked = [];
  const fetchImpl = async (u) => { asked.push(u); return { status: 200, text: async () => '{"streams":[]}', headers: { get: () => null } }; };
  const vm = createVmFetch({ origin: 'http://vm.example', fetchImpl });
  for (const p of ['/api/streams/movie/../../admin/providers', '/api/admin/providers', '/api/streams/movie/1/../../x',
    '/api/streams/%2e%2e/movie/1', '/api/streams/movie/1#x', 'api/streams/movie/1', '/api/streams/movie/1/a/b']) {
    await assert.rejects(vm(p), /not a streams path/, p);
  }
  assert.deepEqual(asked, []);
  await vm('/api/streams/movie/1?client=web&full=1');
  await vm('/api/streams/vidout/series/2?season=1');
  assert.deepEqual(asked, ['http://vm.example/api/streams/movie/1?client=web&full=1', 'http://vm.example/api/streams/vidout/series/2?season=1']);
});

test('F1: route.js checks the shape before the backend and before its own VM fallback', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app', 'api', 'streams', '[...path]', 'route.js'), 'utf8');
  const get = src.slice(src.indexOf('export async function GET'));
  assert.ok(get.indexOf('streamsPathOk(') >= 0 && get.indexOf('streamsPathOk(') < get.indexOf('backend()'), 'GET checks the path first');
  assert.match(get, /status: 400/);
});

// ---- F2: merge per server --------------------------------------------------

test('F2: an own server that erred part way never loses a VM file; its re-signed copy is not listed twice (N5)', async () => {
  const vmRows = [row('silverline', 'a'), row('silverline', 'b'), row('silverline', 'c'), row('showsst', 1)];
  const { agg } = make({ own: answer([row('silverline', 'a', { url: 'https://cdn.example/silverline/a.m3u8?sig=2' })], { providerErrors: ['silverline'] }), vm: answer(vmRows, {}, 900) });
  const r = await agg();
  const sl = r.body.streams.filter((s) => s.provider === 'silverline');
  assert.deepEqual(sl.map((s) => s.url), ['https://cdn.example/silverline/a.m3u8?sig=2', vmRows[1].url, vmRows[2].url]);
  assert.equal(r.body.streams.length, 4);
  assert.equal(r.body.providerErrors, undefined, 'the VM set is complete and listed');
  assert.deepEqual(r.body.ownSettled, ['silverline'], 'listed rows are settled (N6)');
});

test('F2: an own server that erred keeps its rows and adds the VM files it lacks; no error once the VM set is in', async () => {
  const mine = [row('silverline', 1), row('silverline', 2), row('silverline', 3)];
  const { agg } = make({ own: answer(mine, { providerErrors: ['silverline'] }), vm: answer([row('silverline', 9), row('showsst', 1)]) });
  const r = await agg();
  assert.deepEqual(r.body.streams.filter((s) => s.provider === 'silverline').map((s) => s.title), ['silverline 1', 'silverline 2', 'silverline 3', 'silverline 9']);
  assert.equal(r.body.providerErrors, undefined);
  assert.deepEqual(r.body.ownSettled, ['silverline']);
  // The VM has no rows for it: the own error is carried.
  const r2 = await make({ own: answer(mine, { providerErrors: ['silverline'] }), vm: answer([row('showsst', 1)]) }).agg();
  assert.deepEqual(r2.body.providerErrors, ['silverline']);
});

test('F2: a partial own answer stays partial in the merged body when a late own server has no rows from the VM', async () => {
  const body = answer([row('silverline', 1)], { partial: true });
  body.body.providerTimings.vidout = null;
  const { agg } = make({ own: body, vm: answer([row('showsst', 1)]) });
  const r = await agg();
  assert.equal(r.body.partial, true);
  // The VM has the late server's rows: they are listed, and the answer is still partial (review 3, D1:
  // test/webOwnPartialLate.test.js), so the full=1 follow-up brings that server's own rows.
  const b2 = answer([row('silverline', 1)], { partial: true });
  b2.body.providerTimings.vidout = null;
  const r2 = await make({ own: b2, vm: answer([row('showsst', 1), row('vidout', 1)]) }).agg();
  assert.equal(r2.body.partial, true);
  assert.deepEqual(r2.body.streams.map((s) => s.provider).sort(), ['showsst', 'silverline', 'vidout']);
});

test('F2: no gap, an own server erred: the VM is asked for it (R11), its fuller set kept', async () => {
  const { agg, calls } = make({ gaps: [], own: answer([row('silverline', 1), row('vidout', 1)], { providerErrors: ['vidout'] }),
    vm: answer([row('vidout', 1, { url: 'https://cdn.example/vidout/1.m3u8?sig=vm' }), row('vidout', 2), row('silverline', 7)]) });
  const r = await agg();
  assert.equal(calls.vm.length, 1);
  assert.deepEqual(r.body.streams.map((s) => s.title).sort(), ['silverline 1', 'vidout 1', 'vidout 2']);
  assert.deepEqual(r.body.ownSettled, ['silverline', 'vidout']);
});

// ---- F7: settle the complete servers of a partial answer -------------------

test('F7: a partial first answer settles the servers it lists; the follow-up runs only the rest', async () => {
  const first = answer([row('silverline', 1), row('vidout', 1)], { partial: true, providerErrors: ['vidout'] });
  first.body.providerTimings.hubcloud = null; // still running: no rows, no time
  const { agg } = make({ ids: ['silverline', 'vidout', 'hubcloud'], own: first, vm: answer([row('showsst', 1)]) });
  const r = await agg();
  // vidout erred but its rows are listed: settled too (review N6).
  assert.deepEqual(r.body.ownSettled, ['silverline', 'vidout']);
  assert.equal(r.body.partial, true);
  const next = make({ ids: ['silverline', 'vidout', 'hubcloud'], own: answer([row('hubcloud', 1)]), vm: answer([row('showsst', 1)]) });
  const r2 = await next.agg({ full: '1', settled: r.body.ownSettled.join(',') }, '?full=1&settled=silverline,vidout');
  assert.deepEqual([...next.calls.own[0].only].sort(), ['hubcloud']);
  assert.equal(r2.body.streams.filter((s) => s.provider === 'silverline').length, 0);
});

// ---- F3 / F8: one budget, VM in time, first answer at the request budget ----

test('F3: the default total budget is under the route maxDuration', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app', 'api', 'streams', '[...path]', 'route.js'), 'utf8');
  const maxDuration = Number(/export const maxDuration = (\d+)/.exec(src)[1]) * 1000;
  assert.ok(own.TOTAL_BUDGET_MS > 0 && own.TOTAL_BUDGET_MS <= maxDuration - 10000, `budget ${own.TOTAL_BUDGET_MS} vs maxDuration ${maxDuration}`);
});

test('F3: no gap and the own run hangs: the VM starts at the set point and its answer goes out at once', async () => {
  const vm = answer([row('showsst', 1)]);
  const { agg, calls, t0 } = make({ gaps: [], own: () => new Promise(() => {}), vm: () => wait(40, vm),
    opts: { ownTimeoutMs: 2000, vmStartMs: 60, totalBudgetMs: 3000 } });
  const r = await agg();
  const ms = Date.now() - t0;
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.streams, vm.body.streams);
  assert.ok(calls.vmAt[0] >= 50 && calls.vmAt[0] < 300, `VM asked at ${calls.vmAt[0]}`);
  assert.ok(ms < 600, `answer at ${ms}ms, own timeout 2000`);
  // The VM's own timeout fits what is left of the budget.
  assert.ok(calls.vmOpts[0].timeoutMs > 0 && calls.vmOpts[0].timeoutMs <= 3000 - 50, `vm timeout ${calls.vmOpts[0].timeoutMs}`);
});

test('F3: no gap, the own run answers before the set point: the VM is not asked', async () => {
  const { agg, calls } = make({ gaps: [], own: () => wait(10, answer([row('silverline', 1)])), vm: answer([]), opts: { vmStartMs: 200 } });
  await agg();
  await wait(250);
  assert.equal(calls.vm.length, 0);
});

test('F3: every VM ask (parallel, fallback) gets a timeout inside the total budget', async () => {
  const { agg, calls } = make({ own: () => wait(80, answer([])), vm: answer([row('showsst', 1)]), opts: { totalBudgetMs: 1000 } });
  await agg();
  for (const o of calls.vmOpts) assert.ok(o.timeoutMs > 0 && o.timeoutMs <= 1000, JSON.stringify(o));
  const late = make({ gaps: [], own: () => wait(80, answer([])), vm: answer([row('showsst', 1)]), opts: { totalBudgetMs: 1000, vmStartMs: 500 } });
  await late.agg();
  assert.ok(late.calls.vmOpts[0].timeoutMs <= 1000 - 70, JSON.stringify(late.calls.vmOpts[0]));
});

test('F8: a partial own answer goes out at once; it is not held for late servers', async () => {
  const { agg, calls, t0 } = make({
    own: ({ query }) => (query.full === '1' ? wait(400, answer([row('silverline', 1), row('vidout', 1)])) : wait(60, answer([row('silverline', 1)], { partial: true }))),
    vm: () => wait(20, answer([row('showsst', 1)])),
  });
  const r = await agg();
  const ms = Date.now() - t0;
  assert.ok(ms < 200, `first answer at ${ms}ms`);
  assert.equal(calls.own.length, 1);
  assert.equal(r.body.partial, true);
});

// ---- F4 (merge half): VM rows keep their relative order ---------------------

test('F4: VM rows are never re-sorted; own rows are inserted by the supplied sort', async () => {
  const bySort = (rows) => [...rows].sort((a, b) => a.rank - b.rank);
  const vmRows = [row('showsst', 'A', { rank: 3 }), row('vidrock', 'B', { rank: 1 }), row('atlantic', 'C', { rank: 5 })];
  const { agg } = make({ sort: bySort, own: answer([row('silverline', 1, { rank: 2 }), row('silverline', 2, { rank: 0 })]), vm: answer(vmRows) });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 2', 'showsst A', 'silverline 1', 'vidrock B', 'atlantic C']);
});

// ---- L2: VM down, rows with no play route are dropped -----------------------

test('L2: VM down: an own row that needs this host\'s memory is dropped, not listed', async () => {
  const { agg } = make({ own: answer([row('silverline', 1), row('vidout', 1, { url: `${OWN}/hybrid/abc.m3u8` })]), vm: () => { throw new Error('down'); } });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 1']);
  assert.equal(r.body.partial, true);
});

// ---- L5: one place strips the internal marker -------------------------------

test('L5: a VM answer passes byte for byte (the VM strips its own marker, forHttp)', async () => {
  const text = '{"success":true,"streams":[{"provider":"showsst","url":"https://a/1.m3u8","__tagsUnread":true}]}';
  const { b } = make({ vm: { status: 200, headers: {}, body: JSON.parse(text), text } });
  const r = await b.handle({ segments: ['netmirror', 'movie', '1'], query: {}, search: '' });
  assert.equal(r.text, text);
  assert.ok(!/stripMarkers/.test(fs.readFileSync(require.resolve('../lib/web/ownStreams.js'), 'utf8')));
});

// ---- L8: repo lint reaches lib/web ------------------------------------------

test('L8: repo eslint checks lib/web/*', async () => {
  const { ESLint } = require('eslint');
  const eslint = new ESLint({ cwd: path.join(__dirname, '..') });
  for (const f of ['lib/web/ownStreams.js', 'lib/web/ownHost.js']) assert.equal(await eslint.isPathIgnored(f), false, f);
  assert.equal(await eslint.isPathIgnored('web/lib/backend.js'), true, 'the web app keeps its own lint');
  const [res] = await eslint.lintFiles(['lib/web/ownStreams.js']);
  assert.equal(res.errorCount, 0, JSON.stringify(res.messages));
});

// ---- private fields stay on the VM -------------------------------------------

test('a record with source.privateFields is a gap: its key lives on the VM only', () => {
  const withPrivate = records.all().filter((r) => r.source && Array.isArray(r.source.privateFields) && r.source.privateFields.length);
  assert.ok(withPrivate.length >= 1);
  for (const r of withPrivate) {
    assert.equal(notOwnBecause(r), 'private field', r.id);
    if (r.state === 'on' && r.surfaces && r.surfaces.web === true) {
      assert.ok(vmGapIds().has(r.id), `${r.id} not a gap`);
      assert.ok(!ownServerIds().has(r.id), `${r.id} own`);
    }
  }
});

// ---- LEAD (parity harness): a follow-up with kept servers never answers 502 ----

test('follow-up with settled servers and the VM down: 200, ownSettledKept, partial, the missing servers in providerErrors', async () => {
  // Every own server settled: only the VM is asked, and it is down.
  const all = make({ ids: ['silverline'], gaps: ['showsst'], vm: () => { throw new Error('ECONNREFUSED'); } });
  const r = await all.agg({ full: '1', settled: 'silverline' }, '?full=1&settled=silverline');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.ownSettledKept, ['silverline']);
  assert.deepEqual(r.body.streams, []);
  assert.equal(r.body.count, 0);
  assert.equal(r.body.partial, true);
  assert.deepEqual(r.body.providerErrors, ['showsst']);
  assert.match(r.headers['x-own-streams'], /vm=down/);
  // The own run fails too: still 200 with the kept servers named.
  const both = make({ ids: ['silverline', 'vidout'], gaps: ['showsst'], own: () => { throw new Error('x'); }, vm: () => { throw new Error('down'); } });
  const r2 = await both.agg({ full: '1', settled: 'silverline' }, '?full=1&settled=silverline');
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.body.ownSettledKept, ['silverline']);
  assert.equal(r2.body.partial, true);
  assert.deepEqual(r2.body.providerErrors, ['showsst', 'vidout']);
  // Nothing kept: a VM-down answer stays 502 (no rows invented).
  const none = make({ ids: ['silverline'], gaps: ['showsst'], own: () => { throw new Error('x'); }, vm: () => { throw new Error('down'); } });
  assert.equal((await none.agg({ full: '1' }, '?full=1')).status, 502);
});

test('follow-up with settled servers, VM down, own rows found: 200 with the rows, kept named, the gap in providerErrors', async () => {
  const { agg } = make({ ids: ['silverline', 'vidout'], gaps: ['showsst'], own: answer([row('vidout', 1)]), vm: () => { throw new Error('down'); } });
  const r = await agg({ full: '1', settled: 'silverline' }, '?full=1&settled=silverline');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.streams.map((s) => s.title), ['vidout 1']);
  assert.deepEqual(r.body.ownSettledKept, ['silverline']);
  assert.equal(r.body.partial, true);
  assert.deepEqual(r.body.providerErrors, ['showsst']);
});
