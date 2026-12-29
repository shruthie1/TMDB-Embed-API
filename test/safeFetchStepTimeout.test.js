'use strict';
// Review 3 G1 (2026-12-27): hosts.timeoutMarksBad must work with the real reader.
// node-fetch ends a read cut by safeFetch's own step timer with name AbortError, the
// same name as a caller's abort, so safeFetch marks its own timer: e.stepTimeout.
// A local https server on 127.0.0.1 (address guard test seam); nothing leaves this machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safefetch-step-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
const guard = require('../lib/net/addressGuard');
guard._setAllowForTests((ip) => ip === '127.0.0.1');
const safe = require('../lib/providers/safeFetch');
const jsonSource = require('../providers/types/json-source');
const records = require('../lib/providers/records');
const v2 = require('../lib/mmhub/hubcloudV2');

const PRIMARY = 'https://primary.example.com';
const R1 = 'https://relay-one.example.com';
const R2 = 'https://relay-two.example.com';
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="te",URI="audio-te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x536,AUDIO="a"\n720.m3u8\n';
const MEDIA = '#EXTM3U\n#EXTINF:9000,\ns.ts\n#EXT-X-ENDLIST\n';

// Behaviour per host, set by each test: 'headers' (never answers), 'body' (headers, then
// the body never ends), a status number, or absent (a playlist).
let behave = {};
const open = new Set();
let server; let up;
test.before(async () => {
    server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        const m = /^\/h\/([^/]+)(\/.*)$/.exec(req.url) || [null, 'direct', req.url];
        const host = m[1]; const p = m[2];
        const b = p.startsWith('/range/') ? behave[host] : (p.startsWith('/hang-') ? p.slice(6) : undefined);
        if (b === 'headers') return;
        if (b === 'body') { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('#EXTM3U\n'); return; }
        if (typeof b === 'number') { res.writeHead(b); return res.end(); }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(p.startsWith('/range/') ? MASTER : MEDIA);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    up = `https://127.0.0.1:${server.address().port}`;
});
test.after(() => {
    for (const r of open) { try { r.destroy(); } catch { /* closed */ } }
    server.closeAllConnections(); server.close(); guard._setAllowForTests(null); fs.rmSync(dir, { recursive: true, force: true });
});

// ---- safeFetch alone ----
test('safeFetch.read: its own step timer cutting the headers marks the error stepTimeout', async () => {
    const t0 = Date.now();
    const e = await safe.read(`${up}/hang-headers`, { timeoutMs: 300 }).then(() => null, (x) => x);
    assert.ok(e, 'throws');
    assert.equal(e.stepTimeout, true, `${e.name}: ${e.message}`);
    assert.ok(Date.now() - t0 < 3000);
});
test('safeFetch.read: its own step timer cutting the body marks the error stepTimeout', async () => {
    const e = await safe.read(`${up}/hang-body`, { timeoutMs: 300 }).then(() => null, (x) => x);
    assert.ok(e, 'throws');
    assert.equal(e.stepTimeout, true, `${e.name}: ${e.message}`);
});
test('safeFetch.read: a caller abort is never a step timeout (headers and body)', async () => {
    for (const p of ['/hang-headers', '/hang-body']) {
        const e = await safe.read(`${up}${p}`, { timeoutMs: 5000, signal: AbortSignal.timeout(300) }).then(() => null, (x) => x);
        assert.ok(e, `${p} throws`);
        assert.notEqual(e.stepTimeout, true, `${p}: ${e.name}: ${e.message}`);
    }
});

// ---- the hubcloud record through the real reader ----
function page() {
    const secret = records.get('hubcloud').config.sealSecrets[0];
    const k = v2._encrypt([[['p', 'streams', 0, 'm3u8_url'], `${PRIMARY}/range/tok.js?e=1`], [['p', 'item', 'video_url'], `${PRIMARY}/range/tok.js?e=1`],
        [['p', 'rv'], [R1, R2]]], secret, { n: 4321 });
    const item = { tmdb_id: 1709391, imdb_id: 'tt39390582', runtime_minutes: 150, video_url: '' };
    return `<script>window.__PA_SEAL_KEY__="public-page-key";window.__PA_PLAY__=${JSON.stringify({ ok: true, item, streams: [{ m3u8_url: '', label: 'Hindi' }], k })};</script>`;
}
function hubcloud(limits) {
    const asked = [];
    // The engine's own read options (signal, timeoutMs) go to the real safeFetch.read;
    // only the address is moved to the local server, and the answer keeps the asked URL.
    const read = async (url, o = {}) => {
        const u = new URL(url);
        if (u.origin === 'https://hdplay4u.net') return { url, status: 200, text: page(), retryAfter: null };
        if (u.pathname === '/range/tok.js') asked.push(u.origin);
        const r = await safe.read(`${up}/h/${u.hostname}${u.pathname}${u.search}`, o);
        return { ...r, url };
    };
    const deps = { read, imdbOf: async () => 'tt39390582', runtimeMinutes: async () => null, now: () => Date.now(),
        cachedTags: () => undefined, probeLater: () => {}, healValue: (id, field, fallback) => fallback };
    const engine = jsonSource.create(records.get('hubcloud'), { deps, trial: true, limits });
    const quiet = async (fn) => { const l = console.log; const w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await fn(); } finally { console.log = l; console.warn = w; } };
    return async (given) => {
        behave = given; asked.length = 0;
        const out = await quiet(() => engine.resolveTitle('1709391', 'movie', null, null).then((rows) => ({ rows }), (e) => ({ e })));
        return { ...out, asked: [...asked] };
    };
}
const reset = () => require('../providers/types/jsonSourceBlocks')._reset();

for (const hang of ['headers', 'body']) {
    test(`hubcloud, real reader: a master host that hangs (${hang}) to the step limit is skipped on the next title`, async () => {
        reset();
        const call = hubcloud({ budgetMs: 4000, stepTimeoutMs: 300 });
        const a = await call({ 'primary.example.com': hang });
        assert.equal(a.e, undefined, a.e && a.e.message);
        assert.deepEqual(a.asked, [PRIMARY, R1]);
        const b = await call({ 'relay-one.example.com': 500 });
        assert.deepEqual(b.asked, [R1, R2], 'the timed-out primary is not asked');
        assert.equal(b.e, undefined, b.e && b.e.message);
        assert.equal(b.rows.length, 1);
    });
}
test('hubcloud, real reader: the title budget ending marks no host', async () => {
    reset();
    const call = hubcloud({ budgetMs: 1000, stepTimeoutMs: 5000 });
    const a = await call({ 'primary.example.com': 'headers' });
    assert.ok(a.e, 'throws');
    assert.deepEqual(a.asked, [PRIMARY]);
    const b = await call({});
    assert.deepEqual(b.asked, [PRIMARY], 'the primary is asked first again');
});
