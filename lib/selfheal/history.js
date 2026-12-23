'use strict';
// Repair history (2026-12-23): an append-only record of every heal event.
//
//   status    applied   a verified heal went live (old -> new)
//             replaced  a live heal was replaced (a newer heal, a remote edit)
//             expired   a live heal passed its TTL / expiresAt, or a legacy
//                       host failed its first verify
//             undone    an admin undid it (routes/admin.js POST /heals/undo)
//
// Supabase table chitram_selfheal_history is the shared record
// (migrations/20261223_chitram_selfheal_history.sql); SQLite selfheal_history
// (lib/selfheal/storeSection.js) is the local cache and outbox, the same split
// as lib/selfheal/cloudConfig.js. record() is a local insert in a try/catch:
// it never blocks or fails a resolve. The push runs on a timer.
//
// No duplicates: a row id is a digest of (provider, field, status, value,
// the heal's own timestamp), so a replayed apply, a repeated expiry sweep or
// a re-pulled Supabase row hits the same primary key and is ignored.
//
// No secrets: a key / token / secret / seal / iv field, or a value that looks
// like one, is stored only as `sha256:<12 hex>`. Every row also carries a
// 16-hex digest of each value, so the undo guard can match values without
// keeping them.
//
// Undo guard: a value undone in the last BLOCK_MS is refused when a heal
// offers it again (utils/upstreamBase.js setField and rediscover).
//
// Missing Supabase table (HTTP 404): one log line, local history continues,
// the push is tried again a day later.

const crypto = require('crypto');

const TABLE = 'chitram_selfheal_history';
const STATUSES = new Set(['applied', 'replaced', 'expired', 'undone']);
const KEEP_MS = 180 * 86400000;
const KEEP_ROWS = 2000;
const BLOCK_MS = 30 * 86400000;
const PUSH_BATCH = 100;
const PULL_EVERY_MS = 3600000;
const PRUNE_EVERY_MS = 86400000;
const TICK_MS = 10 * 60000;
const VALUE_MAX = 400;
const TEXT_MAX = 300;

const SECRET_FIELD = /key|token|secret|passw|seal|cookie|auth|salt|signature|^iv$/i;
// A long run of hex or base64 with no scheme: a key, not a host or a path.
const SECRET_VALUE = /^(?![a-z]+:\/\/)[A-Za-z0-9+/=_-]{32,}$/;

const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
const textOf = (v) => (v === undefined || v === null ? null : typeof v === 'string' ? v : JSON.stringify(canonical(v)));
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** 16-hex digest of a value (null for none). Used for dedupe and the undo guard. */
function valueHash(v) {
    const t = textOf(v);
    return t === null ? null : sha(t).slice(0, 16);
}

function isSecret(field, v) {
    if (SECRET_FIELD.test(String(field || ''))) return true;
    return holdsSecret(v);
}

// A secret can sit inside an object ({headers:{'x-api-key':..}}) or a url query.
function holdsSecret(v) {
    if (Array.isArray(v)) return v.some(holdsSecret);
    if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => SECRET_FIELD.test(k) || holdsSecret(x));
    if (typeof v !== 'string') return false;
    if (SECRET_VALUE.test(v)) return true;
    const q = v.indexOf('?');
    return q >= 0 && [...new URLSearchParams(v.slice(q + 1))].some(([k, x]) => SECRET_FIELD.test(k) || SECRET_VALUE.test(x));
}

/** What history may show for a value: the value (bounded), or a short hash for a secret. */
function redact(field, v) {
    const t = textOf(v);
    if (t === null) return null;
    if (isSecret(field, v)) return `sha256:${sha(t).slice(0, 12)}`;
    return t.length > VALUE_MAX ? `${t.slice(0, VALUE_MAX - 1)}…` : t;
}

const clip = (s, n = TEXT_MAX) => (s == null ? null : String(s).slice(0, n));
const lc = (v) => String(v == null ? '' : v).trim().toLowerCase();

function createHistory({ store = null, now = Date.now, log = (l) => console.warn(l), fetch = null,
    credentials = null, revision = null } = {}) {
    const st = () => store || require('../../utils/store').getStore();
    const creds = credentials || (() => ({ url: process.env.CHITRAM_SUPABASE_URL, key: process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY }));
    const rev = revision || (() => { try { return require('./cloudConfig').status().revision || null; } catch { return null; } });
    let warnedStore = false;
    let tableMissingUntil = 0;
    let warnedTable = false;
    let lastPull = 0;
    let lastPrune = 0;
    let adds = 0;
    let timer = null;
    let running = null;

    /**
     * Append one event. Returns the stored row, or null (duplicate, bad input,
     * store failure). Never throws.
     * e: { provider, field, status, oldValue, newValue, how, proof, key, at }
     *    key: the heal's own timestamp (verifiedAt / updatedAt); with the
     *    status and the value it makes the row id, so a replay is a no-op.
     */
    function record(e = {}) {
        try {
            const provider = lc(e.provider).slice(0, 40); // limits of the Supabase table: one refused row
            // would hold back every row after it
            const field = String(e.field || '').trim().slice(0, 60);
            const status = String(e.status || '');
            if (!provider || !field || !STATUSES.has(status)) return null;
            const at = Number(e.at) || now();
            const oldHash = valueHash(e.oldValue);
            const newHash = valueHash(e.newValue);
            const key = e.key == null ? at : e.key;
            const row = {
                id: sha([provider, field, status, oldHash, newHash, key].join('|')).slice(0, 32),
                provider, field, status,
                old_value: redact(field, e.oldValue), new_value: redact(field, e.newValue),
                old_hash: oldHash, new_hash: newHash,
                how: clip(e.how, 80), proof: clip(e.proof),
                revision: Number.isSafeInteger(Number(e.revision)) && e.revision != null ? Number(e.revision) : rev(),
                at, pushed: 0,
            };
            const added = st().selfhealHistoryAdd(row);
            if (!added) return null;
            log(`[heal] ${provider} history ${status} ${field}${row.how ? ` via ${row.how}` : ''}`);
            if (++adds % 50 === 0) prune();
            schedule(2000);
            return row;
        } catch (err) {
            if (!warnedStore) { warnedStore = true; log(`[heal] history write failed: ${String(err && err.message).slice(0, 120)}`); }
            return null;
        }
    }

    /** Newest first. provider optional. */
    function list({ provider = null, limit = 100 } = {}) {
        try { return st().selfhealHistoryList({ provider: provider ? lc(provider) : null, limit: Math.max(1, Math.min(500, Number(limit) || 100)) }); }
        catch { return []; }
    }

    /** True when `value` was undone for provider.field within BLOCK_MS. */
    function blocked(provider, field, value) {
        const h = valueHash(value);
        if (!h) return false;
        try {
            return st().selfhealHistoryUndone(lc(provider), String(field), now() - BLOCK_MS).some((r) => r.old_hash === h);
        } catch { return false; }
    }

    function prune() {
        try { st().selfhealHistoryPrune({ before: now() - KEEP_MS, max: KEEP_ROWS }); } catch { /* next time */ }
    }

    /**
     * Record `expired` for every heal in `doc` ({ name: { base?, fields? } },
     * upstreamBase.document()) that is past its TTL. Idempotent: the row id
     * uses the heal's own timestamp.
     */
    function sweepExpired(doc, { ttlMs }) {
        let n = 0;
        const t = now();
        for (const [provider, entry] of Object.entries(doc || {})) {
            if (!entry || typeof entry !== 'object') continue;
            for (const [field, h] of Object.entries(entry.fields || {})) {
                if (!h) continue;
                const end = Math.min(Number(h.expiresAt) || Infinity, Number(h.verifiedAt || 0) + ttlMs);
                if (t < end) continue;
                if (record({ provider, field, status: 'expired', oldValue: h.value, newValue: null, how: 'ttl', key: h.verifiedAt, at: t })) n++;
            }
            const b = entry.base;
            if (b && b.base && !b.legacy) {
                const seen = Number(b.checkedAt || b.updatedAt || 0);
                if (t - seen >= ttlMs && record({ provider, field: 'base', status: 'expired', oldValue: b.base, newValue: b.seed || null, how: 'ttl', key: b.updatedAt, at: t })) n++;
            }
        }
        return n;
    }

    async function request(c, path, init = {}) {
        const url = new URL(c.url);
        if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/') throw new Error('invalid Supabase origin');
        const r = await (fetch || globalThis.fetch)(url.origin + path, {
            ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
            headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
        });
        // A read returns its JSON; a write or a failure returns its status only.
        // No URL, body or credential is ever logged.
        if (r.ok && !init.method) return { status: r.status, body: JSON.parse(await require('../mmhub/boundedText').boundedText(r)) };
        await r.body?.cancel?.();
        return { status: r.status };
    }

    const toRemote = (r) => ({ id: r.id, provider: r.provider, field: r.field, status: r.status, old_value: r.old_value,
        new_value: r.new_value, old_hash: r.old_hash, new_hash: r.new_hash, how: r.how, proof: r.proof,
        revision: r.revision, at: new Date(Number(r.at)).toISOString() });
    const fromRemote = (r) => ({ ...r, at: Date.parse(r.at), pushed: 1 });

    let lastPushError = 0; // one log line per run of the same refusal

    function missingTable(at) {
        tableMissingUntil = at + 86400000;
        if (!warnedTable) { warnedTable = true; log(`[heal] history cloud off: table ${TABLE} missing (apply migrations/20261223_chitram_selfheal_history.sql); local history kept`); }
        return { skipped: 'no_table' };
    }

    /** Push the outbox, pull when due, prune when due. Never throws. */
    async function syncOnce() {
        const c = creds() || {};
        if (!c.url || !c.key) return { skipped: 'no_credentials' };
        const at = now();
        if (at < tableMissingUntil) return { skipped: 'no_table' };
        let pushed = 0;
        let pulled = 0;
        try {
            const s = st();
            for (let guard = 0; guard < 20; guard++) {
                const batch = s.selfhealHistoryUnpushed(PUSH_BATCH);
                if (!batch.length) break;
                const r = await request(c, `/rest/v1/${TABLE}?on_conflict=id`, { method: 'POST',
                    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(batch.map(toRemote)) });
                if (r.status === 404) return missingTable(at);
                if (r.status < 200 || r.status >= 300) {
                    if (lastPushError !== r.status) log(`[heal] history push failed: HTTP ${r.status}`);
                    lastPushError = r.status;
                    return { error: r.status, pushed };
                }
                lastPushError = 0;
                s.selfhealHistoryMarkPushed(batch.map((x) => x.id));
                pushed += batch.length;
            }
            if (at - lastPull >= PULL_EVERY_MS) {
                const since = new Date(at - KEEP_MS).toISOString();
                const r = await request(c, `/rest/v1/${TABLE}?select=*&at=gte.${encodeURIComponent(since)}&order=at.desc&limit=500`);
                if (r.status === 404) return missingTable(at);
                if (r.status >= 200 && r.status < 300 && Array.isArray(r.body)) {
                    for (const row of r.body) if (row && row.id && STATUSES.has(row.status) && s.selfhealHistoryAdd(fromRemote(row))) pulled++;
                    lastPull = at;
                }
            }
            if (at - lastPrune >= PRUNE_EVERY_MS) {
                const r = await request(c, `/rest/v1/${TABLE}?at=lt.${encodeURIComponent(new Date(at - KEEP_MS).toISOString())}`, { method: 'DELETE' });
                if (r.status === 404) return missingTable(at);
                lastPrune = at;
                prune();
            }
        } catch (e) {
            log(`[heal] history sync deferred (${String(e && e.name === 'TimeoutError' ? 'timeout' : 'network or storage failure')})`);
            return { error: 'request', pushed };
        }
        if (pushed || pulled) log(`[heal] history sync pushed=${pushed} pulled=${pulled}`);
        return { pushed, pulled };
    }

    function sync() { if (running) return running; running = syncOnce().finally(() => { running = null; }); return running; }

    function schedule(ms) {
        if (!timer || ms >= TICK_MS) return;
        // An immediate push after a new row; the periodic tick keeps going.
        const t = setTimeout(() => { sync().catch(() => {}); }, ms); t.unref?.();
    }

    function tick() {
        try {
            const up = require('../../utils/upstreamBase');
            sweepExpired(up.document(), { ttlMs: up.TTL_MS });
        } catch { /* store not ready */ }
        sync().catch(() => {});
    }

    function start() {
        if (timer) return;
        timer = setInterval(tick, TICK_MS); timer.unref?.();
        const first = setTimeout(tick, 60000); first.unref?.();
    }
    function stop() { clearInterval(timer); timer = null; }

    return { record, list, blocked, sweepExpired, sync, start, stop, prune };
}

let inst = null;
let instStore = null;
/** Process-wide history over utils/store getStore(); rebuilt when the store is swapped (tests). */
function history() {
    const s = require('../../utils/store').getStore();
    if (!inst || instStore !== s) { inst = createHistory({ store: s }); instStore = s; }
    return inst;
}
function _reset() { if (inst) inst.stop(); inst = null; instStore = null; }

module.exports = { createHistory, history, redact, valueHash, isSecret, TABLE, KEEP_MS, KEEP_ROWS, BLOCK_MS, _reset };
