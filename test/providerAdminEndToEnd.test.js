'use strict';
// Provider admin, end to end (docs/provider-architecture.md section 9) on the
// real Express app with a local fake upstream (https on 127.0.0.1):
// create, test, turn on, appears in the all-providers answer, edit, off (gone
// from the server route and off in the public document), delete, undo.
//
// Loopback is reached only through the address guard's test seam
// (addressGuard._setAllowForTests); the guard itself is not changed. The
// fake upstream's certificate is trusted through tls.setDefaultCACertificates
// in this process only. Every shipped provider module is a stub: no request
// leaves this machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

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

// ---- fake upstream ------------------------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-e2e-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
require('../lib/net/addressGuard')._setAllowForTests((ip) => ip === '127.0.0.1');

const MARK = { reason: 'PLANTED-REASON-7f3a', ua: 'PLANTEDUA7f3a', note: 'PLANTED-NOTE-7f3a' };
const seen = [];
let upstream; let up;
const ts = Buffer.alloc(188 * 4);
for (let i = 0; i < 4; i++) ts[i * 188] = 0x47;

test.before(async () => {
    upstream = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
        seen.push(`${req.method} ${req.url} ua=${req.headers['user-agent']}`);
        if (req.url === '/embed/imdb/tt0000001') return res.end(`<script>player({ hls: "${up}/master.m3u8?sig=SECRETSIGNATURE0123456789abcdef0123" })</script>`);
        if (req.url.startsWith('/master.m3u8')) {
            res.setHeader('content-type', 'application/vnd.apple.mpegurl');
            return res.end(['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",DEFAULT=YES,URI="audio.m3u8"',
                '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="a"', 'v720.m3u8', ''].join('\n'));
        }
        if (req.url === '/v720.m3u8' || req.url === '/audio.m3u8') {
            const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:600'];
            for (let i = 0; i < 10; i++) lines.push('#EXTINF:600.0,', `seg${i}.ts`);
            lines.push('#EXT-X-ENDLIST', '');
            return res.end(lines.join('\n'));
        }
        if (req.url === '/redir-http') { res.writeHead(302, { location: 'http://127.0.0.1:1/x' }); return res.end(); }
        if (req.url === '/redir-private') { res.writeHead(302, { location: 'https://10.0.0.1/x' }); return res.end(); }
        if (/^\/seg\d+\.ts$/.test(req.url)) { res.setHeader('content-type', 'video/mp2t'); return res.end(ts); }
        res.statusCode = 404; res.end('no');
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    up = `https://127.0.0.1:${upstream.address().port}`;
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});

const app = require('../apiServer');
let server; let base;
test.after(() => { server.close(); upstream.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const adminCall = async (method, p, body, headers = {}) => {
    const res = await fetch(`${base}/api/admin${p}`, { method, headers: { ...auth.headers(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
};
// The record's User-Agent is a playback header: rows carry it, as shipped rows do.
// It must still stay out of the documents that describe providers.
const publicText = async () => {
    const docs = [];
    for (const p of ['/api/resolve-config', '/api/providers']) docs.push(await (await fetch(`${base}${p}`)).text());
    const rows = await (await fetch(`${base}/api/streams/movie/579974?refresh=1`)).text();
    return { docs: docs.join('\n'), all: `${docs.join('\n')}\n${rows}` };
};
const assertNoLeak = (pub) => {
    for (const m of [MARK.reason, MARK.note]) assert.ok(!pub.all.includes(m), `public answer leaks ${m}`);
    assert.ok(!pub.docs.includes(MARK.ua), 'provider documents leak the source');
};
const ID = 'testembed';
const draft = () => ({
    id: ID, label: 'Test Embed', type: 'embed-hls', group: 'Test group',
    needsProxy: { web: true, apk: false }, proxyReason: { code: 'user_agent_bound', note: MARK.note },
    source: { base: up, userAgent: MARK.ua, pageUrls: { movie: '{base}/embed/imdb/{imdb}' },
        hlsPatterns: ['\\bhls:\\s*"(https?:\\/\\/[^"]+)"'] },
});

test('login and request protections hold', async () => {
    assert.equal((await fetch(`${base}/api/admin/providers`)).status, 401);
    const notJson = await adminCall('POST', '/providers', 'id=x', { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(notJson.status, 415);
});

test('create to undo, the whole run', async () => {
    // Create: data type, starts off.
    let r = await adminCall('POST', '/providers', { ...draft(), revision: 0, reason: MARK.reason });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.provider.state, 'off');
    assert.equal(r.body.provider.revision, 1);
    assert.equal(r.body.provider.custom, true);

    // The id cannot be used twice, and a shipped id never.
    assert.equal((await adminCall('POST', '/providers', { ...draft(), revision: 0, reason: 'again' })).status, 409);
    assert.equal((await adminCall('POST', '/providers', { ...draft(), id: 'castletv', revision: 0, reason: 'x' })).status, 400);

    // In the public document as off; in no server answer.
    let doc = await (await fetch(`${base}/api/resolve-config`)).json();
    let entry = doc.providers.find((p) => p.id === ID);
    assert.equal(entry.state, 'off');
    assert.deepEqual(Object.keys(entry).sort(), ['client', 'group', 'id', 'label', 'needsProxy', 'order', 'resolveOn', 'state', 'surfaces']);
    assert.equal(doc[ID], undefined, 'no config section for a custom provider');

    // On without a test: refused.
    r = await adminCall('PATCH', `/providers/${ID}`, { revision: 1, reason: 'turn on', changes: { state: 'on' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'TEST_REQUIRED');

    // Test the saved record: right film, master, variant, segment with video bytes.
    r = await adminCall('POST', `/providers/${ID}/test`, {});
    assert.equal(r.status, 200, r.text);
    const t = r.body.test;
    assert.equal(t.passed, true, JSON.stringify(t.steps));
    assert.equal(t.videoBytes, true);
    assert.deepEqual(t.steps.map((s) => s.step), ['resolve', 'master', 'variant', 'title', 'segment']);
    assert.equal(t.steps.find((s) => s.step === 'title').verdict, 'ok');
    assert.ok(t.languages.includes('Telugu') || t.languages.includes('te'), JSON.stringify(t.languages));
    assert.ok(t.qualities.includes('720p'));
    assert.equal(t.advice.needsProxy, false, 'the fake serves segments without the User-Agent');
    assert.ok(!r.text.includes('SECRETSIGNATURE'), 'no signed URL in the answer');
    assert.ok(!r.text.includes('sig='), 'no query in the answer');
    assert.ok(seen.some((l) => l.includes(`ua=${MARK.ua}`)), 'the record\'s User-Agent was sent');

    // Turn on.
    r = await adminCall('PATCH', `/providers/${ID}`, { revision: 1, reason: 'tested', changes: { state: 'on' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.state, 'on');

    // In the all-providers answer and on its own route.
    let streams = await (await fetch(`${base}/api/streams/movie/579974`)).json();
    assert.ok(streams.streams.some((s) => s.provider === ID), JSON.stringify(streams.streams.map((s) => s.provider)));
    const own = await fetch(`${base}/api/streams/${ID}/movie/579974`);
    assert.equal(own.status, 200);
    doc = await (await fetch(`${base}/api/resolve-config`)).json();
    assert.equal(doc.providers.find((p) => p.id === ID).state, 'on');

    // Planted strings never leave the admin routes.
    assertNoLeak(await publicText());

    // A stale revision is refused; a label edit of an on provider needs no new test.
    assert.equal((await adminCall('PATCH', `/providers/${ID}`, { revision: 1, reason: 'stale', changes: { label: 'X' } })).status, 409);
    r = await adminCall('PATCH', `/providers/${ID}`, { revision: 2, reason: 'rename', changes: { label: 'Test Embed 2', order: 5, favourite: true } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.record.label, 'Test Embed 2');
    assert.equal(r.body.provider.state, 'on');

    // A content change while on needs a new test.
    r = await adminCall('PATCH', `/providers/${ID}`, { revision: 3, reason: 'new pattern', changes: { source: { hlsPatterns: ['hls:\\s*"([^"]+)"'] } } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'TEST_REQUIRED');

    // Off: gone from the server answers (memo included), off in the public document.
    r = await adminCall('PATCH', `/providers/${ID}`, { revision: 3, reason: 'off', changes: { state: 'off' } });
    assert.equal(r.status, 200, r.text);
    streams = await (await fetch(`${base}/api/streams/movie/579974`)).json();
    assert.ok(!streams.streams.some((s) => s.provider === ID));
    assert.equal((await fetch(`${base}/api/streams/${ID}/movie/579974`)).status, 503);
    doc = await (await fetch(`${base}/api/resolve-config`)).json();
    assert.equal(doc.providers.find((p) => p.id === ID).state, 'off');

    // Delete (soft): gone from the public list, shown deleted to the admin.
    r = await adminCall('DELETE', `/providers/${ID}`, { revision: 4, reason: 'remove' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.deleted, true);
    doc = await (await fetch(`${base}/api/resolve-config`)).json();
    assert.equal(doc.providers.find((p) => p.id === ID), undefined);
    assert.equal((await fetch(`${base}/api/providers/${ID}`)).status, 404);

    // Undo of delete restores it, as it was (off).
    r = await adminCall('POST', `/providers/${ID}/undo`, { revision: 5, reason: 'restore' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.deleted, false);
    assert.equal(r.body.provider.state, 'off');
    assert.equal(r.body.provider.record.label, 'Test Embed 2');
    doc = await (await fetch(`${base}/api/resolve-config`)).json();
    assert.equal(doc.providers.find((p) => p.id === ID).state, 'off');

    // History: every change, newest first, with its reason.
    r = await adminCall('GET', `/providers/${ID}/history`);
    assert.deepEqual(r.body.history.map((h) => h.action), ['undo', 'delete', 'update', 'update', 'update', 'create']);
    assert.deepEqual(r.body.history.map((h) => h.revision), [6, 5, 4, 3, 2, 1]);
    assert.equal(r.body.history[5].reason, MARK.reason);
    assert.ok(r.body.history[4].test && r.body.history[4].test.passed, 'turning on keeps its test');

    // The admin list carries it with storage state.
    r = await adminCall('GET', '/providers');
    assert.equal(r.status, 200);
    assert.equal(r.body.storage.backend, 'sqlite');
    const mine = r.body.providers.find((p) => p.id === ID);
    assert.equal(mine.revision, 6);
    assert.ok(mine.lastTest && mine.lastTest.passed);

    assertNoLeak(await publicText());
});

test('a shipped provider: only its allowed fields, never deleted, undo goes back to shipped', async () => {
    assert.equal((await adminCall('DELETE', '/providers/castletv', { revision: 0, reason: 'x' })).status, 409);
    let r = await adminCall('PATCH', '/providers/castletv', { revision: 0, reason: 'x', changes: { source: {} } });
    assert.equal(r.status, 400);
    r = await adminCall('PATCH', '/providers/castletv', { revision: 0, reason: 'rename', changes: { label: 'Castle', favourite: true } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.state, 'on', 'label and favourite need no test');
    assert.deepEqual(r.body.provider.changes, { label: 'Castle', favourite: true });
    r = await adminCall('POST', '/providers/castletv/undo', { revision: 1, reason: 'back' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.provider.changes, {});
    assert.equal(r.body.provider.record.label, 'CastleTV');
});

test('input checks: private address, slow pattern, cookie header, unknown field, missing reason', async () => {
    const bad = async (patch) => adminCall('POST', '/providers', { ...draft(), id: 'bad1', revision: 0, reason: 'x', ...patch });
    let r = await bad({ source: { ...draft().source, base: 'https://10.0.0.1' } });
    assert.equal(r.status, 400); assert.ok(r.body.errors.some((e) => e.field === 'source.base'), r.text);
    r = await bad({ source: { ...draft().source, base: 'http://example.com' } });
    assert.equal(r.status, 400);
    r = await bad({ source: { ...draft().source, hlsPatterns: ['(a+)+$'] } });
    assert.equal(r.status, 400); assert.ok(r.body.errors.some((e) => /repeated group/.test(e.error)), r.text);
    // No nested repeat, but slow on the hostile samples.
    r = await bad({ source: { ...draft().source, hlsPatterns: ['(x|x)+y'] } });
    assert.equal(r.status, 400); assert.ok(r.body.errors.some((e) => /slow/.test(e.error)), r.text);
    r = await bad({ source: { ...draft().source, pageUrls: { movie: '{base}/{nope}' } } });
    assert.equal(r.status, 400);
    r = await bad({ type: 'catalogue-hls', source: { catalogue: up, base: up, entryUrls: { movie: '{base}/m/{tmdb}' }, masterHeaders: { Cookie: 'a=b' } } });
    assert.equal(r.status, 400); assert.ok(r.body.errors.some((e) => /Cookie/.test(e.error)), r.text);
    r = await bad({ type: 'catalogue-hls', source: { catalogue: up, base: up, entryUrls: { movie: '{base}/m/{tmdb}' }, masterHeaders: { 'X-Token': 'abcdefabcdefabcdefabcdefabcdefabcdef12' } } });
    assert.equal(r.status, 400);
    r = await bad({ secretRef: 'X' });
    assert.equal(r.status, 400);
    r = await bad({ needsProxy: { web: true }, proxyReason: null });
    assert.equal(r.status, 400);
    r = await adminCall('POST', '/providers', { ...draft(), id: 'bad2', revision: 0 });
    assert.equal(r.status, 400); assert.equal(r.body.error, 'REASON_REQUIRED');
    r = await adminCall('POST', '/providers', { ...draft(), id: 'bad2', revision: 0, reason: 'x'.repeat(301) });
    assert.equal(r.body.error, 'REASON_REQUIRED');
});

test('a draft test saves nothing', async () => {
    const r = await adminCall('POST', '/providers/test', { draft: { ...draft(), id: 'drafty' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.test.passed, true);
    assert.equal((await adminCall('GET', '/providers/drafty/history')).status, 404);
});

test('custom fetches: https only and public only at every redirect hop', async () => {
    const safe = require('../lib/providers/safeFetch');
    assert.equal((await safe.fetchText(`${up}/v720.m3u8`, {}, 3000)).status, 200);
    await assert.rejects(safe.fetchText(`${up}/redir-http`, {}, 3000), (e) => e.code === 'EBADSCHEME');
    await assert.rejects(safe.fetchText(`${up}/redir-private`, {}, 3000), (e) => require('../lib/net/addressGuard').isRefusal(e));
});
