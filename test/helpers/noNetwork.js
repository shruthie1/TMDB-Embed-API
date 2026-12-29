'use strict';
// Loaded before every test file (package.json "test": node --require). No test reaches the network:
// a socket to anything but loopback, and a DNS question for any name but localhost, fail at once
// with code ENETBLOCKED. Global fetch (undici), node-fetch, http and https all connect through
// net.Socket, so one guard covers them. Unix sockets and pipes stay open (child processes, IPC).
// NET_BLOCK_LOG=<file>: each refused host is appended there (proof that a run tried nothing).

const net = require('net');
const dns = require('dns');
const fs = require('fs');

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|::1|0:0:0:0:0:0:0:1|::ffff:127(\.\d{1,3}){3}|\[::1\])$/i;
const isLoopback = (host) => LOOPBACK.test(String(host || 'localhost'));

// A refused lookup answers ENOTFOUND, as an offline machine would, so code that falls back on a
// failed lookup (utils/dnsFallback.js) still takes its tested path. netBlocked marks it as ours.
function refused(what, host) {
    if (process.env.NET_BLOCK_LOG) {
        try { fs.appendFileSync(process.env.NET_BLOCK_LOG, `${what} ${host} ${process.argv[1] || ''}\n`); } catch { /* the log is a proof aid only */ }
    }
    return Object.assign(new Error(`test network block: ${what} ${host} refused`), { code: what === 'lookup' ? 'ENOTFOUND' : 'ENETBLOCKED', netBlocked: true, hostname: String(host) });
}

function hostOf(args) {
    const a = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (a && typeof a === 'object') return a.path ? null : (a.host || a.hostname || 'localhost');
    if (typeof a === 'number' || (typeof a === 'string' && /^\d+$/.test(a))) return typeof args[1] === 'string' ? args[1] : 'localhost';
    if (typeof a === 'string') return null;
    return 'localhost';
}

const IP = /^(\d{1,3}(\.\d{1,3}){3}|\[?[0-9a-f:]+\]?)$/i;

// A name is let through to the lookup net would use (a test may stub it), and the address that
// lookup gives must be loopback. The real dns.lookup below refuses every outside name anyway.
function guardedLookup(inner) {
    return function lookupThenCheck(hostname, opts, cb) {
        const done = typeof opts === 'function' ? opts : cb;
        const o = typeof opts === 'function' ? {} : opts;
        inner(hostname, o, (err, address, family) => {
            if (err) return done(err);
            const list = Array.isArray(address) ? address.map((a) => a.address) : [address];
            const outside = list.find((a) => !isLoopback(a));
            if (outside) return done(refused('connect', `${hostname}->${outside}`));
            return done(null, address, family);
        });
    };
}

function withGuard(args, host) {
    const a = Array.isArray(args[0]) ? args[0][0] : args[0];
    const cb = args.find((x) => typeof x === 'function');
    const opts = a && typeof a === 'object' ? { ...a } : { port: Number(a), host };
    opts.lookup = guardedLookup(opts.lookup || dns.lookup);
    return cb ? [opts, cb] : [opts];
}

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function blockedConnect(...args) {
    const host = hostOf(args);
    if (host === null || isLoopback(host)) return realConnect.apply(this, args);
    if (!IP.test(host)) return realConnect.apply(this, withGuard(args, host));
    const err = refused('connect', host);
    process.nextTick(() => this.destroy(err));
    return this;
};

const realLookup = dns.lookup;
dns.lookup = function blockedLookup(host, options, cb) {
    const done = typeof options === 'function' ? options : cb;
    if (isLoopback(host)) return realLookup.call(dns, host, options, cb);
    const err = refused('lookup', host);
    process.nextTick(() => done(err));
    return {};
};
const realPLookup = dns.promises.lookup;
dns.promises.lookup = async function blockedPLookup(host, options) {
    if (isLoopback(host)) return realPLookup.call(dns.promises, host, options);
    throw refused('lookup', host);
};
for (const name of ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveTxt']) {
    if (typeof dns[name] === 'function') {
        dns[name] = function blockedResolve(host, ...rest) {
            const done = rest[rest.length - 1];
            process.nextTick(() => done(refused('resolve', host)));
        };
    }
    if (typeof dns.promises[name] === 'function') dns.promises[name] = async (host) => { throw refused('resolve', host); };
}

module.exports = { isLoopback };
