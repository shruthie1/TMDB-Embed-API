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

/** True when the URL may be fetched at all: https (or http when allowed), no user or password. */
function schemeOk(url, { httpsOnly = true } = {}) {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return true;
    return !httpsOnly && u.protocol === 'http:';
}

/**
 * One guarded request, redirects followed by hand. Returns the node-fetch
 * response of the last hop and its URL. opts: headers, timeoutMs, signal,
 * method, httpsOnly (default true).
 */
async function request(url, opts = {}) {
    const httpsOnly = opts.httpsOnly !== false;
    const signals = [AbortSignal.timeout(Number(opts.timeoutMs) || 8000)];
    if (opts.signal) signals.push(opts.signal);
    const signal = AbortSignal.any(signals);
    let at = String(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!schemeOk(at, { httpsOnly })) throw schemeError(at);
        const res = await nodeFetch(at, {
            method: opts.method || 'GET', headers: opts.headers || {}, redirect: 'manual', signal, compress: true,
            agent: guard.agentPicker(agentsNow()),
        });
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
            const next = new URL(res.headers.get('location'), at).href;
            try { res.body && res.body.resume && res.body.resume(); } catch { /* drained */ }
            at = next;
            continue;
        }
        return { res, url: at };
    }
    throw Object.assign(new Error(`too many redirects (${safeHost(url)})`), { code: 'EREDIRECTS' });
}

async function boundedBuffer(res, max) {
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= max) { try { res.body.destroy(); } catch { /* closed */ } break; }
    }
    return Buffer.concat(chunks).subarray(0, max);
}

/** GET -> { status, text, url }. Same shape as lib/media/taggedHlsRow fetchText. */
async function fetchText(url, headers = {}, timeoutMs = 6000, opts = {}) {
    const { res, url: last } = await request(url, { ...opts, headers, timeoutMs });
    const text = (await boundedBuffer(res, TEXT_MAX)).toString('utf8');
    return { status: res.status, text, url: last };
}

/** GET of at most `max` bytes -> { status, bytes, contentType, url }. */
async function fetchBytes(url, headers = {}, timeoutMs = 8000, max = 65536, opts = {}) {
    const { res, url: last } = await request(url, { ...opts, headers: { ...headers, Range: `bytes=0-${max - 1}` }, timeoutMs });
    const bytes = await boundedBuffer(res, max);
    return { status: res.status, bytes, contentType: res.headers.get('content-type') || '', url: last };
}

/** The linked type's page read: (url, { signal, headers }) -> { status, text }. */
async function fetchPage(url, options = {}) {
    const r = await fetchText(url, options.headers || {}, 8000, { signal: options.signal });
    return { status: r.status, text: r.text };
}

/**
 * The json-source read: (url, { signal, headers, timeoutMs, bytes, maxBytes }) ->
 * { status, text | bytes, retryAfter, url }. Text over maxBytes is an error
 * (a cut JSON answer must not parse as a smaller one); bytes are cut at maxBytes.
 */
async function read(url, opts = {}) {
    const max = Number(opts.maxBytes) || (opts.bytes ? 65536 : TEXT_MAX);
    const { res, url: last } = await request(url, { headers: opts.headers || {}, timeoutMs: opts.timeoutMs || 10000, signal: opts.signal });
    const retryAfter = res.headers.get('retry-after');
    const buf = await boundedBuffer(res, opts.bytes ? max : max + 1);
    if (opts.bytes) return { status: res.status, bytes: buf, retryAfter, url: last };
    if (buf.length > max) throw Object.assign(new Error(`answer larger than ${max} bytes (${safeHost(url)})`), { code: 'ETOOBIG' });
    return { status: res.status, text: buf.toString('utf8'), retryAfter, url: last };
}

module.exports = { fetchText, fetchBytes, fetchPage, read, request, schemeOk };
