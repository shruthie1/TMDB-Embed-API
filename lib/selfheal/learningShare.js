'use strict';
// Share the learning (2026-12-23). selfheal_variant (which server or source
// of a provider answers) and selfheal_header (which header profile a media
// host wants) are small and learned from traffic, so a new VM starts blind.
//
//   push     about once a day: every local row goes to Supabase table
//            chitram_selfheal_learning (migrations/20261223_chitram_selfheal_history.sql),
//            upserted on (kind, key). Variants: at most 64 per provider;
//            headers: at most 500 hosts (lib/selfheal/storeSection.js caps).
//   restore  only into an EMPTY local table (a new VM), and a row is written
//            only when that row is still absent locally: local traffic always
//            wins over an older copy.
//
// Same credentials as lib/selfheal/cloudConfig.js. Missing credentials or a
// missing table: one log line, nothing else; the table is checked again a day
// later. Never on the resolve path. No URL, body or credential is logged.

const TABLE = 'chitram_selfheal_learning';
const DAY_MS = 86400000;
const CHECK_MS = 3600000;
const KEEP_MS = 30 * DAY_MS;
const BATCH = 200;
const VARIANT_COLS = ['provider', 'variant', 'ok', 'fail', 'streak_fail', 'last_ok_at', 'last_fail_at', 'last_reason', 'promoted_at', 'demoted_until', 'probed_at'];
const HEADER_COLS = ['host', 'profile', 'why', 'learned_at'];

const pick = (r, cols) => Object.fromEntries(cols.map((c) => [c, r[c] === undefined ? null : r[c]]));
const newest = (r, cols) => Math.max(0, ...cols.map((c) => Number(r[c]) || 0));
const iso = (ms) => (ms > 0 ? new Date(ms).toISOString() : null);

function createLearningShare({ store = null, fetch = null, credentials = null, now = Date.now, log = (l) => console.log(l) } = {}) {
    const st = () => store || require('../../utils/store').getStore();
    const creds = credentials || (() => ({ url: process.env.CHITRAM_SUPABASE_URL, key: process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY }));
    let doneAt = 0;
    let restored = false;
    let warnedCreds = false;
    let warnedTable = false;
    let tableMissingUntil = 0;
    let timer = null;

    async function request(c, path, init = {}) {
        const url = new URL(c.url);
        if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/') throw new Error('invalid Supabase origin');
        const r = await (fetch || globalThis.fetch)(url.origin + path, {
            ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
            headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
        });
        if (r.ok && !init.method) return { status: r.status, body: JSON.parse(await require('../mmhub/boundedText').boundedText(r)) };
        await r.body?.cancel?.();
        return { status: r.status };
    }

    function ready() {
        const c = creds() || {};
        if (!c.url || !c.key) {
            if (!warnedCreds) { warnedCreds = true; log('[selfheal] learning share off: no Supabase credentials'); }
            return { skip: { skipped: 'no_credentials' } };
        }
        if (now() < tableMissingUntil) return { skip: { skipped: 'no_table' } };
        return { c };
    }
    function missingTable() {
        tableMissingUntil = now() + DAY_MS;
        if (!warnedTable) { warnedTable = true; log(`[selfheal] learning share off: table ${TABLE} missing (apply migrations/20261223_chitram_selfheal_history.sql)`); }
        return { skipped: 'no_table' };
    }

    /** Rows to send: { kind, key, data, learned_at, updated_at }. */
    function localRows(at) {
        const s = st();
        const updated = iso(at);
        const variants = (s.selfhealVariantAll() || []).map((r) => ({ kind: 'variant', key: `${r.provider}|${r.variant}`,
            data: pick(r, VARIANT_COLS), learned_at: iso(newest(r, ['last_ok_at', 'last_fail_at', 'promoted_at', 'probed_at'])), updated_at: updated }));
        const headers = (s.selfhealHeaderAll() || []).map((r) => ({ kind: 'header', key: String(r.host),
            data: pick(r, HEADER_COLS), learned_at: iso(Number(r.learned_at) || 0), updated_at: updated }));
        return [...variants, ...headers];
    }

    /** Restore each empty local table from Supabase. { variant, header } rows written. */
    async function restore() {
        const { c, skip } = ready();
        if (skip) return skip;
        const s = st();
        const out = { variant: 0, header: 0 };
        try {
            for (const kind of ['variant', 'header']) {
                const empty = kind === 'variant' ? s.selfhealVariantCount() === 0 : s.selfhealHeaderCount() === 0;
                if (!empty) continue;
                const r = await request(c, `/rest/v1/${TABLE}?select=kind,key,data&kind=eq.${kind}&limit=5000`);
                if (r.status === 404) return missingTable();
                if (r.status < 200 || r.status >= 300 || !Array.isArray(r.body)) { log(`[selfheal] learning restore failed: HTTP ${r.status}`); return { error: r.status }; }
                for (const row of r.body) {
                    const d = row && row.data;
                    if (!d || typeof d !== 'object' || row.kind !== kind) continue;
                    // Local traffic wins: never overwrite a row learned here,
                    // even one written while this request was in flight.
                    if (kind === 'variant') {
                        if (!d.provider || !d.variant) continue;
                        if (s.selfhealVariantList(d.provider).some((x) => x.variant === d.variant)) continue;
                        s.selfhealVariantPut(pick(d, VARIANT_COLS));
                    } else {
                        if (!d.host || !d.profile) continue;
                        if (s.selfhealHeaderGet(d.host)) continue;
                        s.selfhealHeaderPut(pick(d, HEADER_COLS));
                    }
                    out[kind]++;
                }
            }
        } catch (e) {
            log(`[selfheal] learning restore failed: ${String(e && e.name === 'TimeoutError' ? 'timeout' : 'network or storage failure')}`);
            return { error: 'request' };
        }
        restored = true;
        if (out.variant || out.header) log(`[selfheal] learning restored variants=${out.variant} headers=${out.header}`);
        return out;
    }

    /** One check: restore once per process, push at most once a day, prune old rows. */
    async function runOnce() {
        const { c, skip } = ready();
        if (skip) return skip;
        if (!restored) {
            const r = await restore();
            if (r && r.skipped) return r;
        }
        const at = now();
        if (doneAt && at - doneAt < DAY_MS) return { skipped: 'done' };
        const rows = localRows(at);
        try {
            for (let i = 0; i < rows.length; i += BATCH) {
                const r = await request(c, `/rest/v1/${TABLE}?on_conflict=kind,key`, { method: 'POST',
                    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows.slice(i, i + BATCH)) });
                if (r.status === 404) return missingTable();
                if (r.status < 200 || r.status >= 300) { log(`[selfheal] learning push failed: HTTP ${r.status}`); return { error: r.status }; }
            }
            const p = await request(c, `/rest/v1/${TABLE}?updated_at=lt.${encodeURIComponent(new Date(at - KEEP_MS).toISOString())}`, { method: 'DELETE' });
            if (p.status === 404) return missingTable();
        } catch (e) {
            log(`[selfheal] learning push failed: ${String(e && e.name === 'TimeoutError' ? 'timeout' : 'network or storage failure')}`);
            return { error: 'request' };
        }
        doneAt = at;
        log(`[selfheal] learning pushed rows=${rows.length}`);
        return { pushed: rows.length };
    }

    function start() {
        if (timer) return;
        const tick = () => { runOnce().catch((e) => log(`[selfheal] learning share failed: ${e.message}`)); };
        timer = setInterval(tick, CHECK_MS); timer.unref?.();
        // Restore early on a new VM; the first push waits for some traffic.
        const first = setTimeout(tick, 2 * 60000); first.unref?.();
    }
    function stop() { clearInterval(timer); timer = null; }

    return { runOnce, restore, start, stop };
}

let inst = null;
function shared() { return inst ||= createLearningShare(); }

module.exports = { createLearningShare, shared, TABLE };
