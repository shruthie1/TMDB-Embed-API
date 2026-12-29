'use strict';
// The web's own backend end to end in process: the real apiServer aggregate
// (lib/pipeline/streamsRoutes.js) limited to the own set, merged with a stub VM
// on 127.0.0.1. Fake providers; no outbound request.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

function stub(rel, exports) {
  const id = require.resolve(path.join(__dirname, '..', rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const calls = {};
const row = (provider, n, extra = {}) => ({ provider, name: provider, title: `${provider} ${n}`, quality: '1080p',
  url: `https://media.silverlinehub.org/${provider}/${n}/master.m3u8`, type: 'hls', languages: ['Telugu'], ...extra });
const ROWS = {
  silverline: () => [row('silverline', 1, { headers: { Referer: 'https://silverline.example/' } }), row('silverline', 2, { headers: {} })],
  gdmirror: () => [row('gdmirror', 1, { url: 'https://not-listed.example/v/1/index.m3u8', headers: { Referer: 'https://gd.example/' } })],
  showsst: () => [row('showsst', 1)],
  vidout: () => [row('vidout', 1, { url: 'https://cdn.globalexportgoods.shop/v/1/master.m3u8', headers: { Referer: 'https://vidout.pages.dev/' } })],
  cineverse: () => [row('cineverse', 1, { url: 'https://s36.silvercrestlaw.online/h/1/master.m3u8', headers: { Referer: 'https://cineverse.example/' } })],
  hubcloud: () => [row('hubcloud', 1, { url: 'https://cdn.neopulse.vip/h/1/master.m3u8', headers: { Referer: 'https://hdplay4u.net/' } })],
  vidrift: () => [row('vidrift', 1, { url: 'https://orion.example/v/1/master.m3u8', headers: { Origin: 'https://vidrift.example' } })],
  onetouchtv: () => [row('onetouchtv', 1, { url: 'https://akamai.example/o/1/master.m3u8', headers: { Referer: 'https://onetouchtv.example/' } })],
  netmirror: () => [row('netmirror', 1)],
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
process.env.PRIMARY_PROVIDERS = '';

const app = require('../apiServer');
const { callRoute } = require('../lib/pipeline/callRoute');
const { createOwnStreams, createVmFetch, ownServerIds, vmGapIds } = require('../lib/web/ownStreams');
const routes = app.locals.streamsRoutes;

// The stub VM: answers every aggregate with one row per server, as the VM would.
const vmHits = [];
// The VM's proxy url carries the upstream headers (`&headers=`), here the same ones the own row
// sends: another file that is the same for the viewer (mergeServer sameForViewer drops it).
const VM_PROXIED = (p) => ({ url: `https://vm.example/m3u8-proxy?url=x&headers=${encodeURIComponent(JSON.stringify(ROWS[p]()[0].headers || {}))}`,
  route: { web: 'proxy', apk: 'direct' } });
const vmRows = [row('silverline', 'vm'), row('gdmirror', 'vm', VM_PROXIED('gdmirror')), row('showsst', 'vm'),
  ...['vidout', 'cineverse', 'hubcloud', 'vidrift', 'onetouchtv'].map((p) => row(p, 'vm', VM_PROXIED(p)))];
const vm = http.createServer((req, res) => {
  vmHits.push(req.url);
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'private, max-age=60');
  res.end(JSON.stringify({ success: true, tmdbId: '7', count: vmRows.length, providerTimings: Object.fromEntries(vmRows.map((x) => [x.provider, 1])), streams: vmRows }));
});
let vmBase;
const ready = new Promise((r) => vm.listen(0, '127.0.0.1', () => { vmBase = `http://127.0.0.1:${vm.address().port}`; r(); }));
after(() => vm.close());

function own(origin) {
  return createOwnStreams({
    runOwnAggregate: ({ params, query, host, protocol, only }) => callRoute(routes.aggregate, { params, query, host, protocol }, { only }),
    runOwnProvider: ({ params, query, host, protocol }) => callRoute(routes.provider, { params, query, host, protocol }),
    fetchVm: createVmFetch({ origin, timeoutMs: 2000 }),
    ownIds: () => ownServerIds(),
    gapIds: () => vmGapIds(),
    sort: routes.sortStreamsCanonically,
    log: () => {},
  });
}

// What each server's rows play by on the web (lib/web/ownStreams.js playRouteOf).
const WANT = { silverline: 'direct', gdmirror: 'vm-proxy', vidout: 'direct-origin', cineverse: 'direct-origin',
  hubcloud: 'vm-proxy', vidrift: 'vm-proxy', onetouchtv: 'vm-proxy' };

test('the real aggregate finds every own server here, each row with its play route; NetMirror is not run here', async () => {
  await ready;
  const ownSet = ownServerIds();
  const r = await own(vmBase).handle({ segments: ['movie', '7'], query: { client: 'web', refresh: '1' }, search: '?client=web&refresh=1', host: 'web.example', protocol: 'https' });
  assert.equal(r.status, 200);
  assert.equal(calls.netmirror, undefined);
  // A server the tag plan keeps on the VM is not run here.
  assert.equal(calls.showsst, ownSet.has('showsst') ? 1 : undefined);
  // An empty header object (a direct row) does not reach the browser.
  assert.deepEqual(r.body.streams.filter((s) => s.provider === 'silverline').map((s) => 'headers' in s), [false, false]);
  assert.deepEqual(vmHits, ['/api/streams/movie/7?client=web&refresh=1']);
  const by = (p) => r.body.streams.filter((s) => s.provider === p);
  for (const [p, route] of Object.entries(WANT)) {
    if (!ownSet.has(p)) {
      // Not found here (the tag plan says a row or tag is lost): the VM's row, not run here.
      assert.equal(calls[p], undefined, `${p} ran here`);
      assert.deepEqual(by(p).map((s) => s.title), [`${p} vm`]);
      continue;
    }
    assert.equal(calls[p], 1, `${p} not run here`);
    const rows = by(p);
    assert.ok(rows.length >= 1, `${p}: no rows`);
    for (const s of rows) {
      assert.ok(!String(s.title).endsWith(' vm'), `${p}: a VM row`);
      assert.equal(s.playRoute, route, `${p} ${s.title}`);
      if (route !== 'direct') assert.ok(s.url.startsWith('https://web.example/m3u8-proxy?'), `${p}: ${s.url}`);
    }
  }
  for (const p of ['vidout', 'cineverse', 'hubcloud', 'vidrift']) assert.ok(ownSet.has(p), `${p} not own`);
  assert.deepEqual(by('showsst').map((s) => s.title), [ownSet.has('showsst') ? 'showsst 1' : 'showsst vm']);
  for (const s of r.body.streams) assert.ok(!('headers' in s) && !('__noProxy' in s));
  const sl = by('silverline')[0];
  assert.equal(sl.route.web, 'direct');
  assert.equal(sl.directUrl, 'https://media.silverlinehub.org/silverline/1/master.m3u8');
  assert.match(r.headers['x-own-streams'], /vm-proxy=.*hubcloud/);
});

test('VM unreachable: the real own rows are still listed', async () => {
  const r = await own('http://127.0.0.1:9').handle({ segments: ['movie', '8'], query: { client: 'web' }, search: '?client=web', host: 'web.example', protocol: 'https' });
  assert.equal(r.status, 200);
  assert.equal(r.body.partial, true);
  const want = ['silverline', 'silverline', ...[...Object.keys(WANT), 'showsst'].filter((p) => p !== 'silverline' && ownServerIds().has(p))].sort();
  assert.deepEqual(r.body.streams.map((s) => s.provider).sort(), want);
  assert.equal(calls.netmirror, undefined);
});

// Recheck N1 (X1): the web host signs segment limits with SEGMENT_WAIT_KEY only,
// never with a key from the session secret. Last in this file: forWebHost sets
// process-wide tag and signing state.
test('forWebHost signs segment limits with the setting key only', () => {
  const auth = require('../utils/auth');
  const orig = auth.hmacKey;
  const prev = process.env.SEGMENT_WAIT_KEY;
  let asked = 0;
  auth.hmacKey = (...a) => { asked += 1; return orig(...a); };
  delete process.env.SEGMENT_WAIT_KEY;
  const warn = console.warn;
  console.warn = () => {};
  try {
    require('../lib/web/ownHost').forWebHost({ apiOrigin: 'http://127.0.0.1:9', hostConfig: { refresh: async () => {}, current: () => ({}) } });
    const token = require('../lib/routing/segmentWait').signWait(20000, 'https://a.example/x');
    const sessionSig = require('node:crypto').createHmac('sha256', orig('proxy-segment-wait/v1')).update('20000|a.example').digest('base64url').slice(0, 22);
    assert.match(token, /^20000\./);
    assert.notEqual(token, `20000.${sessionSig}`, 'the session-secret key signed on the web host');
    assert.equal(asked, 0, 'the web host read the session-secret key');
  } finally {
    auth.hmacKey = orig;
    console.warn = warn;
    if (prev === undefined) delete process.env.SEGMENT_WAIT_KEY; else process.env.SEGMENT_WAIT_KEY = prev;
  }
});
