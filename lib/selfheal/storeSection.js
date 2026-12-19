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
     );`;

const VARIANT_COLS = ['provider', 'variant', 'ok', 'fail', 'streak_fail', 'last_ok_at', 'last_fail_at', 'last_reason', 'promoted_at', 'demoted_until', 'probed_at'];
const VARIANT_MAX = 64; // per provider
const HEADER_MAX = 500;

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
        hdrGet: db.prepare('select * from selfheal_header where host=?'),
        hdrPut: db.prepare(`insert into selfheal_header (host,profile,why,learned_at) values (@host,@profile,@why,@learned_at)
            on conflict (host) do update set profile=excluded.profile, why=excluded.why, learned_at=excluded.learned_at`),
        hdrCap: db.prepare('delete from selfheal_header where host in (select host from selfheal_header order by learned_at desc limit -1 offset ?)'),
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
    };
}

module.exports = { SELFHEAL_SCHEMA, selfhealSqlite, selfhealJson, VARIANT_MAX, HEADER_MAX };
