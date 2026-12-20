'use strict';
// Device events v1: bound every field of a batch (docs/api/events.md).
//
// The endpoint is open and the device cannot hold a secret, so nothing is
// stored as sent. Only listed fields are read: any other field (a mediaUrl,
// a device id) is never copied. A full stream url carries a signed token,
// so `identity` keeps host + path only and a url inside free text is masked.

const { mediaIdentityOf } = require('../../utils/store');
const { canonicalLanguage } = require('../../utils/streamSchema');

const VERSION = 1;
const MAX_EVENTS = 50;
const MAX_BYTES = 32768;
const MAX_AGE_MS = 7 * 86400000;   // matches the event_seen prune window
const MAX_SKEW_MS = 5 * 60000;
const STARTUP_OUTLIER_MS = 120000;
const KINDS = new Set(['play', 'provider', 'heal']);
const OUTCOMES = new Set(['ok', 'empty', 'error', 'skipped', 'timeout']);
const DEVS = new Set(['tv', 'mobile', 'web']);
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9+._ -]*$/;
const PROXY_PATH = /^\/(m3u8-proxy|ts-proxy|sub-proxy)\b/;
// Optional, added in v1 (old APKs omit them). A bad value is null, never a rejection.
const APP_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,23}$/;
const RESOLVE_PATHS = new Set(['device', 'server']);

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const maskUrls = (v, n) => {
    const s = str(v, 400);
    return s ? s.replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, '<url>').slice(0, n) : null;
};
const int = (v, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : null;
};
const provider = (v) => {
    const p = typeof v === 'string' ? v.trim().toLowerCase().slice(0, 40) : '';
    return PROVIDER_RE.test(p) ? p : null;
};
const tmdb = (v) => {
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 1 && n <= 1e9 ? n : null;
};
const lang = (v) => {
    const c = typeof v === 'string' ? canonicalLanguage(v.trim().slice(0, 24)) : null;
    return c && /^[\p{L} ()-]+$/u.test(c) ? c : null;
};

/** host + path of the upstream media; '' when none or when it is our proxy. */
function identityOf(v) {
    const s = str(v, 4000);
    if (!s) return '';
    // A bare host/path has no scheme: give it one so URL() parses the host.
    const id = mediaIdentityOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`);
    const slash = id.indexOf('/');
    if (slash < 0 || PROXY_PATH.test(id.slice(slash))) return '';
    return id;
}

/** An https origin, or null (no userinfo; path, query and fragment dropped). */
function originOf(v) {
    const s = str(v, 300);
    if (!s) return null;
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return null;
    return u.origin;
}

function title(e) {
    const type = e.t === 'tv' || e.t === 'series' ? 'tv' : 'movie';
    return { type, season: type === 'tv' ? int(e.s, 100000) || 0 : 0, episode: type === 'tv' ? int(e.e, 100000) || 0 : 0 };
}

function playOf(e) {
    const tmdbId = tmdb(e.tmdb);
    if (!tmdbId) return { error: 'bad_tmdb' };
    const p = provider(e.provider);
    if (!p) return { error: 'bad_provider' };
    if (typeof e.ok !== 'boolean') return { error: 'bad_ok' };
    const startup = e.startupMs == null ? 0 : Number(e.startupMs);
    const heard = Array.isArray(e.heardLangs) ? e.heardLangs.slice(0, 8).map(lang).filter(Boolean) : [];
    return { event: {
        kind: 'play', tmdbId, provider: p, ...title(e),
        identity: identityOf(e.identity),
        ok: e.ok,
        reason: e.ok ? null : (maskUrls(e.reason, 60) || 'unknown'),
        startupMs: !Number.isFinite(startup) ? 0 : (startup < 0 || startup > STARTUP_OUTLIER_MS ? null : Math.round(startup)),
        waitMs: e.waitMs == null ? null : int(e.waitMs, 86400000),
        stallCount: int(e.stalls, 1000) || 0,
        stallMs: int(e.stallMs, 86400000) || 0,
        recoveryCount: int(e.recoveries, 1000) || 0,
        connection: str(e.connection, 24),
        wantLang: lang(e.wantLang),
        heardLangs: [...new Set(heard)],
        langOk: typeof e.langOk === 'boolean' ? e.langOk : null,
        // The played row's own tags hold the preferred language (null: unknown).
        prefOk: typeof e.prefOk === 'boolean' ? e.prefOk : null,
        resolvePath: RESOLVE_PATHS.has(e.resolvePath) ? e.resolvePath : null,
        // One playback session (PlayerVm.start); play counts key on it
        // (lib/plays/counter.js). Any other shape is null, never stored.
        playId: typeof e.playId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(e.playId) ? e.playId : null,
        // Main-thread freezes on the device (FreezeMeter.kt): logged by ingest, not stored.
        ...(({ freezes, freezeMs, freezeAt }) => ({ freezes, freezeMs, freezeAt }))(require('../plays/jank').jankOf(e)),
    } };
}

function providerOf(e) {
    const p = provider(e.provider);
    if (!p) return { error: 'bad_provider' };
    if (!OUTCOMES.has(e.outcome)) return { error: 'bad_outcome' };
    return { event: {
        kind: 'provider', provider: p, outcome: e.outcome,
        ms: e.ms == null ? null : int(e.ms, 600000),
        rows: e.rows == null ? null : int(e.rows, 10000),
        note: maskUrls(e.note, 80),
        tmdbId: tmdb(e.tmdb), ...title(e),
        ...(dropsOf(e.drops) ? { drops: dropsOf(e.drops) } : {}),
    } };
}

// Selfheal F (2026-12-19): the device's drop account for this resolve:
// { found, kept, usable, reasons: { <reason>: n } }. Counts only, at most 8
// reasons; a reason key outside [a-z0-9-] is dropped. Optional.
const DROP_REASON_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
function dropsOf(d) {
    if (!isObj(d)) return null;
    const found = int(d.found, 10000);
    const kept = int(d.kept, 10000);
    if (found == null || kept == null) return null;
    const usable = d.usable == null ? null : int(d.usable, 10000);
    const reasons = {};
    if (isObj(d.reasons)) {
        for (const [k, n] of Object.entries(d.reasons).slice(0, 8)) {
            const v = int(n, 10000);
            if (DROP_REASON_RE.test(k) && v != null) reasons[k] = v;
        }
    }
    return { found, kept, ...(usable == null ? {} : { usable }), reasons };
}

function healOf(e) {
    const p = provider(e.provider);
    if (!p) return { error: 'bad_provider' };
    if (e.field !== 'host') return { error: 'unsupported_field' };
    const value = originOf(e.value);
    if (!value) return { error: 'bad_value' };
    return { event: { kind: 'heal', provider: p, field: 'host', value, proofTitle: tmdb(e.proofTitle) } };
}

const BY_KIND = { play: playOf, provider: providerOf, heal: healOf };

function eventOf(e, now) {
    if (!isObj(e)) return { error: 'bad_event' };
    const id = typeof e.id === 'string' && ID_RE.test(e.id) ? e.id : null;
    if (!id) return { error: 'bad_id' };
    if (!KINDS.has(e.kind)) return { id, error: 'bad_kind' };
    let at = now;
    if (e.at != null) {
        at = Number(e.at);
        if (!Number.isFinite(at) || at < now - MAX_AGE_MS || at > now + MAX_SKEW_MS) return { id, error: 'stale' };
    }
    const r = BY_KIND[e.kind](e);
    if (r.error) return { id, error: r.error };
    // The app version that recorded the event: a queued event can outlive an upgrade,
    // so the envelope `app` (the sender) may be newer.
    const v = typeof e.appVersion === 'string' ? e.appVersion.trim() : '';
    return { id, event: { id, at: Math.round(at), appVersion: APP_VERSION_RE.test(v) ? v : null, ...r.event } };
}

/**
 * Parse one POST /api/events body. Returns { status, error } for a batch that
 * cannot be read at all, else { envelope, items: [{ i, id, event } | { i, id, error }] }.
 */
function parseBatch(body, { now = Date.now() } = {}) {
    if (!isObj(body) || !Array.isArray(body.events)) return { status: 400, error: 'bad_envelope' };
    if (body.v !== VERSION) return { status: 400, error: 'unsupported_version' };
    if (!body.events.length) return { status: 400, error: 'bad_envelope' };
    if (body.events.length > MAX_EVENTS) return { status: 400, error: 'too_many_events' };
    const cfgRev = typeof body.cfgRev === 'number' && Number.isFinite(body.cfgRev) ? String(body.cfgRev) : str(body.cfgRev, 32);
    const envelope = {
        v: VERSION,
        app: str(body.app, 24),
        dev: DEVS.has(body.dev) ? body.dev : null,
        cfgRev,
    };
    const items = body.events.map((e, i) => ({ i, id: null, ...eventOf(e, now) }));
    return { envelope, items };
}

module.exports = { parseBatch, identityOf, originOf, VERSION, MAX_EVENTS, MAX_BYTES, MAX_AGE_MS };
