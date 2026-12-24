'use strict';
// Measured film length per FILE: the store backend pieces for utils/store.js.
//
//   media_length  provider x media identity (utils/store.js mediaIdentityOf,
//                 the same key source_stats uses: host + path, signature and
//                 Castle's rotating _NNN suffix dropped). duration_sec from
//                 the server's own reads (mp4 mvhd, an MPD, a finished HLS
//                 playlist, Castle's catalogue duration); source names which.
//                 verdict is the last same-name verdict for tmdb_id
//                 ('suspect' | 'cut' | ''), for the record only: the ranking
//                 recomputes it from the length on every answer.
//
// Retention: MAX_AGE_MS (30 d) by measured_at and MAX_ROWS newest, pruned on
// open and every PRUNE_EVERY writes. A file is read again by the next answer
// that sees it, so pruned rows cost one more free read, never a wrong verdict.
//
// Schema: LENGTH_SCHEMA is run (create if not exists, idempotent) every time
// the section opens, like lib/selfheal/storeSection.js: additive, no
// user_version bump. The JSON fallback keeps nothing (lengthHistory: false).

const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const MAX_ROWS = 50000;
const PRUNE_EVERY = 500;

const LENGTH_SCHEMA = `create table if not exists media_length (
        provider text not null,
        media_identity text not null,
        duration_sec real not null,
        source text not null default '',
        tmdb_id integer,
        type text,
        verdict text not null default '',
        measured_at integer not null,
        primary key (provider, media_identity)
     );
     create index if not exists media_length_at on media_length (measured_at);`;

function lengthSqlite(db, now = () => Date.now()) {
    db.exec(LENGTH_SCHEMA);
    const q = {
        get: db.prepare('select * from media_length where provider=? and media_identity=? and measured_at>=?'),
        put: db.prepare(`insert into media_length (provider,media_identity,duration_sec,source,tmdb_id,type,verdict,measured_at)
            values (@provider,@media_identity,@duration_sec,@source,@tmdb_id,@type,@verdict,@measured_at)
            on conflict (provider, media_identity) do update set duration_sec=excluded.duration_sec, source=excluded.source,
             tmdb_id=excluded.tmdb_id, type=excluded.type, verdict=excluded.verdict, measured_at=excluded.measured_at`),
        pruneAge: db.prepare('delete from media_length where measured_at<?'),
        pruneCap: db.prepare('delete from media_length where rowid in (select rowid from media_length order by measured_at desc limit -1 offset ?)'),
    };
    let writes = 0;
    const prune = (at = now()) => q.pruneAge.run(at - MAX_AGE_MS).changes + q.pruneCap.run(MAX_ROWS).changes;
    try { prune(); } catch (e) { console.warn(`[length] prune failed: ${e.message}`); }
    return {
        lengthHistory: true,
        lengthGet: (provider, identity, at = now()) => q.get.get(provider, identity, at - MAX_AGE_MS) || null,
        lengthPut: (row) => {
            q.put.run({ source: '', tmdb_id: null, type: null, verdict: '', measured_at: now(), ...row });
            if (++writes % PRUNE_EVERY === 0) prune();
        },
        lengthPrune: (at) => prune(at),
    };
}

function lengthJson() {
    return { lengthHistory: false, lengthGet: () => null, lengthPut: () => {}, lengthPrune: () => 0 };
}

module.exports = { lengthSqlite, lengthJson, LENGTH_SCHEMA, MAX_AGE_MS, MAX_ROWS };
