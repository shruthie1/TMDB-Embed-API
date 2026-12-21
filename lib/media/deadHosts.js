'use strict';

// Hosts whose bytes were proven dead lately, across titles (2026-12-21).
//
// Prod 2026-12-17..20: the most common play failure was a MultiMovies row on
// a VidBolt host whose master answers 200 but every segment answers 403
// (APK "ERROR_CODE_IO_BAD_HTTP_STATUS", 10 of 36 failures, 8-10 s lost each).
// segmentVerify's verdict cache is keyed by URL, and each resolve signs a new
// URL, so the next title on the same dead host led again until its own check.
//
// Evidence, per host (the upstream host of the row, through a proxy wrapper):
//   - a byte check that provenDead() accepts (403/404/410, disguised or bad
//     bytes; never a timeout, network error or 5xx), from segmentVerify or a
//     provider's own segment check;
//   - a client failure report whose reason names HTTP 403, 404 or 410. Other
//     client reasons ("stalled", "startup timeout") say nothing about bytes.
// A host is dead when MIN_FILES distinct files failed within WINDOW_MS and no
// check or play succeeded on it since. One success clears it.
//
// Dead never removes a row (CLAUDE.md rule 1). annotate() gives a row with no
// byte check of its own a byteCheck the sort and both clients already read as
// refused, so it sinks inside its language group. A fresh check that passes
// replaces it and clears the host.

const { provenDead } = require('./segmentVerify');

const WINDOW_MS = Number(process.env.DEAD_HOST_WINDOW_MS) || 30 * 60 * 1000;
const MIN_FILES = 2;
const MAX_HOSTS = 500;
const HOST_REASON = /^host /;
const CLIENT_REFUSED = /\bhttp (403|404|410)\b/;

const hosts = new Map(); // host -> { fails: Map(file -> { at, status }), okAt }

function unwrap(url, depth = 0) {
    let u;
    try { u = new URL(String(url), 'http://local.invalid'); } catch { return null; }
    const inner = u.searchParams.get('url');
    if (inner && depth < 2 && /^https?:\/\//i.test(inner)) return unwrap(inner, depth + 1);
    if (u.hostname === 'local.invalid') return null;
    return u;
}

/** Upstream host of a row URL (proxy wrappers unwrapped), or null. */
function hostOf(url) {
    const u = unwrap(url);
    return u ? u.hostname.toLowerCase() : null;
}

function fileOf(url) {
    const u = unwrap(url);
    return u ? `${u.hostname.toLowerCase()}${u.pathname}` : null;
}

// Our own routes (castle demux, /mm/hls/, hybrid): one bad file there must
// never mark our own host dead.
function own(url, skipPrefix) {
    return Boolean(skipPrefix) && String(url).startsWith(skipPrefix);
}

function entry(host) {
    let e = hosts.get(host);
    if (!e) {
        if (hosts.size >= MAX_HOSTS) hosts.delete(hosts.keys().next().value);
        e = { fails: new Map(), okAt: 0 };
        hosts.set(host, e);
    }
    return e;
}

function statusOf(reason) {
    const m = /\bhttp (\d{3})\b/.exec(String(reason || ''));
    return m ? Number(m[1]) : null;
}

function noteFail(host, file, reason, at) {
    if (!host || !file) return;
    const e = entry(host);
    e.fails.set(file, { at, status: statusOf(reason), reason: String(reason || '').slice(0, 60) });
    for (const [k, v] of e.fails) if (at - v.at > WINDOW_MS) e.fails.delete(k);
}

function noteOk(host, at) {
    if (!host) return;
    const e = hosts.get(host);
    if (!e) return;
    e.okAt = at;
    e.fails.clear();
}

/**
 * Record the byte checks on these rows. Our own host annotations are not
 * evidence (they would keep a host dead by themselves).
 */
function noteRows(rows, { now = Date.now(), skipPrefix = null } = {}) {
    for (const s of rows || []) {
        const c = s && s.byteCheck;
        if (!c || typeof s.url !== 'string' || own(s.url, skipPrefix)) continue;
        if (HOST_REASON.test(String(c.reason || ''))) continue;
        if (c.ok === true) noteOk(hostOf(s.url), now);
        else if (provenDead(c)) noteFail(hostOf(s.url), fileOf(s.url), c.reason, now);
    }
}

/**
 * A client play report. mediaIdentity is host + path (utils/store.js
 * mediaIdentityOf), so it names the host without the URL.
 */
function noteReport({ ok, mediaIdentity, reason } = {}, { now = Date.now() } = {}) {
    const id = String(mediaIdentity || '');
    const host = id.split('/')[0].toLowerCase();
    if (!host || !host.includes('.')) return;
    if (ok === true) { noteOk(host, now); return; }
    if (ok === false && CLIENT_REFUSED.test(String(reason || ''))) noteFail(host, id, `client ${String(reason).slice(0, 50)}`, now);
}

/** The host's live dead record, or null. */
function deadInfo(host, now = Date.now()) {
    const e = host && hosts.get(host);
    if (!e) return null;
    const recent = [...e.fails.values()].filter((v) => now - v.at <= WINDOW_MS && v.at >= e.okAt);
    if (recent.length < MIN_FILES) return null;
    const status = recent.map((v) => v.status).find((x) => x != null) || null;
    return { files: recent.length, status };
}

function isDead(url, now = Date.now()) {
    return Boolean(deadInfo(hostOf(url), now));
}

/**
 * Rows on a dead host that carry no byte check of their own get
 * { ok: false, reason: 'host http 403 (2 files, recent)' }. Same objects for
 * every other row; same count, same order (the caller sorts).
 */
function annotate(rows, { now = Date.now(), log = null, skipPrefix = null } = {}) {
    if (!Array.isArray(rows) || !hosts.size) return rows;
    const marked = new Map();
    const out = rows.map((s) => {
        if (!s || typeof s.url !== 'string' || s.byteCheck || own(s.url, skipPrefix)) return s;
        const host = hostOf(s.url);
        const d = deadInfo(host, now);
        if (!d) return s;
        marked.set(host, (marked.get(host) || 0) + 1);
        // "http NNN" keeps the reason readable by provenDead() and by the
        // APK (Ranking.refusedBy). A non-HTTP death (disguised bytes) says so.
        const why = d.status ? `http ${d.status}` : 'bytes refused';
        return { ...s, byteCheck: { ok: false, reason: `host ${why} (${d.files} files, recent)` } };
    });
    if (log && marked.size) log(`[dead-host] sank ${[...marked].map(([h, n]) => `${h}x${n}`).join(',')}`);
    return out;
}

function snapshot(now = Date.now()) {
    const out = {};
    for (const host of hosts.keys()) { const d = deadInfo(host, now); if (d) out[host] = d; }
    return out;
}

function reset() { hosts.clear(); }

module.exports = { noteRows, noteReport, annotate, isDead, hostOf, snapshot, reset, WINDOW_MS, MIN_FILES };
