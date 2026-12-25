'use strict';
// Review of the provider admin backend, 2026-12-26: findings 1, 3, 4, 5 and 6
// on the real Express app with a fake upstream (https on 127.0.0.1), as in
// test/providerAdminEndToEnd.test.js. Every shipped provider module is a stub.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-review-'));
process.env.TMDB_STORE_PATH = path.join(dir, 'store.db');
process.env.CHITRAM_SUPABASE_URL = '';
process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY = '';

const { setupAdminAuth } = require('./_adminAuth');
const auth = setupAdminAuth();
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const shipped = require('../lib/providers/records.json');
for (const r of shipped.providers) stub(`providers/${r.id}.js`, { [r.entry]: async () => [] });
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001', getDetails: async () => ({ runtime: 100, title: 'Test film' }) });

execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
require('../lib/net/addressGuard')._setAllowForTests((ip) => ip === '127.0.0.1');

const ts = Buffer.alloc(188 * 4);
for (let i = 0; i < 4; i++) ts[i * 188] = 0x47;
const ctl = { segFail: false, hits: [] };
const master = (tag) => ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",DEFAULT=YES,URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="a"', `v720.m3u8?${tag}`, ''].join('\n');
let up;
const upstream = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
    ctl.hits.push(req.url);
    let m;
    if ((m = /^\/embed(A|B)\/imdb\/tt0000001/.exec(req.url))) return res.end(`<script>player({ hls: "${up}/master${m[1]}.m3u8" })</script>`);
    if (req.url.startsWith('/embedC/')) return res.end(`<script>player({ hls: "${'a'.repeat(60)}!`);
    if ((m = /^\/master(A|B)\.m3u8/.exec(req.url))) { res.setHeader('content-type', 'application/vnd.apple.mpegurl'); return res.end(master(m[1])); }
    if (req.url.startsWith('/v720.m3u8') || req.url.startsWith('/audio.m3u8')) {
        const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:600'];
        for (let i = 0; i < 10; i++) lines.push('#EXTINF:600.0,', `seg${i}.ts`);
        lines.push('#EXT-X-ENDLIST', '');
        return res.end(lines.join('\n'));
    }
    if (/^\/seg\d+\.ts$/.test(req.url)) { if (ctl.segFail) { res.statusCode = 403; return res.end('no'); } res.setHeader('content-type', 'video/mp2t'); return res.end(ts); }
    res.statusCode = 404; res.end('no');
});

const app = require('../apiServer');
let server; let base;
test.before(async () => {
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    up = `https://127.0.0.1:${upstream.address().port}`;
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); upstream.close(); require('../lib/providers/patternSandbox')._stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const admin = async (method, p, body) => {
    const res = await fetch(`${base}/api/admin${p}`, { method, headers: { ...auth.headers(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: JSON.parse(await res.text()) };
};
const get = async (p) => (await fetch(`${base}${p}`)).text();
const count = (t, s) => t.split(s).length - 1;
const draft = (id, which = 'A', extra = {}) => ({ id, label: `Review ${id}`, type: 'embed-hls',
    source: { base: up, userAgent: 'ReviewUA', pageUrls: { movie: `{base}/embed${which}/imdb/{imdb}` }, hlsPatterns: ['\\bhls:\\s*"(https?:\\/\\/[^"]+)"'] }, ...extra });
async function createOn(id) {
    let r = await admin('POST', '/providers', { ...draft(id), revision: 0, reason: 'review' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    r = await admin('POST', `/providers/${id}/test`, {});
    assert.equal(r.body.test.passed, true, JSON.stringify(r.body));
    r = await admin('PATCH', `/providers/${id}`, { revision: 1, reason: 'on', changes: { state: 'on' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.provider;
}
const revisionOf = async (id) => (await admin('GET', '/providers')).body.providers.find((p) => p.id === id).revision;

test('3: two writes from one revision: one 200, one 409, nothing lost', async () => {
    const r = await admin('POST', '/providers', { ...draft('racep'), revision: 0, reason: 'review' });
    assert.equal(r.status, 201);
    const [a, b] = await Promise.all([
        admin('PATCH', '/providers/racep', { revision: 1, reason: 'A', changes: { label: 'First', source: { hlsPatterns: ['\\bhls:\\s*"(https?:\\/\\/[^"]+)"'] } } }),
        admin('PATCH', '/providers/racep', { revision: 1, reason: 'B', changes: { group: 'Second', source: { hlsPatterns: ['\\bhls:\\s*"(https?:\\/\\/[^"]+)"'] } } }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const lost = a.status === 409 ? a : b;
    assert.equal(lost.body.error, 'REVISION_CONFLICT');
    const hist = (await admin('GET', '/providers/racep/history')).body.history;
    assert.deepEqual(hist.map((h) => h.revision), [2, 1]);
});

test('1: an edit of what finds the stream retires cached rows; a label edit keeps them; off then on brings none back', async () => {
    await createOn('cachep');
    let t = await get('/api/streams/movie/579974');
    assert.equal(count(t, 'masterA'), 2);

    // Label only: cached rows stay, no upstream request.
    let hits = ctl.hits.length;
    let r = await admin('PATCH', '/providers/cachep', { revision: 2, reason: 'name', changes: { label: 'Renamed' } });
    assert.equal(r.status, 200);
    t = await get('/api/streams/movie/579974');
    assert.equal(count(t, 'masterA'), 2);
    assert.equal(ctl.hits.length, hits, 'a label edit did not drop the cached answer');

    // Content: the next answers come from the new source, single route too.
    const changes = { source: { pageUrls: { movie: '{base}/embedB/imdb/{imdb}' } } };
    assert.equal((await admin('POST', '/providers/test', { id: 'cachep', changes })).body.test.passed, true);
    r = await admin('PATCH', '/providers/cachep', { revision: 3, reason: 'move', changes });
    assert.equal(r.status, 200);
    t = await get('/api/streams/movie/579974');
    assert.equal(count(t, 'masterA'), 0); assert.equal(count(t, 'masterB'), 2);
    t = await get('/api/streams/cachep/movie/579974');
    assert.equal(count(t, 'masterA'), 0); assert.ok(count(t, 'masterB') > 0);

    // Off, then on with the same content: rows are found again, not replayed.
    r = await admin('PATCH', '/providers/cachep', { revision: 4, reason: 'off', changes: { state: 'off' } });
    assert.equal(r.status, 200);
    r = await admin('PATCH', '/providers/cachep', { revision: 5, reason: 'on', changes: { state: 'on' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    hits = ctl.hits.length;
    t = await get('/api/streams/cachep/movie/579974');
    assert.ok(ctl.hits.slice(hits).some((u) => u.startsWith('/embedB/')), 'the provider was asked again');
});

test('5: undo cannot turn a provider on without a fresh pass; it restores the content off and says so', async () => {
    await createOn('undop');
    // Undo of a label edit on a running provider is allowed and stays on.
    let r = await admin('PATCH', '/providers/undop', { revision: 2, reason: 'name', changes: { label: 'Other' } });
    r = await admin('POST', '/providers/undop/undo', { revision: 3, reason: 'name back' });
    assert.equal(r.status, 200);
    assert.equal(r.body.provider.state, 'on');
    assert.equal(r.body.notice, undefined);

    ctl.segFail = true;
    try {
        assert.equal((await admin('POST', '/providers/undop/test', {})).body.test.passed, false);
        r = await admin('PATCH', '/providers/undop', { revision: 4, reason: 'off', changes: { state: 'off' } });
        assert.equal(r.status, 200);
        assert.equal((await admin('PATCH', '/providers/undop', { revision: 5, reason: 'on', changes: { state: 'on' } })).body.error, 'TEST_REQUIRED');
        r = await admin('POST', '/providers/undop/undo', { revision: 5, reason: 'undo off' });
        assert.equal(r.status, 200);
        assert.equal(r.body.provider.state, 'off');
        assert.equal(r.body.notice.code, 'RESTORED_OFF');
        const t = await get('/api/streams/movie/579974?refresh=1');
        assert.equal(count(t, '"provider":"undop"'), 0);
    } finally { ctl.segFail = false; }
});

test('6: an admin note never reaches a public route; the shipped note still does; codes come from the list', async () => {
    const shippedNote = shipped.providers.find((p) => p.id === 'netmirror').proxyReason.note;
    assert.ok((await get('/api/resolve-config')).includes(JSON.stringify(shippedNote).slice(1, -1)), 'the shipped note is public as before');
    const rev = await revisionOf('netmirror');
    let r = await admin('PATCH', '/providers/netmirror', { revision: rev, reason: 'note', changes: { state: 'off', proxyReason: { code: 'referer_required', note: 'PLANTEDSHIPPEDNOTE91' } } });
    assert.equal(r.status, 200);
    r = await admin('POST', '/providers', { ...draft('notep'), proxyReason: { code: 'PLANTEDCUSTOMCODE91', note: 'n' }, revision: 0, reason: 'x' });
    assert.equal(r.status, 400);
    assert.match(JSON.stringify(r.body.errors), /proxyReason\.code/);
    r = await admin('POST', '/providers', { ...draft('notep'), proxyReason: { code: 'cors_blocked', note: 'PLANTEDCUSTOMNOTE91' }, revision: 0, reason: 'x' });
    assert.equal(r.status, 201);
    for (const p of ['/api/resolve-config', '/api/providers']) {
        const t = await get(p);
        assert.equal(count(t, 'PLANTED'), 0, p);
    }
    const doc = JSON.parse(await get('/api/resolve-config'));
    assert.equal(doc.routes.netmirror.proxyReason, 'referer_required');
    assert.equal(doc.routes.notep.proxyReason, 'cors_blocked');
});

test('4: a pattern that hangs on a page is stopped; the server keeps answering', async () => {
    // (a|aa)+ passes the save checks; on this page it backtracks for a long time.
    const r = await admin('POST', '/providers', { ...draft('slowp', 'C'), revision: 0, reason: 'x' });
    r.body.provider || assert.fail(JSON.stringify(r.body));
    await admin('PATCH', '/providers/slowp', { revision: 1, reason: 'p', changes: { source: { hlsPatterns: ['hls:\\s*"((a|aa)+)"'] } } });
    let lag = 0; let last = Date.now();
    const tick = setInterval(() => { const n = Date.now(); lag = Math.max(lag, n - last - 10); last = n; }, 10);
    const t0 = Date.now();
    const res = await admin('POST', '/providers/slowp/test', {});
    clearInterval(tick);
    assert.equal(res.status, 200);
    assert.equal(res.body.test.passed, false);
    assert.match(JSON.stringify(res.body.test.steps), /ran over 250 ms/);
    assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
    assert.ok(lag < 300, `event loop lag ${lag} ms`);
});
