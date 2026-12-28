'use strict';
// P0b C2: deps.fetch (a web Response with its body stream, Range passed) and deps.probeTags for step parts.
// Both go through the address guard: a private address is refused, also when a redirect leads there.
// A local https server on 127.0.0.1 is the only address the guard allows here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const tls = require('node:tls');
const { execFileSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-fetch-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
const guard = require('../lib/net/addressGuard');
guard._setAllowForTests((ip) => ip === '127.0.0.1');
const P = require('../providers/types/jsonSourceParts');

let server; let up; const seen = [];
test.before(async () => {
    server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
        seen.push({ url: req.url, range: req.headers.range || null, auth: req.headers.authorization || null });
        if (req.url === '/to-private') { res.writeHead(302, { location: `https://127.0.0.2:${server.address().port}/file` }); return res.end(); }
        if (req.url === '/to-self') { res.writeHead(302, { location: '/file' }); return res.end(); }
        res.writeHead(req.headers.range ? 206 : 200, { 'content-type': 'video/mp4' });
        res.end(Buffer.from('0123456789'));
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    up = `https://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); guard._setAllowForTests(null); fs.rmSync(dir, { recursive: true, force: true }); });

const refused = (e) => Boolean(e && e.cause && e.cause.code === 'EPRIVATEADDR' && guard.isRefusal(e.cause));

test('P0b C2: deps.fetch gives a web Response with a body stream; Range goes through; a same-origin redirect is followed', async () => {
    const d = P.defaultDeps();
    const res = await d.fetch(`${up}/to-self`, { headers: { Range: 'bytes=0-3' } });
    assert.ok(res instanceof Response);
    assert.equal(res.status, 206);
    assert.ok(res.body && typeof res.body.getReader === 'function');
    assert.equal(Buffer.from(await res.arrayBuffer()).toString(), '0123456789');
    assert.deepEqual(seen.slice(-2).map((x) => [x.url, x.range]), [['/to-self', 'bytes=0-3'], ['/file', 'bytes=0-3']]);
});

test('P0b C2: deps.fetch refuses a private address, directly and after a redirect; http and POST are refused', async () => {
    const d = P.defaultDeps();
    await assert.rejects(d.fetch('https://10.1.2.3/file'), (e) => refused(e));
    const before = seen.length;
    await assert.rejects(d.fetch(`${up}/to-private`), (e) => refused(e));
    assert.deepEqual(seen.slice(before).map((x) => x.url), ['/to-private']);
    await assert.rejects(d.fetch('http://127.0.0.1/file'), (e) => e.code === 'EBADSCHEME');
    await assert.rejects(d.fetch(`${up}/file`, { method: 'POST' }), /GET or HEAD only/);
});

test('P0b C2: deps.probeTags refuses a private or non-https address before any probe', async () => {
    const d = P.defaultDeps();
    await assert.rejects(d.probeTags('https://10.1.2.3/a.mp4', { Referer: 'x' }), (e) => e.code === 'EPRIVATEADDR');
    await assert.rejects(d.probeTags('http://media.example/a.mp4', {}), (e) => e.code === 'EBADSCHEME');
});
