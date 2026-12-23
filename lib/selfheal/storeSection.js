'use strict';
// Self-heal learning tables (false-dead review 2026-12-19,
// docs/diagnostics/2026-12-19-selfheal-false-dead.md), store backend pieces
// for utils/store.js.
//
//   selfheal_drops    latest drop account per provider x source (server|apk),
//                     plus how often it said dropped-all (lib/selfheal/dropAccount.js)
//   selfheal_variant  per provider x variant (a VidBolt server, a ShowsSt
//                     source): ok / fail counts, fail streak, promoted /
//                     demoted marks (lib/selfheal/variants.js)
//   selfheal_header   per media host: the header profile that works
//                     (with or without Referer, lib/selfheal/headerProfile.js)
//   selfheal_history  append-only repair history, the local cache and outbox
//                     of Supabase chitram_selfheal_history (lib/selfheal/history.js).
//                     pushed=0 rows are the outbox. Values of key/token/secret
//                     fields are stored only as a short hash.
//
// Schema: SELFHEAL_SCHEMA is run (create if not exists, idempotent) every
// time the section opens. It is NOT a MIGRATIONS entry, so user_version does
// not move: the tables are small learned state, rebuilt from traffic, and a
// version bump would collide with other sessions' migrations (review M4,
// lib/plays/storeSection.js). The JSON fallback keeps the same state in its file.

const SELFHEAL_SCHEMA = `create table if not exists selfheal_drops (
        provider text not null,
        source text not null,
        tmdb_id text,
        found integer not null default 0,
        kept integer not null default 0,
        usable integer not null default 0,
        drops text,
        label_drops integer not null default 0,
        state text not null,
        dropped_all_count integer not null default 0,
        at integer not null,
        primary key (provider, source)
     );
     create table if not exists selfheal_variant (
        provider text not null,
        variant text not null,
        ok integer not null default 0,
        fail integer not null default 0,
        streak_fail integer not null default 0,
        last_ok_at integer,
        last_fail_at integer,
        last_reason text,
        promoted_at integer,
        demoted_until integer,
        probed_at integer,
        primary key (provider, variant)
     );
     create table if not exists selfheal_header (
        host text primary key,
        profile text not null,
        why text,
        learned_at integer not null
     );
     create table if not exists selfheal_history (
        id text primary key,
        provider text not null,
        field text not null,
        status text not null,
        old_value text,
        new_value text,
        old_hash text,
        new_hash text,
        how text,
        proof text,
        revision integer,
        at integer not null,
        pushed integer not null default 0
     );
     create index if not exists selfheal_history_provider_at on selfheal_history (provider, at);
     create index if not exists selfheal_history_pushed on selfheal_history (pushed, at);`;

const VARIANT_COLS = ['provider', 'variant', 'ok', 'fail', 'streak_fail', 'last_ok_at', 'last_fail_at', 'last_reason', 'promoted_at', 'demoted_until', 'probed_at'];
const HISTORY_COLS = ['id', 'provider', 'field', 'status', 'old_value', 'new_value', 'old_hash', 'new_hash', 'how', 'proof', 'revision', 'at', 'pushed'];
const VARIANT_MAX = 64; // per provider
const HEADER_MAX = 500;

const byNewest = (a, b) => b.at - a.at || String(a.id).localeCompare(String(b.id));
const parse = (s) => { try { return JSON.parse(s); } catch { return {}; } };
function dropsOut(r) {
    return r ? { provider: r.provider, source: r.source, tmdbId: r.tmdb_id, found: r.found, kept: r.kept, usable: r.usable,
        drops: parse(r.drops), labelDrops: r.label_drops, state: r.state, droppedAllCount: r.dropped_all_count, at: r.at } : null;
}
function dropsRow(s, prev) {
    return {
        provider: String(s.provider), source: s.source === 'apk' ? 'apk' : 'server', tmdb_id: s.tmdbId == null ? null : String(s.tmdbId),
        found: s.found | 0, kept: s.kept | 0, usable: s.usable | 0, drops: JSON.stringify(s.drops || {}), label_drops: s.labelDrops | 0,
        state: String(s.state || 'ok'), dropped_all_count: ((prev && prev.dropped_all_count) || 0) + (s.state === 'dropped-all' ? 1 : 0),
        at: Number(s.at) || Date.now(),
    };
}
function variantRow(r) {
    const out = {};
    for (const c of VARIANT_COLS) out[c] = r[c] === undefined ? null : r[c];
    for (const c of ['ok', 'fail', 'streak_fail']) out[c] = out[c] | 0;
    return out;
}

function historyRow(r) {
    const out = {};
    for (const c of HISTORY_COLS) out[c] = r[c] === undefined ? null : r[c];
    out.at = Number(out.at) || 0;
    out.pushed = out.pushed ? 1 : 0;
    out.revision = out.revision == null || !Number.isSafeInteger(Number(out.revision)) ? null : Number(out.revision);
    return out;
}

function selfhealSqlite(db) {
    db.exec(SELFHEAL_SCHEMA);
    const q = {
        dropGet: db.prepare('select * from selfheal_drops where provider=? and source=?'),
        dropsFor: db.prepare('select * from selfheal_drops where provider=? order by source desc'),
        dropPut: db.prepare(`insert into selfheal_drops (provider,source,tmdb_id,found,kept,usable,drops,label_drops,state,dropped_all_count,at)
            values (@provider,@source,@tmdb_id,@found,@kept,@usable,@drops,@label_drops,@state,@dropped_all_count,@at)
            on conflict (provider,source) do update set tmdb_id=excluded.tmdb_id, found=excluded.found, kept=excluded.kept,
             usable=excluded.usable, drops=excluded.drops, label_drops=excluded.label_drops, state=excluded.state,
             dropped_all_count=excluded.dropped_all_count, at=excluded.at`),
        varFor: db.prepare('select * from selfheal_variant where provider=? order by variant'),
        varPut: db.prepare(`insert into selfheal_variant (${VARIANT_COLS.join(',')}) values (${VARIANT_COLS.map((c) => `@${c}`).join(',')})
            on conflict (provider,variant) do update set ${VARIANT_COLS.slice(2).map((c) => `${c}=excluded.${c}`).join(', ')}`),
        varCount: db.prepare('select count(*) n from selfheal_variant where provider=?'),
        varAll: db.prepare('select * from selfheal_variant order by provider, variant limit 5000'),
        varTotal: db.prepare('select count(*) n from selfheal_variant'),
        hdrAll: db.prepare('select * from selfheal_header order by learned_at desc limit ?'),
        hdrTotal: db.prepare('select count(*) n from selfheal_header'),
        hdrGet: db.prepare('select * from selfheal_header where host=?'),
        hdrPut: db.prepare(`insert into selfheal_header (host,profile,why,learned_at) values (@host,@profile,@why,@learned_at)
            on conflict (host) do update set profile=excluded.profile, why=excluded.why, learned_at=excluded.learned_at`),
        hdrCap: db.prepare('delete from selfheal_header where host in (select host from selfheal_header order by learned_at desc limit -1 offset ?)'),
        histAdd: db.prepare(`insert or ignore into selfheal_history (${HISTORY_COLS.join(',')}) values (${HISTORY_COLS.map((c) => `@${c}`).join(',')})`),
        histAll: db.prepare('select * from selfheal_history order by at desc, id limit ?'),
        histFor: db.prepare('select * from selfheal_history where provider=? order by at desc, id limit ?'),
        histUnpushed: db.prepare('select * from selfheal_history where pushed=0 order by at limit ?'),
        histMark: db.prepare('update selfheal_history set pushed=1 where id=?'),
        histUndone: db.prepare("select * from selfheal_history where provider=? and field=? and status='undone' and at>=?"),
        histPruneAge: db.prepare('delete from selfheal_history where at<?'),
        histPruneCap: db.prepare('delete from selfheal_history where id in (select id from selfheal_history order by at desc, id limit -1 offset ?)'),
    };
    return {
        selfhealDropsPut: (s) => q.dropPut.run(dropsRow(s, q.dropGet.get(String(s.provider), s.source === 'apk' ? 'apk' : 'server'))),
        selfhealDropsFor: (provider) => q.dropsFor.all(String(provider)).map(dropsOut),
        selfhealVariantList: (provider) => q.varFor.all(String(provider)),
        selfhealVariantPut: (r) => {
            if (q.varCount.get(String(r.provider)).n >= VARIANT_MAX && !q.varFor.all(String(r.provider)).some((x) => x.variant === r.variant)) return;
            q.varPut.run(variantRow(r));
        },
        selfhealHeaderGet: (host) => q.hdrGet.get(String(host)) || null,
        selfhealHeaderPut: (r) => { q.hdrPut.run({ host: String(r.host), profile: String(r.profile), why: r.why || null, learned_at: Number(r.learned_at) || Date.now() }); q.hdrCap.run(HEADER_MAX); },
        // Whole-table reads for the daily Supabase copy (lib/selfheal/learningShare.js).
        selfhealVariantAll: () => q.varAll.all(),
        selfhealVariantCount: () => q.varTotal.get().n,
        selfhealHeaderAll: () => q.hdrAll.all(HEADER_MAX),
        selfhealHeaderCount: () => q.hdrTotal.get().n,
        // Repair history. Add returns true only for a new id (a replay is ignored).
        selfhealHistoryAdd: (r) => q.histAdd.run(historyRow(r)).changes > 0,
        selfhealHistoryList: ({ provider = null, limit = 100 } = {}) => (provider ? q.histFor.all(String(provider), limit) : q.histAll.all(limit)),
        selfhealHistoryUnpushed: (limit = 100) => q.histUnpushed.all(limit),
        selfhealHistoryMarkPushed: (ids) => db.transaction((list) => { for (const id of list) q.histMark.run(String(id)); })(ids || []),
        selfhealHistoryUndone: (provider, field, since) => q.histUndone.all(String(provider), String(field), Number(since) || 0),
        // Bounded: rows older than `before` and rows past the newest `max` go,
        // pushed or not (a VM with no Supabase must not grow without limit).
        selfhealHistoryPrune: ({ before, max }) => q.histPruneAge.run(Number(before) || 0).changes + q.histPruneCap.run(Math.max(1, Number(max) || 1)).changes,
    };
}

function selfhealJson(data, flush) {
    const t = (k) => (data()[k] ||= {});
    return {
        selfhealDropsPut: (s) => {
            const key = `${s.provider}|${s.source === 'apk' ? 'apk' : 'server'}`;
            t('selfheal_drops')[key] = dropsRow(s, t('selfheal_drops')[key]);
            flush();
        },
        selfhealDropsFor: (provider) => Object.values(t('selfheal_drops')).filter((r) => r.provider === String(provider))
            .sort((a, b) => b.source.localeCompare(a.source)).map(dropsOut),
        selfhealVariantList: (provider) => Object.values(t('selfheal_variant')).filter((r) => r.provider === String(provider))
            .sort((a, b) => a.variant.localeCompare(b.variant)),
        selfhealVariantPut: (r) => {
            const key = `${r.provider}|${r.variant}`;
            const n = Object.values(t('selfheal_variant')).filter((x) => x.provider === String(r.provider)).length;
            if (n >= VARIANT_MAX && !t('selfheal_variant')[key]) return;
            t('selfheal_variant')[key] = variantRow(r);
            flush();
        },
        selfhealHeaderGet: (host) => t('selfheal_header')[String(host)] || null,
        selfhealHeaderPut: (r) => {
            const h = t('selfheal_header');
            h[String(r.host)] = { host: String(r.host), profile: String(r.profile), why: r.why || null, learned_at: Number(r.learned_at) || Date.now() };
            const keys = Object.keys(h).sort((a, b) => h[b].learned_at - h[a].learned_at);
            for (const k of keys.slice(HEADER_MAX)) delete h[k];
            flush();
        },
        selfhealVariantAll: () => Object.values(t('selfheal_variant')).sort((a, b) => a.provider.localeCompare(b.provider) || a.variant.localeCompare(b.variant)),
        selfhealVariantCount: () => Object.keys(t('selfheal_variant')).length,
        selfhealHeaderAll: () => Object.values(t('selfheal_header')).sort((a, b) => b.learned_at - a.learned_at).slice(0, HEADER_MAX),
        selfhealHeaderCount: () => Object.keys(t('selfheal_header')).length,
        selfhealHistoryAdd: (r) => {
            const h = t('selfheal_history');
            if (h[r.id]) return false;
            h[r.id] = historyRow(r);
            flush();
            return true;
        },
        selfhealHistoryList: ({ provider = null, limit = 100 } = {}) => Object.values(t('selfheal_history'))
            .filter((r) => !provider || r.provider === String(provider)).sort(byNewest).slice(0, limit),
        selfhealHistoryUnpushed: (limit = 100) => Object.values(t('selfheal_history')).filter((r) => !r.pushed)
            .sort((a, b) => a.at - b.at).slice(0, limit),
        selfhealHistoryMarkPushed: (ids) => { for (const id of ids || []) if (t('selfheal_history')[id]) t('selfheal_history')[id].pushed = 1; flush(); },
        selfhealHistoryUndone: (provider, field, since) => Object.values(t('selfheal_history'))
            .filter((r) => r.provider === String(provider) && r.field === String(field) && r.status === 'undone' && r.at >= (Number(since) || 0)),
        selfhealHistoryPrune: ({ before, max }) => {
            const h = t('selfheal_history');
            let n = 0;
            const done = Object.values(h).sort(byNewest);
            for (const [i, r] of done.entries()) if (r.at < before || i >= max) { delete h[r.id]; n++; }
            if (n) flush();
            return n;
        },
    };
}

module.exports = { SELFHEAL_SCHEMA, selfhealSqlite, selfhealJson, VARIANT_MAX, HEADER_MAX, HISTORY_COLS };
