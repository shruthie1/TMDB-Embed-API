'use strict';

// Play counts: the store backend pieces for migration v10 (utils/store.js).
//
//   play_day    one row per UTC day x title (type, tmdb id, season, episode)
//               x provider x client (web|apk) x app version x resolve path
//               x audio language. play_ok and play_fail count playback
//               SESSIONS (lib/plays/counter.js), last_at is the newest play.
//               '' stands for unknown in every key column (a NULL would not
//               be unique in a SQLite primary key). No IP, IP hash or device
//               id is stored.
//   play_title  TMDB title, poster path and year per (type, tmdb id), filled
//               lazily at admin read time (lib/plays/titles.js).
//
// Retention: 30 days, PLAY_DAY_PER_DAY rows per UTC day and PLAY_DAY_MAX rows,
// pruned with the hourly metrics prune (lib/metrics/history.js). Over a cap the
// LOWEST-VALUE rows go first (fewest sessions, then oldest), and the per-day
// cap only touches the over-full day, so a one-day flood of new keys cannot
// push older real history out (review 2026-12-19 M3).
//
// Schema: PLAY_SCHEMA is migration v10 AND is run again (idempotent) every time
// the section opens, so the tables exist whatever index v10 was recorded at
// (review M4: v10 shipped apart from, or before, the other session's v9). The JSON fallback keeps no play history and
// says so (playsHistory: false), like the metrics section.

const KEY = ['day', 'type', 'tmdb_id', 'season', 'episode', 'provider', 'client', 'app_version', 'resolve_path', 'audio_lang'];
const PLAY_DAY_MAX = Number(process.env.PLAY_DAY_MAX_ROWS) || 200000;
// 200000 / 30 days. The sizing (docs/diagnostics/2026-12-19-play-analytics.md)
// measured 1230 rows a day at 5000 sessions a day: 5x headroom.
const PLAY_DAY_PER_DAY = Math.ceil(PLAY_DAY_MAX / 30);
const PLAY_TITLE_MAX = 20000;

const PLAY_SCHEMA = `create table if not exists play_day (
        day integer not null,
        type text not null,
        tmdb_id integer not null,
        season integer not null default 0,
        episode integer not null default 0,
        provider text not null,
        client text not null,
        app_version text not null default '',
        resolve_path text not null default '',
        audio_lang text not null default '',
        play_ok integer not null default 0,
        play_fail integer not null default 0,
        last_at integer not null,
        primary key (day, type, tmdb_id, season, episode, provider, client, app_version, resolve_path, audio_lang)
     );
     create index if not exists play_day_last on play_day (last_at);
     create table if not exists play_title (
        type text not null,
        tmdb_id integer not null,
        title text,
        poster_path text,
        year integer,
        status text not null,
        resolved_at integer not null,
        primary key (type, tmdb_id)
     );`;

function playsSqlite(db) {
    db.exec(PLAY_SCHEMA);
    const where = KEY.map((k) => `${k}=@${k}`).join(' and ');
    const q = {
        inc: db.prepare(`insert into play_day (${KEY.join(',')},play_ok,play_fail,last_at)
            values (${KEY.map((k) => `@${k}`).join(',')},@ok,@fail,@at)
            on conflict (${KEY.join(',')}) do update set play_ok=play_ok+excluded.play_ok,
             play_fail=play_fail+excluded.play_fail, last_at=max(last_at, excluded.last_at)`),
        dec: db.prepare(`update play_day set play_ok=max(0, play_ok+@ok), play_fail=max(0, play_fail+@fail) where ${where}`),
        range: db.prepare('select * from play_day where day>=? order by last_at desc'),
        pruneDay: db.prepare('delete from play_day where day<?'),
        count: db.prepare('select count(*) n from play_day'),
        capDay: db.prepare(`delete from play_day where rowid in (select rowid from (select rowid, row_number() over
            (partition by day order by play_ok+play_fail desc, last_at desc) rn from play_day) where rn > ?)`),
        cap: db.prepare('delete from play_day where rowid in (select rowid from play_day order by play_ok+play_fail desc, last_at desc limit -1 offset ?)'),
        titleGet: db.prepare('select * from play_title where type=? and tmdb_id=?'),
        titlePut: db.prepare(`insert into play_title (type,tmdb_id,title,poster_path,year,status,resolved_at)
            values (@type,@tmdb_id,@title,@poster_path,@year,@status,@resolved_at)
            on conflict (type,tmdb_id) do update set title=excluded.title, poster_path=excluded.poster_path,
             year=excluded.year, status=excluded.status, resolved_at=excluded.resolved_at`),
        titleCount: db.prepare('select count(*) n from play_title'),
        titleCap: db.prepare('delete from play_title where rowid in (select rowid from play_title order by resolved_at desc limit -1 offset ?)'),
    };
    // One transaction per call: a session that moves its fail from one row to
    // another (counter.js) never shows half the move.
    const add = db.transaction((ops) => {
        for (const op of ops) {
            const row = { ...keyOf(op.row), ok: Math.trunc(op.ok) || 0, fail: Math.trunc(op.fail) || 0, at: Math.trunc(op.at) };
            // A decrement only updates a row that exists, floored at 0.
            if (row.ok < 0 || row.fail < 0) q.dec.run(row);
            else if (row.ok || row.fail) q.inc.run(row);
        }
    });
    const prune = db.transaction((beforeDay, maxRows, perDay) => {
        let n = q.pruneDay.run(beforeDay).changes;
        n += q.capDay.run(perDay).changes;
        if (q.count.get().n > maxRows) n += q.cap.run(maxRows).changes;
        if (q.titleCount.get().n > PLAY_TITLE_MAX) q.titleCap.run(PLAY_TITLE_MAX);
        return n;
    });
    return {
        playsHistory: true,
        playsAdd: (ops) => { if (ops.length) add(ops); },
        playsRange: (sinceDay) => q.range.all(Math.trunc(sinceDay)),
        playsPrune: (beforeDay, maxRows = PLAY_DAY_MAX, perDay = PLAY_DAY_PER_DAY) => prune(Math.trunc(beforeDay), maxRows, perDay),
        playsCount: () => q.count.get().n,
        playTitleGet: (type, tmdbId) => q.titleGet.get(type, tmdbId) || null,
        playTitlePut: (row) => { q.titlePut.run(row); },
    };
}

function playsJson() {
    return {
        playsHistory: false,
        playsAdd: () => {},
        playsRange: () => [],
        playsPrune: () => 0,
        playsCount: () => 0,
        playTitleGet: () => null,
        playTitlePut: () => {},
    };
}

function keyOf(r) {
    return {
        day: Math.trunc(r.day), type: r.type === 'tv' ? 'tv' : 'movie', tmdb_id: Math.trunc(r.tmdb_id),
        season: Math.trunc(r.season) || 0, episode: Math.trunc(r.episode) || 0, provider: String(r.provider || ''),
        client: String(r.client || ''), app_version: String(r.app_version || ''), resolve_path: String(r.resolve_path || ''),
        audio_lang: String(r.audio_lang || ''),
    };
}

module.exports = { playsSqlite, playsJson, keyOf, KEY, PLAY_DAY_MAX, PLAY_DAY_PER_DAY, PLAY_SCHEMA };
