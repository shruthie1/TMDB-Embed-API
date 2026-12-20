'use strict';
// Play counts: one play is one playback SESSION outcome, not one report.
//
// What the players send (read 2026-12-19):
//   web  Player.jsx reports per SOURCE: ok once per stream (confirmPlayback),
//        a fail each time a source is abandoned (recoverBySwitching, runtime
//        mismatch, failed switch). Since this change it also sends a random
//        `playId`, new for each title/episode it opens, and `client:'web'`.
//   apk  PlayerVm.report: the same per-source ok/fail, as a `play` event on
//        POST /api/events; after a 404 from /api/events (old server) the same
//        event goes to POST /api/playback-report (EventQueue.kt legacyBody).
//        Since review 2026-12-19 H2 both carry a random `playId`, new on every
//        PlayerVm.start (title/episode opened).
//
// Session rules (record):
//   first report       ok: play_ok +1. fail: play_fail +1 (provisional).
//   later fail         the session's one fail moves to the newest source, so a
//                      failed session counts once, on the last source tried.
//   later ok           a provisional fail is taken back and play_ok +1 on the
//                      source that played.
//   after an ok        nothing (the same play, another source or a re-confirm).
// The session key is playId + title when the client sends one (6 h, sliding),
// else IP + client + title, kept in MEMORY only: a FIXED 30 min window from
// the first report, never extended, so a later session on a shared IP counts
// again (review H2). Neither the IP nor the playId is ever written.
// Limits: clients without a playId (APK builds before it, web bundles before
// it) still merge two viewers on one IP and title inside one 30 min window;
// a restart forgets open sessions (a session that spans one can count a fail
// and later an ok); an APK that changes network mid-session without a playId
// gets a new IP key.
//
// Abuse bounds (review M2/M3): each IP may OPEN at most SESSIONS_PER_IP_PER_DAY
// new sessions a day (x SHARED_FACTOR behind the Vercel rewrite); reports of an
// open session never spend it. Providers outside the registry count as
// 'other', app versions must look like 1.2.80, a playId is 8-64 [A-Za-z0-9_-].
// Over budget the report is not counted and is tallied in stats().capped.
//
// Dedupe across routes: an APK play WITHOUT a playId carries no id on the
// legacy route, so the fingerprint of fields copied verbatim into legacyBody (title, provider, ok,
// startupMs, waitMs, stallMs) is marked in event_seen (7 days) by whichever
// route sees the play first. Web reports never use /api/events and are not
// fingerprinted; a play with a valid playId needs no fingerprint (the session
// key already joins both routes).

const crypto = require('crypto');
const { canonicalLanguage } = require('../../utils/streamSchema');

const DAY_MS = 86400000;
const IP_SESSION_MS = 30 * 60000;
const ID_SESSION_MS = 6 * 3600000;
const MAX_SESSIONS = 20000;
// New sessions one IP may open per day. The design sizing
// (docs/diagnostics/2026-12-19-play-analytics.md) runs to 5000 sessions a day
// for the WHOLE service. A direct IP (APK on home Wi-Fi or a CGNAT mobile IP)
// gets 1000: a household opens tens a day, so a CGNAT IP still fits ~20 busy
// viewers. Requests through the Vercel rewrite share a few egress IPs for all
// web viewers, so they get 20x = 20000, 4x the largest sized day.
const SESSIONS_PER_IP_PER_DAY = 1000;
const SHARED_FACTOR = 20;
const SWEEP_EVERY_MS = 60000;
const CLIENTS = new Set(['web', 'apk']);
const PLAY_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
// 1.2.80 style (BuildConfig.VERSION_NAME); anything else is unknown ('').
const APP_VERSION_RE = /^\d{1,3}(\.\d{1,4}){1,3}$/;
const OTHER_PROVIDER = 'other';
const RESOLVE_PATHS = new Set(['device', 'server']);

const dayOf = (ms) => Math.floor(ms / DAY_MS) * DAY_MS;
const canon = (v) => {
    const c = typeof v === 'string' && v.trim() ? canonicalLanguage(v.trim().slice(0, 24)) : null;
    return c && /^[\p{L} ()-]+$/u.test(c) ? c : '';
};
const typeOf = (t) => (t === 'tv' || t === 'series' ? 'tv' : 'movie');

const preferredLang = () => canon(process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu');

/**
 * The audio language of an APK play: the one HEARD when tracks were read
 * (review L1, home-rows 3b): the language asked for if it is among them, else
 * the preferred language (Telugu) if it is among them, else the first heard.
 * No tracks read: the language asked for, unless the device said it is
 * missing (langOk false), then ''. A label is never invented; this only picks
 * which label the play row carries, it never changes a stream's label.
 */
function langOfEvent(e) {
    const heard = Array.isArray(e.heardLangs) ? e.heardLangs.map(canon).filter(Boolean) : [];
    const want = canon(e.wantLang);
    if (heard.length) {
        if (want && heard.includes(want)) return want;
        const pref = preferredLang();
        return pref && heard.includes(pref) ? pref : heard[0];
    }
    if (e.langOk === false) return '';
    return want;
}

/**
 * The audio language of a web report (no track reader): the label it was
 * played for, unless the report says it is missing: langOk false, or the
 * row's tags lack the preferred language (prefOk false) and the label IS the
 * preferred language. Then '' (unknown), never another language.
 */
function langOfReport(audioLang, langOk, prefOk) {
    const lang = canon(audioLang);
    if (langOk === false) return '';
    if (prefOk === false && lang && lang === preferredLang()) return '';
    return lang;
}

function knownProvider(name) {
    try { return require('../events/ingest').registryProvider(name); } catch { return false; }
}

// The APK's HTTP stack (OkHttp; Dalvik for a platform client). A browser
// never sends these.
const APK_UA_RE = /\bokhttp\/|\bDalvik\//i;

/**
 * web | apk for a POST /api/playback-report. `headers` (req.headers) when the
 * caller has them: an APK User-Agent wins. Then web/lib/api.js always sends
 * `client: 'web'` (since fdde276); a body with only `mediaUrl` is an APK
 * build before 1.2.78 (review 2026-12-20: every such `client=web` play came
 * from okhttp/4.12.0), unless a browser User-Agent says otherwise.
 */
function clientOfReport(body, headers = null) {
    if (!body || typeof body !== 'object') return 'apk';
    const ua = String((headers && (headers['user-agent'] || headers['User-Agent'])) || '');
    if (APK_UA_RE.test(ua)) return 'apk';
    if (body.client === 'web') return 'web';
    if (Object.prototype.hasOwnProperty.call(body, 'mediaUrl') && /^Mozilla\//.test(ua)) return 'web';
    return 'apk';
}

/** Same key for a parsed play event (lib/events/schema.js) and a clamped legacy report (apiServer.js). */
function fingerprint(p) {
    const type = typeOf(p.type);
    const n = (v) => (v == null || !Number.isFinite(Number(v)) ? 'n' : String(Math.round(Number(v))));
    const parts = [type, p.tmdbId, type === 'tv' ? n(p.season) : 0, type === 'tv' ? n(p.episode) : 0,
        String(p.provider || '').trim().toLowerCase(), p.ok === true ? 1 : 0, n(p.startupMs), n(p.waitMs), n(p.stallMs || 0)];
    return `fp:${crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 20)}`;
}

const validPlayId = (v) => typeof v === 'string' && PLAY_ID_RE.test(v);

function createPlayCounter({ store, now = Date.now, log = console.log, maxSessions = MAX_SESSIONS,
    sessionsPerIpPerDay = SESSIONS_PER_IP_PER_DAY, isProvider = knownProvider } = {}) {
    const storeOf = () => (typeof store === 'function' ? store() : store) || require('../../utils/store').getStore();
    const sessions = new Map(); // key -> { ok, row, at, ttl }
    const opened = new Map(); // ip -> { since, n } new sessions per IP per day (memory only)
    let capped = 0;
    let sweptAt = 0;

    function sessionKey(p, titleKey) {
        return validPlayId(p.playId) ? `p:${p.playId}|${titleKey}` : `i:${p.ip || 'unknown'}|${p.client}|${titleKey}`;
    }
    const expired = (v, t) => t - v.at >= v.ttl;
    // Review L4: expired sessions go on a once-a-minute sweep, not only when full.
    function sweep(t) {
        if (t - sweptAt < SWEEP_EVERY_MS) return;
        sweptAt = t;
        for (const [k, v] of sessions) if (expired(v, t)) sessions.delete(k);
        for (const [k, v] of opened) if (t - v.since >= DAY_MS) opened.delete(k);
    }
    // Review M3: when full, a finished (ok) session goes first: forgetting it
    // costs at most a re-count of a re-confirm, while forgetting an open fail
    // would count the session as a fail AND an ok.
    function remember(key, s, at) {
        if (!sessions.has(key) && sessions.size >= maxSessions) {
            for (const [k, v] of sessions) if (expired(v, at)) sessions.delete(k);
            if (sessions.size >= maxSessions) {
                let victim = null;
                for (const [k, v] of sessions) if (v.ok) { victim = k; break; }
                sessions.delete(victim == null ? sessions.keys().next().value : victim);
            }
        }
        sessions.set(key, s);
    }
    // Review M2: the count's own per-IP budget, spent only by a NEW session.
    function mayOpen(ip, shared, t) {
        const k = String(ip || 'unknown');
        let e = opened.get(k);
        if (!e || t - e.since >= DAY_MS) {
            if (!e && opened.size >= maxSessions) {
                for (const [kk, v] of opened) if (t - v.since >= DAY_MS) opened.delete(kk);
                if (opened.size >= maxSessions) opened.delete(opened.keys().next().value);
            }
            e = { since: t, n: 0 };
            opened.set(k, e);
        }
        if (e.n >= sessionsPerIpPerDay * (shared ? SHARED_FACTOR : 1)) return false;
        e.n++;
        return true;
    }

    /**
     * One report of a play. p: { client, ip, shared?, playId?, type, tmdbId,
     * season, episode, provider, ok, appVersion?, resolvePath?, lang?, at }.
     * Returns ok | fail | moved | recovered | same | capped | invalid.
     */
    function record(p) {
        const tmdbId = Number(p.tmdbId);
        const named = String(p.provider || '').trim().toLowerCase().slice(0, 40);
        if (!CLIENTS.has(p.client) || !Number.isSafeInteger(tmdbId) || tmdbId < 1 || !named) return 'invalid';
        // Review M3: a name outside the registry cannot add rows: one bucket.
        const provider = isProvider(named) ? named : OTHER_PROVIDER;
        const at = Number.isFinite(Number(p.at)) ? Math.trunc(Number(p.at)) : now();
        const type = typeOf(p.type);
        const season = type === 'tv' ? Math.max(0, Math.trunc(Number(p.season)) || 0) : 0;
        const episode = type === 'tv' ? Math.max(0, Math.trunc(Number(p.episode)) || 0) : 0;
        const v = typeof p.appVersion === 'string' ? p.appVersion.trim() : '';
        const row = {
            day: dayOf(at), type, tmdb_id: tmdbId, season, episode, provider, client: p.client,
            app_version: APP_VERSION_RE.test(v) ? v : '',
            resolve_path: RESOLVE_PATHS.has(p.resolvePath) ? p.resolvePath : '',
            audio_lang: canon(p.lang),
        };
        const key = sessionKey(p, `${type}:${tmdbId}:${season}:${episode}`);
        const t = now();
        sweep(t);
        let s = sessions.get(key);
        if (s && expired(s, t)) { sessions.delete(key); s = null; }
        const byId = key.startsWith('p:');
        const ttl = byId ? ID_SESSION_MS : IP_SESSION_MS;
        const s0 = storeOf();
        if (!s) {
            if (!mayOpen(p.ip, p.shared === true, t)) { capped++; return 'capped'; }
            s0.playsAdd([{ row, ok: p.ok ? 1 : 0, fail: p.ok ? 0 : 1, at }]);
            remember(key, { ok: Boolean(p.ok), row, at: t, ttl }, t);
            return p.ok ? 'ok' : 'fail';
        }
        // Review H2: only a playId session slides; an IP window is fixed from
        // its first report, so a busy shared IP does not hold one play open.
        if (byId) s.at = t;
        if (s.ok) return 'same';
        if (p.ok) {
            s0.playsAdd([{ row: s.row, ok: 0, fail: -1, at }, { row, ok: 1, fail: 0, at }]);
            s.ok = true; s.row = row;
            return 'recovered';
        }
        if (JSON.stringify(s.row) === JSON.stringify(row)) return 'same';
        s0.playsAdd([{ row: s.row, ok: 0, fail: -1, at }, { row, ok: 0, fail: 1, at }]);
        s.row = row;
        return 'moved';
    }

    /** An APK play seen once per route pair: false when its fingerprint was already marked. */
    function firstSighting(p, at) {
        return storeOf().markEventSeen(fingerprint(p), at);
    }

    /** A parsed `play` event from POST /api/events (always the APK). */
    function recordEvent(e, { ip, app = null, shared = false } = {}) {
        const playId = validPlayId(e.playId) ? e.playId : null;
        if (!playId && !firstSighting(e, e.at || now())) return 'duplicate';
        return record({ client: 'apk', ip, shared, playId, type: e.type, tmdbId: e.tmdbId, season: e.season, episode: e.episode,
            provider: e.provider, ok: e.ok === true, appVersion: e.appVersion || app, resolvePath: e.resolvePath,
            lang: langOfEvent(e), at: e.at });
    }

    /**
     * A clamped POST /api/playback-report body (apiServer.js clampPlaybackReport).
     * `client` from clientOfReport(raw body); `playId` and `prefOk` from the
     * raw body; `shared`: the request came through the Vercel rewrite.
     */
    function recordReport(r, { client, ip, playId = null, prefOk = null, shared = false, at = now() } = {}) {
        const id = validPlayId(playId) ? playId : null;
        if (client === 'apk' && !id && !firstSighting(r, at)) return 'duplicate';
        return record({ client, ip, shared, playId: id, type: r.type, tmdbId: r.tmdbId, season: r.season, episode: r.episode,
            provider: r.provider, ok: r.ok === true, lang: langOfReport(r.audioLang, r.langOk, prefOk), at });
    }

    return { record, recordEvent, recordReport, stats: () => ({ capped, sessions: sessions.size }), _sessions: () => sessions.size };
}

let singleton = null;
function plays() {
    if (!singleton) singleton = createPlayCounter();
    return singleton;
}

module.exports = {
    createPlayCounter, plays, fingerprint, clientOfReport, langOfEvent, langOfReport, dayOf, DAY_MS, IP_SESSION_MS, ID_SESSION_MS,
    SESSIONS_PER_IP_PER_DAY, SHARED_FACTOR, PLAY_ID_RE,
};
