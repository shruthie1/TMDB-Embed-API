'use strict';
// File-tag language probes never hold an answer (owner 2026-11-24: "we cannot
// have that delay"). A provider returns its rows at once with what the probe
// caches already know. A cold probe runs here, in the background. When it
// changes a row, the row's new normalised form is kept by url (an overlay),
// apiServer applies the overlay to that provider's rows on the next read
// (provider cache or fresh run), and the title's whole-answer memo is dropped
// so the ?full=1 follow-up or the next request carries the languages.
//
// Measured before (VM, 2026-11-24): ShowsSt 1.8-2.2 s/hour average before the
// blocking ffprobe, 3.0 s average and 5.5 s max after; J2 1234139 ?full=1 took
// 7.5 s with ShowsSt at 5.2 s.

const { EventEmitter } = require('events');
const { createTtlCache } = require('../runtime/ttlCache');
const { normaliseStream } = require('../../utils/streamSchema');

const OVERLAY_TTL_MS = 30 * 60 * 1000; // same as the probe caches
const BACKGROUND_CAP_MS = Number(process.env.LANG_LATER_CAP_MS) || 15000;

const overlay = createTtlCache({ ttlMs: OVERLAY_TTL_MS, maxEntries: 5000 });
const events = new EventEmitter();
const pending = new Set();
// tmdbId -> last time a probe relabelled rows of it (bounded like the overlay).
const landed = createTtlCache({ ttlMs: OVERLAY_TTL_MS, maxEntries: 5000 });

// Only the language fields move: the rest of the cached row (url, headers,
// quality, levels) stays as the provider run produced it.
const FIELDS = ['languages', 'language', 'name', 'audio', 'languageSource', 'selectableAudio'];

/**
 * Run `work` in the background. `work` resolves to the raw rows it relabelled
 * in place (same objects the provider returned). Never throws, never awaited
 * by the caller. Returns the background promise (tests await it).
 */
function later(provider, tmdbId, work) {
    let timer;
    const cap = new Promise((r) => { timer = setTimeout(() => r('cap'), BACKGROUND_CAP_MS); });
    const t0 = Date.now();
    const run = Promise.resolve().then(work);
    const p = Promise.race([run, cap]).then((changed) => {
        clearTimeout(timer);
        if (changed === 'cap') {
            console.log(`[lang-later] ${provider} ${tmdbId} still probing after ${BACKGROUND_CAP_MS}ms; rows stay as sent`);
            return [];
        }
        const rows = (Array.isArray(changed) ? changed : []).filter((r) => r && r.url);
        for (const raw of rows) {
            const n = normaliseStream({ ...raw, provider: raw.provider || provider });
            if (!n) continue;
            const patch = {};
            for (const f of FIELDS) if (n[f] !== undefined) patch[f] = n[f];
            if (!n.languageSource) patch.languageSource = undefined;
            overlay.set(raw.url, patch);
        }
        console.log(`[lang-later] ${provider} ${tmdbId} probed in ${Date.now() - t0}ms: ${rows.length} row(s) relabelled`);
        if (rows.length) {
            landed.set(String(tmdbId), Date.now());
            events.emit('changed', { provider, tmdbId: String(tmdbId) });
        }
        return rows;
    }, (e) => {
        clearTimeout(timer);
        console.log(`[lang-later] ${provider} ${tmdbId} probe failed: ${e && e.message}`);
        return [];
    });
    pending.add(p);
    p.finally(() => pending.delete(p));
    return p;
}

/**
 * Rows with any landed overlay applied (new objects; cached rows are not mutated).
 * `title` ({ type, tmdbId, season, episode }) is the title these rows belong to:
 * late subtitles join only rows of that title and of their own provider. With
 * no title, no late subtitles are applied (a url alone can belong to another
 * title or provider).
 */
function apply(rows, title = null) {
    if (!Array.isArray(rows) || !rows.length) return rows;
    const more = extras.size ? extrasFor(rows) : [];
    let hit = more.length > 0;
    const tk = subsByRow.size ? titleKeyOf(title) : null;
    const out = [...rows, ...more].map((r) => {
        const patch = r && r.url ? overlay.get(r.url) : undefined;
        const subs = tk && r && r.url ? lateSubsFor(r, tk) : null;
        if (!patch && !subs) return r;
        hit = true;
        const next = { ...r, ...(patch || {}) };
        if (patch && patch.languageSource === undefined) delete next.languageSource;
        if (next.language === undefined) delete next.language;
        if (subs) next.subtitles = subs;
        return next;
    });
    if (!hit) return rows;
    for (const k of Object.keys(rows)) if (!/^\d+$/.test(k)) out[k] = rows[k]; // timedOut, upstreamError markers
    return out;
}

// Rows a provider found after its answer went out (MultiMovies: a VidBolt
// server that answered after the step cap). Keyed by the urls of the answer
// they belong to (anchors): apiServer's provider cache keeps that answer, and
// apply() on it appends these rows, so the next request carries them without
// a new run. anchor url -> { rows, until }.
const extras = new Map();
const EXTRAS_MAX = 5000;

/** Append `rows` to any answer that holds one of `anchorUrls`, for `ttlMs`. */
function rowsLater(provider, tmdbId, anchorUrls, rows, ttlMs) {
    // Same shape as the cached rows they join (registry normaliseStreams):
    // language, providerGroup, serverLabel, size and the [Telugu] name
    // bracket (compat 2026-12-19 item 1c).
    const add = (Array.isArray(rows) ? rows : []).filter((r) => r && r.url)
        .map((r) => normaliseStream({ ...r, provider: r.provider || provider })).filter(Boolean);
    if (!add.length) return;
    const until = Date.now() + ttlMs;
    for (const url of anchorUrls || []) {
        if (!url) continue;
        const e = extras.get(url);
        const have = e && e.until > Date.now() ? e.rows.filter((r) => !add.some((a) => a.url === r.url)) : [];
        extras.delete(url);
        extras.set(url, { rows: [...have, ...add], until });
    }
    while (extras.size > EXTRAS_MAX) extras.delete(extras.keys().next().value);
    landed.set(String(tmdbId), Date.now());
    events.emit('changed', { provider, tmdbId: String(tmdbId) });
}

function extrasFor(rows) {
    const now = Date.now();
    const urls = new Set(rows.map((r) => r && r.url).filter(Boolean));
    const out = [];
    for (const url of urls) {
        const e = extras.get(url);
        if (!e) continue;
        if (e.until <= now) { extras.delete(url); continue; }
        for (const r of e.rows) {
            if (urls.has(r.url) || out.some((o) => o.url === r.url)) continue;
            out.push({ ...r });
        }
    }
    return out;
}

// ---- Late subtitles ----
// A provider that asks a subtitle service on the side waits for it at most a
// short time (VidRock and ShowsSt: 500 ms), so the rows are never held. An
// answer after that used to be dropped, and the rows were cached 30 min with
// no subtitles: sub.vdrk.site answered RRR in 5.73 s from the VM (2026-12-27),
// and VidRock's 96 Telugu/English files went to 0. Now a late answer is kept:
// apply() puts it on the rows it belongs to (by url, after the subtitles a row
// already has, no file twice), the title's memo answer is dropped (the 'changed'
// event), and the next call with the same key returns it at once. Rows are
// never marked partial for this: upstreamError makes the canary call the
// provider down (lib/selfheal/canary.js).
//
// Memory: one normalised list per answer, shared by its rows' urls, at most
// LANG_LATER_SUBS_ITEMS_MAX subtitle entries in all (oldest answer out first) and
// LATE_SUBS_KEEP_MS each.
const LATE_SUBS_KEEP_MS = 6 * 60 * 60 * 1000;
const LATE_SUBS_ANSWERS_MAX = 2000;
const lateSubsItemsMax = () => Number(process.env.LANG_LATER_SUBS_ITEMS_MAX) || 20000;
const subsAnswers = new Map(); // `${provider}|${key}` -> { subs, rows: Set<row key>, until }
// Row key: provider | title (type:id:season:episode) | url. A url alone was
// not enough: another title or provider with the same url got these subtitles.
const subsByRow = new Map(); // row key -> answer key
let subsItems = 0;

/** `type:id:season:episode` of a title, or null when the caller gave none. */
function titleKeyOf(t) {
    if (!t || t.tmdbId == null || t.tmdbId === '' || !t.type) return null;
    const type = t.type === 'series' ? 'tv' : String(t.type);
    const tv = type === 'tv';
    return `${type}:${t.tmdbId}:${tv ? (t.season ?? 1) : ''}:${tv ? (t.episode ?? 1) : ''}`;
}
const rowKeyOf = (provider, tk, url) => `${String(provider || '').toLowerCase()}|${tk}|${url}`;

function dropSubsAnswer(k) {
    const e = subsAnswers.get(k);
    if (!e) return;
    subsAnswers.delete(k);
    subsItems -= e.subs.length;
    for (const rk of e.rows) if (subsByRow.get(rk) === k) subsByRow.delete(rk);
}

function keptSubsAnswer(k, now = Date.now()) {
    const e = subsAnswers.get(k);
    if (!e) return null;
    if (e.until <= now) { dropSubsAnswer(k); return null; }
    return e;
}

function keepSubsAnswer(k, provider, list) {
    const n = normaliseStream({ url: 'https://late-subtitles.invalid/', provider, subtitles: list });
    const subs = n && Array.isArray(n.subtitles) ? n.subtitles : [];
    if (!subs.length) return null;
    const prev = subsAnswers.get(k);
    const rowKeys = prev ? prev.rows : new Set();
    dropSubsAnswer(k);
    const e = { subs, rows: rowKeys, until: Date.now() + LATE_SUBS_KEEP_MS };
    subsAnswers.set(k, e);
    for (const rk of rowKeys) subsByRow.set(rk, k);
    subsItems += subs.length;
    const max = lateSubsItemsMax();
    while ((subsItems > max || subsAnswers.size > LATE_SUBS_ANSWERS_MAX) && subsAnswers.size) {
        dropSubsAnswer(subsAnswers.keys().next().value);
    }
    return subsAnswers.get(k) || null;
}

const copySubs = (subs) => subs.map((x) => ({ ...x }));

// Telugu, English, then the rest (streamSchema's subtitle order, which the joined list keeps).
const subRank = (s) => (s.lang === 'Telugu' ? 0 : s.lang === 'English' ? 1 : 2);

// A row's own subtitles stay; a late one joins unless the row has the same file (url) already.
function lateSubsFor(r, tk) {
    const k = subsByRow.get(rowKeyOf(r.provider, tk, r.url));
    const e = k && keptSubsAnswer(k);
    if (!e) return null;
    const own = Array.isArray(r.subtitles) ? r.subtitles : [];
    const have = new Set(own.map((x) => x && x.url));
    const more = e.subs.filter((x) => !have.has(x.url));
    if (!more.length) return null;
    return [...copySubs(own), ...copySubs(more)].sort((a, b) => subRank(a) - subRank(b));
}

/**
 * A side subtitle answer, waited for at most `waitMs`, never longer.
 * Returns the list to put on the rows now, or null when it did not answer in
 * time. A list kept from an earlier answer with the same provider and `key`
 * comes back at once. A late answer joins `rows` (the provider's own row
 * objects) on the next read through apply() for the same provider, `title`
 * ({ type, tmdbId, season, episode }) and url, and drops the memo. A caller
 * that gives no title gets no join (logged); the answer is still kept for the
 * next call with the same key. `answer` resolves to a subtitle list; a failure
 * counts as no subtitles.
 */
async function subtitlesWithin({ provider, tmdbId, title = null, key, answer, waitMs, rows }) {
    const k = `${provider}|${key}`;
    let late = false;
    const settled = Promise.resolve(answer).then((l) => (Array.isArray(l) ? l : []), () => []);
    settled.then((list) => {
        if (!list.length) return;
        const e = keepSubsAnswer(k, provider, list);
        if (!late || !e) return;
        const tk = titleKeyOf(title);
        if (!tk) {
            console.log(`[subs-later] ${provider} ${tmdbId} ${key}: ${e.subs.length} subtitle(s) landed late; no title given, not joined to rows (kept for the next run)`);
            return;
        }
        const urls = (Array.isArray(rows) ? rows : []).filter((r) => r && r.url).map((r) => r.url);
        for (const url of urls) { const rk = rowKeyOf(provider, tk, url); e.rows.add(rk); subsByRow.set(rk, k); }
        console.log(`[subs-later] ${provider} ${tmdbId} ${key}: ${e.subs.length} subtitle(s) landed late for ${urls.length} row(s) of ${tk}`);
        if (!urls.length) return;
        landed.set(String(tmdbId), Date.now());
        events.emit('changed', { provider, tmdbId: String(tmdbId) });
    });
    const kept = keptSubsAnswer(k);
    if (kept) return copySubs(kept.subs);
    let timer;
    const cut = new Promise((r) => { timer = setTimeout(() => { late = true; r(null); }, Math.max(0, Number(waitMs) || 0)); });
    try {
        return await Promise.race([settled, cut]);
    } finally {
        clearTimeout(timer);
    }
}

function onChanged(fn) { events.on('changed', fn); }

/** True when a probe relabelled rows of `tmdbId` at or after `t0` (ms). */
function landedSince(tmdbId, t0) {
    const at = landed.get(String(tmdbId));
    return at !== undefined && at >= t0;
}

/** Tests: wait for every background probe started so far. */
function settle() { return Promise.all([...pending]); }

module.exports = {
    later, apply, rowsLater, subtitlesWithin, onChanged, landedSince, settle, _extras: extras,
    _lateSubs: { clear() { subsAnswers.clear(); subsByRow.clear(); subsItems = 0; }, items: () => subsItems },
};
