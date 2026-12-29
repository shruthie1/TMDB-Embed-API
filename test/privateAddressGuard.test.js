'use strict';
// Every route that fetches a caller-supplied URL refuses private, loopback,
// link-local and other non-public addresses: on the first request, after a
// redirect, and on every new connection (lib/net/addressGuard.js).
//
// Measured on the live server 2026-12-25: /ts-proxy and /sub-proxy returned
// the VM's own http://127.0.0.1:8787/api/health to anyone.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const guard = require('../lib/net/addressGuard');
const { createProxyRoutes, onUpstreamStatus } = require('../proxy/proxyServer');
const { registerRebaseRoute, registerPairRoute } = require('../lib/media/hybridRoutes');
const { registerCastRoutes } = require('../lib/media/castRoutes');

const PLAYLIST = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nseg0.ts\n#EXT-X-ENDLIST\n';

function listen(server, host, port = 0) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address().port));
    });
}

// A stand-in for an internal service: it must never see a request.
function secretServer() {
    const s = http.createServer((req, res) => {
        s.hits += 1;
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(req.url.includes('m3u8') ? PLAYLIST : 'SECRET');
    });
    s.hits = 0;
    return s;
}

let dir, app, appServer, base, secret4, secretPort, secret6, secret6Port, ownHealthHits = 0;

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addrguard-'));
    app = express();
    app.use(express.json());
    app.get('/api/health', (req, res) => { ownHealthHits += 1; res.json({ ok: true }); });
    app.get('/showsst/m/own.m3u8', (req, res) => res.type('application/vnd.apple.mpegurl').send(PLAYLIST));
    app.get('/media/inline/fx-own~movie-1-s1.m3u8', (req, res) => res.type('application/vnd.apple.mpegurl').send(PLAYLIST));
    createProxyRoutes(app);
    registerRebaseRoute(app);
    registerPairRoute(app);
    registerCastRoutes(app, {
        storePath: path.join(dir, 'cast.json'), keepaliveMs: 0,
        tmdb: { getDetails: async () => ({ runtime: 120 }) },
    });
    appServer = http.createServer(app);
    const port = await listen(appServer, '127.0.0.1');
    base = `http://127.0.0.1:${port}`;
    guard.setOwnPort(port);
    secret4 = secretServer();
    secretPort = await listen(secret4, '127.0.0.1');
    secret6 = secretServer();
    secret6Port = await listen(secret6, '::1').catch(() => null);
});

after(async () => {
    for (const s of [appServer, secret4, secret6]) {
        if (s && s.listening) { s.closeAllConnections?.(); await new Promise((r) => s.close(r)); }
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
    guard._setAllowForTests(null);
    guard._setLookupForTests(null);
});

async function get(p) {
    const r = await fetch(`${base}${p}`);
    return { status: r.status, text: await r.text() };
}
async function post(p, body) {
    const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
}
const q = encodeURIComponent;

// Every route that fetches a caller URL, as (url) => response.
const ROUTES = {
    'GET /ts-proxy': (u) => get(`/ts-proxy?url=${q(u)}`),
    'GET /m3u8-proxy': (u) => get(`/m3u8-proxy?url=${q(u)}`),
    'GET /sub-proxy': (u) => get(`/sub-proxy?url=${q(u)}`),
    'GET /pts-rebase': (u) => get(`/pts-rebase?url=${q(u)}&pts=1.5`),
    'POST /hybrid/pair': (u) => post('/hybrid/pair', { video: { url: u, provider: 'X' }, audio: { url: u, provider: 'Y' } }),
    'POST /cast': (u) => post('/cast', { url: u }),
    'POST /cast pair': (u) => post('/cast', { pair: { video: { url: u }, audio: { url: u } } }),
};

function loopbackForms() {
    const p = secretPort;
    const forms = [
        `http://127.0.0.1:${p}/secret.m3u8`,
        `http://localhost:${p}/secret.m3u8`,
        `http://2130706433:${p}/secret.m3u8`,
        `http://0x7f000001:${p}/secret.m3u8`,
        `http://0.0.0.0:${p}/secret.m3u8`,
        `http://[::ffff:127.0.0.1]:${p}/secret.m3u8`,
        `http://127.1:${p}/secret.m3u8`,
    ];
    if (secret6Port) forms.push(`http://[::1]:${secret6Port}/secret.m3u8`);
    return forms;
}

test('address classification', () => {
    for (const ip of ['127.0.0.1', '127.9.9.9', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254',
        '100.64.0.1', '0.0.0.0', '255.255.255.255', '224.0.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1',
        '::ffff:10.0.0.1', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1', '64:ff9b::7f00:1',
        '[::1]', 'not-an-ip', '']) {
        assert.equal(guard.isPublicAddress(ip), false, ip);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700::1111', '::ffff:8.8.8.8', '[2a00:1450::1]']) {
        assert.equal(guard.isPublicAddress(ip), true, ip);
    }
});

test('the test-only allowance is off by default', () => {
    assert.equal(guard.isPublicAddress('127.0.0.1'), false);
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'net', 'addressGuard.js'), 'utf8');
    assert.doesNotMatch(src, /process\.env\.[A-Z_]*(ALLOW|TEST)/, 'the allowance is never read from the environment');
});

test('every route refuses every loopback form with 403, and the target sees nothing', async () => {
    const before4 = secret4.hits; const before6 = secret6.hits;
    for (const [name, call] of Object.entries(ROUTES)) {
        for (const u of loopbackForms()) {
            const r = await call(u);
            assert.equal(r.status, 403, `${name} ${u} -> ${r.status} ${r.text.slice(0, 80)}`);
            assert.deepEqual(JSON.parse(r.text), { error: 'address not allowed' }, `${name} ${u}`);
        }
    }
    assert.equal(secret4.hits - before4, 0, 'loopback service was reached');
    assert.equal(secret6.hits - before6, 0, 'IPv6 loopback service was reached');
});

test('private and link-local literals are refused before any connection', async () => {
    for (const u of ['http://10.255.255.1/x.m3u8', 'http://169.254.169.254/latest/meta-data/', 'http://192.168.0.1/x',
        'http://[fe80::1]/x', 'http://[fd00::1]/x']) {
        for (const name of ['GET /ts-proxy', 'GET /m3u8-proxy', 'GET /sub-proxy', 'GET /pts-rebase']) {
            const r = await ROUTES[name](u);
            assert.equal(r.status, 403, `${name} ${u}`);
        }
    }
});

test('a public name that resolves to a private address is refused', async () => {
    guard._setLookupForTests((host, opts, cb) => {
        if (host !== 'cdn.public.test') return cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
        return opts.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
    });
    const before4 = secret4.hits;
    for (const [name, call] of Object.entries(ROUTES)) {
        const r = await call(`http://cdn.public.test:${secretPort}/secret.m3u8`);
        assert.equal(r.status, 403, `${name} -> ${r.status} ${r.text.slice(0, 80)}`);
    }
    assert.equal(secret4.hits - before4, 0);
});

test('a public URL that redirects to a private one is refused at the redirect', async (t) => {
    if (!secret6Port) return t.skip('no IPv6 loopback');
    // 127.0.0.1 stands in for a public host here; ::1 stays private.
    guard._setAllowForTests((ip) => ip === '127.0.0.1');
    const pub = http.createServer((req, res) => {
        res.writeHead(302, { Location: `http://[::1]:${secret6Port}/secret.m3u8` });
        res.end();
    });
    const port = await listen(pub, '127.0.0.1');
    const before6 = secret6.hits;
    try {
        for (const name of ['GET /ts-proxy', 'GET /m3u8-proxy', 'GET /sub-proxy', 'GET /pts-rebase']) {
            const r = await ROUTES[name](`http://127.0.0.1:${port}/r.m3u8`);
            assert.equal(r.status, 403, `${name} -> ${r.status} ${r.text.slice(0, 80)}`);
        }
        for (const name of ['POST /hybrid/pair', 'POST /cast']) {
            await ROUTES[name](`http://127.0.0.1:${port}/r.m3u8`);
        }
        assert.equal(secret6.hits - before6, 0, 'the redirect target was reached');
    } finally {
        pub.closeAllConnections?.();
        await new Promise((r) => pub.close(r));
    }
});

test('DNS rebinding: every new connection is checked, not only the first lookup', async (t) => {
    if (!secret6Port) return t.skip('no IPv6 loopback');
    guard._setAllowForTests((ip) => ip === '127.0.0.1');
    let calls = 0;
    const pub = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/vtt', Connection: 'close' });
        res.end('WEBVTT\n');
    });
    const port = await listen(pub, '127.0.0.1');
    const s6 = secretServer();
    const ok6 = await listen(s6, '::1', port).then(() => true, () => false);
    guard._setLookupForTests((host, opts, cb) => {
        calls += 1;
        const [address, family] = calls === 1 ? ['127.0.0.1', 4] : ['::1', 6];
        return opts.all ? cb(null, [{ address, family }]) : cb(null, address, family);
    });
    try {
        const u = `http://rebind.public.test:${port}/subs.vtt`;
        const first = await ROUTES['GET /sub-proxy'](u);
        assert.equal(first.status, 200);
        const second = await ROUTES['GET /sub-proxy'](u);
        assert.equal(second.status, 403);
        if (ok6) assert.equal(s6.hits, 0);
    } finally {
        for (const s of [pub, s6]) if (s.listening) { s.closeAllConnections?.(); await new Promise((r) => s.close(r)); }
    }
});

test('a guarded agent refuses an IP literal before connecting (Node skips lookup for literals)', async () => {
    const nodeFetch = require('node-fetch');
    const agent = guard.guardedAgent(http.Agent, { keepAlive: true });
    const before4 = secret4.hits;
    await assert.rejects(nodeFetch(`http://127.0.0.1:${secretPort}/x`, { agent }), (e) => guard.isRefusal(e));
    await assert.rejects(guard.guardedFetch(`http://127.0.0.1:${secretPort}/x`), (e) => guard.isRefusal(e));
    assert.equal(secret4.hits - before4, 0);
    agent.destroy();
});

test('our own media routes on our own port stay reachable; other loopback paths do not', async () => {
    const own = await get(`/m3u8-proxy?url=${q(`${base}/showsst/m/own.m3u8`)}`);
    assert.equal(own.status, 200, own.text.slice(0, 120));
    assert.match(own.text, /#EXTM3U/);
    const h0 = ownHealthHits;
    for (const u of [`${base}/api/health`, `${base}/showsst/m/../../api/health`, `http://localhost:${new URL(base).port}/api/health`]) {
        for (const name of ['GET /ts-proxy', 'GET /m3u8-proxy', 'GET /sub-proxy']) {
            const r = await ROUTES[name](u);
            assert.equal(r.status, 403, `${name} ${u}`);
        }
    }
    assert.equal(ownHealthHits, h0, '/api/health was fetched through a proxy route');
    // The own-route allowance is for this process's port only.
    assert.equal(guard.isOwnRouteUrl(`http://127.0.0.1:${secretPort}/showsst/m/x.m3u8`), false);
});

// The engine's inline playlists (lib/media/routes/inlineRoute.js, ShowsSt since its move) are an own
// route too: with PUBLIC_BASE_URL unset the row is /m3u8-proxy?url=http://127.0.0.1:<PORT>/media/inline/...
// Same rules as the others: exact prefix, own host, own port, no '/../'.
test('the inline playlist route on our own port stays reachable; look-alikes do not', async () => {
    const own = await get(`/m3u8-proxy?url=${q(`${base}/media/inline/fx-own~movie-1-s1.m3u8`)}`);
    assert.equal(own.status, 200, own.text.slice(0, 120));
    assert.match(own.text, /#EXTM3U/);
    const port = new URL(base).port;
    assert.equal(guard.isOwnRouteUrl(`${base}/media/inline/fx-own~movie-1-s1.m3u8`), true);
    assert.equal(guard.isOwnRouteUrl(`http://localhost:${port}/media/inline/x.m3u8`), true);
    assert.equal(guard.isOwnRouteUrl(`http://127.0.0.1:${secretPort}/media/inline/x.m3u8`), false, 'another port');
    assert.equal(guard.isOwnRouteUrl(`http://10.0.0.1:${port}/media/inline/x.m3u8`), false, 'another host');
    assert.equal(guard.isOwnRouteUrl(`https://127.0.0.1:${port}/media/inline/x.m3u8`), false, 'not http');
    assert.equal(guard.isOwnRouteUrl(`${base}/media/inlineX/x.m3u8`), false, 'prefix look-alike');
    assert.equal(guard.isOwnRouteUrl(`${base}/media/inline`), false, 'no trailing slash');
    assert.equal(guard.isOwnRouteUrl(`${base}/media/x/inline/x.m3u8`), false, 'not at the start');
    const h0 = ownHealthHits;
    for (const u of [`${base}/media/inline/../../api/health`, `${base}/media/inline/%2e%2e/%2e%2e/api/health`, `${base}/media/inlineX/../../api/health`]) {
        for (const name of ['GET /ts-proxy', 'GET /m3u8-proxy', 'GET /sub-proxy']) {
            const r = await ROUTES[name](u);
            assert.equal(r.status, 403, `${name} ${u}`);
        }
    }
    assert.equal(ownHealthHits, h0, '/api/health was fetched through a proxy route');
});

test('a refusal is not an upstream, provider or dead-host failure', async () => {
    const seen = [];
    const off = onUpstreamStatus((url, status) => seen.push([url, status]));
    try {
        const u = `http://127.0.0.1:${secretPort}/dead.m3u8`;
        for (let i = 0; i < 3; i++) {
            const r = await ROUTES['GET /m3u8-proxy'](u);
            assert.equal(r.status, 403);
            assert.deepEqual(JSON.parse(r.text), { error: 'address not allowed' });
        }
        assert.deepEqual(seen, []);
    } finally { off(); }
});

test('a refused host is logged once, without its query string', async () => {
    const lines = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a) => lines.push(a.join(' '));
    try {
        for (let i = 0; i < 3; i++) await ROUTES['GET /ts-proxy']('http://127.0.0.77:9/seg.ts?token=SIGNEDSECRET');
        await ROUTES['GET /sub-proxy']('http://127.0.0.77:9/subs.vtt?token=SIGNEDSECRET');
    } finally { Object.assign(console, orig); }
    const guardLines = lines.filter((l) => l.includes('[addr-guard]'));
    assert.equal(guardLines.filter((l) => l.includes('127.0.0.77')).length, 1, guardLines.join('\n'));
    assert.ok(guardLines.every((l) => !l.includes('SIGNEDSECRET') && !l.includes('/seg.ts')));
});

test('a public host still plays through the proxy routes', async () => {
    guard._setAllowForTests((ip) => ip === '127.0.0.1');
    const pub = http.createServer((req, res) => {
        if (req.url.startsWith('/master.m3u8')) { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); return res.end(PLAYLIST); }
        if (req.url.startsWith('/subs.vtt')) { res.writeHead(200, { 'Content-Type': 'text/vtt' }); return res.end('WEBVTT\n'); }
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(Buffer.alloc(188 * 4, 0x47));
    });
    const port = await listen(pub, '127.0.0.1');
    try {
        const m = await ROUTES['GET /m3u8-proxy'](`http://127.0.0.1:${port}/master.m3u8`);
        assert.equal(m.status, 200);
        assert.match(m.text, /\/ts-proxy\?url=/);
        const t = await fetch(`${base}/ts-proxy?url=${q(`http://127.0.0.1:${port}/seg0.ts`)}`);
        assert.equal(t.status, 200);
        assert.equal((await t.arrayBuffer()).byteLength, 188 * 4);
        const s = await ROUTES['GET /sub-proxy'](`http://127.0.0.1:${port}/subs.vtt`);
        assert.equal(s.status, 200);
    } finally {
        pub.closeAllConnections?.();
        await new Promise((r) => pub.close(r));
    }
});

// Review 2026-12-25: traffic from the VM to its own public address skips the
// firewall, so ports closed to the internet were still reachable through us.
test("this machine's own public address: only the web ports connect", (t) => {
    const guard = require('../lib/net/addressGuard');
    const warn = console.warn; console.warn = () => {};
    guard._setOwnAddressesForTests(() => ['8.8.4.4', '2606:4700::1111']);
    t.after(() => { console.warn = warn; guard._setOwnAddressesForTests(null); });
    const refused = (remoteAddress, remotePort) => guard._refuseSocket({ remoteAddress, remotePort, destroy() {} }, 'h.example');
    assert.equal(refused('8.8.4.4', 6379), true);
    assert.equal(refused('::ffff:8.8.4.4', 8787), true);
    assert.equal(refused('2606:4700::1111', 9200), true);
    assert.equal(refused('8.8.4.4', 443), false);
    assert.equal(refused('8.8.4.4', 80), false);
    assert.equal(refused('8.8.8.8', 8443), false, 'other public hosts keep any port');
});
