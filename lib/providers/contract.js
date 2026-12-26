'use strict';
// The resolver contract (docs/provider-architecture.md, section 4).
//
//   resolve(ctx) -> { status, rows, reason, failedProvider, retryAfterSec }
//
// ctx: { title: {type, tmdbId, season, episode}, imdbId(), about(), record, config, signal, log }
//   imdbId() and about() (TMDB name, year, runtime) are looked up on first use.
//   signal says the request stopped waiting. It is advice: a run that ends late
//   is still cached for the next open, so a resolver must not drop its work.
//
// The runner (providers/registry.js) and health code still read the older form:
// an array with marks (notListed, upstreamError, titleEmpty, drops, obsolete)
// or a thrown error. toLegacy() gives them that. For a function that has not
// moved, fromLegacy() keeps the original answer, so toLegacy() returns exactly
// the same array or throws exactly the same error.

const { explain } = require('../selfheal/classify');
const { throttleSeconds } = require('../mmhub/upstreamFailure');

const STATUSES = Object.freeze(['ok', 'partial', 'not_listed', 'blocked', 'throttled', 'broken']);
const ORIGINAL = Symbol('original');
const text = (v) => String((v && v.message) || v || '').slice(0, 300);

function result(status, fields = {}) {
    if (!STATUSES.includes(status)) throw new Error(`unknown provider status ${status}`);
    return { status, rows: [], reason: null, failedProvider: null, retryAfterSec: null, ...fields };
}

const ok = (rows, extra) => result(rows.length ? 'ok' : 'not_listed', { ...extra, rows, ...(rows.length ? {} : { reason: 'empty, cause unknown' }) });
const partial = (rows, reason, extra) => result('partial', { ...extra, rows, reason: text(reason) });
const notListed = (reason = 'not in its catalogue') => result('not_listed', { reason, listedAnswer: true });

/** A failure as a status. The class comes from lib/selfheal/classify.js, one rule set for health and healing. */
function failure(err, extra = {}) {
    const e = err instanceof Error ? err : new Error(text(err));
    const c = explain({ message: e.message, status: e.status, rule: e.rule });
    const status = e.titleEmpty === true && Number(e.status) === 404 ? 'not_listed'
        : c.kind === 'blocked' ? 'blocked'
            : c.rule === 'quota' || c.rule === 'throttle' ? 'throttled' : 'broken';
    return result(status, { reason: text(e), retryAfterSec: throttleSeconds(e) || Number(e.retryAfter) || null,
        failedProvider: e.failedProvider || null, error: e, ...extra });
}

/** An older function's array as a result. */
function fromArray(out) {
    const rows = Array.isArray(out) ? out : [];
    const r = rows.upstreamError ? partial(rows, rows.upstreamError, { failedProvider: rows.failedProvider || null })
        : rows.length ? ok(rows)
            : rows.notListed === true ? notListed() : ok(rows);
    if (r.status === 'partial' && !rows.length) r.status = failure(new Error(text(rows.upstreamError))).status;
    if (rows.drops && rows.drops.state === 'dropped-all' && !rows.length) r.reason = `our filter kept none of ${rows.drops.found}`;
    Object.defineProperty(r, ORIGINAL, { value: { value: out } });
    return r;
}

/** resolve() for a function (tmdbId, mediaType, season, episode) that has not moved. */
function fromLegacy(fn) {
    return async function resolve(ctx) {
        const { type, tmdbId, season, episode } = ctx.title;
        try {
            return fromArray(await fn(tmdbId, type, season || null, episode || null));
        } catch (e) {
            const r = failure(e);
            Object.defineProperty(r, ORIGINAL, { value: { error: e } });
            return r;
        }
    };
}

/** The array with marks, or the throw, that the runner and health code read. */
function toLegacy(r) {
    const o = r && r[ORIGINAL];
    if (o) {
        // A failing child named after the run (linked.withFailedProvider) rides
        // on the same array or error, so the runner charges the child, not the
        // parent (review 2026-12-26 F2). Nothing else changes.
        const child = r.failedProvider;
        if ('error' in o) {
            if (child && o.error && typeof o.error === 'object' && !o.error.failedProvider) o.error.failedProvider = child;
            throw o.error;
        }
        if (child && Array.isArray(o.value) && !o.value.failedProvider) o.value.failedProvider = child;
        return o.value;
    }
    if (!r || !STATUSES.includes(r.status)) throw new Error('provider gave no valid result');
    const rows = Array.isArray(r.rows) ? [...r.rows] : [];
    if (r.drops) rows.drops = r.drops;
    if (r.status === 'ok') return rows;
    if (r.status === 'partial') {
        rows.upstreamError = r.reason || 'partial answer';
        if (r.failedProvider) rows.failedProvider = r.failedProvider;
        return rows;
    }
    if (r.status === 'not_listed' && !r.error) { if (r.listedAnswer) rows.notListed = true; return rows; }
    throw r.error || Object.assign(new Error(r.reason || r.status), {
        ...(r.status === 'throttled' ? { status: 429, retryAfter: r.retryAfterSec || undefined, throttleScope: 'provider' } : {}),
        ...(r.failedProvider ? { failedProvider: r.failedProvider } : {}) });
}

/** ctx for one run. `lookups` are the TMDB helpers; each is asked once at most. */
function createContext({ title, record, config = {}, signal = null, log = console.log, lookups }) {
    const once = (fn) => { let p = null; return () => (p ||= Promise.resolve().then(fn)); };
    return { title: Object.freeze({ ...title }), record, config, signal, log,
        imdbId: once(() => lookups.imdbId(title.type, title.tmdbId)),
        about: once(() => lookups.about(title.type, title.tmdbId)) };
}

module.exports = { STATUSES, ok, partial, notListed, failure, fromArray, fromLegacy, toLegacy, createContext };
