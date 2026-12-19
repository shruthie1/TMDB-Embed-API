'use strict';

// "What plays here" signal for the home page's top10 row (web/lib/rowsSignal.js).
//
// Per title (type + tmdb id): stream requests in the last 7 days
// (request_title_day, lib/metrics/history.js) and the audio languages that
// played well in the last 14 days (play_day, lib/plays/storeSection.js).
// Nothing else: no IPs, devices, clients, connections or providers.
//
// "Played well in a language": summed over the 14 days, every provider,
// client and episode, the language has at least one ok play session and its
// ok sessions are at least its failed ones (ok >= fail). play_day counts
// sessions, and a failed session counts once (lib/plays/counter.js), so a
// language that fails more often than it plays is not evidence it plays.
// Not source_stats.audio_lang: that column is overwritten on every report,
// so a later play in another language erased the first (review M3).
//
// Read only, from our own SQLite file. It never calls a streaming provider.
// The SQL lives here, on a separate read-only connection to the store file,
// because utils/store.js exposes no per-title read for these tables.

const { canonicalLanguage, knownLanguage, trackNameLanguage, LANG_CANON } = require('../utils/streamSchema');

const DAY_MS = 864e5;
const ASK_DAYS = 7;
const PLAY_DAYS = 14;
const TTL_MS = 10 * 60e3;
const FAIL_TTL_MS = 60e3;
const CAP = 200;

// Canonical name -> 2-letter TMDB code, from the same table the stream schema uses.
const CODE_OF = {};
for (const [k, name] of Object.entries(LANG_CANON)) if (k.length === 2 && !CODE_OF[name]) CODE_OF[name] = k;

/**
 * TMDB code for a stored audio_lang ("Telugu", "tel", "te", "Telugu (Original)").
 * Same reading as the stream schema's resolveLanguage: a known tag, else the
 * one language a track name holds. Anything else is kept as named, never dropped.
 */
function langCode(value) {
    const raw = canonicalLanguage(value);
    if (!raw) return null;
    const name = knownLanguage(value) || trackNameLanguage(value) || raw;
    return CODE_OF[name] || name;
}

const hasTable = (db, name) => Boolean(db.prepare("select 1 from sqlite_master where type='table' and name=?").get(name));

const typeOf = (t) => (t === 'series' || t === 'tv' ? 'tv' : t === 'movie' ? 'movie' : null);

function buildRowsSignal(db, now = Date.now(), { cap = CAP } = {}) {
    const byKey = new Map();
    const entry = (type, id) => {
        const k = `${type}:${id}`;
        let e = byKey.get(k);
        if (!e) { e = { type, id, asks: 0, langs: new Map() }; byKey.set(k, e); }
        return e;
    };
    // request_title_day.day is the UTC day start; 7 days = today and the 6 before.
    const sinceDay = Math.floor(now / DAY_MS) * DAY_MS - (ASK_DAYS - 1) * DAY_MS;
    const asks = db.prepare('select title, sum(hits) as hits from request_title_day where day>=? group by title').all(sinceDay);
    for (const r of asks) {
        const [t, id] = String(r.title).split(':');
        const type = typeOf(t);
        const n = Number(id);
        if (!type || !Number.isInteger(n) || n <= 0) continue;
        entry(type, n).asks += Number(r.hits) || 0;
    }
    // play_day.day is also the UTC day start; 14 days = today and the 13 before.
    // A store from before migration v10 has no play_day: no languages, no error.
    if (hasTable(db, 'play_day')) {
        const playSince = Math.floor(now / DAY_MS) * DAY_MS - (PLAY_DAYS - 1) * DAY_MS;
        const plays = db.prepare(`select tmdb_id, type, audio_lang, sum(play_ok) as ok, sum(play_fail) as fail
            from play_day where day>=? and audio_lang<>'' group by tmdb_id, type, audio_lang`).all(playSince);
        // Labels that map to one code ("Telugu", "Telugu (Original)") add up first.
        const sums = new Map();
        for (const r of plays) {
            const type = typeOf(r.type);
            const code = langCode(r.audio_lang);
            if (!type || !code || !(r.tmdb_id > 0)) continue;
            const k = `${type}:${r.tmdb_id}:${code}`;
            const m = sums.get(k) || { type, id: r.tmdb_id, code, ok: 0, fail: 0 };
            m.ok += Number(r.ok) || 0; m.fail += Number(r.fail) || 0;
            sums.set(k, m);
        }
        for (const m of sums.values()) {
            if (m.ok > 0 && m.ok >= m.fail) entry(m.type, m.id).langs.set(m.code, m.ok);
        }
    }
    // Only titles with a good play can lift a row; the cap keeps them first
    // (review L6), then the most asked.
    const played = (e) => (e.langs.size ? 1 : 0);
    const titles = [...byKey.values()]
        .sort((a, b) => played(b) - played(a) || b.asks - a.asks || a.id - b.id)
        .slice(0, cap)
        .sort((a, b) => b.asks - a.asks || a.id - b.id)
        .map((e) => ({ type: e.type, id: e.id, asks: e.asks,
            okLangs: [...e.langs.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c) }));
    return { v: 1, available: true, builtAt: now, windows: { asksDays: ASK_DAYS, playsDays: PLAY_DAYS }, titles };
}

/** A read-only handle on the live store file, or null on the JSON fallback / in-memory store. */
function openStoreReadOnly() {
    const { getStore } = require('../utils/store');
    const s = getStore();
    if (s.backend !== 'sqlite' || !s.file || s.file === ':memory:' || s.inMemoryOnly) return null;
    const Database = require('better-sqlite3');
    return new Database(s.file, { readonly: true, fileMustExist: true });
}

function createRowsSignal({ openDb = openStoreReadOnly, now = Date.now, ttlMs = TTL_MS, cap = CAP } = {}) {
    let db = null;
    let cached = null;
    let until = 0;
    const unavailable = (at) => ({ v: 1, available: false, builtAt: at,
        windows: { asksDays: ASK_DAYS, playsDays: PLAY_DAYS }, titles: [] });
    return {
        get() {
            const at = now();
            if (cached && at < until) return cached;
            try {
                if (!db) db = openDb();
                if (!db) { cached = unavailable(at); until = at + FAIL_TTL_MS; return cached; }
                cached = buildRowsSignal(db, at, { cap });
                until = at + ttlMs;
            } catch (e) {
                console.error(`[rows-signal] build failed: ${e.message}`);
                try { if (db) db.close(); } catch { /* ignore */ }
                db = null;
                cached = unavailable(at);
                until = at + FAIL_TTL_MS;
            }
            return cached;
        },
    };
}

module.exports = { createRowsSignal, buildRowsSignal, langCode, ASK_DAYS, PLAY_DAYS, TTL_MS, CAP };
