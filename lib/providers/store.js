'use strict';
// Where admin changes to provider records live (docs/provider-architecture.md, section 2).
//
// Two back ends behind one interface:
//   SQLite (utils/store.js, lib/providers/storeSection.js)  always: the last good copy
//   Supabase chitram_provider + chitram_provider_audit       when it is configured and
//                                                            the tables exist
//                                                            (migrations/20261226_chitram_provider_admin.sql)
//
// Writes: the change and its audit row go together. On Supabase one RPC
// (chitram_provider_write) does both in one transaction and checks the
// revision; then the same pair goes into SQLite in one transaction. When the
// Supabase call fails, nothing is written and the caller answers 503: one
// failing means neither counts. When Supabase is not in use (not configured,
// or tables missing), the pair goes into SQLite only, its audit row is marked
// unpushed, and status() says so; sync() pushes it later. When Supabase is in
// use but not reachable, the save is refused (503): a save kept only here
// could lose to a row Supabase already holds at the same revision.
//
// A save whose outcome is not known (no answer, no read-back: SAVE_UNKNOWN)
// is kept in SQLite (provider_admin_pending) until Supabase says whether it
// committed. Until then no other save for that id is accepted, also after a
// restart; sync() and the next save for the id settle it (review round 2,
// 2026-12-26).
//
// Loading: SQLite at once (the server starts without the network), then
// Supabase when start() runs. Per id, the higher revision wins; a local row
// ahead of Supabase is pushed.
//
// Follows lib/selfheal/history.js for the Supabase REST calls.

const crypto = require('crypto');
const records = require('./records');

// Every stored custom row is checked before it is served (docs/provider-engine-spec.md
// section 1): one that cannot run is kept, listed in admin as broken, never
// served. Registered here because records.js must not import providers/.
records.setRowCheck((record) => require('./schema').checkStoredRecord(record));

const TABLE = 'chitram_provider';
const AUDIT = 'chitram_provider_audit';
const RPC = 'chitram_provider_write';
const SYNC_EVERY_MS = 10 * 60000;
// A save with no answer that Supabase still does not show after this long is
// taken as not saved: the call timed out long before (timeoutMs).
const SETTLE_MS = 60 * 1000;

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const ms = (v) => (v == null ? null : typeof v === 'number' ? v : Date.parse(v) || null);

function createProviderStore({ store = null, fetch = null, credentials = null, now = Date.now, log = (l) => console.warn(l), timeoutMs = 8000 } = {}) {
    const local = () => store || require('../../utils/store').getStore();
    const creds = credentials || (() => ({ url: process.env.CHITRAM_SUPABASE_URL, key: process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY }));
    // remote: 'unconfigured' | 'unknown' (not asked yet) | 'on' | 'missing' | 'down'
    let remote = 'unknown';
    let remoteNote = null;
    let lastSync = null;
    let timer = null;

    function configured() {
        const c = creds() || {};
        if (!c.url || !c.key) return null;
        try { const u = new URL(c.url); if (u.protocol !== 'https:') return null; return { origin: u.origin, key: c.key }; } catch { return null; }
    }
    async function request(c, path, init = {}) {
        const r = await (fetch || globalThis.fetch)(c.origin + path, {
            ...init,
            headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
            signal: AbortSignal.timeout(timeoutMs),
        });
        let body = null;
        try { body = JSON.parse(await r.text()); } catch { body = null; }
        return { status: r.status, body };
    }
    const toRemoteRow = (row) => ({ id: row.id, changes: row.changes || {}, is_custom: Boolean(row.isCustom), revision: row.revision,
        updated_by: row.updatedBy || null, updated_at: iso(row.updatedAt) || iso(now()), deleted_at: iso(row.deletedAt) });
    const fromRemoteRow = (r) => ({ id: String(r.id), changes: r.changes || {}, isCustom: Boolean(r.is_custom), revision: Number(r.revision) || 0,
        updatedBy: r.updated_by || null, updatedAt: ms(r.updated_at), deletedAt: ms(r.deleted_at) });
    const toRemoteAudit = (a) => ({ id: a.id, provider_id: a.providerId, revision: a.revision, action: a.action, actor: a.actor || null,
        reason: a.reason || null, before: a.before ?? null, after: a.after ?? null, test_result: a.testResult ?? null, at: iso(a.at) });
    const fromRemoteAudit = (a) => ({ id: String(a.id), providerId: String(a.provider_id), revision: Number(a.revision) || 0, action: a.action,
        actor: a.actor || null, reason: a.reason || null, before: a.before ?? null, after: a.after ?? null, testResult: a.test_result ?? null,
        at: ms(a.at) || now(), pushed: true });
    const missing = (r) => r.status === 404 || (r.body && (r.body.code === '42P01' || r.body.code === 'PGRST205' || r.body.code === 'PGRST202'));

    function setRemote(state, note = null) {
        if (state !== remote) log(`[providers] store: Supabase ${state}${note ? ` (${note})` : ''}; ${state === 'on' ? 'shared record in use' : 'running from SQLite'}`);
        remote = state; remoteNote = note;
    }

    /** SQLite rows into the live records. Synchronous: the server starts without the network. */
    function load() {
        let rows = [];
        try { rows = local().providerAdminRows(); } catch (e) { log(`[providers] store: SQLite read failed: ${e.message}; shipped records only`); }
        records.setOverlay(rows);
        return rows.length;
    }

    /** Supabase into SQLite (higher revision wins), local rows ahead pushed, unpushed audit rows pushed. */
    async function sync() {
        const c = configured();
        if (!c) { setRemote('unconfigured'); return { remote }; }
        try {
            const got = await request(c, `/rest/v1/${TABLE}?select=*`);
            if (missing(got)) { setRemote('missing', `table ${TABLE} not found`); return { remote }; }
            if (got.status < 200 || got.status >= 300 || !Array.isArray(got.body)) { setRemote('down', `HTTP ${got.status}`); return { remote }; }
            const st = local();
            // Saves with an unknown outcome first: one Supabase holds comes in.
            for (const p of pendingAll()) await settle(c, p);
            const mine = new Map(st.providerAdminRows().map((r) => [r.id, r]));
            let pulled = 0; let pushed = 0;
            for (const raw of got.body) {
                const r = fromRemoteRow(raw);
                const l = mine.get(r.id);
                if (!l || r.revision >= l.revision) {
                    if (!l || JSON.stringify(l) !== JSON.stringify(r)) { st.providerAdminWrite(r, null, null); pulled++; }
                    mine.delete(r.id);
                }
            }
            for (const l of mine.values()) {
                const up = await request(c, `/rest/v1/${TABLE}?on_conflict=id`, { method: 'POST',
                    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([toRemoteRow(l)]) });
                if (missing(up)) { setRemote('missing', `table ${TABLE} not found`); return { remote }; }
                if (up.status >= 200 && up.status < 300) pushed++;
            }
            const out = st.providerAdminUnpushed(200);
            if (out.length) {
                const post = (list) => request(c, `/rest/v1/${AUDIT}?on_conflict=id`, { method: 'POST',
                    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(list.map(toRemoteAudit)) });
                const up = await post(out);
                if (missing(up)) { setRemote('missing', `table ${AUDIT} not found`); return { remote }; }
                if (up.status >= 200 && up.status < 300) st.providerAdminMarkPushed(out.map((a) => a.id));
                else if (up.status === 409) {
                    // One row clashes (Supabase already has another audit row for
                    // that provider and revision). Push one by one so the clash
                    // cannot hold back every later row.
                    for (const a of out) {
                        const one = await post([a]);
                        if (one.status >= 200 && one.status < 300) st.providerAdminMarkPushed([a.id]);
                        else if (one.status === 409) { st.providerAdminMarkPushed([a.id]); log(`[providers] store: audit ${a.providerId} r${a.revision} clashes with Supabase; kept in SQLite only`); }
                    }
                }
            }
            const audits = await request(c, `/rest/v1/${AUDIT}?select=*&order=at.desc&limit=500`);
            if (audits.status >= 200 && audits.status < 300 && Array.isArray(audits.body)) {
                for (const a of audits.body) if (a && a.id) st.providerAdminAuditAdd(fromRemoteAudit(a));
            }
            setRemote('on');
            lastSync = now();
            if (pulled) load();
            return { remote, pulled, pushed };
        } catch (e) {
            setRemote('down', String(e.message || e).slice(0, 120));
            return { remote };
        }
    }

    /**
     * After an RPC with no answer: 'saved' (our audit row is there), 'other'
     * (a newer revision that is not ours), 'not_saved' (still at `expected`),
     * or 'unknown' (the read failed too).
     */
    async function readBack(c, row, audit) {
        try {
            const a = await request(c, `/rest/v1/${AUDIT}?id=eq.${encodeURIComponent(audit.id)}&select=id`);
            const p = await request(c, `/rest/v1/${TABLE}?id=eq.${encodeURIComponent(row.id)}&select=id,revision`);
            if (a.status < 200 || a.status >= 300 || !Array.isArray(a.body) || p.status < 200 || p.status >= 300 || !Array.isArray(p.body)) return 'unknown';
            if (a.body.some((x) => x && x.id === audit.id)) return 'saved';
            const have = p.body.find((x) => x && String(x.id) === row.id);
            const rev = have ? Number(have.revision) || 0 : 0;
            return rev >= row.revision ? 'other' : 'not_saved';
        } catch { return 'unknown'; }
    }

    const unknownSave = () => Object.assign(new Error('Supabase did not answer and the row could not be read back: the change may or may not be saved; reload'), { code: 'SAVE_UNKNOWN' });
    function pendingAll() { try { return local().providerAdminPendingAll(); } catch { return []; } }
    function pendingFor(id) { return local().providerAdminPendingGet(id); }

    /**
     * Settles a save with an unknown outcome: 'saved' (Supabase holds it: it
     * comes into SQLite and the live records), 'other' or 'not_saved' (it
     * never will), or 'unknown' (still cannot tell: the marker stays).
     */
    async function settle(c, p) {
        const seen = await readBack(c, p.row, p.audit);
        const st = local();
        if (seen === 'saved') {
            const have = st.providerAdminRows().find((x) => x.id === p.row.id);
            if (!have || have.revision < p.row.revision) st.providerAdminWrite(p.row, { ...p.audit, pushed: true }, null);
            else st.providerAdminAuditAdd({ ...p.audit, pushed: true });
            st.providerAdminPendingDel(p.id);
            records.applyRow(p.row);
            log(`[providers] store: unknown save of ${p.id} r${p.row.revision} was saved by Supabase; now in use`);
            return seen;
        }
        if (seen === 'other' || (seen === 'not_saved' && now() - p.at >= SETTLE_MS)) {
            st.providerAdminPendingDel(p.id);
            log(`[providers] store: unknown save of ${p.id} r${p.row.revision} was not saved (${seen})`);
            return seen === 'other' ? 'other' : 'not_saved';
        }
        return 'unknown';
    }

    /**
     * Write one row and its audit row. Throws code REVISION (409), code
     * STORE_UNAVAILABLE (503) when Supabase is in use and the write failed,
     * or code SAVE_UNKNOWN (503) when Supabase did not answer and the row
     * could not be read back, or an earlier such save for this id is not
     * settled yet.
     * `expected`: the revision the caller read.
     */
    async function write(row, audit, expected) {
        const conf = configured();
        // An earlier save of this id with an unknown outcome: settle it first.
        const p = pendingFor(row.id);
        if (p) {
            const settled = conf ? await settle(conf, p) : 'unknown';
            if (settled === 'unknown') throw unknownSave();
            // It was saved: the caller's revision is older than it.
            if (settled === 'saved' && expected !== p.row.revision) throw Object.assign(new Error('revision mismatch'), { code: 'REVISION' });
        }
        // In use but not reachable now: ask again; never keep a save only here.
        if (conf && remote !== 'on' && remote !== 'missing') await sync();
        if (conf && (remote === 'down' || remote === 'unknown')) {
            throw Object.assign(new Error(`Supabase is not reachable (${remoteNote || remote}); nothing was saved`), { code: 'STORE_UNAVAILABLE' });
        }
        const c = remote === 'on' ? conf : null;
        let pushed = false;
        if (c) {
            let r;
            try {
                r = await request(c, `/rest/v1/rpc/${RPC}`, { method: 'POST',
                    body: JSON.stringify({ p_provider: toRemoteRow(row), p_audit: toRemoteAudit(audit), p_expected: expected }) });
            } catch (e) {
                // No answer (timeout, reset): the RPC may have committed. Read the
                // row and our audit row back before saying anything (review
                // 2026-12-26, finding 7).
                setRemote('down', String(e.message || e).slice(0, 120));
                const seen = await readBack(c, row, audit);
                // 'not_saved' is not proof either: the transaction may still be
                // running and commit after the read. So only 'saved' and 'other'
                // are answers; anything else is SAVE_UNKNOWN.
                if (seen !== 'unknown') setRemote('on');
                if (seen === 'saved') r = { status: 200, body: row.revision };
                else if (seen === 'other') throw Object.assign(new Error('revision mismatch'), { code: 'REVISION' });
                else {
                    // Kept until Supabase says: no later save of this id is
                    // accepted before that, also after a restart.
                    try { local().providerAdminPendingPut({ id: row.id, row, audit, at: now() }); } catch (e) { log(`[providers] store: unknown save of ${row.id} not kept: ${e.message}`); }
                    throw unknownSave();
                }
            }
            if (missing(r)) {
                setRemote('missing', `function ${RPC} not found`);
            } else if (r.status === 409 || (r.body && /revision mismatch/.test(String(r.body.message || '')))) {
                throw Object.assign(new Error('revision mismatch'), { code: 'REVISION' });
            } else if (r.status < 200 || r.status >= 300) {
                throw Object.assign(new Error(`Supabase write failed (HTTP ${r.status}); nothing was saved`), { code: 'STORE_UNAVAILABLE' });
            } else pushed = true;
        }
        try {
            local().providerAdminWrite(row, { ...audit, pushed }, pushed ? null : expected);
        } catch (e) {
            if (e.code === 'REVISION') throw e;
            // Supabase holds it; the next sync brings it back to SQLite.
            if (!pushed) throw Object.assign(new Error(`SQLite write failed: ${e.message}`), { code: 'STORE_UNAVAILABLE' });
            log(`[providers] store: SQLite write failed after Supabase saved ${row.id}: ${e.message}`);
        }
        records.applyRow(row);
        return { pushed };
    }

    function history(id, limit = 100) { return local().providerAdminAudit(id, limit); }
    function latestAudit(id) { return history(id, 1)[0] || null; }
    function testGet(hash) { try { return local().providerAdminTestGet(hash); } catch { return null; } }
    function testPut(hash, providerId, result) { try { local().providerAdminTestPut(hash, providerId, result); } catch (e) { log(`[providers] store: test result not kept: ${e.message}`); } }

    /** What the admin answer says about storage. */
    function status() {
        const backend = remote === 'on' ? 'supabase' : 'sqlite';
        const why = {
            unconfigured: 'Supabase is not configured: changes are kept in SQLite on this server only',
            unknown: 'Supabase not checked yet: changes are kept in SQLite',
            missing: 'Supabase tables are missing (migration not applied): changes are kept in SQLite on this server only',
            down: 'Supabase is not reachable: changes are refused until it is back',
            on: null,
        }[remote];
        return { backend, supabase: remote, note: why, detail: remoteNote, lastSync };
    }

    /** Load from SQLite, then keep Supabase in step on a timer. Real server only. */
    function start() {
        load();
        sync().catch(() => {});
        if (!timer) { timer = setInterval(() => { sync().catch(() => {}); }, SYNC_EVERY_MS); timer.unref?.(); }
    }
    function stop() { if (timer) clearInterval(timer); timer = null; }

    return { load, sync, write, history, latestAudit, testGet, testPut, status, start, stop, _setRemote: setRemote };
}

/** A new audit row id. */
function auditId() { return crypto.randomBytes(16).toString('hex'); }

let singleton = null;
function providerStore() {
    if (!singleton) singleton = createProviderStore();
    return singleton;
}

module.exports = { createProviderStore, providerStore, auditId, TABLE, AUDIT, RPC };
