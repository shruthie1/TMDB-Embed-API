'use strict';
// Answers of the per-server code that was removed after 67612af (providers/castletv.js,
// providers/multimovies.js, providers/showsst.js, providers/vidrock.js, providers/onetouchtv.js,
// providers/hubcloud.js resolvers). A parity test compared the engine with that code on the same
// inputs; the old side is now frozen here, so the engine side stays guarded.
//
//   const old = require('./helpers/frozen')('engine4Proof');
//   assert.deepEqual(engineFn(x), old.call('mm.sourceLanguage', x));
//   assert.equal(old.hash(engineViews), old.digest('plan f0', () => inputs.map((x) => old.live('mm.x', x))));
//
// The answers live in test/fixtures/frozen-67612af/<suite>.json, one per name and argument list.
// FROZEN_CAPTURE=<module path> starts a capture run: that module (kept outside the repo) answers
// call(name, args) and oldModule(file) from the 67612af code, digest() and value() run their compute
// function, and the file is rewritten at exit. A normal run never computes an old answer: a missing one is an error.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function enc(v) {
    if (v === undefined) return { $: 'u' };
    if (typeof v === 'number' && !Number.isFinite(v)) return { $: 'n', v: String(v) };
    if (typeof v === 'bigint') return { $: 'i', v: String(v) };
    if (typeof v === 'function' || typeof v === 'symbol') throw new Error(`frozen: a ${typeof v} cannot be frozen`);
    if (v === null || typeof v !== 'object') return v;
    if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { $: 'b', v: Buffer.from(v).toString('hex') };
    if (v instanceof Map) return { $: 'm', v: [...v].map(([k, x]) => [enc(k), enc(x)]) };
    if (v instanceof Set) return { $: 's', v: [...v].map(enc) };
    if (v instanceof RegExp) return { $: 'r', v: v.source, f: v.flags };
    if (v instanceof Date) return { $: 'd', v: v.toISOString() };
    if (v instanceof Error) return { $: 'e', v: v.message };
    if (Array.isArray(v)) return v.map(enc);
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]));
    return Object.prototype.hasOwnProperty.call(v, '$') ? { $: 'o', v: o } : o;
}

function dec(v) {
    if (Array.isArray(v)) return v.map(dec);
    if (v === null || typeof v !== 'object') return v;
    switch (v.$) {
        case undefined: return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
        case 'u': return undefined;
        case 'n': return Number(v.v);
        case 'i': return BigInt(v.v);
        case 'b': return Buffer.from(v.v, 'hex');
        case 'm': return new Map(v.v.map(([k, x]) => [dec(k), dec(x)]));
        case 's': return new Set(v.v.map(dec));
        case 'r': return new RegExp(v.v, v.f);
        case 'd': return new Date(v.v);
        case 'e': return new Error(v.v);
        case 'o': return Object.fromEntries(Object.entries(v.v).map(([k, x]) => [k, dec(x)]));
        default: throw new Error(`frozen: unknown tag ${v.$}`);
    }
}

// Keys sorted: two values deepStrictEqual accepts give one hash whatever their key order.
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(canon(enc(v)))).digest('hex');
const keyOf = (name, args) => `${name} ${hash(args).slice(0, 20)}`;

module.exports = function frozen(suite) {
    if (!/^[A-Za-z0-9-]+$/.test(suite)) throw new Error(`frozen: bad suite ${suite}`);
    const file = path.join(__dirname, '..', 'fixtures', 'frozen-67612af', `${suite}.json`);
    const capture = process.env.FROZEN_CAPTURE ? require(path.resolve(process.env.FROZEN_CAPTURE)) : null;
    const store = capture ? {} : JSON.parse(fs.readFileSync(file, 'utf8'));
    if (capture) {
        process.on('exit', () => {
            const sorted = Object.fromEntries(Object.keys(store).sort().map((k) => [k, store[k]]));
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, JSON.stringify(sorted, null, 1) + '\n');
        });
    }
    const read = (key) => {
        if (!Object.prototype.hasOwnProperty.call(store, key)) throw new Error(`frozen ${suite}: no answer for ${key} (inputs changed: capture again at 67612af)`);
        return dec(store[key]);
    };
    return {
        hash,
        /** The 67612af answer of `name` for these arguments. */
        call(name, ...args) {
            const key = keyOf(name, args);
            if (capture) store[key] = enc(capture.call(name, args));
            return read(key);
        },
        /** Inside a digest's compute(): the 67612af answer, not stored. Never in a normal run. */
        live(name, ...args) {
            if (!capture) throw new Error(`frozen ${suite}: live(${name}) runs only in a capture run`);
            return capture.call(name, args);
        },
        /** The 67612af value under `name` (compute() may be async); compute() runs only in a capture run. */
        value(name, compute) {
            if (!capture) return read(name);
            const v = compute();
            if (v && typeof v.then === 'function') return v.then((x) => { store[name] = enc(x); return read(name); });
            store[name] = enc(v);
            return read(name);
        },
        /** Inside a compute(): the 67612af provider file (`names`: its internal functions; `stubs`: modules it requires). */
        oldModule(file, names, stubs) {
            if (!capture) throw new Error(`frozen ${suite}: oldModule(${file}) runs only in a capture run`);
            return capture.oldModule(file, names, stubs);
        },
        /** The 67612af digest under `name`; compute() runs only in a capture run. */
        digest(name, compute) {
            if (capture) store[name] = hash(compute());
            return read(name);
        },
    };
};
