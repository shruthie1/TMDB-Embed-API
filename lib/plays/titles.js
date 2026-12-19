'use strict';
// TMDB title, poster path and year for the admin Plays page, cached in SQLite
// (play_title, migration v10). Resolved lazily at admin READ time only, never
// on play ingest. At most `concurrency` TMDB calls run at once across all
// readers. A read waits at most `budgetMs`; calls still running finish in the
// background and land in the cache for the next read.

const OK_TTL_MS = 30 * 86400000;      // titles rarely change
const MISSING_TTL_MS = 7 * 86400000;  // TMDB 404
const ERROR_TTL_MS = 3600000;         // network or 5xx: try again within the hour

/** Any api_key / key / token query value in a message becomes ***. */
const redact = (m) => String(m).replace(/((?:api_key|apikey|key|token|access_token)=)[^&\s'"]+/gi, '$1***');

function createTitleCache({ store, fetchDetails = null, now = Date.now, concurrency = 4, budgetMs = 3000, log = console.log } = {}) {
    const storeOf = () => (typeof store === 'function' ? store() : store) || require('../../utils/store').getStore();
    const details = fetchDetails || ((type, id) => require('../../utils/tmdb').getDetails(type, id));
    const inFlight = new Map(); // key -> promise
    const queue = [];
    let running = 0;

    const keyOf = (t) => `${t.type === 'tv' ? 'tv' : 'movie'}:${Number(t.tmdbId)}`;
    const view = (row) => (row && row.status === 'ok'
        ? { title: row.title, posterPath: row.poster_path || null, year: row.year == null ? null : Number(row.year) } : null);
    function fresh(row, at) {
        if (!row) return false;
        const ttl = row.status === 'ok' ? OK_TTL_MS : row.status === 'missing' ? MISSING_TTL_MS : ERROR_TTL_MS;
        return at - row.resolved_at < ttl;
    }

    function pump() {
        while (running < concurrency && queue.length) {
            const job = queue.shift();
            running++;
            job().finally(() => { running--; pump(); });
        }
    }
    function fetchOne(type, tmdbId) {
        const key = `${type}:${tmdbId}`;
        if (inFlight.has(key)) return inFlight.get(key);
        const p = new Promise((resolve) => {
            queue.push(async () => {
                let row;
                try {
                    const d = await details(type, tmdbId);
                    const date = String((type === 'tv' ? d.first_air_date : d.release_date) || d.release_date || d.first_air_date || '');
                    const year = /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null;
                    row = { type, tmdb_id: tmdbId, title: String(d.title || d.name || '').slice(0, 200) || null,
                        poster_path: typeof d.poster_path === 'string' ? d.poster_path.slice(0, 200) : null,
                        year, status: 'ok', resolved_at: now() };
                } catch (e) {
                    const missing = /\b404\b/.test(String(e && e.message));
                    row = { type, tmdb_id: tmdbId, title: null, poster_path: null, year: null,
                        status: missing ? 'missing' : 'error', resolved_at: now() };
                    // Review M1: utils/tmdb.js puts api_key in the URL and node-fetch
                    // quotes the URL in network errors. Redact before the cut.
                    if (!missing) log(`[plays] title ${key} failed: ${redact(e && (e.code || e.message)).slice(0, 80)}`);
                }
                try { storeOf().playTitlePut(row); } catch (e) { log(`[plays] title cache write failed: ${e.message}`); }
                inFlight.delete(key);
                resolve(row);
            });
            pump();
        });
        inFlight.set(key, p);
        return p;
    }

    /**
     * titles: [{ type, tmdbId }]. Map key `type:tmdbId` -> {title, posterPath,
     * year}; null when TMDB has none or failed recently; absent while pending.
     */
    async function resolve(titles) {
        const out = new Map();
        const at = now();
        const waits = [];
        const seen = new Set();
        for (const t of titles) {
            const key = keyOf(t);
            if (seen.has(key)) continue;
            seen.add(key);
            const [type, id] = key.split(':');
            const row = storeOf().playTitleGet(type, Number(id));
            if (fresh(row, at)) { out.set(key, view(row)); continue; }
            waits.push(fetchOne(type, Number(id)).then((r) => out.set(key, view(r))));
        }
        if (waits.length) {
            let timer;
            const budget = new Promise((r) => { timer = setTimeout(r, budgetMs); timer.unref?.(); });
            await Promise.race([Promise.all(waits), budget]);
            clearTimeout(timer);
        }
        // A snapshot: background fetches that land later must not change this answer.
        return new Map(out);
    }

    return { resolve, keyOf };
}

let singleton = null;
function titles() {
    if (!singleton) singleton = createTitleCache();
    return singleton;
}

module.exports = { createTitleCache, titles, redact };
