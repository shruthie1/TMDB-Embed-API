'use strict';
// The web's own streams backend (lib/web/ownStreams.js): which servers run on
// the web host, and how own rows and VM rows are merged. Fakes only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');
const { notOwnBecause, ownServerIds, vmGapIds, playRouteOf, createOwnStreams } = require('../lib/web/ownStreams');
const { lostOnHost } = require('../providers/types/jsonSourceTagPlan');
const { routeStreams } = require('../lib/routing/providerRoutes');
const { processStreamsForProxy } = require('../proxy/proxyServer');
const { createRank } = require('../lib/pipeline/rank');

const OWN_BASE = 'https://web.example';
const VM_BASE = 'https://vm.example';
const { sortStreamsCanonically } = createRank({ providerPrior: { score: () => 0 } });
const sort = (rows, learn) => sortStreamsCanonically(rows, learn);

// Rows as a host's aggregate gives them to the browser (after routeStreams).
const forBrowser = (rows, base) => routeStreams(rows, base, { enableProxy: false, processStreamsForProxy, rememberStreams: () => {} });
const raw = (provider, n, extra = {}) => ({ provider, name: provider, title: `${provider} ${n}`, quality: '1080p',
  url: `https://media.silverlinehub.org/${provider}/${n}/master.m3u8`, type: 'hls', languages: ['Telugu'], ...extra });

const vmAnswer = (streams, extra = {}) => ({ status: 200, headers: { 'cache-control': 'private, max-age=60' },
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 900])), streams, ...extra } });
const ownAnswer = (streams, extra = {}) => ({ status: 200, headers: {},
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams, ...extra } });

function backend({ own, vm, ids = ['silverline', 'vidout'], gaps = ['showsst'], ownProvider, timeoutMs = 2000 }) {
  const calls = { own: [], ownProvider: [], vm: [] };
  const b = createOwnStreams({
    runOwnAggregate: async (a) => { calls.own.push(a); return typeof own === 'function' ? own(a) : own; },
    runOwnProvider: async (a) => { calls.ownProvider.push(a); return typeof ownProvider === 'function' ? ownProvider(a) : ownProvider; },
    fetchVm: async (p) => { calls.vm.push(p); return typeof vm === 'function' ? vm(p) : vm; },
    ownIds: () => new Set(ids),
    gapIds: () => new Set(gaps),
    sort,
    ownTimeoutMs: timeoutMs,
    log: () => {},
  });
  const agg = () => b.handle({ segments: ['movie', '1'], query: { client: 'web' }, search: '?client=web', host: 'web.example', protocol: 'https' });
  return { b, calls, agg };
}

// Silverline: direct on web (media.silverlinehub.org). Vidout: proxied unless its host is listed direct.
const vmRows = () => forBrowser([raw('silverline', 1), raw('showsst', 1, { url: 'https://x.surrealviews.example/a.mp4', type: 'mp4', headers: { Referer: 'https://showsst.example/' } }), raw('vidout', 1, { url: 'https://cdn.globalexportgoods.shop/v/1/master.m3u8', headers: { Referer: 'https://vidout.pages.dev/' } })], VM_BASE);

// The web host's profile (lib/web/ownStreams.js SERVERLESS): no memory between
// calls, no child process.
const SERVERLESS = { persistentMemory: false, backgroundTimers: false, persistentFilesystem: false, childProcesses: false, longRunningRequests: false };

test('own means finding: the rule asks only the tag plan, never how rows play', () => {
  const own = [...ownServerIds()].sort();
  for (const id of ['silverline', 'gdmirror', 'vidout', 'cineverse', 'hubcloud', 'vidrift']) assert.ok(own.includes(id), `${id} not own`);
  const why = Object.fromEntries(records.all().map((r) => [r.id, notOwnBecause(r)]));
  for (const id of ['vidout', 'cineverse', 'hubcloud', 'vidrift']) assert.equal(why[id], null, `${id}: ${why[id]}`);
  assert.equal(why.netmirror, 'not an engine record');
  // VidBolt's late rows (late.lateRows) finish inside the call on a host without memory (lateSteps finishInCall).
  assert.equal(why.multimovies, null);
  assert.ok(own.includes('multimovies'), 'multimovies not own');
  // Every engine record served on web: the reason is exactly the tag plan's,
  // except a record with a private field (its key lives on the VM only).
  const hasPrivate = (r) => Boolean(r.source && Array.isArray(r.source.privateFields) && r.source.privateFields.length);
  for (const r of records.all().filter((x) => x.type === 'json-source' && x.surfaces && x.surfaces.web === true && x.resolveOn !== 'device')) {
    assert.equal(why[r.id], hasPrivate(r) ? 'private field' : lostOnHost(r, SERVERLESS), r.id);
  }
  // A host with memory and ffprobe finds every engine server without a private field.
  const full = { persistentMemory: true, backgroundTimers: true, persistentFilesystem: true, childProcesses: true, longRunningRequests: true };
  for (const id of ['showsst', 'atlantic', 'vidrock', 'onetouchtv']) assert.equal(notOwnBecause(records.get(id), full), null, id);
  assert.equal(notOwnBecause(records.get('castletv'), full), 'private field');
  // Shared code names no provider.
  const src = require('fs').readFileSync(require.resolve('../lib/web/ownStreams.js'), 'utf8');
  for (const r of records.all()) assert.ok(!new RegExp(`['"\`]${r.id}['"\`]`, 'i').test(src), `ownStreams.js names ${r.id}`);
});

test('a provider that is off stays off: never in the own set, never run here', async () => {
  const list = records.all().map((r) => (r.id === 'vidout' ? { ...r, state: 'off' } : r));
  assert.ok(!ownServerIds(list).has('vidout'));
  const { calls, agg } = backend({ ids: [...ownServerIds(list)], own: ownAnswer([]), vm: vmAnswer([]) });
  await agg();
  assert.ok(!calls.own[0].only.has('vidout'));
});

test('NetMirror is never asked by the own host', async () => {
  assert.ok(!ownServerIds().has('netmirror'));
  const { b, calls } = backend({ ids: [...ownServerIds()], own: ownAnswer([]), vm: vmAnswer([]), ownProvider: ownAnswer([]) });
  await b.handle({ segments: ['movie', '1'], query: {}, search: '' });
  assert.ok(!calls.own[0].only.has('netmirror'));
  await b.handle({ segments: ['netmirror', 'movie', '1'], query: {}, search: '?client=web' });
  assert.equal(calls.ownProvider.length, 0);
  assert.deepEqual(calls.vm.at(-1), '/api/streams/netmirror/movie/1?client=web');
});

test('own direct rows replace that server\'s VM rows; other servers stay from the VM', async () => {
  const own = forBrowser([raw('silverline', 9)], OWN_BASE);
  const { agg } = backend({ own: ownAnswer(own), vm: vmAnswer(vmRows()) });
  const r = await agg();
  assert.equal(r.status, 200);
  const sl = r.body.streams.filter((s) => s.provider === 'silverline');
  assert.deepEqual(sl.map((s) => s.title), ['silverline 9']);
  assert.ok(r.body.streams.some((s) => s.provider === 'showsst'));
  assert.equal(r.body.count, r.body.streams.length);
  assert.equal(r.body.providerTimings.silverline, 300);
  assert.match(r.headers['x-own-streams'], /own=silverline;vm=vidout/);
});

test('VM fallback when the own run throws: the VM answer passes unchanged', async () => {
  const vm = vmAnswer(vmRows());
  const { agg } = backend({ own: () => { throw new Error('engine broke'); }, vm });
  const r = await agg();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, vm.body);
  assert.equal(r.headers['cache-control'], 'private, max-age=60');
});

test('VM fallback when the own run times out', async () => {
  const vm = vmAnswer(vmRows());
  const { agg } = backend({ own: () => new Promise(() => {}), vm, timeoutMs: 30 });
  const r = await agg();
  // The VM answered first with rows (a gap exists): it goes out at once, partial, so the client's
  // full=1 follow-up asks again (test/webOwnFirstList.test.js).
  assert.deepEqual(r.body, { ...vm.body, partial: true });
});

test('VM fallback when the own run has no rows for a server', async () => {
  const vm = vmAnswer(vmRows());
  const { agg } = backend({ own: ownAnswer([]), vm });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title).sort(), vm.body.streams.map((s) => s.title).sort());
});

test('a proxied own row is kept and marked: it plays through the VM proxy', async () => {
  // Vidout on a host not listed direct: the own row's url is this host's proxy path.
  const own = forBrowser([raw('vidout', 7, { url: 'https://other-cdn.example/v/7/index.m3u8', headers: { Referer: 'https://vidout.pages.dev/' } })], OWN_BASE);
  assert.deepEqual(playRouteOf(own[0], OWN_BASE), { playRoute: 'vm-proxy', vmProxy: 'always' });
  const { agg } = backend({ own: ownAnswer(own), vm: vmAnswer(vmRows()) });
  const r = await agg();
  const vo = r.body.streams.filter((s) => s.provider === 'vidout');
  assert.deepEqual(vo.map((s) => [s.title, s.playRoute, s.vmProxy]), [['vidout 7', 'vm-proxy', 'always']]);
  assert.ok(vo[0].url.startsWith(`${OWN_BASE}/m3u8-proxy?`));
  assert.match(r.headers['x-own-streams'], /own=vidout;vm=silverline;vm-proxy=vidout$/);
});

test('a row bound to this host\'s memory (a /hybrid url made here) sends that server to the VM', async () => {
  const own = [{ ...raw('vidout', 8), url: `${OWN_BASE}/hybrid/abc/master.m3u8` }];
  assert.equal(playRouteOf(own[0], OWN_BASE), null);
  const { agg } = backend({ own: ownAnswer(own), vm: vmAnswer(vmRows()) });
  const r = await agg();
  assert.deepEqual(r.body.streams.filter((s) => s.provider === 'vidout').map((s) => s.title), ['vidout 1']);
});

test('VM unreachable: own rows are still listed, answer partial and not cached', async () => {
  const own = forBrowser([raw('silverline', 9), raw('vidout', 3, { url: 'https://cdn.globalexportgoods.shop/v/3/master.m3u8', headers: { Referer: 'https://vidout.pages.dev/' } })], OWN_BASE);
  const { agg } = backend({ own: ownAnswer(own), vm: () => { throw new Error('connect ECONNREFUSED'); } });
  const r = await agg();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.streams.map((s) => s.title).sort(), ['silverline 9', 'vidout 3']);
  assert.equal(r.body.partial, true);
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('both unreachable: 502, no rows invented', async () => {
  const { agg } = backend({ own: () => { throw new Error('x'); }, vm: () => { throw new Error('y'); } });
  const r = await agg();
  assert.equal(r.status, 502);
  assert.equal(r.body.success, false);
});

test('no duplicate rows across own and VM', async () => {
  const own = forBrowser([raw('silverline', 1), raw('silverline', 2)], OWN_BASE);
  const vm = vmAnswer(vmRows());
  const { agg } = backend({ own: ownAnswer(own), vm });
  const r = await agg();
  const keys = r.body.streams.map((s) => `${s.provider}|${s.directUrl || s.url}`);
  assert.equal(new Set(keys).size, keys.length);
  const sources = new Map();
  for (const s of r.body.streams) {
    const from = String(s.url).startsWith(OWN_BASE) || own.includes(s) ? 'own' : 'vm';
    if (!sources.has(s.provider)) sources.set(s.provider, new Set());
    sources.get(s.provider).add(from);
  }
  for (const [p, set] of sources) assert.equal(set.size, 1, `${p} came from both hosts`);
});

test('order equals the VM ordering', async () => {
  const mixed = forBrowser([
    raw('showsst', 1, { quality: '720p', languages: ['Hindi'] }),
    raw('silverline', 1, { quality: '720p' }),
    raw('vidrift', 1, { quality: '1080p', languages: ['Telugu'], url: 'https://orion.example/m.m3u8' }),
    raw('silverline', 2, { quality: '2160p', languages: ['Hindi'] }),
  ], VM_BASE);
  const vmOrdered = sort(mixed, { tmdbId: '1', type: 'movie' });
  const ownSame = forBrowser([raw('silverline', 1, { quality: '720p' }), raw('silverline', 2, { quality: '2160p', languages: ['Hindi'] })], OWN_BASE);
  const { agg } = backend({ own: ownAnswer(ownSame), vm: vmAnswer(vmOrdered) });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.title), vmOrdered.map((s) => s.title));
});

test('the browser answer carries no headers, header tokens, __noProxy or secret fields', async () => {
  const own = forBrowser([
    raw('silverline', 1, { headers: { Referer: 'https://silverline.example/', Authorization: 'Bearer abc' } }),
    raw('silverline', 2, { __noProxy: true }),
  ], OWN_BASE);
  const { agg } = backend({ own: ownAnswer(own), vm: vmAnswer(vmRows()) });
  const r = await agg();
  for (const s of r.body.streams) {
    assert.ok(!('headers' in s), `${s.title} has headers`);
    assert.ok(!('__noProxy' in s), `${s.title} has __noProxy`);
    assert.ok(!Object.keys(s).some((k) => /secret|token|cookie|password|apikey/i.test(k)), `${s.title} has a secret-like key`);
    assert.ok(!/[?&]h=/.test(String(s.url)), `${s.title} carries a header token`);
  }
  // Silverline's own rows play direct.
  for (const s of r.body.streams.filter((x) => x.provider === 'silverline')) assert.equal(s.playRoute, 'direct');
});

test('per-provider: own direct answer used, VM on own failure, other servers forwarded', async () => {
  const own = forBrowser([raw('silverline', 4)], OWN_BASE);
  const ok = backend({ ownProvider: { status: 200, headers: {}, body: { success: true, provider: 'silverline', streams: own } }, vm: vmAnswer([]) });
  let r = await ok.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 4']);
  assert.equal(ok.calls.vm.length, 0);
  const vm = vmAnswer(forBrowser([raw('silverline', 5)], VM_BASE));
  const bad = backend({ ownProvider: () => { throw new Error('down'); }, vm });
  r = await bad.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '' });
  assert.deepEqual(r.body, vm.body);
  const other = backend({ ownProvider: ownAnswer([]), vm });
  await other.b.handle({ segments: ['showsst', 'movie', '1'], query: {}, search: '?client=web' });
  assert.equal(other.calls.ownProvider.length, 0);
  assert.deepEqual(other.calls.vm, ['/api/streams/showsst/movie/1?client=web']);
});

test('the gap list at this commit: every web server that stays on the VM', () => {
  const gaps = [...vmGapIds()].sort();
  // VidBolt's late rows finish inside the call: not a gap.
  assert.ok(!gaps.includes('multimovies'), 'multimovies is a gap');
  // Every gap is the tag plan's call (B's file) or a private field.
  for (const id of gaps) {
    assert.ok(lostOnHost(records.get(id), SERVERLESS) || notOwnBecause(records.get(id)) === 'private field', `${id} a gap with no loss`);
  }
  assert.ok(gaps.includes('castletv'), 'castletv (source.privateFields) is a gap');
  // Playing through the VM proxy is not a gap: these are found here.
  for (const id of ['cineverse', 'hubcloud', 'vidout', 'vidrift']) assert.ok(!gaps.includes(id), `${id} is a gap`);
  // OneTouchTV is a gap only while the tag plan says its rows are lost here.
  assert.equal(gaps.includes('onetouchtv'), Boolean(lostOnHost(records.get('onetouchtv'), SERVERLESS)));
  // Device-only servers are not gaps: the web never serves them.
  for (const id of ['netmirror', 'mapple', 'vaplayer']) assert.ok(!vmGapIds().has(id));
});

test('with a gap the VM is asked in parallel; with none it is asked only on own failure or no rows', async () => {
  const own = forBrowser([raw('silverline', 9)], OWN_BASE);
  // A gap: VM asked although the own run found rows.
  const withGap = backend({ own: ownAnswer(own), vm: vmAnswer(vmRows()), gaps: ['showsst'] });
  await withGap.agg();
  assert.equal(withGap.calls.vm.length, 1);
  // No gap, own rows found: VM never asked.
  const noGap = backend({ own: ownAnswer(own), vm: vmAnswer(vmRows()), gaps: [] });
  const r = await noGap.agg();
  assert.equal(noGap.calls.vm.length, 0);
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 9']);
  assert.match(r.headers['x-own-streams'], /vm=not-asked/);
  // No gap, own run fails: VM asked, its answer as is.
  const vm = vmAnswer(vmRows());
  const failed = backend({ own: () => { throw new Error('x'); }, vm, gaps: [] });
  assert.deepEqual((await failed.agg()).body, vm.body);
  assert.equal(failed.calls.vm.length, 1);
  // No gap, own run finds nothing usable: VM asked and used.
  const empty = backend({ own: ownAnswer([]), vm, gaps: [] });
  const e = await empty.agg();
  assert.equal(empty.calls.vm.length, 1);
  assert.equal(e.body.streams.length, vm.body.streams.length);
});

test('merged order is Telugu first (owner R10) and equals the VM ordering code', async () => {
  const vmSide = forBrowser([
    raw('showsst', 1, { quality: '2160p', languages: ['Hindi'] }),
    raw('vidrift', 1, { quality: '480p', languages: ['Telugu'], url: 'https://orion.example/m.m3u8' }),
    raw('showsst', 2, { quality: '1080p', languages: ['Tamil'] }),
  ], VM_BASE);
  const ownSide = forBrowser([raw('silverline', 1, { quality: '2160p', languages: ['English'] }), raw('silverline', 2, { quality: '720p', languages: ['Telugu'] })], OWN_BASE);
  const { agg } = backend({ own: ownAnswer(ownSide), vm: vmAnswer(sort(vmSide, { tmdbId: '1', type: 'movie' })) });
  const r = await agg();
  const tel = r.body.streams.map((s) => s.languages.includes('Telugu'));
  assert.deepEqual(tel, [...tel].sort((a, b) => Number(b) - Number(a)), 'a Telugu row after a non-Telugu one');
  assert.deepEqual(tel.slice(0, 2), [true, true]);
  assert.deepEqual(r.body.streams.map((s) => s.title), sort([...vmSide, ...ownSide], { tmdbId: '1', type: 'movie' }).map((s) => s.title));
});

test('a direct row that needs a Referer (webReferrer origin) is own: direct-origin, its proxy url for native HLS', async () => {
  // Vidout on its listed host: route direct, webReferrer origin, url = this host's proxy path.
  const own = forBrowser([raw('vidout', 5, { url: 'https://cdn.globalexportgoods.shop/v/5/master.m3u8', headers: { Referer: 'https://vidout.pages.dev/' } })], OWN_BASE);
  assert.equal(own[0].route.web, 'direct');
  assert.equal(own[0].route.webReferrer, 'origin');
  assert.ok(own[0].url.startsWith(`${OWN_BASE}/m3u8-proxy?`));
  assert.deepEqual(playRouteOf(own[0], OWN_BASE), { playRoute: 'direct-origin', vmProxy: 'native-hls' });
  const { agg } = backend({ own: ownAnswer(own), vm: vmAnswer(vmRows()) });
  const r = await agg();
  const vo = r.body.streams.filter((s) => s.provider === 'vidout');
  assert.deepEqual(vo.map((s) => [s.title, s.playRoute, s.vmProxy]), [['vidout 5', 'direct-origin', 'native-hls']]);
  assert.equal(vo[0].directUrl, 'https://cdn.globalexportgoods.shop/v/5/master.m3u8');
  // A Referer-needing file that is not HLS plays its proxy url on every web client (planPlayUrl).
  const file = forBrowser([raw('vidout', 6, { url: 'https://cdn.globalexportgoods.shop/v/6/a.mp4', type: 'mp4', container: 'mp4', headers: { Referer: 'https://vidout.pages.dev/' } })], OWN_BASE);
  assert.ok(file[0].url.startsWith(`${OWN_BASE}/ts-proxy?`));
  assert.deepEqual(playRouteOf(file[0], OWN_BASE), { playRoute: 'vm-proxy', vmProxy: 'always' });
  // A plain direct route (no Referer) plays direct.
  const plain = forBrowser([raw('gdmirror', 1, { url: 'https://bcdnt.hakunaymatata.com/f/1.mp4', type: 'mp4', headers: { 'User-Agent': 'x' } })], OWN_BASE);
  assert.equal(plain[0].route.web, 'direct');
  assert.deepEqual(playRouteOf(plain[0], OWN_BASE), { playRoute: 'direct', vmProxy: 'none' });
});

test('a direct row with an empty header object: same shape as the VM gives (no route), and the browser answer drops the empty headers', async () => {
  const shaped = forBrowser([raw('silverline', 3, { headers: {} })], OWN_BASE);
  // routeStreams leaves a row with no real headers as it is, on any host: no route, no directUrl.
  assert.deepEqual(shaped[0], raw('silverline', 3, { headers: {} }));
  assert.deepEqual(forBrowser([raw('silverline', 3, { headers: {} })], VM_BASE)[0], shaped[0]);
  const { agg } = backend({ own: ownAnswer(shaped), vm: vmAnswer(vmRows()) });
  const r = await agg();
  const sl = r.body.streams.filter((s) => s.provider === 'silverline');
  assert.deepEqual(sl.map((s) => s.title), ['silverline 3']);
  assert.ok(!('headers' in sl[0]) && !('route' in sl[0]) && !('directUrl' in sl[0]));
  assert.equal(sl[0].url, 'https://media.silverlinehub.org/silverline/3/master.m3u8');
});

// Per server: rows as this host makes them (real records, real routeStreams),
// and the play route each row gets. Upstream shapes follow each record's
// hostRoutes and proxyReason (lib/providers/records.json).
const PER_SERVER = {
  vidout: { row: { url: 'https://cdn.globalexportgoods.shop/v/1/master.m3u8', headers: { Referer: 'https://vidout.pages.dev/' } }, want: ['direct-origin', 'native-hls'] },
  cineverse: { row: { url: 'https://s36.silvercrestlaw.online/h/1/master.m3u8', headers: { Referer: 'https://cineverse.example/', 'User-Agent': 'x' } }, want: ['direct-origin', 'native-hls'] },
  hubcloud: { row: { url: 'https://cdn.neopulse.vip/h/1/master.m3u8', headers: { Referer: 'https://hdplay4u.net/' } }, want: ['vm-proxy', 'always'] },
  vidrift: { row: { url: 'https://orion.example/v/1/master.m3u8', headers: { Origin: 'https://vidrift.example' } }, want: ['vm-proxy', 'always'] },
  onetouchtv: { row: { url: 'https://akamai.example/o/1/master.m3u8', headers: { Referer: 'https://onetouchtv.example/' } }, want: ['vm-proxy', 'always'] },
};

for (const [id, { row, want }] of Object.entries(PER_SERVER)) {
  test(`${id}: rows found on this host carry a set play route (${want[0]}) and reach the browser from here`, async () => {
    const own = forBrowser([raw(id, 1, row)], OWN_BASE);
    const r0 = own[0];
    // The proxy url is this host's proxy path, carrying url and headers, no header token.
    const u = new URL(r0.url);
    assert.equal(u.origin, OWN_BASE);
    assert.equal(u.pathname, '/m3u8-proxy');
    assert.equal(u.searchParams.get('url'), row.url);
    assert.deepEqual(JSON.parse(u.searchParams.get('headers')), row.headers);
    assert.equal(u.searchParams.get('h'), null);
    assert.deepEqual(playRouteOf(r0, OWN_BASE), { playRoute: want[0], vmProxy: want[1] });
    // Treated as own (the set is the tag plan's call, tested above): own rows used, VM rows for it dropped.
    const vm = vmAnswer(forBrowser([raw(id, 'vm', row), raw('showsst', 1)], VM_BASE));
    const { agg } = backend({ ids: ['silverline', id], own: ownAnswer(own), vm });
    const r = await agg();
    const got = r.body.streams.filter((s) => s.provider === id);
    assert.deepEqual(got.map((s) => [s.title, s.playRoute, s.vmProxy]), [[`${id} 1`, ...want]]);
    assert.ok(!('headers' in got[0]));
    assert.match(r.headers['x-own-streams'], new RegExp(`own=${id};.*vm-proxy=${id}$`));
  });
}

// Late own servers (lead finding 2026-12-29: gdmirror 16.4 s past the 12 s budget on RRR).
// Review F8 (2026-12-29): the partial answer goes out at the request budget,
// as the VM's does; the client's full=1 follow-up collects the late server.
test('a late own server: the partial first answer goes out at once, settled servers named, no second run in the call', async () => {
  const first = ownAnswer(forBrowser([raw('silverline', 1)], OWN_BASE), { partial: true });
  first.body.providerTimings.vidout = null;
  const done = ownAnswer(forBrowser([raw('vidout', 2, { url: 'https://cdn.globalexportgoods.shop/v/2/master.m3u8', headers: { Referer: 'https://vidout.pages.dev/' } })], OWN_BASE));
  const { calls, agg, b } = backend({ own: (a) => (a.query.full === '1' ? done : first), vm: vmAnswer([]), gaps: [] });
  const r = await agg();
  assert.deepEqual(calls.own.map((a) => a.query.full || null), [null]);
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 1']);
  assert.equal(r.body.partial, true);
  assert.deepEqual(r.body.ownSettled, ['silverline']);
  assert.equal(calls.vm.length, 0);
  // The follow-up runs only the late server; the client keeps silverline from the first answer.
  const r2 = await b.handle({ segments: ['movie', '1'], query: { client: 'web', full: '1', settled: 'silverline' }, search: '?client=web&full=1&settled=silverline', host: 'web.example', protocol: 'https' });
  assert.deepEqual([...calls.own[1].only], ['vidout']);
  assert.deepEqual(r2.body.streams.map((s) => s.title), ['vidout 2']);
  assert.notEqual(r2.body.partial, true);
});

test('a partial own answer is not held: it stands, still partial', async () => {
  const first = ownAnswer(forBrowser([raw('silverline', 1)], OWN_BASE), { partial: true });
  const b = createOwnStreams({
    runOwnAggregate: async (a) => (a.query.full === '1' ? new Promise(() => {}) : first),
    runOwnProvider: async () => null, fetchVm: async () => vmAnswer([]),
    ownIds: () => new Set(['silverline', 'vidout']), gapIds: () => new Set(), sort, ownFinishMs: 60, log: () => {},
  });
  const t0 = Date.now();
  const r = await b.handle({ segments: ['movie', '1'], query: {}, search: '', host: 'web.example', protocol: 'https' });
  assert.ok(Date.now() - t0 < 1000);
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 1']);
  assert.equal(r.body.partial, true);
});

test('the client\'s full=1 and refresh=1 reach the own run once, as asked: no second run in the call', async () => {
  for (const q of [{ full: '1' }, { refresh: '1' }, { full: '1', refresh: '1' }]) {
    const answer = ownAnswer(forBrowser([raw('silverline', 1)], OWN_BASE), q.full ? {} : { partial: false });
    const { calls, b } = backend({ own: answer, vm: vmAnswer([]), gaps: [] });
    const search = `?${new URLSearchParams(q)}`;
    const r = await b.handle({ segments: ['movie', '1'], query: q, search, host: 'web.example', protocol: 'https' });
    assert.equal(calls.own.length, 1, JSON.stringify(q));
    assert.deepEqual(calls.own[0].query, q);
    assert.equal(r.body.streams.length, 1);
  }
  // A partial full=1 answer is not asked again (full=1 has no budget to finish).
  const { calls, b } = backend({ own: ownAnswer([], { partial: true }), vm: vmAnswer([]), gaps: [] });
  await b.handle({ segments: ['movie', '1'], query: { full: '1' }, search: '?full=1', host: 'web.example', protocol: 'https' });
  assert.equal(calls.own.length, 1);
});

// full=1 follow-up on a cold instance (lead request 2026-12-29). The player's
// merge matches provider + url + quality (web/lib/player/useResolve.js sameSource).
const sameSource = (a, b) => a.provider === b.provider && a.url === b.url && (a.quality || '') === (b.quality || '');
const signed = (n) => raw('silverline', 1, { url: `https://media.silverlinehub.org/silverline/1/master.m3u8?sig=${n}` });

test('settled own servers: named in the first answer, not run again on full=1, not listed twice', async () => {
  // First answer: silverline settled here, the VM side partial (a gap still running).
  let sig = 0;
  const own = (a) => ownAnswer(a.only.has('silverline') ? forBrowser([signed(++sig)], OWN_BASE) : []);
  const vm = (p) => vmAnswer(forBrowser([raw('showsst', 1), signed(99)], VM_BASE), p.includes('full=1') ? {} : { partial: true });
  const first = backend({ own, vm });
  const r1 = await first.agg();
  assert.deepEqual(r1.body.ownSettled, ['silverline']);
  const kept = r1.body.streams.find((s) => s.provider === 'silverline');

  // The duplicate, reproduced: an old follow-up (no settled=) on a cold instance runs silverline again.
  const cold = backend({ own, vm });
  const old = await cold.b.handle({ segments: ['movie', '1'], query: { client: 'web', full: '1' }, search: '?client=web&full=1', host: 'web.example', protocol: 'https' });
  const again = old.body.streams.find((s) => s.provider === 'silverline');
  assert.ok(!sameSource(kept, again), 'a re-signed url is a second row to the player');

  // The fix: settled=silverline. Not run, its rows (own and VM) left out, the client keeps the first ones.
  const fresh = backend({ own, vm });
  const r2 = await fresh.b.handle({ segments: ['movie', '1'], query: { client: 'web', full: '1', settled: 'silverline' },
    search: '?client=web&full=1&settled=silverline', host: 'web.example', protocol: 'https' });
  assert.ok(fresh.calls.own.every((a) => !a.only.has('silverline')), 'silverline ran again');
  assert.equal(r2.body.streams.filter((s) => s.provider === 'silverline').length, 0);
  assert.deepEqual(r2.body.ownSettledKept, ['silverline']);
  assert.deepEqual(r2.body.streams.map((s) => s.provider), ['showsst']);
  // The VM never sees the client's echo.
  assert.deepEqual(fresh.calls.vm, ['/api/streams/movie/1?client=web&full=1']);
  assert.match(r2.headers['x-own-streams'], /settled-kept=silverline$/);
});

test('settled: only own servers count; a partial answer settles the servers with rows, one that erred too (N6)', async () => {
  const { b, calls } = backend({ own: ownAnswer([]), vm: vmAnswer(forBrowser([raw('showsst', 1)], VM_BASE)) });
  const r = await b.handle({ segments: ['movie', '1'], query: { full: '1', settled: 'showsst,netmirror,../x' }, search: '?full=1&settled=showsst', host: 'web.example', protocol: 'https' });
  assert.deepEqual(r.body.streams.map((s) => s.provider), ['showsst']);
  assert.equal(r.body.ownSettledKept, undefined);
  assert.ok(calls.own[0].only.has('silverline'));
  // A partial own answer (review F7): the server that finished is settled.
  const p = createOwnStreams({ runOwnAggregate: async () => ownAnswer(forBrowser([raw('silverline', 1)], OWN_BASE), { partial: true }),
    runOwnProvider: async () => null, fetchVm: async () => vmAnswer([]), ownIds: () => new Set(['silverline', 'vidout']), gapIds: () => new Set(['showsst']), sort, log: () => {} });
  assert.deepEqual((await p.handle({ segments: ['movie', '1'], query: {}, search: '' })).body.ownSettled, ['silverline']);
  const erred = backend({ own: ownAnswer(forBrowser([raw('silverline', 1)], OWN_BASE), { providerErrors: ['silverline'] }), vm: vmAnswer([]) });
  // Its rows are listed, so a re-run would only re-sign them into second rows (review N6).
  assert.deepEqual((await erred.agg()).body.ownSettled, ['silverline']);
});

test('every own server settled and no gap: the full=1 follow-up runs nothing', async () => {
  const { b, calls } = backend({ own: ownAnswer([]), vm: vmAnswer([]), ids: ['silverline'], gaps: [] });
  const r = await b.handle({ segments: ['movie', '1'], query: { full: '1', settled: 'silverline' }, search: '?full=1&settled=silverline', host: 'web.example', protocol: 'https' });
  assert.equal(r.status, 200);
  assert.equal(calls.own.length + calls.vm.length, 0);
  assert.deepEqual(r.body.ownSettledKept, ['silverline']);
  assert.deepEqual(r.body.streams, []);
});

// __tagsUnread (lead request 2026-12-29): an in-call read ended with no tag
// where the VM would have used ffprobe.
test('a server with a tags-unread row takes the VM rows; the marker never reaches the browser', async () => {
  const own = forBrowser([raw('silverline', 1), raw('vidout', 4, { languages: [], __tagsUnread: 'mp4 box not read' })], OWN_BASE);
  const vmSide = forBrowser([raw('vidout', 'vm', { languages: ['Telugu'] }), raw('showsst', 1)], VM_BASE);
  const { agg } = backend({ own: ownAnswer(own), vm: vmAnswer(vmSide), gaps: [] });
  const r = await agg();
  assert.deepEqual(r.body.streams.filter((s) => s.provider === 'vidout').map((s) => s.title), ['vidout vm']);
  assert.deepEqual(r.body.streams.filter((s) => s.provider === 'silverline').map((s) => s.title), ['silverline 1']);
  assert.match(r.headers['x-own-streams'], /tags-unread=1$/);
  assert.ok(r.body.streams.every((s) => !('__tagsUnread' in s)));
  assert.ok(!(r.body.ownSettled || []).includes('vidout'));
});

test('tags-unread and the VM down: own rows kept, language unknown, marker stripped', async () => {
  const own = forBrowser([raw('vidout', 4, { languages: [], __tagsUnread: 'mp4 box not read' })], OWN_BASE);
  const { agg } = backend({ own: ownAnswer(own), vm: () => { throw new Error('ECONNREFUSED'); }, gaps: [] });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => [s.title, s.languages]), [['vidout 4', []]]);
  assert.ok(!('__tagsUnread' in r.body.streams[0]));
  assert.match(r.headers['x-own-streams'], /vm=down;tags-unread=1$/);
  // A VM answer never carries the marker: the VM's forHttp takes it off
  // (test/webOwnStreamsMarker.test.js), so this host does not strip it again.
});

test('per-provider: a tags-unread row sends the server to the VM; VM down keeps the own row unmarked', async () => {
  const marked = { status: 200, headers: {}, body: { success: true, streams: forBrowser([raw('silverline', 4, { __tagsUnread: 'x' })], OWN_BASE) } };
  const ok = backend({ ownProvider: marked, vm: vmAnswer(forBrowser([raw('silverline', 5)], VM_BASE)) });
  let r = await ok.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 5']);
  assert.match(r.headers['x-own-streams'], /tags-unread=1/);
  const down = backend({ ownProvider: marked, vm: () => { throw new Error('down'); } });
  r = await down.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 4']);
  assert.ok(!('__tagsUnread' in r.body.streams[0]));
});

test('per-provider: a partial own set (a source still running at the call end) keeps its rows; the VM fills in, or the answer stays partial', async () => {
  const partialOwn = { status: 200, headers: {}, body: { success: true, provider: 'silverline', providerError: 'silverline: some sources were unavailable',
    streams: forBrowser([raw('silverline', 4), raw('silverline', 6, { languages: ['Telugu'], quality: '720p' })], OWN_BASE) } };
  // VM up: own rows stand, a VM row the own set lacks (another quality) is added; the VM's complete answer clears the mark.
  const up = backend({ ownProvider: partialOwn, vm: vmAnswer(forBrowser([raw('silverline', 4), raw('silverline', 7, { quality: '480p' })], VM_BASE)) });
  let r = await up.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 4', 'silverline 6', 'silverline 7']);
  assert.equal(r.body.providerError, undefined);
  assert.equal(r.body.count, 3);
  // VM partial too: the mark stays and the answer is not cached.
  const both = backend({ ownProvider: partialOwn, vm: vmAnswer(forBrowser([raw('silverline', 4)], VM_BASE), { providerError: 'vm partial' }) });
  r = await both.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 4', 'silverline 6']);
  assert.equal(r.body.providerError, 'vm partial');
  assert.equal(r.headers['cache-control'], 'no-store');
  // VM down: the own rows are listed and the answer says it is partial.
  const down = backend({ ownProvider: partialOwn, vm: () => { throw new Error('down'); } });
  r = await down.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 4', 'silverline 6']);
  assert.match(r.body.providerError, /some sources were unavailable/);
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('a url this host built for a route that holds its state in the url plays from the VM; the switch-on build rewrites that path', () => {
  const { STATELESS_OWN_PATHS } = require('../lib/web/ownStreams');
  const row = (url) => ({ provider: 'x', url, type: 'hls' });
  assert.deepEqual(playRouteOf(row(`${OWN_BASE}/mm/hls/7/master.m3u8?s=abc&e=1`), OWN_BASE), { playRoute: 'vm-route', vmProxy: 'always' });
  // Any other url built here needs this host's memory: not playable from here.
  assert.equal(playRouteOf(row(`${OWN_BASE}/hybrid/abc/master.m3u8`), OWN_BASE), null);
  const cfg = require('fs').readFileSync(require.resolve('../web/next.config.mjs'), 'utf8');
  const on = cfg.slice(cfg.indexOf('if (!OWN_STREAMS) return list;'));
  for (const p of STATELESS_OWN_PATHS) assert.ok(on.includes(`source: '${p}:path*'`), `no switch-on rewrite for ${p}`);
});

test('per-provider, VM down: a row that does not play from here is left out and the answer says it is partial', async () => {
  const mixed = { status: 200, headers: {}, body: { success: true, provider: 'silverline',
    streams: [...forBrowser([raw('silverline', 4)], OWN_BASE), { ...raw('silverline', 5), url: `${OWN_BASE}/hybrid/x/master.m3u8` }] } };
  const down = backend({ ownProvider: mixed, vm: () => { throw new Error('down'); } });
  const r = await down.b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '', host: 'web.example', protocol: 'https' });
  assert.deepEqual(r.body.streams.map((s) => s.title), ['silverline 4']);
  assert.match(r.body.providerError, /1 row\(s\) need our server/);
});
