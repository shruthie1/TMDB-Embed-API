'use strict';
// Record and replay every upstream call one provider run makes, so old and new
// code can run on identical input (docs/provider-architecture.md section 11).
//
// Covers: http/https request+get (axios, follow-redirects, raw https), global
// fetch (undici), child_process.execFile (ffprobe/ffmpeg), dns lookup, the
// clock (Date) and Math.random. Loopback calls pass through untouched: the
// runner talks to its own in-process server that way.
//
// Modes:
//   record     real network, every answer stored in the cassette
//   replay     no network; answers come from the cassette, a miss is an error
//   synthetic  no network; answers come from a handler (NetMirror test data),
//              and are stored like a recording so the result can be replayed
//
// The cassette lives OUTSIDE git (~/.chitram-fixtures): it holds raw site
// answers and signed links.

const http = require('http');
const https = require('https');
const dns = require('dns');
const util = require('util');
const childProcess = require('child_process');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Readable, Writable } = require('stream');

const MAX_BODY = 4 * 1024 * 1024;
const MAX_DELAY_MS = 4000;
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

const real = {
    httpRequest: http.request, httpGet: http.get,
    httpsRequest: https.request, httpsGet: https.get,
    fetch: globalThis.fetch, execFile: childProcess.execFile,
    lookup: dns.lookup, plookup: dns.promises.lookup,
    Date: globalThis.Date, random: Math.random,
};

function isLoopback(host) {
    const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h === '::1' || /^127\./.test(h);
}

// Values that change between runs and carry no meaning for replay.
const REDACT_QUERY = new Set(['api_key']);
function redactUrl(u) {
    try {
        const x = new URL(u);
        for (const k of [...x.searchParams.keys()]) if (REDACT_QUERY.has(k)) x.searchParams.set(k, 'R');
        return x.toString();
    } catch { return String(u); }
}
function looseKey(method, u) {
    try {
        const x = new URL(u);
        const names = [...new Set([...x.searchParams.keys()])].sort().join('&');
        return `${method} ${x.origin}${x.pathname}?${names}`;
    } catch { return `${method} ${u}`; }
}
function pathKey(method, u) {
    try { const x = new URL(u); return `${method} ${x.origin}${x.pathname}`; } catch { return `${method} ${u}`; }
}
function normArgs(args) {
    return (args || []).map((a) => String(a)
        .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:PORT')
        .replace(/localhost:\d+/g, 'localhost:PORT')
        .replace(/(\/tmp\/|\/var\/folders\/)[^\s'"]*/g, '$1TMP'));
}
function hashBody(b) {
    if (!b || !b.length) return '';
    return crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
}

// Seeded PRNG (mulberry32): the same run asks the same rotating UA, retries
// the same mirror order, both when recording and when replaying.
function seeded(seed) {
    let a = seed >>> 0;
    return function random() {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function installClock(startEpochMs) {
    const RealDate = real.Date;
    const realStart = RealDate.now();
    const offset = startEpochMs - realStart;
    const now = () => RealDate.now() + offset;
    class FixedDate extends RealDate {
        constructor(...a) { if (a.length === 0) super(now()); else super(...a); }
        static now() { return now(); }
    }
    FixedDate.parse = RealDate.parse;
    FixedDate.UTC = RealDate.UTC;
    globalThis.Date = FixedDate;
}

function createSession({ mode, cassette, seed = 20261225, startEpochMs, handler, log = () => {} }) {
    if (!['record', 'replay', 'synthetic'].includes(mode)) throw new Error(`bad mode ${mode}`);
    const entries = mode === 'replay' ? cassette.entries.map((e) => ({ ...e, used: false })) : [];
    const meta = mode === 'replay' ? cassette.meta : { startEpochMs: startEpochMs || real.Date.now(), seed, node: process.version };
    const stats = { served: 0, reused: 0, misses: [], recorded: 0, passthrough: 0 };
    let seq = 0;

    function store(e) { e.seq = seq++; entries.push(e); stats.recorded++; }

    // Exact URL+body first, then same query names, then same path. Unused
    // entries first; once all are used the last match is served again.
    function find(kind, method, url, bodyHash) {
        const tiers = [
            (e) => e.url === url && (e.bodyHash || '') === (bodyHash || ''),
            (e) => e.url === url,
            (e) => e.loose === looseKey(method, url),
            (e) => e.pathKey === pathKey(method, url),
        ];
        for (const t of tiers) {
            const hit = entries.find((e) => e.kind === kind && e.method === method && !e.used && t(e));
            if (hit) { hit.used = true; stats.served++; return hit; }
        }
        for (const t of tiers) {
            const all = entries.filter((e) => e.kind === kind && e.method === method && t(e));
            if (all.length) { stats.reused++; return all[all.length - 1]; }
        }
        stats.misses.push(`${kind} ${method} ${url}`);
        return null;
    }
    function findExec(file, args) {
        const key = `${file.split('/').pop()} ${normArgs(args).join(' ')}`;
        const prog = file.split('/').pop();
        const tiers = [(e) => e.key === key, (e) => e.prog === prog && e.argc === args.length];
        for (const t of tiers) {
            const hit = entries.find((e) => e.kind === 'exec' && !e.used && t(e));
            if (hit) { hit.used = true; stats.served++; return hit; }
        }
        for (const t of tiers) {
            const all = entries.filter((e) => e.kind === 'exec' && t(e));
            if (all.length) { stats.reused++; return all[all.length - 1]; }
        }
        stats.misses.push(`exec ${key.slice(0, 200)}`);
        return null;
    }
    const delayOf = (e) => (mode === 'replay' ? Math.min(MAX_DELAY_MS, Math.max(0, e.ms || 0)) : 0);

    // ---------- answers from a handler (synthetic) ----------
    async function synth(kind, method, url, headers, body) {
        const r = await handler({ kind, method, url, headers, body });
        if (!r) throw Object.assign(new Error(`synthetic: no answer for ${method} ${url}`), { code: 'ECONNREFUSED' });
        const buf = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body == null ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
        return { status: r.status || 200, headers: r.headers || {}, body: buf, finalUrl: url };
    }

    // ---------- fetch ----------
    async function fakeFetch(input, init = {}) {
        const req = input instanceof Request ? input : null;
        const url = String(req ? req.url : (input && input.href) || input);
        let host = '';
        try { host = new URL(url).hostname; } catch { /* relative */ }
        if (isLoopback(host)) { stats.passthrough++; return real.fetch(input, init); }
        const method = String(init.method || (req && req.method) || 'GET').toUpperCase();
        if (process.env.FX_DEBUG) process.stderr.write(`[fx] fetch ${method} ${url.slice(0, 160)}\n`);
        const signal = init.signal || (req && req.signal);
        const body = init.body;
        let bodyBuf = null;
        if (typeof body === 'string') bodyBuf = Buffer.from(body);
        else if (body instanceof URLSearchParams) bodyBuf = Buffer.from(body.toString());
        else if (Buffer.isBuffer(body) || body instanceof Uint8Array) bodyBuf = Buffer.from(body);
        const rurl = redactUrl(url);
        const bh = hashBody(bodyBuf);

        if (mode === 'record') {
            const t0 = real.Date.now();
            let res;
            try { res = await real.fetch(input, init); } catch (err) {
                store({ kind: 'fetch', method, url: rurl, loose: looseKey(method, rurl), pathKey: pathKey(method, rurl), bodyHash: bh,
                    error: { name: err.name, message: String(err.message), code: err.code || (err.cause && err.cause.code) || null }, ms: real.Date.now() - t0 });
                throw err;
            }
            const ms = real.Date.now() - t0;
            const entry = { kind: 'fetch', method, url: rurl, loose: looseKey(method, rurl), pathKey: pathKey(method, rurl), bodyHash: bh,
                status: res.status, statusText: res.statusText, headers: [...res.headers.entries()], finalUrl: redactUrl(res.url || url), ms };
            store(entry);
            entry.pending = (async () => {
                try {
                    const c = res.clone();
                    if (!c.body) { entry.body = ''; return; }
                    const rd = c.body.getReader();
                    const parts = []; let n = 0;
                    for (;;) {
                        const { done, value } = await rd.read();
                        if (done) break;
                        parts.push(Buffer.from(value)); n += value.length;
                        if (n >= MAX_BODY) { entry.truncated = true; rd.cancel().catch(() => {}); break; }
                    }
                    entry.body = Buffer.concat(parts).subarray(0, MAX_BODY).toString('base64');
                } catch (e) { entry.bodyError = String(e.message); entry.body = entry.body || ''; }
            })();
            return res;
        }

        let e;
        if (mode === 'synthetic') {
            let r;
            try { r = await synth('fetch', method, url, init.headers, bodyBuf); } catch (err) {
                store({ kind: 'fetch', method, url: rurl, loose: looseKey(method, rurl), pathKey: pathKey(method, rurl), bodyHash: bh, error: { name: 'TypeError', message: 'fetch failed', code: err.code || null }, ms: 0 });
                throw Object.assign(new TypeError('fetch failed'), { cause: err });
            }
            e = { kind: 'fetch', method, url: rurl, loose: looseKey(method, rurl), pathKey: pathKey(method, rurl), bodyHash: bh,
                status: r.status, statusText: '', headers: Object.entries(r.headers), finalUrl: rurl, body: r.body.toString('base64'), ms: 0 };
            store(e);
        } else {
            e = find('fetch', method, rurl, bh);
            if (!e) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`replay miss ${method} ${rurl}`), { code: 'ECONNREFUSED' }) });
        }
        await waitOrAbort(delayOf(e), signal);
        if (e.error) {
            if (e.error.name === 'AbortError' || e.error.name === 'TimeoutError') {
                throw Object.assign(new Error(e.error.message), { name: e.error.name });
            }
            throw Object.assign(new TypeError(e.error.message || 'fetch failed'), { cause: Object.assign(new Error(e.error.message), { code: e.error.code }) });
        }
        const hdrs = new Headers();
        for (const [k, v] of e.headers || []) {
            if (/^(content-encoding|content-length|transfer-encoding)$/i.test(k)) continue;
            try { hdrs.append(k, v); } catch { /* invalid header value */ }
        }
        const buf = NULL_BODY.has(e.status) || method === 'HEAD' ? null : Buffer.from(e.body || '', 'base64');
        const status = e.status >= 200 && e.status <= 599 ? e.status : 200;
        const res = new Response(buf, { status, statusText: e.statusText || '', headers: hdrs });
        Object.defineProperty(res, 'url', { value: e.finalUrl || e.url });
        Object.defineProperty(res, 'redirected', { value: Boolean(e.finalUrl && e.finalUrl !== e.url) });
        return res;
    }

    function waitOrAbort(ms, signal) {
        return new Promise((resolve, reject) => {
            const abortErr = () => (signal.reason instanceof Error ? signal.reason : Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
            if (signal && signal.aborted) return reject(abortErr());
            if (!ms) return setImmediate(resolve);
            const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', on); resolve(); }, ms);
            function on() { clearTimeout(t); reject(abortErr()); }
            if (signal) signal.addEventListener('abort', on, { once: true });
        });
    }

    // ---------- http / https ----------
    function parseArgs(proto, a, b, c) {
        let opts = {}; let cb = null; let urlObj = null;
        if (typeof a === 'string' || a instanceof URL) { urlObj = new URL(String(a)); if (typeof b === 'function') cb = b; else { opts = b || {}; cb = c || null; } }
        else { opts = a || {}; cb = b || null; }
        const protocol = (urlObj && urlObj.protocol) || opts.protocol || proto;
        const hostname = opts.hostname || (opts.host && String(opts.host).replace(/:\d+$/, '')) || (urlObj && urlObj.hostname) || 'localhost';
        const port = opts.port || (urlObj && urlObj.port) || '';
        const pathPart = opts.path || (urlObj ? urlObj.pathname + urlObj.search : '/');
        const defPort = protocol === 'https:' ? '443' : '80';
        const url = `${protocol}//${hostname.includes(':') ? `[${hostname}]` : hostname}${port && String(port) !== defPort ? `:${port}` : ''}${pathPart}`;
        const method = String(opts.method || 'GET').toUpperCase();
        return { url, method, hostname, cb, headers: opts.headers || {}, timeoutMs: opts.timeout };
    }

    function makeResponse(e) {
        const res = new Readable({ read() {} });
        res.statusCode = e.status;
        res.statusMessage = e.statusText || '';
        res.httpVersion = '1.1'; res.httpVersionMajor = 1; res.httpVersionMinor = 1;
        res.headers = {}; res.rawHeaders = [];
        for (const [k, v] of e.headers || []) {
            const lk = k.toLowerCase();
            res.rawHeaders.push(k, String(v));
            if (lk === 'set-cookie') (res.headers[lk] = res.headers[lk] || []).push(v);
            else res.headers[lk] = res.headers[lk] ? `${res.headers[lk]}, ${v}` : String(v);
        }
        res.trailers = {}; res.rawTrailers = [];
        res.complete = false;
        res.socket = res.connection = new EventEmitter();
        res.setTimeout = () => res;
        const buf = Buffer.from(e.body || '', 'base64');
        setImmediate(() => { if (buf.length) res.push(buf); res.complete = true; res.push(null); });
        return res;
    }

    function fakeClientRequest(parsed) {
        const chunks = [];
        const req = new Writable({ autoDestroy: false, write(chunk, enc, cb) { chunks.push(Buffer.from(chunk, enc)); cb(); } });
        let killed = false;
        const wDestroy = req.destroy.bind(req);
        req.destroy = (err) => { killed = true; return wDestroy(err); };
        const headers = {};
        for (const [k, v] of Object.entries(parsed.headers || {})) headers[k.toLowerCase()] = v;
        Object.assign(req, {
            method: parsed.method, path: parsed.url, host: parsed.hostname, aborted: false, reusedSocket: false,
            socket: null, connection: null,
            setHeader(k, v) { headers[String(k).toLowerCase()] = v; return req; },
            getHeader(k) { return headers[String(k).toLowerCase()]; },
            getHeaders() { return { ...headers }; },
            hasHeader(k) { return String(k).toLowerCase() in headers; },
            removeHeader(k) { delete headers[String(k).toLowerCase()]; },
            flushHeaders() {}, setNoDelay() {}, setSocketKeepAlive() {},
            setTimeout(ms, cb) { if (cb) req.once('timeout', cb); return req; },
            abort() { req.aborted = true; req.destroy(); },
        });
        if (parsed.cb) req.once('response', parsed.cb);
        let done = false;
        req.on('finish', async () => {
            if (done) return; done = true;
            const body = Buffer.concat(chunks);
            const rurl = redactUrl(parsed.url);
            const bh = hashBody(body);
            let e;
            if (mode === 'synthetic') {
                try {
                    const r = await synth('http', parsed.method, parsed.url, headers, body);
                    e = { kind: 'http', method: parsed.method, url: rurl, loose: looseKey(parsed.method, rurl), pathKey: pathKey(parsed.method, rurl), bodyHash: bh,
                        status: r.status, headers: Object.entries(r.headers), body: r.body.toString('base64'), ms: 0 };
                } catch (err) {
                    e = { kind: 'http', method: parsed.method, url: rurl, loose: looseKey(parsed.method, rurl), pathKey: pathKey(parsed.method, rurl), bodyHash: bh,
                        error: { message: err.message, code: err.code || 'ECONNREFUSED' }, ms: 0 };
                }
                store(e);
            } else {
                e = find('http', parsed.method, rurl, bh);
                if (!e) e = { error: { message: `replay miss ${parsed.method} ${rurl}`, code: 'ECONNREFUSED' } };
            }
            setTimeout(() => {
                if (killed) return;
                if (e.error) { req.emit('error', Object.assign(new Error(e.error.message), { code: e.error.code })); return; }
                const res = makeResponse(e);
                res.req = req;
                req.res = res;
                req.emit('response', res);
            }, delayOf(e));
        });
        return req;
    }

    function recordClientRequest(realFn, args, parsed) {
        const t0 = real.Date.now();
        const req = realFn(...args);
        const chunks = [];
        const w = req.write; const en = req.end;
        req.write = function (chunk, enc, cb) { if (chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk, typeof enc === 'string' ? enc : undefined)); return w.call(this, chunk, enc, cb); };
        req.end = function (chunk, enc, cb) { if (chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk, typeof enc === 'string' ? enc : undefined)); return en.call(this, chunk, enc, cb); };
        const rurl = redactUrl(parsed.url);
        let stored = false;
        const entry = () => ({ kind: 'http', method: parsed.method, url: rurl, loose: looseKey(parsed.method, rurl), pathKey: pathKey(parsed.method, rurl), bodyHash: hashBody(Buffer.concat(chunks)) });
        req.on('response', (res) => {
            const e = { ...entry(), status: res.statusCode, statusText: res.statusMessage, headers: [], ms: real.Date.now() - t0 };
            for (let i = 0; i < res.rawHeaders.length; i += 2) e.headers.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
            stored = true; store(e);
            const parts = []; let n = 0;
            const emit = res.emit;
            res.emit = function (ev, ...a) {
                if (ev === 'data' && n < MAX_BODY) { const b = Buffer.from(a[0]); parts.push(b); n += b.length; if (n >= MAX_BODY) e.truncated = true; }
                if (ev === 'end' || ev === 'close' || ev === 'aborted') e.body = Buffer.concat(parts).subarray(0, MAX_BODY).toString('base64');
                return emit.call(this, ev, ...a);
            };
        });
        req.on('error', (err) => {
            if (stored) return;
            stored = true;
            store({ ...entry(), error: { message: String(err.message), code: err.code || null }, ms: real.Date.now() - t0 });
        });
        return req;
    }

    function wrapRequest(proto, realFn, isGet) {
        return function request(...args) {
            const parsed = parseArgs(proto, ...args);
            if (isLoopback(parsed.hostname)) { stats.passthrough++; return realFn(...args); }
            if (process.env.FX_DEBUG) process.stderr.write(`[fx] http ${parsed.method} ${parsed.url.slice(0, 160)}\n`);
            if (mode === 'record') {
                const req = recordClientRequest(realFn === real.httpGet ? real.httpRequest : realFn === real.httpsGet ? real.httpsRequest : realFn, args, parsed);
                if (isGet) req.end();
                return req;
            }
            const req = fakeClientRequest(parsed);
            if (isGet) req.end();
            return req;
        };
    }

    // ---------- child_process.execFile ----------
    function fakeExecFile(file, args, options, callback) {
        if (typeof args === 'function') { callback = args; args = []; options = {}; }
        else if (typeof options === 'function') { callback = options; options = {}; }
        args = Array.isArray(args) ? args : [];
        const prog = String(file).split('/').pop();
        const key = `${prog} ${normArgs(args).join(' ')}`;
        const cb = typeof callback === 'function' ? callback : () => {};
        if (process.env.FX_DEBUG) process.stderr.write(`[fx] exec ${key.slice(0, 160)}\n`);
        if (mode === 'record') {
            const t0 = real.Date.now();
            return real.execFile(file, args, options || {}, (err, stdout, stderr) => {
                store({ kind: 'exec', prog, argc: args.length, key, ms: real.Date.now() - t0,
                    stdout: Buffer.from(stdout || '').toString('base64'), stderr: Buffer.from(stderr || '').toString('base64').slice(0, 20000),
                    error: err ? { message: String(err.message).slice(0, 500), code: err.code ?? null, killed: Boolean(err.killed), signal: err.signal || null } : null });
                cb(err, stdout, stderr);
            });
        }
        const child = new EventEmitter();
        child.kill = () => true; child.pid = 0;
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        (async () => {
            let e;
            if (mode === 'synthetic') {
                const r = await handler({ kind: 'exec', prog, args });
                e = r ? { stdout: Buffer.from(r.stdout || '').toString('base64'), stderr: '', error: r.error || null, ms: 0 }
                    : { stdout: '', stderr: '', error: { message: `synthetic: no exec answer for ${prog}`, code: 'ENOENT' }, ms: 0 };
                store({ kind: 'exec', prog, argc: args.length, key, ...e });
            } else {
                e = findExec(String(file), args) || { stdout: '', stderr: '', error: { message: `replay miss exec ${prog}`, code: 'ENOENT' } };
            }
            setTimeout(() => {
                const stdout = Buffer.from(e.stdout || '', 'base64').toString();
                const stderr = Buffer.from(e.stderr || '', 'base64').toString();
                const err = e.error ? Object.assign(new Error(e.error.message), { code: e.error.code, killed: e.error.killed, signal: e.error.signal }) : null;
                cb(err, stdout, stderr);
                child.emit('exit', err ? 1 : 0); child.emit('close', err ? 1 : 0);
            }, delayOf(e));
        })();
        return child;
    }
    fakeExecFile[util.promisify.custom] = (file, args, options) => new Promise((resolve, reject) => {
        fakeExecFile(file, args, options, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
    });

    // ---------- dns ----------
    async function lookupAnswer(host, opts) {
        if (isLoopback(host)) return real.plookup(host, opts);
        const all = Boolean(opts && opts.all);
        if (mode === 'record') {
            try {
                const r = await real.plookup(host, { all: true });
                store({ kind: 'dns', method: 'LOOKUP', url: host, answer: r });
                return all ? r : r[0];
            } catch (err) { store({ kind: 'dns', method: 'LOOKUP', url: host, error: { message: err.message, code: err.code } }); throw err; }
        }
        let e;
        if (mode === 'synthetic') {
            e = { answer: [{ address: '93.184.215.14', family: 4 }] };
            store({ kind: 'dns', method: 'LOOKUP', url: host, ...e });
        } else {
            e = entries.find((x) => x.kind === 'dns' && x.url === host);
            if (e) stats.served++; else stats.misses.push(`dns ${host}`);
        }
        if (!e || e.error) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: (e && e.error && e.error.code) || 'ENOTFOUND' });
        return all ? e.answer : e.answer[0];
    }
    function fakeLookup(host, opts, cb) {
        if (typeof opts === 'function') { cb = opts; opts = {}; }
        if (typeof opts === 'number') opts = { family: opts };
        lookupAnswer(host, opts || {}).then((r) => (Array.isArray(r) ? cb(null, r) : cb(null, r.address, r.family)), (err) => cb(err));
    }

    function install() {
        globalThis.Math.random = seeded(meta.seed || seed);
        installClock(meta.startEpochMs);
        http.request = wrapRequest('http:', real.httpRequest, false);
        http.get = wrapRequest('http:', real.httpRequest, true);
        https.request = wrapRequest('https:', real.httpsRequest, false);
        https.get = wrapRequest('https:', real.httpsRequest, true);
        globalThis.fetch = fakeFetch;
        childProcess.execFile = fakeExecFile;
        dns.lookup = fakeLookup;
        dns.promises.lookup = lookupAnswer;
    }
    function uninstall() {
        Object.assign(http, { request: real.httpRequest, get: real.httpGet });
        Object.assign(https, { request: real.httpsRequest, get: real.httpsGet });
        globalThis.fetch = real.fetch; childProcess.execFile = real.execFile;
        dns.lookup = real.lookup; dns.promises.lookup = real.plookup;
        globalThis.Date = real.Date; Math.random = real.random;
    }
    async function finish() {
        await Promise.all(entries.map((e) => e.pending).filter(Boolean));
        for (const e of entries) delete e.pending;
        return { meta, entries: entries.map(({ used, ...e }) => e) };
    }
    return { install, uninstall, finish, stats, meta, mode };
}

module.exports = { createSession, real, looseKey, normArgs, redactUrl };
