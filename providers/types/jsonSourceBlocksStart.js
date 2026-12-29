'use strict';
// json-source capability blocks, part 1: per-record state, the blocks a record turns on,
// the title start (start host, cool-down, IMDb id) and the find reads (retry, follow a move).
// jsonSourceBlocks.js gives both parts as one module; part 2 is jsonSourceBlocksRead.js.
//
// State kept between titles (cool-down, bad hosts, last good host, proven
// move) is keyed by record id and held here. A change to the record's
// source JSON clears that record's state. Tests call _reset().

const template = require('./template');
const P = require('./jsonSourceParts');
const relayHosts = require('../../lib/media/relayHosts');

const SIDE = 'server';
const COOL_MAX = 32;
const COOL_MAX_SEC = 86400;
const IMDB_ID = /^tt\d{1,10}$/;
const FALLBACK_ID = /^[A-Za-z0-9._-]{1,40}$/;
const REDIRECTS_MAX = 2;

const { isObj, notListed } = P;
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);

// ---- state ---------------------------------------------------------------------

const STATE = new Map();

/** The record's state; cleared when its source JSON changed. */
function stateOf(rec) {
    const text = JSON.stringify(rec.source);
    let st = STATE.get(rec.id);
    if (!st || st.text !== text) {
        st = { text, cool: new Map(), relay: relayHosts.newState(), moved: null };
        STATE.set(rec.id, st);
    }
    return st;
}

function _reset() { STATE.clear(); require('./jsonSourceBooks')._reset(); }

// ---- blocks --------------------------------------------------------------------

/**
 * The blocks this side runs, flat, from jsonSourceBlocksCheck.builtBlocks (defaults
 * filled; a block whose `on` excludes the server is off there). Absent = off.
 */
function blocksOf(source) {
    const w = require('./jsonSourceBlocksCheck').builtBlocks(source, { side: SIDE });
    const b = {};
    if (w.gate.coolDown) b.coolDown = { ...w.gate.coolDown };
    if (w.gate.throttle === 'plainError') b.plainThrottle = true;
    if (w.ids.imdb) b.imdb = w.ids.imdb;
    if (w.find.retry) b.retry = w.find.retry;
    if (w.hosts.followMove) b.followMove = true;
    if (w.hosts.relays) {
        b.relays = w.hosts.relays.list ? { list: w.hosts.relays.list.map((h) => String(h).replace(/\/+$/, '')) } : { ...w.hosts.relays };
        b.badHostMs = w.hosts.badHostMs;
        if (w.hosts.timeoutMarksBad) b.timeoutMarksBad = true;
    }
    if (w.find.titleSearch && w.pageProof.sameTitle) b.titleSearch = { ...w.find.titleSearch, yearSlack: w.pageProof.sameTitle.yearSlack };
    if (w.pageProof.idOnPage) b.idOnPage = w.pageProof.idOnPage;
    if (w.pageProof.episodeOnPage) b.episodeOnPage = w.pageProof.episodeOnPage;
    if (w.decode) b.decode = w.decode;
    if (w.pick.answerOk) b.answerOk = w.pick.answerOk;
    if (w.pick.dropWhen) b.dropWhen = w.pick.dropWhen;
    if (w.pageProof.idInAddress) b.idInAddress = true;
    if (w.pageProof.mismatch === 'error') b.mismatchError = true;
    if (w.pageProof.otherEpisodeInPath === 'notListed') b.otherEpisodeInPath = true;
    if (w.sources) b.sources = w.sources;
    if (w.sources && w.sources.failedError === 'generic') b.failedGeneric = true;
    if (w.fields.thumbs) b.thumbs = w.fields.thumbs;
    if (w.lengthProof.pageRuntime) b.pageRuntime = w.lengthProof.pageRuntime;
    if (w.lengthProof.perSource) b.perSource = true;
    if (w.lengthProof.waitInBudget) b.waitInBudget = true;
    if (w.lengthProof.seriesRuntime) b.seriesRuntime = w.lengthProof.seriesRuntime;
    if (w.lengthProof.wrongFilm === 'notListed') b.wrongFilmNotListed = true;
    if (w.heal.redirectMove && b.followMove) b.healMove = true;
    if (w.heal.startHost) b.startHost = w.heal.startHost;
    if (w.media.readHeaders) b.readHeaders = w.media.readHeaders;
    if (w.searchKeys) b.searchKeys = w.searchKeys;
    if (w.stepKeys) b.stepKeys = w.stepKeys;
    // Wave 4: the settings of each step part this record uses (jsonSourceSteps.js).
    if (w.parts) b.parts = w.parts;
    return b;
}

// ---- title start ------------------------------------------------------------------

const originOf = (u) => { try { return new URL(u).origin; } catch { return null; } };

/**
 * heal.startHost seedField: the first entry of that config field (deps.healValue: heal, admin, remote,
 * built-in) when it is an https address, else source.base. Without seedField: source.base.
 * A field that holds one address (not a list) is its own first entry.
 */
function seedOf(rec, d, startHost) {
    const own = rec.source.base;
    const field = startHost && startHost.seedField;
    if (!field || !d || typeof d.healValue !== 'function') return own;
    let list = null;
    try { list = d.healValue(rec.id, field, fieldFallback(rec, field)); } catch { /* the record's own base */ }
    const first = Array.isArray(list) ? list[0] : list;
    return plainHttps(first) ? first : own;
}

/** The fallback a config field read takes: source.base, as a one-entry list unless the record's field holds one string. */
function fieldFallback(rec, field) {
    const own = rec.source.base;
    return rec.config && typeof rec.config[field] === 'string' ? own : [own];
}

/** True for an https address with no credentials, query or fragment. */
function plainHttps(v) {
    let u = null;
    try { u = typeof v === 'string' ? new URL(v) : null; } catch { /* not an address */ }
    return Boolean(u && u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash);
}

/** heal.startHost seedField: every https address of that config field, in order (none without seedField). */
function fieldHosts(rec, d, startHost) {
    const field = startHost && startHost.seedField;
    if (!field || !d || typeof d.healValue !== 'function') return [];
    let list = null;
    try { list = d.healValue(rec.id, field, fieldFallback(rec, field)); } catch { return []; }
    return (Array.isArray(list) ? list : [list]).filter(plainHttps);
}

/** heal.startHost envFirst: that env variable's address (http or https, no credentials), else null. */
function envHost(startHost) {
    const name = startHost && startHost.envFirst;
    const v = name ? process.env[name] : null;
    let u = null;
    try { u = v ? new URL(v) : null; } catch { /* not an address */ }
    return u && /^https?:$/.test(u.protocol) && !u.username && !u.password ? String(v).replace(/\/+$/, '') : null;
}

/**
 * Where a title starts, over the seed: the heal store (getBase, a verify pin included), unless
 * heal.startHost.hostStore is false (the seed alone, as code that never read the store).
 */
function startOf(rec, blocks, d) {
    const seed = blocks.startHost ? seedOf(rec, d, blocks.startHost) : rec.source.base;
    if (blocks.startHost && blocks.startHost.hostStore === false) return seed;
    const baseOf = d.baseOf || ((id, s) => require('../../utils/upstreamBase').getBase(id, s));
    try { return baseOf(rec.id, seed) || seed; } catch { return seed; }
}

/**
 * The block state for one title (s.run), from the record's blocks (null: no
 * block is on; the base is the record's own, as written). Reads nothing.
 */
function runState(rec, blocks, d) {
    let base = rec.source.base;
    if (!blocks) return { blocks: {}, state: null, base, startBase: base, moved: null, partial: false, incomplete: false, lengthOk: false };
    const state = stateOf(rec);
    if (blocks.healMove || blocks.startHost) base = startOf(rec, blocks, d);
    // SPEC 10 R5: with heal on, getBase alone says where a title starts (an admin undo
    // takes effect on the next title); the in-memory move is used only with heal off.
    if (blocks.followMove && !blocks.healMove && state.moved && state.moved.from === originOf(base)) base = state.moved.to;
    base = typeof base === 'string' ? base.replace(/\/+$/, '') : base;
    return { blocks, state, base, startBase: base, moved: null, partial: false, incomplete: false, lengthOk: false };
}

/** gate.coolDown, read side: a throttle answer from the provider's own origin starts a cool-down. */
function watchThrottle(s, url, res) {
    if (s.run.blocks.coolDown && res && isThrottleAnswer(s, res)) coolDownSet(s, url, res);
}

/**
 * Review 2 F1, gate.coolDown.fromBody: a non-2xx answer whose body says quota or rate limit
 * (lib/selfheal/classify explain rule quota or throttle, the old upstreamFailure.quotaError test).
 */
function bodyThrottle(s, res) {
    const cd = s.run && s.run.blocks && s.run.blocks.coolDown;
    if (!cd || !cd.fromBody || !res || s.statuses.throttled.includes(res.status)) return false;
    const status = Number(res.status) || 0;
    if (status >= 200 && status < 300) return false;
    const rule = require('../../lib/selfheal/classify').explain({ status, body: res.text }).rule;
    return rule === 'quota' || rule === 'throttle';
}

/** A throttle answer: a statuses.throttled status, or (gate.coolDown.fromBody) a quota or rate-limit body. */
const isThrottleAnswer = (s, res) => Boolean(res && (s.statuses.throttled.includes(res.status) || bodyThrottle(s, res)));

/**
 * The error for a throttle answer of the provider's own origin, or null when `res` is none.
 * gate.throttle 'plainError' (review 2 F2, old catalogue readers): a plain error that names the
 * status in its text only: no status, no wait, no provider scope, so nothing is parked.
 * A body throttle (fromBody) carries status 429, as old quotaError did.
 */
function throttleError(s, what, res) {
    if (!isThrottleAnswer(s, res)) return null;
    if (s.run && s.run.blocks && s.run.blocks.plainThrottle) return new Error(`${s.label} ${what} HTTP ${res.status}`);
    const e = P.throttled(s.label, what, res, throttleWait(s, res));
    if (!s.statuses.throttled.includes(res.status)) Object.assign(e, { status: 429, upstreamStatus: res.status });
    return e;
}

// ---- 2.1 gate.coolDown ------------------------------------------------------------

/**
 * The host this source asks now. hosts.walk sets s.hostBase on the source's own state, so two
 * sources that walk at once never read each other's host; without a walk it is the title's base.
 */
function hostOf(s) { return s.hostBase !== undefined ? s.hostBase : s.run.base; }

/** The provider's own origins: the base the title started on and a proven move. */
function ownOrigins(s) {
    const out = new Set([originOf(s.run.startBase), originOf(hostOf(s))]);
    if (s.run.moved) out.add(originOf(s.run.moved.to));
    out.delete(null);
    return out;
}

/**
 * Seconds a throttle answer asks us to wait: its Retry-After (with gate.coolDown also an HTTP date);
 * else, with gate.coolDown.dailyLimit, 00:00 UTC for a daily plan limit (Cloudflare 1027,
 * lib/selfheal/classify isDailyQuota); else gate.coolDown.quotaSec for another quota answer; else
 * gate.coolDown.defaultSec; else 60 (the old server code: 900 s, 3600 s on quota, midnight on 1027).
 */
function throttleWait(s, res) {
    const cd = s.run && s.run.blocks && s.run.blocks.coolDown;
    if (!cd) { const ra = Number(res && res.retryAfter); return ra > 0 ? ra : 60; }
    // With gate.coolDown a Retry-After is whole seconds or an HTTP date (old upstreamFailure.retryAfterSeconds).
    const ra = require('../../lib/mmhub/upstreamFailure').retryAfterSeconds(res && res.retryAfter, s.now);
    if (ra) return ra;
    const classify = require('../../lib/selfheal/classify');
    const answer = { status: res.status, body: res.text };
    if (cd.dailyLimit && classify.isDailyQuota(answer)) return Math.max(1, Math.ceil((classify.nextUtcMidnight(s.now) - s.now) / 1000));
    if (cd.quotaSec && classify.explain(answer).rule === 'quota') return cd.quotaSec;
    return cd.defaultSec || 60;
}

function coolDownSet(s, url, res) {
    const from = originOf(url);
    if (!from || !ownOrigins(s).has(from)) return;
    const cool = s.run.state.cool;
    const sec = Math.min(throttleWait(s, res), s.run.blocks.coolDown.maxSec);
    const until = s.now + sec * 1000;
    for (const o of new Set([originOf(s.run.startBase), from])) {
        if (!cool.has(o) && cool.size >= COOL_MAX) cool.delete(cool.keys().next().value);
        cool.set(o, Math.max(cool.get(o) || 0, until));
    }
}

function coolDownCheck(s) {
    if (!s.run.blocks.coolDown) return;
    const o = originOf(hostOf(s));
    const until = s.run.state.cool.get(o) || 0;
    if (s.now < until) {
        throw Object.assign(new Error(`${s.label} upstream cooldown`), { status: 429, retryAfter: Math.ceil((until - s.now) / 1000), throttleScope: 'provider' });
    }
    s.run.state.cool.delete(o);
}

// ---- 2.2 ids.imdb -------------------------------------------------------------------

/** The IMDb id within waitMs (or the budget): { imdb, fallback } or { notListed }. */
async function imdbFor(s, ids) {
    const spec = s.run.blocks.imdb;
    const wait = Number.isInteger(spec.waitMs) ? spec.waitMs : null;
    let timer = null;
    const late = new Promise((resolve) => {
        if (wait != null) { timer = setTimeout(() => resolve(null), wait); if (timer.unref) timer.unref(); }
        if (s.signal) s.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    let got = null;
    try {
        got = await Promise.race([Promise.resolve().then(() => s.d.imdbOf(s.title.type, s.title.tmdbId)).catch(() => null), late]);
    } finally { if (timer) clearTimeout(timer); }
    if (typeof got === 'string' && IMDB_ID.test(got)) return { imdb: got };
    if (spec.required === true) return notListed('no imdb');
    const vals = { tmdb: ids.tmdb, season: s.title.season == null ? null : String(s.title.season), episode: s.title.episode == null ? null : String(s.title.episode) };
    let text;
    try { text = template.fillV2(String(spec.fallback || ''), (n) => vals[n], 'raw'); } catch { return notListed('no imdb'); }
    if (!FALLBACK_ID.test(text)) return notListed('no imdb');
    console.log(`${s.tag} imdb fallback ${text}`);
    return { imdb: text, fallback: true };
}

// ---- 2.3 find.retry, 2.4 hosts.followMove ------------------------------------------------

const isReset = (e) => Boolean(e && (e.code === 'ECONNRESET' || (e.cause && e.cause.code === 'ECONNRESET')));
const sleep = (ms, signal) => new Promise((resolve) => {
    if (!ms) return resolve();
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/** One read, tried again on a connection reset (find.retry). Each try is a request. */
async function withRetry(s, readOnce) {
    const r = s.run.blocks.retry;
    for (let n = 0; ; n++) {
        try {
            return await readOnce();
        } catch (e) {
            if (!r || !isReset(e) || n >= r.times || (s.signal && s.signal.aborted)) throw e;
            await sleep(r.delayMs, s.signal);
            if (s.signal && s.signal.aborted) throw e;
        }
    }
}

const CREDENTIAL = /^(cookie|authorization|proxy-authorization)$/i;

/**
 * A find request (runStep). With followMove and a URL on the base origin the
 * redirects are read one at a time: same origin followed, a same-brand move
 * candidate followed for one hop with headers re-filled on its origin.
 * SPEC 10: find.retry repeats the whole request from the step URL (R15) and
 * never applies to the subtitle request (R10, opts.retry false); with per 'hop'
 * (wave 1 gate 2) only the redirect hop that reset is read again; each hop
 * follows spec 3.4 (R4); a not-listed status from a candidate is an error (R18).
 */
async function stepRead(s, st, step, req, { retry = true } = {}) {
    const tried = (readOnce) => (retry ? withRetry(s, readOnce) : readOnce());
    if (!s.run.blocks.followMove || originOf(req.url) !== originOf(hostOf(s))) {
        // Wave 4 source.stepRedirects 'answer': a 3xx is the step's answer (its status), never followed.
        const own = s.source.stepRedirects === 'answer' ? { followRedirects: false } : {};
        return tried(() => s.read(req.url, { method: req.method, headers: req.headers, body: req.body, ...own }));
    }
    if (retry && s.run.blocks.retry && s.run.blocks.retry.per === 'hop') return followChain(s, st, step, req, tried);
    return tried(() => followChain(s, st, step, req));
}

async function followChain(s, st, step, req, hopTried = (readOnce) => readOnce()) {
    const { nextHop } = require('../../lib/providers/safeFetch');
    const seen = new Set([req.url]);
    let url = req.url; let headers = req.headers; let method = req.method; let body = req.body;
    let hops = 0; let candidate = null;
    for (;;) {
        const res = await hopTried(() => s.read(url, { method, headers, body, followRedirects: false }));
        if (!(res.status >= 300 && res.status < 400 && res.location)) {
            if (candidate && s.statuses.notListed.includes(res.status)) {
                throw Object.assign(new Error(`${s.label} ${step.name} HTTP ${res.status}`), { status: res.status });
            }
            if (candidate) st.move = { from: originOf(hostOf(s)), to: candidate };
            return res;
        }
        if (++hops > REDIRECTS_MAX) throw new Error(`${s.label} ${step.name}: redirect limit`);
        let next;
        try { next = new URL(res.location, url); } catch { throw new Error(`${s.label} ${step.name}: untrusted redirect to ?`); }
        if (seen.has(next.href)) throw new Error(`${s.label} ${step.name}: redirect cycle`);
        seen.add(next.href);
        const hereOrigin = originOf(url);
        if (next.origin !== hereOrigin) {
            const moveTo = require('../../lib/selfheal/redirectMove').candidate(url, res.status, res.location);
            const refused = (why) => new Error(`${s.label} ${step.name}: untrusted redirect to ${next.hostname}${why ? ` (${why})` : ''}`);
            if (candidate) throw refused('second hop');
            if (!moveTo || moveTo.refused || !moveTo.origin) throw refused(moveTo && moveTo.refused);
        }
        // Spec 3.4: 301/302/303 go on as GET with no body; 307/308 keep both, and a body
        // to another origin is refused (EREDIRECTBODY); credentials drop on an origin change.
        const hop = nextHop({ status: res.status, method, body, headers, from: url, to: next.href, secretValues: P.ownSecrets(s) });
        method = hop.method; body = hop.body; headers = hop.headers;
        if (next.origin !== hereOrigin) {
            candidate = next.origin;
            // Re-filled with {base} = the candidate; a header that held a secret is never re-filled (R4).
            const plain = Object.fromEntries(Object.entries(step.headers || {}).filter(([k, v]) => !CREDENTIAL.test(k) && !String(v).includes('{secret.')));
            const refilled = P.fillHeaders(s, { lookup: (n) => (n === 'base' ? candidate : st.lookup(n)) }, plain);
            headers = Object.fromEntries(Object.entries(refilled).filter(([k]) => !CREDENTIAL.test(k)));
            // SPEC 5: a request that still carries a secret never goes to a candidate (never a listed origin).
            if (P.carriesSecret(s, { url: next.href, headers, body })) P.secretHostOk(s, step, next.href);
        }
        url = next.href;
    }
}

module.exports = { STATE, stateOf, _reset, blocksOf, seedOf, fieldHosts, envHost, startOf, runState, watchThrottle, bodyThrottle, isThrottleAnswer, throttleError, hostOf, ownOrigins, throttleWait, coolDownSet, coolDownCheck, imdbFor, withRetry, stepRead, followChain, originOf, has, COOL_MAX_SEC };
