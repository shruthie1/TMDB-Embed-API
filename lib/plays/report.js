'use strict';
// GET /api/admin/plays (docs/api/admin.md "Plays"): play_day rows folded into
// totals, breakdowns and per-title lists. "plays" are sessions: ok + fails.
// Telugu share is the share of played (ok) sessions with a KNOWN audio
// language whose audio is Telugu (review 2026-12-19 L2: unknown labels no
// longer pull the hero figure down; knownLangPlays says how many it rests on).
// Rows are per UTC day, so a range reads whole days: `since` is the start of
// the first day read (review L3). 24h reads today and yesterday (UTC), so it
// covers the last 24 h and up to 24 h more.

const { dayOf, DAY_MS } = require('./counter');

const RANGES = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS };
const LIST_MAX = 50;
const TELUGU = 'Telugu';

const rate = (n, d) => (d ? n / d : null);

function breakdown(rows, keyOf) {
    const m = new Map();
    for (const r of rows) {
        const k = keyOf(r) || '-';
        const e = m.get(k) || { key: k, plays: 0, ok: 0, fails: 0 };
        e.ok += r.play_ok; e.fails += r.play_fail; e.plays += r.play_ok + r.play_fail;
        m.set(k, e);
    }
    return [...m.values()].filter((e) => e.plays > 0)
        .sort((a, b) => b.plays - a.plays || b.ok - a.ok || a.key.localeCompare(b.key));
}

function ranked(m) {
    return [...m.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
}

/** Pure fold. rows: play_day rows already limited to the range's days. */
function playsReport({ rows, range, at }) {
    const titles = new Map();
    let ok = 0; let fails = 0; let teluguPlays = 0; let knownLangPlays = 0;
    for (const r of rows) {
        ok += r.play_ok; fails += r.play_fail;
        if (r.audio_lang === TELUGU) teluguPlays += r.play_ok;
        if (r.audio_lang) knownLangPlays += r.play_ok;
        const key = `${r.type}:${r.tmdb_id}`;
        const t = titles.get(key) || { type: r.type, tmdbId: r.tmdb_id, plays: 0, ok: 0, fails: 0, lastAt: 0,
            langs: new Map(), clients: new Map(), episodes: new Set() };
        const n = r.play_ok + r.play_fail;
        t.ok += r.play_ok; t.fails += r.play_fail; t.plays += n;
        if (n > 0) t.lastAt = Math.max(t.lastAt, r.last_at);
        if (r.audio_lang) t.langs.set(r.audio_lang, (t.langs.get(r.audio_lang) || 0) + n);
        t.clients.set(r.client, (t.clients.get(r.client) || 0) + n);
        if (r.type === 'tv') t.episodes.add(`${r.season}:${r.episode}`);
        titles.set(key, t);
    }
    const list = [...titles.values()].filter((t) => t.plays > 0).map((t) => ({
        type: t.type, tmdbId: t.tmdbId, plays: t.plays, ok: t.ok, fails: t.fails, lastAt: t.lastAt,
        languages: ranked(t.langs), clients: ranked(t.clients), ...(t.type === 'tv' ? { episodes: t.episodes.size } : {}),
    }));
    const byProvider = breakdown(rows, (r) => r.provider).map((e) => ({ ...e, failRate: rate(e.fails, e.plays) }));
    return {
        range,
        since: dayOf(at - RANGES[range]),
        totals: { plays: ok + fails, ok, fails, failRate: rate(fails, ok + fails), teluguPlays, knownLangPlays,
            teluguShare: rate(teluguPlays, knownLangPlays) },
        byLanguage: breakdown(rows, (r) => r.audio_lang),
        byClient: breakdown(rows, (r) => r.client),
        byAppVersion: breakdown(rows, (r) => r.app_version),
        byResolvePath: breakdown(rows, (r) => r.resolve_path),
        byProvider,
        top: [...list].sort((a, b) => b.plays - a.plays || b.ok - a.ok || b.lastAt - a.lastAt).slice(0, LIST_MAX),
        recent: [...list].sort((a, b) => b.lastAt - a.lastAt).slice(0, LIST_MAX),
    };
}

/** The route answer: store read, fold, lazy TMDB titles (lib/plays/titles.js). */
async function playsAnswer({ store, titles, range, at, capped = 0 }) {
    const s = store();
    const persistent = s.playsHistory === true;
    const rows = persistent ? s.playsRange(dayOf(at - RANGES[range])) : [];
    const r = playsReport({ rows, range, at });
    const wanted = [...r.top, ...r.recent];
    let names = new Map();
    try { names = await titles().resolve(wanted); } catch (e) { console.warn(`[plays] titles failed: ${require('./titles').redact(e && e.message)}`); }
    const pending = new Set();
    const named = (t) => {
        const n = names.get(`${t.type}:${t.tmdbId}`);
        if (n === undefined) pending.add(`${t.type}:${t.tmdbId}`);
        return { ...t, title: n ? n.title : null, posterPath: n ? n.posterPath : null, year: n ? n.year : null };
    };
    r.top = r.top.map(named);
    r.recent = r.recent.map(named);
    return {
        ...r,
        titlesPending: pending.size,
        capped,
        persistent,
        retentionDays: 30,
        notes: [
            'A play is one playback session: the first source that played, or the last source tried when none did.',
            'Days are UTC; a range starts at the first UTC day it touches (24h = today and yesterday, UTC).',
            'Telugu share: played sessions whose audio was Telugu, over played sessions with a known audio language.',
            'App version unknown: web plays, and old APK builds that report without a version (they predate /api/events and in-app updates).',
            ...(capped ? [`${capped} sessions were not counted since the last restart: one IP opened more new sessions than its daily budget.`] : []),
            ...(persistent ? [] : ['The store runs on the JSON fallback: no play counts are kept.']),
        ],
    };
}

module.exports = { playsReport, playsAnswer, RANGES, LIST_MAX };
