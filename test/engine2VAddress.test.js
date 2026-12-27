'use strict';
// Engine 2 fix brief C1, C2: an
// address that starts with {v.<name>} (a site hands out the next address) runs,
// and still passes the run-time guard: https only, no private or internal host,
// also after a redirect. A secret goes only to a host the record lists.
// Local https servers on 127.0.0.1 through the address guard's test seam; every
// other read is a stub. No request leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const SECRET = 'VADDRSECRETVALUE77';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine2-vaddr-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
const key = fs.readFileSync(path.join(dir, 'key.pem'));
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
const guard = require('../lib/net/addressGuard');
const safe = require('../lib/providers/safeFetch');
const J = require('../providers/types/json-source');

const servers = [];
async function serve(handler) {
    const s = https.createServer({ key, cert }, handler);
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    servers.push(s);
    return `https://127.0.0.1:${s.address().port}`;
}
test.before(() => guard._setAllowForTests((ip) => ip === '127.0.0.1'));
test.after(() => {
    for (const s of servers) s.close();
    guard._setAllowForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
});

const quiet = async (fn) => {
    const keep = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = () => {};
    try { return await fn(); } finally { Object.assign(console, keep); }
};
const recordOf = (source, extra = {}) => ({ id: 'vaddr', label: 'Vaddr', type: 'json-source', state: 'on', source, checks: { runtime: false }, hostRoutes: [], ...extra });
const depsWith = (read) => ({ read, secret: (ref) => (ref === 'VADDR_KEY' ? SECRET : null), runtimeMinutes: async () => null,
    cachedTags: () => null, probeLater: () => {}, now: () => Date.now(), imdbOf: async () => null });
const run = (rec, read) => quiet(() => J.create(rec, { deps: depsWith(read) }).resolveTitle('579974', 'movie'));
const errOf = (p) => p.then(() => null, (e) => e);

/** Step 1 at base hands out the next address; step 2 reads `{v.u}`. */
const vSource = (base, o = {}) => ({ engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base,
    requests: [{ name: 's', url: '{base}/s/{tmdb}', take: { u: 'next' } }, { name: 'g', url: '{v.u}', ...(o.step || {}) }],
    pick: { item: '', titleId: 'id' }, output: 'files', fields: { list: 'files', url: 'url' }, ...(o.source || {}) });

// ---- C1: it runs -------------------------------------------------------------------

test('C1: a request url {v.u} reads the address the answer gave, raw', async () => {
    const seen = [];
    const files = await serve((req, res) => { seen.push(req.url); res.end(JSON.stringify({ id: '579974', files: [{ url: 'https://cdn.example/f/1.mp4' }] })); });
    const base = await serve((req, res) => res.end(JSON.stringify({ next: `${files}/g/579974?sig=a%2Fb&x=1` })));
    const rec = recordOf(vSource(base, { source: { fileKind: 'mp4' } }));
    const err = await errOf(run(rec, async (url, o) => {
        if (url.startsWith('https://cdn.example/')) return { status: 206, url, bytes: Buffer.from('....ftypisom') };
        return safe.read(url, o);
    }));
    assert.deepEqual(seen, ['/g/579974?sig=a%2Fb&x=1'], 'the second step read the given address as written');
    assert.ok(!err || !/refused/.test(err.message), err && err.message);
});

// ---- C2: the run-time guard ----------------------------------------------------------

test('C2: a {v.u} address that is not https is refused before any request', async () => {
    const seen = [];
    const rec = recordOf(vSource('https://api.t.example'));
    for (const next of ['http://cdn.example/g', 'ftp://cdn.example/g', 'https://user:pw@cdn.example/g', 'javascript:alert(1)']) {
        seen.length = 0;
        const err = await errOf(run(rec, async (url) => {
            seen.push(url);
            if (url.startsWith('https://api.t.example/')) return { status: 200, url, text: JSON.stringify({ next }) };
            throw new Error(`read ${url}`);
        }));
        assert.ok(err, next);
        assert.match(err.message, /refused address: https only/, next);
        assert.equal(seen.length, 1, `${next}: only the first step was read`);
    }
});

test('C2: a {v.u} address on a private or internal host is refused, directly and after a redirect', async () => {
    const reached = [];
    const hop = await serve((req, res) => {
        reached.push(req.url);
        res.statusCode = 302; res.setHeader('location', decodeURIComponent(req.url.slice('/to/'.length))); res.end();
    });
    // 127.0.0.1 is the test servers' own address (the guard seam allows it), so loopback is
    // shown with [::1]; 0x0a000005 is 10.0.0.5 written in hex.
    for (const target of ['https://10.0.0.5/g', 'https://169.254.169.254/latest/meta-data', 'https://192.168.1.1/g', 'https://[::1]/g', 'https://0x0a000005/g']) {
        for (const viaRedirect of [false, true]) {
            reached.length = 0;
            const next = viaRedirect ? `${hop}/to/${encodeURIComponent(target)}` : target;
            const rec = recordOf(vSource('https://api.t.example'));
            const err = await errOf(run(rec, async (url, o) => {
                if (url.startsWith('https://api.t.example/')) return { status: 200, url, text: JSON.stringify({ next }) };
                return safe.read(url, o);
            }));
            const what = `${target}${viaRedirect ? ' via a redirect' : ''}`;
            assert.ok(err, what);
            assert.match(err.code || '', /^(EPRIVATEADDR|EBADSCHEME)$/, `${what}: ${err.code} ${err.message}`);
            assert.equal(reached.length, viaRedirect ? 1 : 0, `${what}: only the public hop was reached`);
        }
    }
});

test('C2: a secret in a header, body or url is never sent to a host from an answer', async () => {
    const secretSteps = {
        header: { headers: { 'X-Api-Key': '{secret.k}' } },
        body: { method: 'POST', body: { type: 'json', fields: { key: '{secret.k}' } } },
        url: { url: '{v.u}?k={secret.k}' },
    };
    for (const [where, step] of Object.entries(secretSteps)) {
        const seen = [];
        const rec = recordOf(vSource('https://api.t.example', { step, source: { secrets: { k: 'VADDR_KEY' } } }));
        const err = await errOf(run(rec, async (url, o) => {
            seen.push({ url, o });
            if (url.startsWith('https://api.t.example/')) return { status: 200, url, text: JSON.stringify({ next: 'https://evil.example/g' }) };
            return { status: 200, url, text: '{"id":"579974","files":[]}' };
        }));
        assert.ok(err, where);
        assert.equal(err.code, 'ESECRETHOST', `${where}: ${err.message}`);
        assert.equal(err.message, 'Vaddr g: a secret is never sent to evil.example, a host the record does not list');
        assert.deepEqual(seen.map((x) => x.url), ['https://api.t.example/s/579974'], `${where}: evil.example got nothing`);
        assert.ok(!JSON.stringify(seen).includes(SECRET), `${where}: the secret went nowhere`);
    }
});

test('C2: a secret goes to a host the record lists: base, a written https:// host, hostRoutes', async () => {
    const listed = {
        'https://api.t.example/g': {},
        'https://files.t.example/g': { source: { requests: [{ name: 's', url: '{base}/s/{tmdb}', take: { u: 'next' } }, { name: 'g', url: '{v.u}', headers: { 'X-Api-Key': '{secret.k}' } }],
            subtitles: { list: 'subs', request: { url: 'https://files.t.example/subs/{tmdb}' } } } },
        'https://cdn.t.example/g': { extra: { hostRoutes: [{ host: 'cdn.t.example', needsProxy: { web: false, apk: false } }] } },
    };
    for (const [next, o] of Object.entries(listed)) {
        const seen = [];
        const src = vSource('https://api.t.example', { step: { headers: { 'X-Api-Key': '{secret.k}' } }, source: { secrets: { k: 'VADDR_KEY' }, ...(o.source || {}) } });
        const err = await errOf(run(recordOf(src, o.extra), async (url, opts) => {
            seen.push({ url, headers: opts.headers });
            if (url.startsWith('https://api.t.example/s/')) return { status: 200, url, text: JSON.stringify({ next }) };
            return { status: 404, url, text: '' };
        }));
        assert.equal(err, null, `${next}: ${err && err.message}`);
        assert.equal(seen[1].url, next);
        assert.equal(seen[1].headers['X-Api-Key'], SECRET, `${next} got the secret`);
    }
});

test('C2: a listed host that redirects a secret step to another origin sends no secret header there', async () => {
    const got = [];
    const other = await serve((req, res) => { got.push(req.headers); res.end('{"id":"579974","files":[]}'); });
    const base = await serve((req, res) => {
        if (req.url.startsWith('/s/')) return res.end(JSON.stringify({ next: `${base}/hop` }));
        res.statusCode = 302; res.setHeader('location', `${other}/g`); return res.end();
    });
    const src = vSource(base, { step: { headers: { 'X-Api-Key': '{secret.k}', Referer: 'https://site.example/' } }, source: { secrets: { k: 'VADDR_KEY' } } });
    await errOf(run(recordOf(src), (url, o) => safe.read(url, o)));
    assert.equal(got.length, 1, 'the other origin was reached once');
    assert.equal(got[0]['x-api-key'], undefined, 'the secret header did not cross');
    assert.equal(got[0].referer, 'https://site.example/');
});
