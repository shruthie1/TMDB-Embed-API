'use strict';
// Fetches for records an admin wrote (custom providers, the admin test).
// docs/provider-architecture.md section 9: https only, public addresses only.
//
// The address guard (lib/net/addressGuard.js, step 1) runs at connection
// level on every hop. Redirects are followed here, one hop at a time, so each
// hop is checked for https before it is fetched. A refused address fails with
// code EPRIVATEADDR, a refused scheme with code EBADSCHEME.
//
// Loopback in tests needs addressGuard._setAllowForTests; nothing here turns the guard off.

const http = require('node:http');
const https = require('node:https');
const nodeFetch = require('node-fetch');
const guard = require('../net/addressGuard');

const MAX_REDIRECTS = 5;
const TEXT_MAX = 4 * 1024 * 1024;

let agents = null;
function agentsNow() {
    if (!agents) {
        agents = {
            http: guard.guardedAgent(http.Agent, { keepAlive: true }),
            https: guard.guardedAgent(https.Agent, { keepAlive: true }),
        };
    }
    return agents;
}

function schemeError(url) {
    return Object.assign(new Error(`refused address: https only (${safeHost(url)})`), { code: 'EBADSCHEME' });
}
function safeHost(url) { try { return new URL(url).host; } catch { return '?'; } }
function originOf(url) { try { return new URL(url).origin; } catch { return null; } }
// Never sent to another origin after a redirect (review I1).
const CREDENTIAL_HEADERS = /^(authorization|proxy-authorization|cookie)$/i;
// The header names lib/providers/schema.js and jsonSource2.js call secret-looking.
const SECRET_NAME = /key|token|secret|passw|session|signature|auth|cookie|bearer|credential/i;

/**
 * A network error names the host only (review B1): node-fetch puts the whole
 * address (path and query, where a secret can sit) in its message. The code,
 * errno and type stay, so callers that classify errors see the same values.
 */
function hostOnly(e, url) {
    if (!e || typeof e !== 'object' || typeof e.message !== 'string') return e;
    const host = safeHost(url);
    const strip = (t) => t.split(url).join(host).split(String(url).replace(/\/$/, '')).join(host);
    const reason = /, reason: /.test(e.message) ? e.message.slice(e.message.indexOf(', reason: ') + 10) : e.message;
    const msg = e.name === 'AbortError' ? strip(e.message) : `request to ${host} failed, reason: ${strip(reason)}`;
    try {
        const stackTail = typeof e.stack === 'string' && e.stack.includes('\n') ? e.stack.slice(e.stack.indexOf('\n')) : '';
        e.message = msg;
        e.stack = `${e.name || 'Error'}: ${msg}${stackTail}`;
    } catch { return Object.assign(new Error(msg), { code: e.code, errno: e.errno, type: e.type }); }
    return e;
}

/** True when the URL may be fetched at all: https (or http when allowed), no user or password. */
function schemeOk(url, { httpsOnly = true } = {}) {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return true;
    return !httpsOnly && u.protocol === 'http:';
}

/**
 * What the next hop of a redirect sends (pure; test/engineShared.test.js runs
 * the shared redirect cases with it). 301, 302 and 303 after a non-GET or a
 * body become a GET with no body and no Content-Type or Content-Length; 307
 * and 308 keep the method and the body. Another origin (review I1): no
 * Authorization, Proxy-Authorization or Cookie, no header whose name looks
 * like a secret (the names engine 2 makes a record fill from {secret.*}), no
 * header holding a known secret value; and a body is never resent there
 * (307/308: refused, code EREDIRECTBODY), because the reader cannot tell
 * which body fields came from a secret. Referer, User-Agent and every other
 * header go on.
 */
function nextHop({ status, method = 'GET', body, headers = {}, from, to, secretValues = [] }) {
    let h = { ...headers };
    if (status !== 307 && status !== 308 && (method !== 'GET' || body !== undefined)) {
        if (method !== 'HEAD') method = 'GET';
        body = undefined;
        h = Object.fromEntries(Object.entries(h).filter(([k]) => !/^content-(type|length)$/i.test(k)));
    }
    if (originOf(to) !== originOf(from)) {
        const { holdsSecret } = require('./secretScrub');
        h = Object.fromEntries(Object.entries(h).filter(([k, v]) => !CREDENTIAL_HEADERS.test(k) && !SECRET_NAME.test(k) && !holdsSecret(v, secretValues)));
        if (body !== undefined) {
            throw Object.assign(new Error(`refused: a ${status} redirect to another origin (${safeHost(to)}) would resend the request body`), { code: 'EREDIRECTBODY' });
        }
    }
    return { method, body, headers: h };
}

/**
 * One guarded request, redirects followed by hand. Returns the node-fetch
 * response of the last hop and its URL. opts: headers, timeoutMs, signal,
 * method, httpsOnly (default true), secretValues (values a cross-origin hop
 * must not carry, besides every env PROVIDER_SECRET_* value).
 */
async function request(url, opts = {}) {
    const httpsOnly = opts.httpsOnly !== false;
    const signals = [AbortSignal.timeout(Number(opts.timeoutMs) || 8000)];
    if (opts.signal) signals.push(opts.signal);
    const signal = AbortSignal.any(signals);
    let at = String(url);
    // A body (engine 2 POST) goes with the method. A redirect after it:
    // 301, 302 and 303 become a GET with no body (and no Content-Type);
    // 307 and 308 keep the method and the body. Every hop runs the same checks.
    let method = opts.method || 'GET';
    let body = opts.body === undefined || opts.body === null ? undefined : opts.body;
    let headers = { ...(opts.headers || {}) };
    const secretValues = Array.isArray(opts.secretValues) ? opts.secretValues : [];
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!schemeOk(at, { httpsOnly })) throw schemeError(at);
        let res;
        try {
            res = await nodeFetch(at, {
                method, headers, ...(body !== undefined ? { body } : {}), redirect: 'manual', signal, compress: true,
                agent: guard.agentPicker(agentsNow()),
            });
        } catch (e) {
            throw hostOnly(e, at);
        }
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
            const next = new URL(res.headers.get('location'), at).href;
            try { res.body && res.body.resume && res.body.resume(); } catch { /* drained */ }
            // A refused scheme stays the first answer for a refused hop (EBADSCHEME).
            if (!schemeOk(next, { httpsOnly })) throw schemeError(next);
            ({ method, body, headers } = nextHop({ status: res.status, method, body, headers, from: at, to: next, secretValues }));
            at = next;
            continue;
        }
        return { res, url: at };
    }
    throw Object.assign(new Error(`too many redirects (${safeHost(url)})`), { code: 'EREDIRECTS' });
}

async function boundedBuffer(res, max, url) {
    const chunks = [];
    let size = 0;
    try {
        for await (const chunk of res.body) {
            chunks.push(chunk);
            size += chunk.length;
            if (size >= max) { try { res.body.destroy(); } catch { /* closed */ } break; }
        }
    } catch (e) {
        // node-fetch names the whole address in a body error too (review B1).
        throw url ? hostOnly(e, url) : e;
    }
    return Buffer.concat(chunks).subarray(0, max);
}

/** GET -> { status, text, url }. Same shape as lib/media/taggedHlsRow fetchText. */
async function fetchText(url, headers = {}, timeoutMs = 6000, opts = {}) {
    const { res, url: last } = await request(url, { ...opts, headers, timeoutMs });
    const text = (await boundedBuffer(res, TEXT_MAX, last)).toString('utf8');
    return { status: res.status, text, url: last };
}

/** GET of at most `max` bytes -> { status, bytes, contentType, url }. */
async function fetchBytes(url, headers = {}, timeoutMs = 8000, max = 65536, opts = {}) {
    const { res, url: last } = await request(url, { ...opts, headers: { ...headers, Range: `bytes=0-${max - 1}` }, timeoutMs });
    const bytes = await boundedBuffer(res, max, last);
    return { status: res.status, bytes, contentType: res.headers.get('content-type') || '', url: last };
}

/** The linked type's page read: (url, { signal, headers }) -> { status, text }. */
async function fetchPage(url, options = {}) {
    const r = await fetchText(url, options.headers || {}, 8000, { signal: options.signal });
    return { status: r.status, text: r.text };
}

/**
 * The json-source read: (url, { signal, headers, timeoutMs, bytes, maxBytes, method, body }) ->
 * { status, text | bytes, retryAfter, url }. Text over maxBytes is an error
 * (a cut JSON answer must not parse as a smaller one); bytes are cut at maxBytes.
 */
async function read(url, opts = {}) {
    const max = Number(opts.maxBytes) || (opts.bytes ? 65536 : TEXT_MAX);
    if (opts.body !== undefined && opts.body !== null && typeof opts.body !== 'string') throw Object.assign(new Error('read: body must be a string'), { code: 'EBADBODY' });
    if (opts.body !== undefined && opts.body !== null && (!opts.method || opts.method === 'GET')) throw Object.assign(new Error('read: a body needs a method other than GET'), { code: 'EBADBODY' });
    const { res, url: last } = await request(url, { headers: opts.headers || {}, timeoutMs: opts.timeoutMs || 10000, signal: opts.signal, secretValues: opts.secretValues,
        ...(opts.method ? { method: opts.method } : {}), ...(opts.body !== undefined && opts.body !== null ? { body: opts.body } : {}) });
    const retryAfter = res.headers.get('retry-after');
    const buf = await boundedBuffer(res, opts.bytes ? max : max + 1, last);
    if (opts.bytes) return { status: res.status, bytes: buf, retryAfter, url: last };
    if (buf.length > max) throw Object.assign(new Error(`answer larger than ${max} bytes (${safeHost(url)})`), { code: 'ETOOBIG' });
    return { status: res.status, text: buf.toString('utf8'), retryAfter, url: last };
}

// The engine asks before it sends a POST: this reader sends the body.
read.acceptsBody = true;

module.exports = { fetchText, fetchBytes, fetchPage, read, request, schemeOk, nextHop };
