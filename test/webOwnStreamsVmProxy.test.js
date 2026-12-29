'use strict';
// Offline proof: a proxied row made on the web host plays on the VM proxy.
//
// The own host builds a row's url as `<web host>/m3u8-proxy?url=..&headers=..`
// (routeStreams + processStreamsForProxy). web/next.config.mjs rewrites
// /m3u8-proxy and /ts-proxy to the VM. Here:
//   - the upstream is a local fixture that answers 403 unless the row's Referer comes;
//   - the VM is a separate node process running proxy/proxyServer.js
//     createProxyRoutes and the /hybrid/pair route: no memory shared with the
//     host that made the row (no header registry, no header tokens, own secret);
//   - the web host is a local forwarder that passes /m3u8-proxy and /ts-proxy
//     to the VM unchanged, as the Next rewrite does.
// No request leaves 127.0.0.1.
process.env.SEGMENT_WAIT_KEY = 'web-host-test-secret-0123456789abcdef-own';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { routeStreams } = require('../lib/routing/providerRoutes');
const { processStreamsForProxy } = require('../proxy/proxyServer');
const { playRouteOf } = require('../lib/web/ownStreams');

const ROOT = path.join(__dirname, '..');
const REFERER = 'https://gate.example/';
const seen = [];
const SEG = Buffer.alloc(188 * 40, 0x47);
const FILE = Buffer.alloc(64 * 1024, 7);

// The upstream: every path needs the Referer, like a Referer-gated CDN.
const upstream = http.createServer((req, res) => {
  seen.push({ path: req.url.split('?')[0], referer: req.headers.referer || null });
  if (req.headers.referer !== REFERER) { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('no referer'); }
  const p = req.url.split('?')[0];
  if (p === '/h/master.m3u8') {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
    return res.end('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",DEFAULT=YES,URI="a/index.m3u8"\n'
      + '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="a"\nv/index.m3u8\n');
  }
  if (p === '/h/v/index.m3u8' || p === '/h/a/index.m3u8') {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
    return res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.0,\nseg0.ts\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n');
  }
  if (/\/seg\d\.ts$/.test(p)) { res.writeHead(200, { 'content-type': 'video/MP2T', 'content-length': String(SEG.length) }); return res.end(SEG); }
  if (p === '/f/a.mp4') {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), FILE.length - 1) : FILE.length - 1;
    res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1),
      ...(m ? { 'content-range': `bytes ${start}-${end}/${FILE.length}` } : {}) });
    return res.end(FILE.subarray(start, end + 1));
  }
  res.writeHead(404); res.end();
});

// The VM: a separate process. Prints its port, then its log on stdout.
const VM_CODE = `
const addressGuard = require('./lib/net/addressGuard');
addressGuard._setAllowForTests(addressGuard.isLoopback);
const express = require('express');
const { createProxyRoutes } = require('./proxy/proxyServer');
const hybridRoutes = require('./lib/media/hybridRoutes');
const app = express();
app.use(express.json());
createProxyRoutes(app);
hybridRoutes.registerHybridRoutes(app);
hybridRoutes.registerPairRoute(app);
const s = app.listen(0, '127.0.0.1', () => console.log('PORT ' + s.address().port));
`;

function startVm(secret) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', './test/helpers/noNetwork.js', '-e', VM_CODE], {
      cwd: ROOT,
      env: { ...process.env, SEGMENT_WAIT_KEY: secret, NODE_TEST_CONTEXT: '',
        PROXY_HEADER_TOKENS_FILE: path.join(os.tmpdir(), `own-vm-tokens-${process.pid}-${Date.now()}.json`) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (b) => {
      log += b;
      const m = /PORT (\d+)/.exec(log);
      if (m && !child.port) { child.port = Number(m[1]); resolve(child); }
    });
    child.stderr.on('data', (b) => { log += b; });
    child.log = () => log;
    child.on('exit', (code) => { if (!child.port) reject(new Error(`VM exited ${code}: ${log}`)); });
  });
}

// The web host: passes the rewritten paths to the VM as they are (Next external rewrite).
function startWebHost(vmPort) {
  const server = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (!['/m3u8-proxy', '/ts-proxy', '/hybrid/pair'].includes(p) && !p.startsWith('/hybrid/')) { res.writeHead(404); return res.end(); }
    const fwd = http.request({ host: '127.0.0.1', port: vmPort, path: req.url, method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${vmPort}`, 'x-forwarded-host': req.headers.host } }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    req.pipe(fwd);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

let up; let vm; let vmSame; let web; let webSame;
before(async () => {
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  up = `http://127.0.0.1:${upstream.address().port}`;
  // The VM has its own secret (the usual case), and a second VM shares the web host's.
  [vm, vmSame] = await Promise.all([startVm('vm-host-test-secret-fedcba9876543210-vm'), startVm(process.env.SEGMENT_WAIT_KEY)]);
  [web, webSame] = await Promise.all([startWebHost(vm.port), startWebHost(vmSame.port)]);
});
after(() => {
  for (const c of [vm, vmSame]) if (c) c.kill();
  for (const s of [web, webSame]) if (s) s.close();
  upstream.close();
});

const webBase = (s) => `http://127.0.0.1:${s.address().port}`;
// Rows as the own host makes them for the browser.
const ownRows = (rows, base) => routeStreams(rows, base, { enableProxy: false, processStreamsForProxy, rememberStreams: () => {} });
const row = (provider, url, extra = {}) => ({ provider, name: provider, title: `${provider} 1`, quality: '720p', url, headers: { Referer: REFERER }, ...extra });
const lines = (text) => text.split('\n').filter((l) => l && !l.startsWith('#'));

test('control: the fixture refuses a request without the Referer, also through the VM proxy', async () => {
  // Its own url: the VM proxy remembers a refused url as dead for a while.
  const bare = await fetch(`${up}/h/master.m3u8?control=1`);
  assert.equal(bare.status, 403);
  const viaVm = await fetch(`http://127.0.0.1:${vm.port}/m3u8-proxy?url=${encodeURIComponent(`${up}/h/master.m3u8?control=1`)}`);
  assert.equal(viaVm.status, 403);
});

test('an own-host HLS row (vm-proxy) plays on the VM proxy: master, variant and segment, Referer sent each time', async () => {
  const base = webBase(web);
  const [r0] = ownRows([row('hubcloud', `${up}/h/master.m3u8`)], base);
  assert.deepEqual(playRouteOf(r0, base), { playRoute: 'vm-proxy', vmProxy: 'always' });
  assert.ok(r0.url.startsWith(`${base}/m3u8-proxy?`));
  assert.equal(new URL(r0.url).searchParams.get('h'), null, 'no header token on the row');
  const from = seen.length;
  const master = await fetch(r0.url);
  assert.equal(master.status, 200);
  const mText = await master.text();
  const variant = lines(mText)[0];
  assert.match(variant, /\/m3u8-proxy\?/);
  const audioUri = /URI="([^"]+)"/.exec(mText)[1];
  assert.match(audioUri, /\/m3u8-proxy\?/);
  const vText = await (await fetch(variant)).text();
  const segUrl = lines(vText)[0];
  // Segment lines carry a header token the VM itself made.
  assert.match(segUrl, /\/ts-proxy\?url=.*&h=[A-Za-z0-9_-]+&seg=1/);
  const seg = await fetch(segUrl);
  assert.equal(seg.status, 200);
  assert.equal(Buffer.from(await seg.arrayBuffer()).length, SEG.length);
  const hits = seen.slice(from);
  // The VM may read ahead (seg1); the first three are the player's own requests.
  assert.deepEqual(hits.slice(0, 3).map((h) => h.path), ['/h/master.m3u8', '/h/v/index.m3u8', '/h/v/seg0.ts']);
  assert.ok(hits.every((h) => h.referer === REFERER));
});

test('a Referer-needing file row (direct-origin host, not HLS) plays its own-host proxy url on the VM proxy with ranges', async () => {
  const base = webBase(web);
  const [r0] = ownRows([row('vidout', `${up}/f/a.mp4`, { type: 'mp4', container: 'mp4' })], base);
  assert.ok(r0.url.startsWith(`${base}/ts-proxy?`));
  assert.deepEqual(playRouteOf(r0, base), { playRoute: 'vm-proxy', vmProxy: 'always' });
  const res = await fetch(r0.url, { headers: { range: 'bytes=1000-1999' } });
  assert.equal(res.status, 206);
  const got = Buffer.from(await res.arrayBuffer());
  assert.equal(got.length, 1000);
  assert.ok(got.equals(FILE.subarray(1000, 2000)));
  assert.equal(seen.at(-1).referer, REFERER);
});

test('a signed segment limit (record segmentTimeoutMs) made on the web host: refused by a VM with another secret, carried by one with the same', async () => {
  const mk = (server) => ownRows([row('onetouchtv', `${up}/h/master.m3u8`)], webBase(server))[0];
  const own = mk(web);
  assert.match(own.url, /&wait=35000\.[A-Za-z0-9_-]{22}/);
  assert.equal(own.route.segmentTimeoutMs, 35000);
  // Another secret: the master still plays (200) but the VM drops the limit and uses its base timeouts.
  const a = await fetch(own.url);
  assert.equal(a.status, 200);
  assert.ok(!/wait=/.test(await a.text()), 'a forged-looking wait went on');
  assert.match(vm.log(), /segment wait value refused/);
  // Same secret on both hosts: the limit goes on to every rewritten line.
  const b = await fetch(mk(webSame).url);
  assert.equal(b.status, 200);
  assert.ok(lines(await b.text()).every((l) => /&wait=35000\./.test(l)));
});

test('/hybrid/pair on the VM fills an own-made row\'s headers from its proxy url (the VM header registry has no entry)', async () => {
  const base = webBase(web);
  const [v] = ownRows([row('hubcloud', `${up}/h/master.m3u8`)], base);
  const [a] = ownRows([row('vidrift', `${up}/h/master.m3u8?a=1`)], base);
  // The browser posts masterUrl (the row's url) only, never headers (web/lib/backend.js pairSources).
  const from = seen.length;
  const res = await fetch(`${base}/hybrid/pair`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ video: { url: v.url, provider: 'hubcloud', quality: '720p' }, audio: { url: a.url, provider: 'vidrift', quality: '720p' } }) });
  const answer = await res.json();
  assert.equal(res.status, 200, JSON.stringify(answer));
  // The pair was built: the VM read both masters from the gated upstream, so it sent the Referer.
  assert.match(answer.url, /\/hybrid\/[0-9a-f]+\/master\.m3u8$/);
  assert.deepEqual(answer.codecs, { video: ['avc1.64001f'], audio: 'mp4a.40.2' });
  const hits = seen.slice(from);
  assert.ok(hits.some((h) => h.path === '/h/master.m3u8'), 'the VM never read the masters');
  assert.ok(hits.every((h) => h.referer === REFERER), `a bare upstream request: ${JSON.stringify(hits)}`);
  // And the hybrid master it returned is served by the VM.
  const hm = await fetch(answer.url);
  assert.equal(hm.status, 200);
  assert.match(vm.log(), /url was proxied; unwrapped to upstream, headers from wrapper/);
});
