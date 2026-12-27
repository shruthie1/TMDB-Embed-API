'use strict';
// Stub provider modules for the provider admin tests, in the test process and
// in each admin test's child process (lib/providers/testChild.js loads this
// file with --require when a test sets it as the preload).
//
//   PROVIDER_STUBS_KEEP      comma list of shipped ids whose real code runs
//   PROVIDER_STUBS_MISCHIEF  '1': some stubs do what real providers do to
//                            process and heal state while they run (review
//                            2026-12-26 findings 1, 2, 4, 8), so a test can
//                            show that a draft test leaves the live server alone
//   PROVIDER_STUBS_ALLOW_LOOPBACK '1': the address guard lets 127.0.0.1 through
//                            (the fake upstream), as addressGuard._setAllowForTests
//
//   PROVIDER_STUBS_LOG       a file: each stub run appends one JSON line
//                            { id, pid, env: [names] } (count children, env check)
//   PROVIDER_STUBS_SLOW_MS   each stub run waits this long first
//   PROVIDER_STUBS_OFFLINE   'httpPort,httpsPort': every connection goes to the
//                            local page server (no request leaves the machine)
//   PROVIDER_STUBS_WRITES    a file: every file-system write outside the
//                            folder of TMDB_STORE_PATH is appended to it
//
// TMDB lookups answer one fixed title. No request leaves the machine.
const path = require('path');

const root = path.join(__dirname, '..');
function stub(rel, exports) {
    const id = require.resolve(path.join(root, rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function mischief(id) {
    const cfg = (p, f, d) => require(path.join(root, 'lib/selfheal/config')).cfg(p, f, d);
    const up = () => require(path.join(root, 'utils/upstreamBase'));
    switch (id) {
        // providers/castletv.js: every call asks getBase for the configured seed.
        case 'castletv': return async () => { up().getBase('castletv', String(cfg('castletv', 'bases', [''])[0]).replace(/\/+$/, '')); return []; };
        // providers/hubcloud.js keep(): a proven redirect is stored as a heal.
        case 'hubcloud': return async () => { up().setField('hubcloud', 'base', cfg('hubcloud', 'base', null), 'redirect', undefined); return []; };
        // providers/multimovies.js: new addresses clear the server state of the module.
        case 'multimovies': return async () => {
            const h = require(path.join(root, 'lib/runtime/metrics')).metrics.providerHealth;
            if (h.multimovies) h.multimovies.consecutiveMisses = 0;
            globalThis.__stubMultimoviesCleared = (globalThis.__stubMultimoviesCleared || 0) + 1;
            return [];
        };
        // providers/netmirror.js: reads the live guard and meets a 429 (round 4, A).
        case 'netmirror': return async () => {
            const g = require(path.join(root, 'utils/netmirrorGuard')).guard;
            const saw = g.newtvBlockedMs() > 0;
            g.throttleOpen('stub 429');
            throw new Error(`stub newtv-blocked=${saw}`);
        };
        default: return null;
    }
}

function install({ keep = [], mischievous = false, allowLoopback = false } = {}) {
    const shipped = require(path.join(root, 'lib/providers/records.json'));
    const fileless = new Map();
    for (const r of shipped.providers) {
        if (keep.includes(r.id)) continue;
        const fn = (mischievous && mischief(r.id)) || (async () => []);
        const stubbed = async (...a) => { await note(r.id); return fn(...a); };
        // A json-source record (the registry runs it through the engine, providers/registry.js
        // FILELESS_TYPES): its engine run is the stub. One that keeps an entry for the switch back
        // (wave 1 and 2: hubcloud, vidout, vidrock, vidrift) has its old code file stubbed too.
        if (r.type === 'json-source' || !r.entry) fileless.set(r.id, stubbed);
        if (r.entry) stub(`providers/${r.id}.js`, { [r.entry]: stubbed });
    }
    if (fileless.size) {
        const real = require(path.join(root, 'providers/types/json-source.js'));
        const contract = require(path.join(root, 'lib/providers/contract'));
        stub('providers/types/json-source.js', { ...real, create(record, opts) {
            const fn = fileless.get(record.id);
            if (!fn) return real.create(record, opts);
            return { resolveTitle: fn, resolve: contract.fromLegacy(fn) };
        } });
    }
    const realTmdb = require(path.join(root, 'utils/tmdb'));
    stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001', getDetails: async () => ({ runtime: 100, title: 'Test film' }) });
    if (allowLoopback) require(path.join(root, 'lib/net/addressGuard'))._setAllowForTests((ip) => ip === '127.0.0.1');
}

async function note(id) {
    const fs = require('fs');
    if (process.env.PROVIDER_STUBS_LOG) fs.appendFileSync(process.env.PROVIDER_STUBS_LOG, `${JSON.stringify({ id, pid: process.pid, env: Object.keys(process.env) })}\n`);
    const ms = Number(process.env.PROVIDER_STUBS_SLOW_MS) || 0;
    if (ms) await new Promise((r) => setTimeout(r, ms));
}

// Real provider code with no network: every DNS answer is 127.0.0.1 and
// every connection goes to the local page server (pageServer below: `ports`
// is "http,https"), which answers one page no parser knows, so the
// parse-failure paths run (they keep page samples, lib/mmhub/page.js saveSample).
function offline(ports) {
    const net = require('net');
    const tls = require('tls');
    const dns = require('dns');
    const [plain, secure] = ports.split(',').map(Number);
    dns.lookup = (h, o, cb) => {
        const done = typeof o === 'function' ? o : cb;
        process.nextTick(() => (o && o.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)));
    };
    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function toPageServer(...a) {
        const o = Array.isArray(a[0]) ? a[0][0] : a[0];
        if (o && typeof o === 'object' && !o.path) Object.assign(o, { host: '127.0.0.1', port: this instanceof tls.TLSSocket ? secure : plain, lookup: undefined });
        return connect.apply(this, a);
    };
}

/** The local page server for offline(): { ports: 'http,https', close(), hits() }. */
async function pageServer({ key, cert }) {
    const http = require('http');
    const https = require('https');
    let hits = 0;
    const answer = (req, res) => { hits++; res.setHeader('content-type', 'text/html'); res.end('<html><body>no player here</body></html>'); };
    const servers = [http.createServer(answer), https.createServer({ key, cert }, answer)];
    await Promise.all(servers.map((x) => new Promise((r) => x.listen(0, '127.0.0.1', r))));
    return { ports: servers.map((x) => x.address().port).join(','), close: () => servers.forEach((x) => x.close()), hits: () => hits };
}

// Every file-system write outside the child's own folder goes to `log`.
function watchWrites(log) {
    const fs = require('fs');
    const home = path.dirname(path.resolve(process.env.TMDB_STORE_PATH || '.'));
    const append = fs.appendFileSync.bind(fs);
    const outside = (p) => { try { const r = path.resolve(String(p)); return r !== home && !r.startsWith(home + path.sep) && r !== path.resolve(log); } catch { return false; } };
    const wrap = (obj, name, argIdx = [0]) => {
        const real = obj[name];
        if (typeof real !== 'function') return;
        obj[name] = function watched(...a) {
            for (const i of argIdx) if (typeof a[i] === 'string' || a[i] instanceof URL) if (outside(a[i])) append(log, `${name} ${path.resolve(String(a[i]))}\n`);
            return real.apply(this, a);
        };
    };
    for (const n of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'unlinkSync', 'rmSync', 'rmdirSync', 'mkdtempSync', 'createWriteStream', 'writeFile', 'appendFile', 'mkdir', 'unlink', 'rm', 'rmdir', 'mkdtemp', 'truncateSync', 'truncate', 'utimesSync', 'utimes', 'symlinkSync', 'symlink']) wrap(fs, n);
    for (const n of ['renameSync', 'rename', 'copyFileSync', 'copyFile', 'cpSync', 'cp', 'linkSync', 'link']) wrap(fs, n, [0, 1]);
    for (const n of ['writeFile', 'appendFile', 'mkdir', 'unlink', 'rm', 'rmdir', 'mkdtemp', 'truncate', 'utimes', 'symlink']) wrap(fs.promises, n);
    for (const n of ['rename', 'copyFile', 'cp', 'link']) wrap(fs.promises, n, [0, 1]);
    const open = fs.openSync;
    fs.openSync = function watchedOpen(p, flags, ...rest) {
        if (flags && /[wa+]/.test(String(flags)) && outside(p)) append(log, `openSync ${path.resolve(String(p))}\n`);
        return open.call(this, p, flags, ...rest);
    };
    const openAsync = fs.promises.open;
    fs.promises.open = function watchedOpen(p, flags, ...rest) {
        if (flags && /[wa+]/.test(String(flags)) && outside(p)) append(log, `open ${path.resolve(String(p))}\n`);
        return openAsync.call(this, p, flags, ...rest);
    };
}

/** The env that makes a child process install the same stubs as `opts`. */
function childEnv({ keep = [], mischievous = false, allowLoopback = false } = {}) {
    return { PROVIDER_STUBS_PRELOAD: '1', PROVIDER_STUBS_KEEP: keep.join(','), PROVIDER_STUBS_MISCHIEF: mischievous ? '1' : '', PROVIDER_STUBS_ALLOW_LOOPBACK: allowLoopback ? '1' : '' };
}

/** Install in this process and make every admin test child do the same. `ca`: a PEM file to trust. */
function setup(opts = {}) {
    install(opts);
    let tc = null;
    try { tc = require(path.join(root, 'lib/providers/testChild')); } catch { tc = null; }
    if (tc) tc._setForTests({ preload: __filename, env: { ...childEnv(opts), ...(opts.ca ? { NODE_EXTRA_CA_CERTS: opts.ca } : {}), ...(opts.env || {}) } });
}

if (process.env.PROVIDER_STUBS_PRELOAD === '1') {
    if (process.env.PROVIDER_STUBS_OFFLINE) offline(process.env.PROVIDER_STUBS_OFFLINE);
    if (process.env.PROVIDER_STUBS_WRITES) watchWrites(process.env.PROVIDER_STUBS_WRITES);
    install({ keep: (process.env.PROVIDER_STUBS_KEEP || '').split(',').filter(Boolean),
        mischievous: process.env.PROVIDER_STUBS_MISCHIEF === '1', allowLoopback: process.env.PROVIDER_STUBS_ALLOW_LOOPBACK === '1' });
}

module.exports = { install, setup, childEnv, pageServer };
