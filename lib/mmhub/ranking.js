'use strict';
// Learned ranking per MultiMovies server (Part B item 7).
//
// Playback reports (POST /api/playback-report -> store source_stats) are
// counted per provider across every title: rows whose last report played vs
// rows with failures. For the MultiMovies server extractors only, that gives
// a score in [-0.5, 0.5] (Laplace-smoothed ok rate - 0.5) that apiServer's
// learnedFacts adds to a row's score. A canary-degraded server (state.js) is
// ranked below healthy rows of the same language group, never across it.
//
// deviceScore is the same shape for the DEVICE dimension (POST /api/events
// provider outcomes -> store device_provider_stats), for every provider:
// ok counts as a success, error and timeout as failures. empty (a catalogue
// miss) and skipped say nothing about the provider and are left out.
// Below DEVICE_MIN_SAMPLES decided outcomes it is 0. A row whose last event is
// older than DEVICE_MAX_AGE_MS (the events window, lib/events/schema.js) is 0:
// the counters are cumulative, so a quiet provider's old verdict expires
// whole. It only adds to the in-group score, so it never crosses a language
// group (apiServer sortStreamsCanonically sorts on language first).

const state = require('./state');

const records = require('../providers/records');
// MultiMovies servers: records with a linkedPage.
const mmProviders = records.live(() => new Set(records.idsWhere((r) => Boolean(r.linkedPage))));
// Records with `scored`: the servers, plus HubCloud (scored by play outcomes
// like them; asked directly, so not a MultiMovies server).
const scored = records.live(() => new Set(records.idsWhere((r) => r.scored)));
const CACHE_MS = 10 * 60 * 1000;
// Fewest decided device outcomes (ok + error + timeout) before deviceScore moves.
const DEVICE_MIN_SAMPLES = 10;
const DEVICE_MAX_AGE_MS = require('../events/schema').MAX_AGE_MS;
let cache = null; // { at, map }
let devCache = null; // { at, map }

function stats(opts) {
    const now = Date.now();
    if (!opts.store && cache && now - cache.at < CACHE_MS) return cache.map;
    const s = opts.store || require('../../utils/store').getStore();
    const map = new Map();
    try { for (const r of s.playStatsByProvider()) map.set(String(r.provider).toLowerCase(), r); } catch { /* no store */ }
    if (!opts.store) cache = { at: now, map };
    return map;
}

function serverScore(provider, opts = {}) {
    const p = String(provider || '').toLowerCase();
    if (!scored().has(p)) return 0;
    const r = stats(opts).get(p);
    if (!r) return 0;
    const ok = Number(r.ok) || 0;
    const fail = Number(r.fail) || 0;
    return (ok + 1) / (ok + fail + 2) - 0.5;
}

function deviceStats(opts) {
    const now = opts.now || Date.now();
    if (!opts.store && devCache && now - devCache.at < CACHE_MS) return devCache.map;
    const s = opts.store || require('../../utils/store').getStore();
    const map = new Map();
    try { for (const r of s.deviceProviderStats()) map.set(String(r.provider).toLowerCase(), r); } catch { /* no store */ }
    if (!opts.store) devCache = { at: now, map };
    return map;
}

function deviceScore(provider, opts = {}) {
    const r = deviceStats(opts).get(String(provider || '').toLowerCase());
    if (!r) return 0;
    const now = opts.now || Date.now();
    if (!(Number(r.last_at) > now - DEVICE_MAX_AGE_MS)) return 0;
    const ok = Number(r.ok) || 0;
    const fail = (Number(r.error) || 0) + (Number(r.timeout) || 0);
    if (ok + fail < DEVICE_MIN_SAMPLES) return 0;
    return (ok + 1) / (ok + fail + 2) - 0.5;
}

function isDegraded(provider) {
    return state.degradedProviders().has(String(provider || '').toLowerCase());
}

function _reset() { cache = null; devCache = null; }

module.exports = { serverScore, deviceScore, isDegraded, get MM_PROVIDERS() { return mmProviders(); }, get SCORED() { return scored(); }, DEVICE_MIN_SAMPLES, DEVICE_MAX_AGE_MS, _reset };
