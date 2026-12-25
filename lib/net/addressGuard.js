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
// Our own media routes (MultiMovies /mm/hls/, ShowsSt /showsst/m/, castle
// demux, hybrid, cast) are built on http://127.0.0.1:<PORT> when
// PUBLIC_BASE_URL is unset (lib/media/mmDash.js envBase), and the ShowsSt
// inline row then reaches /m3u8-proxy as that URL. Those exact paths on this
// process's own port stay allowed; every other loopback URL is refused.

const http = require('node:http');
const https = require('node:https');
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

/** The IPv4 address inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d), or null. */
function mappedV4(ip6) {
    const c = canonicalV6(ip6);
    if (!c) return null;
    let m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(c);
    if (m) return m[1];
    m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(c);
    if (!m) return null;
    const hi = parseInt(m[1], 16); const lo = parseInt(m[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** True only for a public unicast IP address. Anything unparseable is not public. */
function isPublicAddress(address) {
    const ip = bare(address);
    const v = net.isIP(ip);
    if (v === 4) return !V4_BLOCKED.check(ip, 'ipv4');
    if (v !== 6) return false;
    const v4 = mappedV4(ip);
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

/** A dns.lookup-compatible function that refuses names with any non-public address. */
function guardedLookup(hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    const opts = typeof options === 'number' ? { family: options } : (options || {});
    baseLookup(hostname, opts, (err, address, family) => {
        if (err) return callback(err);
        const list = Array.isArray(address) ? address : [{ address, family }];
        const bad = list.find((a) => !allowed(a && a.address));
        if (bad || !list.length) return callback(refusal(hostname, bad && bad.address));
        return callback(null, address, family);
    });
}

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
const OWN_PREFIXES = ['/mm/hls/', '/showsst/m/', '/castle-demux/', '/hybrid/', '/cast/'];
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

const ownAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });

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
    if (!ownDispatcherCache) ownDispatcherCache = new (require('undici').Agent)();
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

/** The 403 every route answers for a refused address. */
function sendRefused(res) {
    if (res.headersSent) { try { res.destroy(); } catch { /* gone */ } return; }
    res.status(403).json({ error: 'address not allowed' });
}

const defaultAgents = {
    http: guardedAgent(http.Agent, { keepAlive: true }),
    https: guardedAgent(https.Agent, { keepAlive: true }),
};

module.exports = {
    CODE,
    isPublicAddress,
    isLoopback,
    isRefusal,
    guardedLookup,
    guardedAgent,
    agentPicker,
    defaultAgentFor: agentPicker(defaultAgents),
    dispatcher,
    guardedFetch,
    refusesUrl,
    sendRefused,
    isOwnRouteUrl,
    setOwnPort,
    _setOwnAddressesForTests: (fn) => _setOwnAddressesForTests(fn || defaultOwnAddresses),
    _refuseSocket: refuseSocket, _setAllowForTests,
    _setLookupForTests,
    _baseLookup: () => baseLookup,
};
