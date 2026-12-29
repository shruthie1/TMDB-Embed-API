'use strict';
// One guard for every fetch of a caller-supplied URL: only public addresses.
//
// WHY (measured on the live server, 2026-12-25): /ts-proxy and /sub-proxy
// returned the VM's own http://127.0.0.1:8787/api/health to anyone, and
// /m3u8-proxy fetched it too. Any route that fetches a URL a caller names can
// be pointed at loopback, the private network or the cloud metadata address.
//
// The check runs where the connection is made, so it holds for the first
// request, every redirect, and every new socket:
//   1. an IP-literal host is checked before connecting (Node skips `lookup`
//      for IP literals, so a lookup check alone misses http://127.0.0.1/);
//   2. a name is checked on every address the lookup returns (a public name
//      that resolves to a private address is refused);
//   3. the address the socket actually connected to is checked before any
//      request byte is written (DNS rebinding, odd literal forms).
// Keep-alive sockets are checked once, when they connect.
//
// Two transports use it: node-fetch through http/https Agents (proxy routes),
// and the built-in fetch through an undici dispatcher (hybrid, cast, rebase,
// capabilities). A refused request fails with code EPRIVATEADDR.
//
// Our own media routes (MultiMovies /mm/hls/, ShowsSt /showsst/m/, the
// engine's inline playlists /media/inline/ (lib/media/routes/inlineRoute.js),
// castle demux, hybrid, cast) are built on http://127.0.0.1:<PORT> when
// PUBLIC_BASE_URL is unset (lib/media/mmDash.js envBase), and an inline
// playlist row then reaches /m3u8-proxy as that URL. Those exact paths on this
// process's own port stay allowed; every other loopback URL is refused.

const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const { lookupWithFallback } = require('../../utils/dnsFallback');

const CODE = 'EPRIVATEADDR';

// IPv4 ranges that are not public (RFC 6890 special-purpose and friends).
const V4_BLOCKED = new net.BlockList();
for (const [a, p] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) V4_BLOCKED.addSubnet(a, p, 'ipv4');

// IPv6: only global unicast (2000::/3) can be public, minus these.
const V6_GLOBAL = new net.BlockList();
V6_GLOBAL.addSubnet('2000::', 3, 'ipv6');
const V6_BLOCKED = new net.BlockList();
for (const [a, p] of [
    ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
]) V6_BLOCKED.addSubnet(a, p, 'ipv6');

function bare(host) {
    return String(host || '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
}

/** The canonical (compressed, lower-case) form of an IPv6 literal, or null. */
function canonicalV6(ip) {
    try { return new URL(`http://[${ip}]/`).hostname.slice(1, -1); } catch { return null; }
}

/** The eight 16-bit groups of an IPv6 literal, or null. */
function groupsV6(ip6) {
    const c = canonicalV6(ip6); // the URL form is pure hex, '::' at most once
    if (!c) return null;
    const parts = (x) => (x ? x.split(':').map((g) => parseInt(g, 16)) : []);
    const [h, t] = c.split('::');
    const head = parts(h);
    if (t === undefined) return head;
    const tail = parts(t);
    return [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
}
const v4Of = (g) => `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
const zero = (g, from, to) => g.slice(from, to).every((x) => x === 0);

/** The IPv4 address inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d), or null. */
function mappedV4(ip6) {
    const g = groupsV6(ip6);
    return g && zero(g, 0, 5) && g[5] === 0xffff ? v4Of(g) : null;
}

/** The IPv4 address inside a NAT64 address (64:ff9b::/96, RFC 6052), or null. */
function nat64V4(ip6) {
    const g = groupsV6(ip6);
    return g && g[0] === 0x64 && g[1] === 0xff9b && zero(g, 2, 6) ? v4Of(g) : null;
}

/** True only for a public unicast IP address. Anything unparseable is not public. */
function isPublicAddress(address) {
    const ip = bare(address);
    const v = net.isIP(ip);
    if (v === 4) return !V4_BLOCKED.check(ip, 'ipv4');
    if (v !== 6) return false;
    // A mapped or NAT64 address reaches the IPv4 address inside: judge that.
    const v4 = mappedV4(ip) || nat64V4(ip);
    if (v4) return isPublicAddress(v4);
    return V6_GLOBAL.check(ip, 'ipv6') && !V6_BLOCKED.check(ip, 'ipv6');
}

function isLoopback(address) {
    const ip = bare(address);
    if (net.isIP(ip) === 4) return ip.startsWith('127.');
    if (net.isIP(ip) !== 6) return false;
    const v4 = mappedV4(ip);
    return v4 ? v4.startsWith('127.') : canonicalV6(ip) === '::1';
}

// Test-only: an extra allow rule. Off by default, set only by code (tests),
// never from config, environment or a request.
let testAllow = null;
function _setAllowForTests(fn) { testAllow = typeof fn === 'function' ? fn : null; }
function allowed(address) {
    return isPublicAddress(address) || Boolean(testAllow && testAllow(bare(address)));
}

// One log line per refused host, without path or query (signed tokens).
const logged = new Set();
const LOG_MAX = 1000;
function refusal(host, address) {
    const h = bare(host) || '?';
    if (!logged.has(h)) {
        if (logged.size >= LOG_MAX) logged.clear();
        logged.add(h);
        console.warn(`[addr-guard] refused non-public address host=${h} address=${bare(address) || '?'}`);
    }
    return Object.assign(new Error(`refused non-public address for ${h}`), { code: CODE, host: h });
}

/** True when `err` (or anything in its cause chain) is a guard refusal. */
function isRefusal(err) {
    for (let e = err, i = 0; e && i < 6; e = e.cause, i++) {
        if (e.code === CODE) return true;
    }
    return false;
}

// Base lookup: the DNS fallback the proxy already used. Swappable in tests.
let baseLookup = lookupWithFallback;
function _setLookupForTests(fn) { baseLookup = typeof fn === 'function' ? fn : lookupWithFallback; }

/**
 * A dns.lookup-compatible function over `lookup` that answers only the
 * allowed (public) addresses of a name, and refuses the name when it has
 * none. A host with public and private answers is reached on a public one.
 */
function publicLookup(lookup, name) {
    return function guardLookup(hostname, options, callback) {
        if (typeof options === 'function') { callback = options; options = {}; }
        const opts = typeof options === 'number' ? { family: options } : (options || {});
        lookup(hostname, { ...opts, all: true }, (err, address, family) => {
            if (err) return callback(err);
            const list = (Array.isArray(address) ? address : [{ address, family }]).filter((a) => a && a.address);
            const ok = list.filter((a) => allowed(a.address));
            if (!ok.length) return callback(refusal(name || hostname, list[0] && list[0].address));
            if (opts.all) return callback(null, ok);
            return callback(null, ok[0].address, ok[0].family || net.isIP(ok[0].address));
        });
    };
}
const guardedLookup = publicLookup((h, o, cb) => baseLookup(h, o, cb));

// This machine's own public addresses. A connection to them never leaves the
// machine, so it can skip the firewall and reach ports closed to the internet.
// Only the web server's ports stay open: our own public base url is there.
let ownAddresses = () => Object.values(os.networkInterfaces()).flat().filter(Boolean).map((i) => i.address);
function _setOwnAddressesForTests(fn) { ownAddresses = fn; }
const defaultOwnAddresses = ownAddresses;
const WEB_PORTS = new Set([80, 443]);
function ownClosedPort(address, port) {
    if (WEB_PORTS.has(Number(port))) return false;
    const ip = mappedV4(bare(address)) || bare(address);
    return isPublicAddress(ip) && ownAddresses().some((a) => bare(a) === ip);
}

/** Refuse a socket whose connected peer is not allowed. Returns true when refused. */
function refuseSocket(socket, host) {
    const peer = socket.remoteAddress;
    if (peer && allowed(peer) && !ownClosedPort(peer, socket.remotePort)) return false;
    socket.destroy(refusal(host, peer));
    return true;
}

/**
 * A keep-alive http(s).Agent with the guard at connection level. `options`
 * are the usual Agent options; `lookup` is replaced by the guarded lookup
 * over the DNS fallback.
 */
function guardedAgent(Agent, options = {}) {
    const agent = new Agent({ ...options, lookup: guardedLookup });
    const create = agent.createConnection.bind(agent);
    agent.createConnection = function createGuardedConnection(opts, cb) {
        const host = bare(opts.host || opts.hostname);
        if (net.isIP(host) && !allowed(host)) {
            const err = refusal(host, host);
            process.nextTick(() => cb(err));
            return undefined;
        }
        const socket = create(opts, cb);
        // Registered before the request's own listeners: runs before any
        // request byte is flushed to the socket.
        if (socket) socket.once('connect', () => refuseSocket(socket, host));
        return socket;
    };
    return agent;
}

// ---- our own media routes --------------------------------------------------
const OWN_PREFIXES = ['/mm/hls/', '/showsst/m/', '/media/inline/', '/castle-demux/', '/hybrid/', '/cast/'];
const OWN_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
let ownPort = null;
/** Called once the server listens: our own loopback origin uses this port. */
function setOwnPort(port) { const p = Number(port); ownPort = Number.isInteger(p) && p > 0 ? p : null; }
function currentOwnPort() { return ownPort || Number(process.env.PORT) || 8787; }

/** True for one of our own media routes on this process's loopback origin. */
function isOwnRouteUrl(value) {
    let u;
    try { u = typeof value === 'string' ? new URL(value) : new URL(value.href); } catch { return false; }
    if (u.protocol !== 'http:' || u.username || u.password || !OWN_HOSTS.has(u.hostname)) return false;
    if (Number(u.port || 80) !== currentOwnPort()) return false;
    return OWN_PREFIXES.some((p) => u.pathname.startsWith(p)) && !u.pathname.includes('/../');
}

// Sockets of our own media routes: opened outside the provider scope and
// marked, so a provider run may reuse them (they reach only our own port).
const OWN = Symbol('addrGuardOwnRoute');
const ownAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
{
    const create = ownAgent.createConnection.bind(ownAgent);
    ownAgent.createConnection = (opts, cb) => providerScope.exit(() => {
        const socket = create(opts, cb);
        if (socket) socket[OWN] = true;
        return socket;
    });
}

/**
 * node-fetch `agent` option: a function called for the first request and
 * every redirect, so each URL is judged on its own.
 */
function agentPicker({ http: httpAgent, https: httpsAgent }) {
    return function pickAgent(parsedUrl) {
        if (isOwnRouteUrl(parsedUrl)) return ownAgent;
        return parsedUrl.protocol === 'https:' ? httpsAgent : httpAgent;
    };
}

// ---- built-in fetch (undici) -------------------------------------------------
let dispatcherCache = null;
/** An undici dispatcher with the guard in its connector. Default pool settings. */
function dispatcher() {
    if (dispatcherCache) return dispatcherCache;
    const { Agent, buildConnector } = require('undici');
    const base = buildConnector({ lookup: guardedLookup });
    const connect = (opts, cb) => {
        const host = bare(opts.hostname);
        if (net.isIP(host) && !allowed(host)) return cb(refusal(host, host));
        return base(opts, (err, socket) => {
            if (err) return cb(err);
            if (refuseSocket(socket, host)) return cb(refusal(host, socket.remoteAddress));
            return cb(null, socket);
        });
    };
    dispatcherCache = new Agent({ connect });
    return dispatcherCache;
}

let ownDispatcherCache = null;
function ownDispatcher() {
    // Our own media routes connect outside the provider scope (below), so a
    // provider run that reaches them through guardedFetch is not refused.
    if (!ownDispatcherCache) {
        const { Agent, buildConnector } = require('undici');
        const base = buildConnector({});
        ownDispatcherCache = new Agent({ connect: (opts, cb) => providerScope.exit(() => base(opts, (err, socket) => {
            if (socket) socket[OWN] = true;
            cb(err, socket);
        })) });
    }
    return ownDispatcherCache;
}

/**
 * globalThis.fetch with the guard. Every redirect hop connects through the
 * guarded dispatcher. Our own media routes go unguarded with redirects off
 * (they never redirect), so they cannot hop onto another loopback path.
 * A stubbed globalThis.fetch (tests) receives the same call.
 */
function guardedFetch(url, init = {}) {
    if (isOwnRouteUrl(String(url))) {
        return globalThis.fetch(url, { ...init, redirect: 'manual', dispatcher: ownDispatcher() });
    }
    return globalThis.fetch(url, { ...init, dispatcher: dispatcher() });
}

// ---- every connection a provider makes -----------------------------------------
// Review 2026-12-26 (finding 3): code providers fetch with plain fetch, axios,
// node-fetch and their own agents, so a guard per client misses most of them.
// The guard sits under all of them, once: inside asProvider(fn) every new TCP
// or TLS socket is checked as above (IP literal before connecting, every DNS
// answer at connect time, the connected peer before any byte is written), a
// pooled http(s) or undici socket opened outside the scope is checked when it
// is reused, and the built-in fetch uses a guarded pool of its own. A refusal
// is a normal rejected request, never an uncaught exception. Outside asProvider nothing changes: the proxy, Supabase,
// TMDB and tests keep their own clients and pools.
const { AsyncLocalStorage } = require('node:async_hooks');
const providerScope = new AsyncLocalStorage();
const inProviderScope = () => providerScope.getStore() === true;
const OPENED = Symbol('addrGuardChecked');

const unchecked = (socket) => !socket[OPENED] && !socket[OWN];
function badPeer(socket) {
    const peer = socket.remoteAddress;
    return !peer || !allowed(peer) || ownClosedPort(peer, socket.remotePort);
}
const ignore = () => {};

let installed = false;
function installProviderGuard() {
    if (installed) return;
    installed = true;
    const dns = require('node:dns');
    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function guardedConnect(...args) {
        if (!inProviderScope()) return connect.apply(this, args);
        let options; let cb;
        if (Array.isArray(args[0])) [options, cb] = args[0];
        else if (args[0] !== null && typeof args[0] === 'object') [options, cb] = args;
        else return connect.apply(this, args); // (port, host) forms: net.connect normalises to an object first
        if (typeof cb !== 'function') cb = undefined;
        if (options.path) { // a unix socket is local by definition
            process.nextTick(() => this.destroy(refusal('unix-socket', 'local')));
            return this;
        }
        const host = bare(options.host || 'localhost');
        if (net.isIP(host) && !allowed(host)) {
            process.nextTick(() => this.destroy(refusal(host, host)));
            return this;
        }
        const next = { ...options, lookup: publicLookup(options.lookup || dns.lookup, host) };
        this[OPENED] = true;
        // First listener: runs before any queued request byte is flushed.
        this.once('connect', () => refuseSocket(this, host));
        return cb ? connect.call(this, next, cb) : connect.call(this, next);
    };
    // A keep-alive socket from an http(s) pool, reused inside the scope.
    const reuse = http.Agent.prototype.reuseSocket;
    http.Agent.prototype.reuseSocket = function guardedReuse(socket, req) {
        if (inProviderScope() && unchecked(socket) && badPeer(socket)) {
            const err = refusal(req && req.host, socket.remoteAddress);
            // The request carries the refusal; it destroys the socket when it
            // is handed over (a destroyed request never writes).
            socket.on('error', ignore);
            req.destroy(err);
        }
        return reuse.call(this, socket, req);
    };
    // An undici socket (a custom Agent passed as `dispatcher`) opened outside
    // the scope and reused inside it: checked before the request is written.
    require('node:diagnostics_channel').subscribe('undici:client:sendHeaders', ({ socket }) => {
        if (socket && inProviderScope() && unchecked(socket) && badPeer(socket)) socket.destroy(refusal('reused', socket.remoteAddress));
    });
    // The built-in fetch: inside the scope, a pool of its own with the guard.
    const KEY = Symbol.for('undici.globalDispatcher.1');
    const { Agent, Dispatcher } = require('undici');
    const plain = globalThis[KEY] || new Agent();
    class ScopedDispatcher extends Dispatcher {
        dispatch(opts, handler) { return (inProviderScope() ? dispatcher() : plain).dispatch(opts, handler); }
        close(...a) { return plain.close(...a); }
        destroy(...a) { return plain.destroy(...a); }
    }
    globalThis[KEY] = new ScopedDispatcher();
}

/** Run fn as provider code: every connection it makes is checked (see above). */
function asProvider(fn) {
    installProviderGuard();
    return providerScope.run(true, fn);
}

// ---- route helpers -----------------------------------------------------------
/**
 * Resolve-and-check a URL before route work starts, so routes that swallow
 * fetch errors can still answer 403. The connection-level guard is the real
 * defence; this only gives the caller a clear answer early.
 * Resolves true when the URL is refused. DNS failures are not refusals.
 */
async function refusesUrl(value) {
    let u;
    try { u = new URL(String(value)); } catch { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (isOwnRouteUrl(u.href)) return false;
    const host = bare(u.hostname);
    if (net.isIP(host)) {
        if (allowed(host)) return false;
        refusal(host, host);
        return true;
    }
    return new Promise((resolve) => {
        guardedLookup(host, { all: true }, (err) => resolve(isRefusal(err)));
    });
}

/**
 * For a saved address (lib/providers/schema.js): 'private' when the guard
 * refuses it, 'unresolved' when its name has no DNS answer (a provider would
 * fail on it at every call), else null.
 */
async function saveProblem(value) {
    let u;
    try { u = new URL(String(value)); } catch { return 'unresolved'; }
    const host = bare(u.hostname);
    if (net.isIP(host)) return allowed(host) ? null : 'private';
    return new Promise((resolve) => {
        guardedLookup(host, { all: true }, (err) => resolve(!err ? null : isRefusal(err) ? 'private' : 'unresolved'));
    });
}

/** The 403 every route answers for a refused address. */
function sendRefused(res) {
    if (res.headersSent) { try { res.destroy(); } catch { /* gone */ } return; }
    res.status(403).json({ error: 'address not allowed' });
}

module.exports = {
    CODE,
    isPublicAddress,
    isLoopback,
    isRefusal,
    guardedLookup,
    guardedAgent,
    agentPicker,
    dispatcher,
    guardedFetch,
    refusesUrl,
    saveProblem,
    sendRefused,
    isOwnRouteUrl,
    setOwnPort,
    _setOwnAddressesForTests: (fn) => _setOwnAddressesForTests(fn || defaultOwnAddresses),
    asProvider, inProviderScope, installProviderGuard,
    _refuseSocket: refuseSocket, _setAllowForTests,
    _setLookupForTests,
    _baseLookup: () => baseLookup,
};
