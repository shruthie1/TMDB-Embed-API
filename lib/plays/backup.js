'use strict';
// Once a day, the top TOP_N titles of each of the last BACK_DAYS finished UTC
// days go to Supabase table chitram_play_daily (migrations/20261219_chitram_play_daily.sql) as a
// small backup of the VM's play_day counts. Rows older than 90 days are
// deleted by the same job. Same credentials as lib/selfheal/cloudConfig.js
// (CHITRAM_SUPABASE_URL, CHITRAM_SUPABASE_SERVICE_ROLE_KEY).
//
// Missing credentials, or a missing table (HTTP 404), are logged ONCE and the
// job does nothing (a missing table is checked again a day later). Never on
// the play path. No URL, body or credential is logged.
//
// Review 2026-12-19 M5: every daily run re-pushes the last BACK_DAYS = 7 days
// (the upsert on (day, media_key) is idempotent). 7 is the event age limit
// (lib/events/schema.js MAX_AGE_MS): any late APK event the server still
// accepts lands in a day that is pushed again, and a VM or Supabase outage of
// up to 6 days loses no day. Cost: 7 x ~20 KB = ~140 KB a day. A failed run
// is not marked done, so the next hourly check retries all 7.
// Review L7: each row carries updated_at; a row whose title did not resolve is
// sent WITHOUT the title column, so merge-duplicates keeps a stored title.

const { dayOf, DAY_MS } = require('./counter');

const TOP_N = 100;
const KEEP_DAYS = 90;
const LANGS_MAX = 3;
const TABLE = 'chitram_play_daily';
const CHECK_MS = 3600000;
const BACK_DAYS = 7;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** play_day rows -> chitram_play_daily rows for `day`, top `topN` titles by plays (ok + fails). */
function backupRows(rows, { day, titles = new Map(), topN = TOP_N }) {
    const m = new Map();
    for (const r of rows) {
        if (r.day !== day) continue;
        const key = `${r.type}:${r.tmdb_id}`;
        const t = m.get(key) || { type: r.type, tmdb_id: r.tmdb_id, plays: 0, fails: 0, langs: new Map() };
        const n = r.play_ok + r.play_fail;
        t.plays += n; t.fails += r.play_fail;
        if (r.audio_lang) t.langs.set(r.audio_lang, (t.langs.get(r.audio_lang) || 0) + n);
        m.set(key, t);
    }
    return [...m.entries()].filter(([, t]) => t.plays > 0)
        .sort((a, b) => b[1].plays - a[1].plays || a[1].fails - b[1].fails || a[0].localeCompare(b[0]))
        .slice(0, topN)
        .map(([key, t]) => ({
            day: isoDay(day), media_key: key, type: t.type, tmdb_id: t.tmdb_id,
            title: (titles.get(key) && titles.get(key).title) || null,
            plays: t.plays, fails: t.fails,
            top_languages: [...t.langs.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .slice(0, LANGS_MAX).map(([lang, plays]) => ({ lang, plays })),
        }));
}

function createPlayBackup({ store, fetch = null, now = Date.now, log = console.log, credentials = null, titles = null, topN = TOP_N } = {}) {
    const storeOf = () => (typeof store === 'function' ? store() : store) || require('../../utils/store').getStore();
    const creds = credentials || (() => ({ url: process.env.CHITRAM_SUPABASE_URL, key: process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY }));
    const titleCache = () => titles || require('./titles').titles();
    let doneDay = null;
    let warnedCreds = false;
    let tableMissingUntil = 0;
    let warnedTable = false;
    let timer = null;

    async function request(c, path, init) {
        const url = new URL(c.url);
        if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/') throw new Error('invalid Supabase origin');
        const r = await (fetch || globalThis.fetch)(url.origin + path, {
            ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
            headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json',
                Prefer: 'resolution=merge-duplicates,return=minimal' },
        });
        await r.body?.cancel?.();
        return r.status;
    }

    async function runOnce() {
        const c = creds() || {};
        if (!c.url || !c.key) {
            if (!warnedCreds) { warnedCreds = true; log('[plays] backup off: no Supabase credentials'); }
            return { skipped: 'no_credentials' };
        }
        const at = now();
        if (at < tableMissingUntil) return { skipped: 'no_table' };
        const today = dayOf(at);
        if (doneDay === today) return { skipped: 'done' };
        const s = storeOf();
        if (s.playsHistory !== true) return { skipped: 'no_history' };
        const days = Array.from({ length: BACK_DAYS }, (_, i) => today - (i + 1) * DAY_MS);
        const all = s.playsRange(days[days.length - 1]).filter((r) => r.day < today);
        let names = new Map();
        const candidates = days.flatMap((day) => backupRows(all, { day, topN }).map((r) => ({ type: r.type, tmdbId: r.tmdb_id })));
        try { if (candidates.length) names = await titleCache().resolve(candidates); } catch { /* titles stay unsent */ }
        const updatedAt = new Date(at).toISOString();
        const rows = days.flatMap((day) => backupRows(all, { day, titles: names, topN }))
            .map((r) => ({ ...r, updated_at: updatedAt }));
        // PostgREST wants one key set per request: titled and untitled rows apart.
        const titled = rows.filter((r) => r.title != null);
        const untitled = rows.filter((r) => r.title == null).map(({ title, ...r }) => r); // eslint-disable-line no-unused-vars
        const missingTable = () => {
            tableMissingUntil = at + DAY_MS;
            if (!warnedTable) { warnedTable = true; log(`[plays] backup off: table ${TABLE} missing (apply migrations/20261219_chitram_play_daily.sql)`); }
            return { skipped: 'no_table' };
        };
        try {
            for (const batch of [titled, untitled]) {
                if (!batch.length) continue;
                const status = await request(c, `/rest/v1/${TABLE}?on_conflict=day,media_key`, { method: 'POST', body: JSON.stringify(batch) });
                if (status === 404) return missingTable();
                if (status < 200 || status >= 300) { log(`[plays] backup push failed: HTTP ${status}`); return { error: status }; }
            }
            const status = await request(c, `/rest/v1/${TABLE}?day=lt.${isoDay(today - KEEP_DAYS * DAY_MS)}`, { method: 'DELETE' });
            if (status === 404) return missingTable();
            if (status < 200 || status >= 300) log(`[plays] backup prune failed: HTTP ${status}`);
        } catch (e) {
            log(`[plays] backup failed: ${String(e && e.name === 'TimeoutError' ? 'timeout' : e && e.message).slice(0, 80)}`);
            return { error: 'request' };
        }
        doneDay = today;
        log(`[plays] backup ${isoDay(days[days.length - 1])}..${isoDay(days[0])} rows=${rows.length}`);
        return { rows: rows.length, day: isoDay(days[0]), days: BACK_DAYS };
    }

    function start() {
        if (timer) return;
        const tick = () => { runOnce().catch((e) => log(`[plays] backup failed: ${e.message}`)); };
        timer = setInterval(tick, CHECK_MS); timer.unref?.();
        const first = setTimeout(tick, 5 * 60000); first.unref?.();
    }
    function stop() { clearInterval(timer); timer = null; }

    return { runOnce, start, stop };
}

module.exports = { createPlayBackup, backupRows, TOP_N, KEEP_DAYS, BACK_DAYS, TABLE };
