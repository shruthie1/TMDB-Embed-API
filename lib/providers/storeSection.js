'use strict';
// Provider admin tables, store backend pieces for utils/store.js.
//
//   provider_admin        one row per provider an admin changed: only the
//                         changed fields (`changes`), revision, soft delete.
//                         The last good copy: the server starts from it when
//                         Supabase is down (lib/providers/store.js).
//   provider_admin_audit  append only; pushed=0 rows are the Supabase outbox.
//   provider_admin_test   the latest admin test per record content (hash).
//
// Schema: run (create if not exists) every time the section opens, like
// lib/selfheal/storeSection.js. It is not a MIGRATIONS entry, so user_version
// does not move. The JSON fallback keeps the same rows in its file.

const PROVIDER_SCHEMA = `create table if not exists provider_admin (
        id text primary key,
        changes text not null,
        is_custom integer not null default 0,
        revision integer not null,
        updated_by text,
        updated_at integer,
        deleted_at integer
     );
     create table if not exists provider_admin_audit (
        id text primary key,
        provider_id text not null,
        revision integer not null,
        action text not null,
        actor text,
        reason text,
        before text,
        after text,
        test_result text,
        at integer not null,
        pushed integer not null default 0
     );
     create index if not exists provider_admin_audit_provider on provider_admin_audit (provider_id, revision);
     create table if not exists provider_admin_test (
        hash text primary key,
        provider_id text not null,
        passed integer not null,
        video_bytes integer not null,
        at integer not null,
        result text not null
     );`;

const parse = (s) => { if (s == null) return null; try { return JSON.parse(s); } catch { return null; } };
const text = (v) => (v === undefined || v === null ? null : JSON.stringify(v));

function rowOut(r) {
    return r ? { id: r.id, changes: parse(r.changes) || {}, isCustom: r.is_custom === 1 || r.is_custom === true, revision: r.revision,
        updatedBy: r.updated_by, updatedAt: r.updated_at, deletedAt: r.deleted_at } : null;
}
function auditOut(r) {
    return r ? { id: r.id, providerId: r.provider_id, revision: r.revision, action: r.action, actor: r.actor, reason: r.reason,
        before: parse(r.before), after: parse(r.after), testResult: parse(r.test_result), at: r.at, pushed: r.pushed === 1 || r.pushed === true } : null;
}
function rowIn(row) {
    return { id: row.id, changes: text(row.changes || {}), is_custom: row.isCustom ? 1 : 0, revision: row.revision,
        updated_by: row.updatedBy || null, updated_at: row.updatedAt || null, deleted_at: row.deletedAt || null };
}
function auditIn(a) {
    return { id: a.id, provider_id: a.providerId, revision: a.revision, action: a.action, actor: a.actor || null, reason: a.reason || null,
        before: text(a.before), after: text(a.after), test_result: text(a.testResult), at: a.at, pushed: a.pushed ? 1 : 0 };
}
const conflict = (have) => Object.assign(new Error('revision mismatch'), { code: 'REVISION', have });

function providerSqlite(db) {
    db.exec(PROVIDER_SCHEMA);
    const q = {
        rows: db.prepare('select * from provider_admin'),
        row: db.prepare('select * from provider_admin where id=?'),
        put: db.prepare(`insert into provider_admin (id,changes,is_custom,revision,updated_by,updated_at,deleted_at)
            values (@id,@changes,@is_custom,@revision,@updated_by,@updated_at,@deleted_at)
            on conflict(id) do update set changes=excluded.changes, is_custom=excluded.is_custom, revision=excluded.revision,
            updated_by=excluded.updated_by, updated_at=excluded.updated_at, deleted_at=excluded.deleted_at`),
        audit: db.prepare(`insert or ignore into provider_admin_audit (id,provider_id,revision,action,actor,reason,before,after,test_result,at,pushed)
            values (@id,@provider_id,@revision,@action,@actor,@reason,@before,@after,@test_result,@at,@pushed)`),
        auditFor: db.prepare('select * from provider_admin_audit where provider_id=? order by revision desc, at desc limit ?'),
        unpushed: db.prepare('select * from provider_admin_audit where pushed=0 order by at limit ?'),
        markPushed: db.prepare('update provider_admin_audit set pushed=1 where id=?'),
        testGet: db.prepare('select * from provider_admin_test where hash=?'),
        testPut: db.prepare(`insert into provider_admin_test (hash,provider_id,passed,video_bytes,at,result) values (?,?,?,?,?,?)
            on conflict(hash) do update set provider_id=excluded.provider_id, passed=excluded.passed, video_bytes=excluded.video_bytes, at=excluded.at, result=excluded.result`),
    };
    // The change and its audit row in one transaction: one failing means neither counts.
    const write = db.transaction((row, audit, expected) => {
        const have = q.row.get(row.id);
        if (expected !== null && expected !== undefined && (have ? have.revision : 0) !== expected) throw conflict(have ? have.revision : 0);
        q.put.run(rowIn(row));
        if (audit) q.audit.run(auditIn(audit));
    });
    return {
        providerAdminRows: () => q.rows.all().map(rowOut),
        providerAdminWrite: (row, audit, expected = null) => write(row, audit, expected),
        providerAdminAuditAdd: (a) => q.audit.run(auditIn(a)).changes,
        providerAdminAudit: (id, limit = 100) => q.auditFor.all(id, limit).map(auditOut),
        providerAdminUnpushed: (limit = 100) => q.unpushed.all(limit).map(auditOut),
        providerAdminMarkPushed: (ids) => { for (const id of ids) q.markPushed.run(id); },
        providerAdminTestGet: (hash) => { const r = q.testGet.get(hash); return r ? { ...parse(r.result), passed: r.passed === 1, videoBytes: r.video_bytes === 1, at: r.at } : null; },
        providerAdminTestPut: (hash, providerId, result) => q.testPut.run(hash, providerId, result.passed ? 1 : 0, result.videoBytes ? 1 : 0, result.at, JSON.stringify(result)),
    };
}

/** The same over the JSON fallback's data object. `flush()` writes the file. */
function providerJson(dataOf, flush) {
    const d = () => {
        const data = dataOf();
        data.provider_admin ||= {}; data.provider_admin_audit ||= []; data.provider_admin_test ||= {};
        return data;
    };
    return {
        providerAdminRows: () => Object.values(d().provider_admin).map(rowOut),
        providerAdminWrite: (row, audit, expected = null) => {
            const data = d();
            const have = data.provider_admin[row.id];
            if (expected !== null && expected !== undefined && (have ? have.revision : 0) !== expected) throw conflict(have ? have.revision : 0);
            data.provider_admin[row.id] = rowIn(row);
            if (audit && !data.provider_admin_audit.some((a) => a.id === audit.id)) data.provider_admin_audit.push(auditIn(audit));
            flush();
        },
        providerAdminAuditAdd: (a) => {
            const data = d();
            if (data.provider_admin_audit.some((x) => x.id === a.id)) return 0;
            data.provider_admin_audit.push(auditIn(a)); flush(); return 1;
        },
        providerAdminAudit: (id, limit = 100) => d().provider_admin_audit.filter((a) => a.provider_id === id)
            .sort((a, b) => b.revision - a.revision || b.at - a.at).slice(0, limit).map(auditOut),
        providerAdminUnpushed: (limit = 100) => d().provider_admin_audit.filter((a) => !a.pushed).slice(0, limit).map(auditOut),
        providerAdminMarkPushed: (ids) => { for (const a of d().provider_admin_audit) if (ids.includes(a.id)) a.pushed = 1; flush(); },
        providerAdminTestGet: (hash) => { const r = d().provider_admin_test[hash]; return r ? { ...r } : null; },
        providerAdminTestPut: (hash, providerId, result) => { d().provider_admin_test[hash] = { ...result, providerId }; flush(); },
    };
}

module.exports = { providerSqlite, providerJson, PROVIDER_SCHEMA };
