'use strict';
// safeFetch.read sends a request body (engine 2 POST steps):
// the body and method go out; a 301/302/303 after a POST becomes a GET with no
// body and no Content-Type; 307/308 keep the method and the body; every hop is
// still checked (https only). A local https server on 127.0.0.1, reached only
// through the address guard's test seam; nothing leaves this machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safefetch-body-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
const guard = require('../lib/net/addressGuard');
guard._setAllowForTests((ip) => ip === '127.0.0.1');
const safe = require('../lib/providers/safeFetch');

const seen = [];
let server; let up;
test.before(async () => {
    server = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            seen.push({ method: req.method, url: req.url, body, type: req.headers['content-type'] || null });
            const m = /^\/r(\d{3})$/.exec(req.url);
            if (m) { res.writeHead(Number(m[1]), { location: '/echo' }); return res.end(); }
            const big = /^\/big\/(\d+)$/.exec(req.url);
            if (big) return res.end('#EXTM3U\n' + '#EXTINF:6.0,\nseg.ts\n'.repeat(Math.ceil(Number(big[1]) / 19)));
            if (req.url === '/to-http') { res.writeHead(307, { location: 'http://127.0.0.1:1/echo' }); return res.end(); }
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ method: req.method, body }));
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    up = `https://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); guard._setAllowForTests(null); fs.rmSync(dir, { recursive: true, force: true }); });

const post = (p, body = '{"key":"k1"}') => safe.read(`${up}${p}`, { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, timeoutMs: 5000 });

test('read says it sends a body', () => {
    assert.equal(safe.read.acceptsBody, true);
});

test('a POST sends its method, body and Content-Type', async () => {
    seen.length = 0;
    const r = await post('/echo');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.text), { method: 'POST', body: '{"key":"k1"}' });
    assert.deepEqual(seen, [{ method: 'POST', url: '/echo', body: '{"key":"k1"}', type: 'application/json' }]);
    const form = await safe.read(`${up}/echo`, { method: 'POST', body: 'a=1&b=x+y', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.deepEqual(JSON.parse(form.text), { method: 'POST', body: 'a=1&b=x+y' });
});

for (const code of [301, 302, 303]) {
    test(`a ${code} after a POST becomes a GET with no body and no Content-Type`, async () => {
        seen.length = 0;
        const r = await post(`/r${code}`);
        assert.equal(r.status, 200);
        assert.equal(r.url, `${up}/echo`);
        assert.deepEqual(seen[1], { method: 'GET', url: '/echo', body: '', type: null });
    });
}

for (const code of [307, 308]) {
    test(`a ${code} after a POST keeps the method and the body`, async () => {
        seen.length = 0;
        const r = await post(`/r${code}`);
        assert.equal(r.status, 200);
        assert.deepEqual(seen[1], { method: 'POST', url: '/echo', body: '{"key":"k1"}', type: 'application/json' });
    });
}

test('a redirect of a POST to http is refused, as for a GET', async () => {
    await assert.rejects(post('/to-http'), (e) => e.code === 'EBADSCHEME' || /https/i.test(e.message));
});

test('a GET with a body, or a body that is not text, is refused before any request', async () => {
    seen.length = 0;
    await assert.rejects(safe.read(`${up}/echo`, { body: 'x' }), (e) => e.code === 'EBADBODY');
    await assert.rejects(safe.read(`${up}/echo`, { method: 'POST', body: { a: 1 } }), (e) => e.code === 'EBADBODY');
    assert.equal(seen.length, 0);
});

test('a plain read is unchanged: GET, no body', async () => {
    seen.length = 0;
    const r = await safe.read(`${up}/echo`, {});
    assert.deepEqual(JSON.parse(r.text), { method: 'GET', body: '' });
});

test('read: text over maxBytes fails; with cut (a playlist read) it is cut at a whole line and marked cut', async () => {
    const MiB = 1024 * 1024;
    await assert.rejects(safe.read(`${up}/big/${2 * MiB}`, { maxBytes: MiB, timeoutMs: 5000 }), (e) => e.code === 'ETOOBIG');
    const whole = await safe.read(`${up}/big/${2 * MiB}`, { maxBytes: 4 * MiB, cut: true, timeoutMs: 5000 });
    assert.equal(whole.cut, undefined);
    assert.ok(whole.text.length > 2 * MiB - 19);
    const cut = await safe.read(`${up}/big/${5 * MiB}`, { maxBytes: 4 * MiB, cut: true, timeoutMs: 5000 });
    assert.equal(cut.cut, true);
    assert.ok(cut.text.length <= 4 * MiB && cut.text.length > 4 * MiB - 64, String(cut.text.length));
    assert.ok(cut.text.endsWith('\n') && /^(#EXTINF:6.0,|seg.ts)$/.test(cut.text.trimEnd().split('\n').pop()), 'cut at a whole line');
});
