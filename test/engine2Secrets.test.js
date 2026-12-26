'use strict';
// Engine 2 fix brief B1, B2, I1, I2:
// a secret named in source.secrets never reaches an error, a log line, an
// admin test result or a stored test row; the admin test child gets the
// secrets its record names (and no others); a redirect to another origin
// does not carry credential headers, secret headers or a secret body.
// A local https server on 127.0.0.1 through the address guard's test seam;
// every other read is a stub. No request leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const SECRET = 'SUPERSECRETVALUE123';
const ENV_SECRET = 'EnvOnlySecret-42xyz';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine2-secrets-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
const key = fs.readFileSync(path.join(dir, 'key.pem'));
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
const guard = require('../lib/net/addressGuard');
const safe = require('../lib/providers/safeFetch');
const J = require('../providers/types/json-source');
const hooks = require('../providers/types/jsonSourceHooks');
const { mp4Head } = require('./fixtures/json-source/scenarios');

const BASE = 'https://api.t.example';
const servers = [];
async function serve(handler) {
    const s = https.createServer({ key, cert }, handler);
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    servers.push(s);
    return `https://127.0.0.1:${s.address().port}`;
}
// The env value of the record's own ref (PROBE_KEY) differs from what its deps give:
// the engine scrubs both. Fix brief R3: a text is scrubbed with its own server's secrets only.
test.before(() => { guard._setAllowForTests((ip) => ip === '127.0.0.1'); process.env.PROVIDER_SECRET_PROBE_KEY = ENV_SECRET; });
test.after(() => {
    for (const s of servers) s.close();
    guard._setAllowForTests(null);
    delete process.env.PROVIDER_SECRET_PROBE_KEY;
    fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs fn with console captured: { value | error, lines }. */
async function captured(fn) {
    const lines = [];
    const keep = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a) => lines.push(a.map(String).join(' '));
    try { return { value: await fn(), lines }; } catch (error) { return { error, lines }; } finally { Object.assign(console, keep); }
}
const noSecret = (text, what) => {
    for (const v of [SECRET, encodeURIComponent(SECRET), ENV_SECRET, encodeURIComponent(ENV_SECRET)]) assert.ok(!String(text).includes(v), `${what} holds a secret: ${text}`);
};

const source = (o = {}) => ({ engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: BASE,
    requests: [{ name: 'get', url: '{base}/f/{tmdb}?k={secret.k}' }], secrets: { k: 'PROBE_KEY' },
    pick: { item: '', titleId: 'id' }, output: 'files', fields: { list: 'files', url: 'url' }, ...o });
const recordOf = (src) => ({ id: 'probe', label: 'Probe', type: 'json-source', state: 'on', source: src, checks: { runtime: false }, hostRoutes: [] });
const depsWith = (read) => ({ read, secret: (ref) => (ref === 'PROBE_KEY' ? SECRET : null), runtimeMinutes: async () => null,
    cachedTags: () => null, probeLater: () => {}, now: () => Date.now(), imdbOf: async () => null });
const run = (src, read) => J.create(recordOf(src), { deps: depsWith(read) }).legacy('579974', 'movie');

// ---- B1 at the source: safeFetch names the host only ----------------------------

test('B1: a failed request names the host, never the address, its query or a header', async () => {
    const s = https.createServer({ key, cert });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const port = s.address().port;
    await new Promise((r) => s.close(r));
    const err = await safe.read(`https://127.0.0.1:${port}/f/579974?k=${SECRET}`, { headers: { 'X-K': SECRET }, timeoutMs: 3000 }).then(() => null, (e) => e);
    assert.ok(err, 'the read failed');
    assert.equal(err.code, 'ECONNREFUSED');
    assert.match(err.message, new RegExp(`127\\.0\\.0\\.1:${port}`));
    assert.ok(!err.message.includes('/f/579974'), err.message);
    noSecret(err.message, 'error');
    noSecret(err.stack, 'stack');
});

test('B1: the address guard code and host survive the host-only message', async () => {
    guard._setAllowForTests(null);
    try {
        const err = await safe.read(`https://127.0.0.1:9/x?k=${SECRET}`, { timeoutMs: 3000 }).then(() => null, (e) => e);
        assert.equal(err.code, 'EPRIVATEADDR');
        assert.match(err.message, /refused non-public address for 127\.0\.0\.1/);
        noSecret(err.message, 'error');
    } finally { guard._setAllowForTests((ip) => ip === '127.0.0.1'); }
});

// ---- B1 in the engine: every error and log line is scrubbed ----------------------

test('B1: a reader error that copies the address does not reach the engine error or the log', async () => {
    const r = await captured(() => run(source(), async (url) => { throw new Error(`request to ${url} failed, reason: socket hang up`); }));
    assert.ok(r.error, 'the title failed');
    assert.match(r.error.message, /socket hang up/);
    assert.ok(!r.error.message.includes('/f/579974'), `no request address: ${r.error.message}`);
    noSecret(r.error.message, 'error');
    noSecret(r.error.stack, 'stack');
    for (const l of r.lines) noSecret(l, 'log');
});

test('B1/I2: a hook crash that names the secret is scrubbed', async () => {
    hooks._registerForTests('find', 'leakyFind', async (ctx) => { throw new Error(`upstream refused key ${ctx.secret('k')}`); });
    const src = source({ requests: undefined, hooks: { find: 'leakyFind' } });
    delete src.requests;
    const r = await captured(() => run(src, async () => ({ status: 200, text: '{}' })));
    assert.ok(r.error);
    assert.match(r.error.message, /hook find "leakyFind" failed/);
    noSecret(r.error.message, 'error');
    for (const l of r.lines) noSecret(l, 'log');
});

test('B1/I2: a failed subtitle request logs no secret; a file that cannot be read fails with none', async () => {
    const files = { id: '579974', files: [{ url: `${BASE}/v/a.mp4` }] };
    const src = source({ subtitles: { list: 'subs', request: { url: '{base}/subs/{tmdb}?k={secret.k}' } } });
    const ok = await captured(() => run(src, async (url, o) => {
        if (o && o.bytes) return { status: 206, bytes: mp4Head(6000), url };
        if (url.includes('/subs/')) throw new Error(`request to ${url} failed, reason: ECONNRESET`);
        return { status: 200, url, text: JSON.stringify(files) };
    }));
    assert.ok(!ok.error, ok.error && ok.error.message);
    assert.equal(ok.value.length, 1);
    assert.ok(ok.lines.some((l) => /subtitles failed/.test(l)), 'the subtitle failure is logged');
    for (const l of ok.lines) noSecret(l, 'log');

    const bad = await captured(() => run(source(), async (url, o) => {
        if (o && o.bytes) throw new Error(`reader echoed ${SECRET} and ${ENV_SECRET}`);
        return { status: 200, url, text: JSON.stringify(files) };
    }));
    assert.match(bad.error.message, /file unreachable/);
    noSecret(bad.error.message, 'error');
    for (const l of bad.lines) noSecret(l, 'log');
});

// ---- B1 on the paths that return or log a provider error --------------------------

/** Runs fn while castletv names its own secret CASTLETV_KEY = ENV_SECRET (fix brief R3: a server's own secrets are scrubbed). */
async function castletvOwnsSecret(fn) {
    const records = require('../lib/providers/records');
    const get = records.get;
    records.get = (id) => { const r = get(id); return r && r.id === 'castletv' ? { ...r, source: { ...(r.source || {}), secrets: { k: 'CASTLETV_KEY' } } } : r; };
    process.env.PROVIDER_SECRET_CASTLETV_KEY = ENV_SECRET;
    try { return await fn(); } finally { records.get = get; delete process.env.PROVIDER_SECRET_CASTLETV_KEY; }
}

test('B1: registry logs and rethrows a provider error with env secrets scrubbed', () => castletvOwnsSecret(async () => {
    const records = require('../lib/providers/records');
    const entry = records.get('castletv').entry;
    const id = require.resolve('../providers/castletv.js');
    const real = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports: { [entry]: async () => { throw new Error(`request to https://x.example/?k=${ENV_SECRET} failed`); } } };
    try {
        const registry = require('../providers/registry');
        const r = await captured(() => registry.getProvider('castletv').fetch({ tmdbId: '1', type: 'movie', season: null, episode: null, imdbId: null, filters: {} }));
        assert.ok(r.error, 'the provider error is rethrown');
        assert.ok(r.lines.some((l) => /fetch error/.test(l)), 'the error is logged');
        noSecret(r.error.message, 'rethrown error');
        for (const l of r.lines) noSecret(l, 'log');
    } finally {
        if (real) require.cache[id] = real; else delete require.cache[id];
    }
}));

test('B1: admin test text and the stored test row hold no secret value, raw or encoded', async () => {
    const tests = require('../lib/providers/adminTest');
    const b64 = Buffer.from(ENV_SECRET).toString('base64');
    for (const form of [ENV_SECRET, encodeURIComponent(ENV_SECRET), b64, JSON.stringify(`a "${ENV_SECRET}"`)]) {
        const out = tests.scrub(`failed: ${form}`);
        noSecret(out, 'scrubbed text');
        assert.ok(!out.includes(b64), out);
    }
    const { openStore } = require('../utils/store');
    const { createProviderStore } = require('../lib/providers/store');
    const { createProviderAdmin } = require('../lib/providers/admin');
    const store = createProviderStore({ store: openStore(':memory:'), credentials: () => ({}), log: () => {} });
    const tester = async (record, title) => ({ provider: record.id, contentHash: tests.contentHash(record), title: { ...tests.DEFAULT_TITLE, ...title }, at: Date.now(),
        passed: false, videoBytes: false, languages: [], qualities: [], advice: null, steps: [{ step: 'resolve', ok: false, error: `hook said ${ENV_SECRET}` }] });
    const admin = createProviderAdmin({ store, tester });
    const result = await castletvOwnsSecret(() => admin.testSaved('castletv', {}));
    noSecret(JSON.stringify(result), 'returned result');
    noSecret(JSON.stringify(store.testGet(result.contentHash)), 'stored result');
});

// ---- B2: the admin test child gets the record's secrets, only those ---------------

test('B2: the test child has PROVIDER_SECRET_<REF> for the refs its record names, and no other', async () => {
    const testChild = require('../lib/providers/testChild');
    const out = path.join(dir, 'child-env.json');
    const preload = path.join(dir, 'env-probe.js');
    fs.writeFileSync(preload, `require('fs').writeFileSync(process.env.ENV_PROBE_OUT, JSON.stringify(Object.keys(process.env).filter((k) => k.startsWith('PROVIDER_SECRET_')).sort()));\n`);
    process.env.PROVIDER_SECRET_PROBE_KEY = SECRET;
    process.env.PROVIDER_SECRET_OTHER_KEY = 'not-for-this-record';
    testChild._setForTests({ preload, env: { ENV_PROBE_OUT: out } });
    try {
        const rec = { ...recordOf(source({ base: 'https://api.nonexistent.invalid' })), id: 'probe', state: 'off' };
        const result = await testChild.runInChild(rec, {}, null);
        assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), ['PROVIDER_SECRET_PROBE_KEY']);
        const text = JSON.stringify(result);
        assert.ok(!/missing secret/.test(text), `the secret reached the child: ${text}`);
        noSecret(text, 'test result');
    } finally {
        testChild._setForTests(null);
        process.env.PROVIDER_SECRET_PROBE_KEY = ENV_SECRET;
        delete process.env.PROVIDER_SECRET_OTHER_KEY;
    }
});

// ---- I1: a redirect to another origin ---------------------------------------------

test('I1: a cross-origin redirect drops credential and secret headers and refuses a secret body; Referer and User-Agent go on', async () => {
    const got = [];
    const other = await serve((req, res) => {
        let b = ''; req.on('data', (c) => { b += c; });
        req.on('end', () => { got.push({ m: req.method, h: req.headers, body: b }); res.end('{}'); });
    });
    const first = await serve((req, res) => {
        const m = /^\/(\d{3})(\/same)?$/.exec(req.url);
        if (m) { res.statusCode = Number(m[1]); res.setHeader('location', m[2] ? '/landed' : `${other}/x`); return res.end(); }
        let b = ''; req.on('data', (c) => { b += c; });
        req.on('end', () => { got.push({ m: req.method, h: req.headers, body: b, same: true }); res.end('{}'); });
    });
    const headers = { 'X-Key': SECRET, 'X-Env': ENV_SECRET, Authorization: 'Bearer abc', Cookie: 'sid=1', Referer: 'https://site.example/', 'User-Agent': 'Mozilla/5.0 test', Accept: 'application/json' };
    const opts = (o = {}) => ({ headers, secretValues: [SECRET], timeoutMs: 5000, ...o });

    await safe.read(`${first}/302`, opts());
    let h = got.pop().h;
    for (const k of ['x-key', 'x-env', 'authorization', 'cookie']) assert.equal(h[k], undefined, `${k} must not cross origins`);
    assert.equal(h.referer, 'https://site.example/');
    assert.equal(h['user-agent'], 'Mozilla/5.0 test');
    assert.equal(h.accept, 'application/json');

    // Same origin: the headers stay (the record's own server).
    await safe.read(`${first}/302/same`, opts());
    h = got.pop().h;
    assert.equal(h['x-key'], SECRET);

    // 307/308 keep the method and body: never resent to another origin.
    const before = got.length;
    for (const [code, body] of [['307', JSON.stringify({ k: SECRET })], ['308', `k=${encodeURIComponent(ENV_SECRET)}`], ['307', '{"id":"579974"}']]) {
        const err = await safe.read(`${first}/${code}`, opts({ method: 'POST', body })).then(() => null, (e) => e);
        assert.equal(err && err.code, 'EREDIRECTBODY', `${code} ${body}`);
        noSecret(err.message, 'error');
    }
    assert.equal(got.length, before, 'the other origin received nothing');

    // A header named like a secret (X-Api-Key, X-Token) does not cross either, whatever its value.
    await safe.read(`${first}/302`, opts({ headers: { 'X-Api-Key': 'plainvalue', 'X-Token': 't', 'X-Requested-With': 'XMLHttpRequest' }, secretValues: [] }));
    h = got.pop().h;
    assert.equal(h['x-api-key'], undefined);
    assert.equal(h['x-token'], undefined);
    assert.equal(h['x-requested-with'], 'XMLHttpRequest');
});

test('I1: the engine tells the reader its secret values', async () => {
    const seen = [];
    await captured(() => run(source(), async (url, o) => { seen.push(o.secretValues); return { status: 404, url, text: '' }; }));
    assert.deepEqual(seen, [[SECRET]]);
});
