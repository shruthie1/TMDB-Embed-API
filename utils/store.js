'use strict';

// The learning layer's persistent store: one SQLite file under data/.
//
// Everything that should survive a restart or a deploy goes through here:
//   source_stats    what a real browser saw when it played a source (G1)
//   audio_evidence  which audio language a file carries, and who said so (G10)
//   provider_health breaker state and a latency EWMA per provider (G6)
//   castle_demux_job castle-demux job specs, so a restart can rebuild a job
//
// In-memory state died with every pm2 restart and every deploy, so the server
// re-learned from zero each time: a provider that never works got its full
// 20s again, a probe that already ran ran again, and a source a viewer saw
// stall was offered first again.
//
// data/ is git-ignored (data/.gitignore ignores everything but itself), so the
// DB is never committed. deploy-vm.sh copies the live dir, so data/ carries
// over a deploy. The Docker image does not copy data/: a fresh container
// starts empty and rebuilds from traffic.
//
// Backend: better-sqlite3 in WAL mode. If the native module cannot load (no
// prebuilt binary for the platform, a failed npm ci), the SAME interface runs
// over a JSON file instead, and says so loudly at startup. If the file cannot
// be written at all (read-only FS on serverless), the store keeps working in
// memory and says so loudly - the server must not crash over telemetry.
//
// Migrations are additive only: each entry in MIGRATIONS runs once, in order,
// tracked by PRAGMA user_version. Never edit or remove a shipped entry; add a
// new one.

const fs = require('fs');
const path = require('path');

const DEFAULT_PATH = path.join(__dirname, '..', 'data', 'learning.sqlite');

// Who said what about an audio track, and how much to believe it. A viewer
// who reports the language is wrong is authoritative: they heard it.
const SOURCE_CONFIDENCE = { viewer: 1.0, ffprobe: 0.9, manifest: 0.8, provider: 0.7 };
const AUDIO_SOURCES = Object.keys(SOURCE_CONFIDENCE);
// At or above this, an ffprobe answer on file is used instead of probing again.
const MIN_SKIP_CONFIDENCE = 0.8;

const MIGRATIONS = [
    // v1: the three learning tables.
    `create table if not exists source_stats (
        tmdb_id integer not null,
        type text not null,
        season integer not null default 0,
        episode integer not null default 0,
        provider text not null,
        media_identity text not null default '',
        played_ok_at integer,
        play_failed_at integer,
        play_fail_reason text,
        play_fails integer not null default 0,
        startup_ms integer,
        wait_ms integer,
        stall_count integer,
        stall_ms integer,
        recovery_count integer,
        play_device text,
        play_connection text,
        audio_lang text,
        updated_at integer not null,
        primary key (tmdb_id, type, season, episode, provider, media_identity)
     );
     create table if not exists audio_evidence (
        id integer primary key autoincrement,
        tmdb_id integer,
        type text,
        s integer not null default 0,
        e integer not null default 0,
        provider text not null default '',
        media_identity text not null,
        lang text not null default '',
        source text not null check (source in ('manifest','ffprobe','provider','viewer')),
        confidence real not null,
        refuted integer not null default 0,
        detail text,
        at integer not null,
        unique (media_identity, provider, source, lang)
     );
     create index if not exists audio_evidence_identity on audio_evidence (media_identity);
     create table if not exists provider_health (
        provider text primary key,
        attempts integer not null default 0,
        successes integer not null default 0,
        ema_latency_ms integer,
        consecutive_misses integer not null default 0,
        tripped_until integer,
        trips integer not null default 0,
        last_miss_title text,
        last_ok_at integer,
        updated_at integer not null
     );`,
    // v2: castle-demux job specs. The jobs live in a Map, and every API
    // restart (every deploy) emptied it, so a TV mid-film got 404 on its next
    // playlist or segment. The spec is persisted so a miss can rebuild the job.
    `create table if not exists castle_demux_job (
        id text primary key,
        spec text not null,
        expires_at integer not null,
        updated_at integer not null
     );
     create index if not exists castle_demux_job_expires on castle_demux_job (expires_at);`,
    // v3: provider canary state (provider self-heal Task 7, lib/selfheal/canary.js).
    // One row per provider: last canary outcome, its heal kind, when it runs next.
    `create table if not exists provider_canary (
        provider text primary key,
        state text,
        kind text,
        last_run_at integer,
        last_ok_at integer,
        next_due_at integer,
        last_error text,
        telugu_ok integer,
        heal_how text,
        heal_at integer,
        runs integer not null default 0,
        fails integer not null default 0
     );`,
    // v4: last-known-good Telugu rows (lib/mmhub/lastKnownGood.js). One row per
    // title + provider + media; `row` is the stream JSON as served, tags kept.
    `create table if not exists last_known_good (
        tmdb_id integer not null,
        type text not null,
        season integer not null default 0,
        episode integer not null default 0,
        provider text not null,
        media_identity text not null,
        row text not null,
        expires_at integer not null,
        stored_at integer not null,
        primary key (tmdb_id, type, season, episode, provider, media_identity)
     );
     create index if not exists last_known_good_expires on last_known_good (expires_at);`,
    // v5: verified provider configuration, shared by all host/key/path/catalog heals.
    `create table if not exists provider_heal_state (
        namespace text primary key,
        document text not null,
        updated_at integer not null
     );`,
    // ==== events (device events v1, lib/events, docs/api/events.md) ====
    // v6: event ids already applied (7-day dedupe window), the device
    // dimension of provider health (never the server breaker), and device
    // heal hints (adopted only after the server's own title proof).
    `create table if not exists event_seen (
        id text primary key,
        at integer not null
     );
     create index if not exists event_seen_at on event_seen (at);
     create table if not exists device_provider_stats (
        provider text primary key,
        ok integer not null default 0,
        empty integer not null default 0,
        error integer not null default 0,
        skipped integer not null default 0,
        timeout integer not null default 0,
        last_outcome text,
        last_note text,
        last_ms integer,
        last_at integer not null
     );
     create table if not exists device_heal_hint (
        provider text not null,
        field text not null,
        value text not null,
        status text not null,
        count integer not null default 0,
        first_at integer not null,
        last_at integer not null,
        primary key (provider, field, value)
     );`,
    // ==== end events ====
    // ==== heal ledger (lib/selfheal/ledger.js) ====
    // v7: one row per provider: heal attempts, consecutive failed heals, last
    // result, next allowed heal time (exponential back-off) and quarantine.
    `create table if not exists provider_heal_ledger (
        provider text primary key,
        state text,
        kind text,
        attempts integer not null default 0,
        failed integer not null default 0,
        waits integer not null default 0,
        fail_since integer,
        last_result text,
        last_error text,
        last_attempt_at integer,
        next_allowed_at integer,
        last_ok_at integer,
        quarantined_at integer,
        heal_how text,
        updated_at integer not null
     );`,
    // ==== end heal ledger ====
    // ==== metrics history (lib/metrics/history.js, docs/api/admin.md) ====
    // v8: per-minute provider call outcomes and request counters for the admin
    // API, plus distinct titles per day. Pruned to 30 days by the history job.
    `create table if not exists metrics_minute (
        ts_min integer not null,
        provider text not null,
        calls integer not null default 0,
        ok integer not null default 0,
        empty integer not null default 0,
        error integer not null default 0,
        timeout integer not null default 0,
        streams integer not null default 0,
        telugu_rows integer not null default 0,
        ms_sum integer not null default 0,
        hist text,
        primary key (ts_min, provider)
     );
     create table if not exists requests_minute (
        ts_min integer primary key,
        requests integer not null default 0,
        stream_requests integer not null default 0,
        telugu_hits integer not null default 0,
        cache_hits integer not null default 0,
        cache_lookups integer not null default 0
     );
     create table if not exists request_title_day (
        day integer not null,
        title text not null,
        hits integer not null default 0,
        primary key (day, title)
     );`,
    // v9: per-minute calls that returned at least one Telugu row and their
    // latency histogram (lib/runtime/teluguWait.js picks the providers the
    // first answer waits for from these). A pre-v9 row keeps telugu_hist null.
    `alter table metrics_minute add column telugu_calls integer not null default 0;
     alter table metrics_minute add column telugu_hist text;`,
    // ==== end metrics history ====
    // ==== play counts (lib/plays, docs/api/admin.md "Plays") ====
    // v10: playback sessions per UTC day per title, provider, client (web|apk),
    // app version, resolve path and audio language; plus a lazy TMDB title
    // cache. '' is unknown in key columns. No IP or device id. 30 days.
    // The SQL lives in lib/plays/storeSection.js (PLAY_SCHEMA), which also runs
    // it, idempotently, every time the store opens. Ship with v9 above.
    require('../lib/plays/storeSection').PLAY_SCHEMA,
    // ==== end play counts ====
];

// ---- input shaping -------------------------------------------------------

const lc = (v) => String(v == null ? '' : v).trim().toLowerCase();
const int0 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
// The web says 'tv', the Express route says 'series'. One key for both.
const normType = (t) => (t === 'tv' || t === 'series' ? 'tv' : 'movie');

function titleKey({ tmdbId, type, season, episode }) {
    return { tmdb_id: int0(tmdbId), type: normType(type), season: int0(season), episode: int0(episode) };
}

/**
 * The address of the MEDIA, not of this particular signed request.
 *
 * Same concept as mediaIdentity() in providers/castletv.js (query dropped, the
 * rotating `_<NNN>.m3u8` suffix dropped) and the host+path cache key in
 * lib/media/mp4AudioProbe.js. Host is kept so two CDNs that both serve an
 * `/index.m3u8` never share evidence. A proxied url (`/m3u8-proxy?url=...`)
 * is unwrapped so the identity survives routeStreamsForBrowser.
 */
function mediaIdentityOf(url, depth = 0) {
    if (!url) return '';
    let u;
    try { u = new URL(String(url), 'http://local.invalid'); } catch { return ''; }
    const inner = u.searchParams.get('url');
    if (inner && depth < 2 && /^https?:\/\//i.test(inner)) return mediaIdentityOf(inner, depth + 1);
    const host = u.hostname === 'local.invalid' ? '' : u.hostname.toLowerCase();
    const p = u.pathname.replace(/_(\d+)(\.m3u8)$/i, '$2');
    return (host + p).slice(0, 300);
}

// ---- SQLite backend --------------------------------------------------------

function sqliteBackend(file) {
    const Database = require('better-sqlite3');
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('busy_timeout = 2000');

    const migrate = db.transaction(() => {
        let v = db.pragma('user_version', { simple: true });
        for (; v < MIGRATIONS.length; v++) {
            db.exec(MIGRATIONS[v]);
            db.pragma(`user_version = ${v + 1}`);
        }
    });
    migrate();

    const q = {
        healsGet: db.prepare('select document from provider_heal_state where namespace=?'),
        healsPut: db.prepare('insert into provider_heal_state (namespace,document,updated_at) values (?,?,?) on conflict(namespace) do update set document=excluded.document, updated_at=excluded.updated_at'),
        statsGet: db.prepare(`select * from source_stats where tmdb_id=? and type=? and season=? and episode=?
                              and provider=? and media_identity=?`),
        statsForTitle: db.prepare('select * from source_stats where tmdb_id=? and type=? and season=? and episode=?'),
        statsUpsert: db.prepare(`insert into source_stats
            (tmdb_id,type,season,episode,provider,media_identity,played_ok_at,play_failed_at,play_fail_reason,
             play_fails,startup_ms,wait_ms,stall_count,stall_ms,recovery_count,play_device,play_connection,
             audio_lang,updated_at)
            values (@tmdb_id,@type,@season,@episode,@provider,@media_identity,@played_ok_at,@play_failed_at,
             @play_fail_reason,@play_fails,@startup_ms,@wait_ms,@stall_count,@stall_ms,@recovery_count,
             @play_device,@play_connection,@audio_lang,@updated_at)
            on conflict (tmdb_id,type,season,episode,provider,media_identity) do update set
             played_ok_at=excluded.played_ok_at, play_failed_at=excluded.play_failed_at,
             play_fail_reason=excluded.play_fail_reason, play_fails=excluded.play_fails,
             startup_ms=excluded.startup_ms, wait_ms=excluded.wait_ms, stall_count=excluded.stall_count,
             stall_ms=excluded.stall_ms, recovery_count=excluded.recovery_count,
             play_device=excluded.play_device, play_connection=excluded.play_connection,
             audio_lang=excluded.audio_lang, updated_at=excluded.updated_at`),
        evidenceUpsert: db.prepare(`insert into audio_evidence
            (tmdb_id,type,s,e,provider,media_identity,lang,source,confidence,refuted,detail,at)
            values (@tmdb_id,@type,@s,@e,@provider,@media_identity,@lang,@source,@confidence,@refuted,@detail,@at)
            on conflict (media_identity,provider,source,lang) do update set
             tmdb_id=coalesce(excluded.tmdb_id, tmdb_id), type=coalesce(excluded.type, type),
             s=excluded.s, e=excluded.e, confidence=excluded.confidence, refuted=excluded.refuted,
             detail=excluded.detail, at=excluded.at`),
        evidenceFor: db.prepare('select * from audio_evidence where media_identity=? order by at asc, id asc'),
        healthGet: db.prepare('select * from provider_health where provider=?'),
        healthAll: db.prepare('select * from provider_health'),
        healthUpsert: db.prepare(`insert into provider_health
            (provider,attempts,successes,ema_latency_ms,consecutive_misses,tripped_until,trips,last_miss_title,
             last_ok_at,updated_at)
            values (@provider,@attempts,@successes,@ema_latency_ms,@consecutive_misses,@tripped_until,@trips,
             @last_miss_title,@last_ok_at,@updated_at)
            on conflict (provider) do update set attempts=excluded.attempts, successes=excluded.successes,
             ema_latency_ms=excluded.ema_latency_ms, consecutive_misses=excluded.consecutive_misses,
             tripped_until=excluded.tripped_until, trips=excluded.trips, last_miss_title=excluded.last_miss_title,
             last_ok_at=excluded.last_ok_at, updated_at=excluded.updated_at`),
        demuxJobGet: db.prepare('select spec, expires_at from castle_demux_job where id=?'),
        demuxJobUpsert: db.prepare(`insert into castle_demux_job (id,spec,expires_at,updated_at)
            values (@id,@spec,@expires_at,@updated_at)
            on conflict (id) do update set spec=excluded.spec, expires_at=excluded.expires_at,
             updated_at=excluded.updated_at`),
        demuxJobTouch: db.prepare('update castle_demux_job set expires_at=?, updated_at=? where id=?'),
        demuxJobPrune: db.prepare('delete from castle_demux_job where expires_at < ?'),
        canaryGet: db.prepare('select * from provider_canary where provider=?'),
        canaryAll: db.prepare('select * from provider_canary'),
        canaryUpsert: db.prepare(`insert into provider_canary
            (provider,state,kind,last_run_at,last_ok_at,next_due_at,last_error,telugu_ok,heal_how,heal_at,runs,fails)
            values (@provider,@state,@kind,@last_run_at,@last_ok_at,@next_due_at,@last_error,@telugu_ok,@heal_how,
             @heal_at,@runs,@fails)
            on conflict (provider) do update set state=excluded.state, kind=excluded.kind,
             last_run_at=excluded.last_run_at, last_ok_at=excluded.last_ok_at, next_due_at=excluded.next_due_at,
             last_error=excluded.last_error, telugu_ok=excluded.telugu_ok, heal_how=excluded.heal_how,
             heal_at=excluded.heal_at, runs=excluded.runs, fails=excluded.fails`),
        lkgUpsert: db.prepare(`insert into last_known_good
            (tmdb_id,type,season,episode,provider,media_identity,row,expires_at,stored_at)
            values (@tmdb_id,@type,@season,@episode,@provider,@media_identity,@row,@expires_at,@stored_at)
            on conflict (tmdb_id,type,season,episode,provider,media_identity) do update set
             row=excluded.row, expires_at=excluded.expires_at, stored_at=excluded.stored_at`),
        lkgFor: db.prepare(`select * from last_known_good where tmdb_id=? and type=? and season=? and episode=?
                            and expires_at > ? order by stored_at desc`),
        lkgEvict: db.prepare(`delete from last_known_good where tmdb_id=? and type=? and season=? and episode=?
                              and provider=? and media_identity=?`),
        lkgPrune: db.prepare('delete from last_known_good where expires_at <= ?'),
        playStatsByProvider: db.prepare(`select provider, sum(case when played_ok_at is not null and play_fails=0 then 1 else 0 end) as ok,
            sum(case when play_fails>0 then 1 else 0 end) as fail from source_stats group by provider`),
    };

    return {
        kind: 'sqlite',
        healsGet: key => safeParse(q.healsGet.get(key)?.document) ?? null,
        healsPut: (key, doc) => { q.healsPut.run(key, JSON.stringify(doc), Date.now()); },
        userVersion: () => db.pragma('user_version', { simple: true }),
        statsGet: (k) => q.statsGet.get(k.tmdb_id, k.type, k.season, k.episode, k.provider, k.media_identity),
        statsForTitle: (k) => q.statsForTitle.all(k.tmdb_id, k.type, k.season, k.episode),
        statsPut: (row) => { q.statsUpsert.run(row); },
        evidencePut: (row) => { q.evidenceUpsert.run(row); },
        evidenceFor: (id) => q.evidenceFor.all(id),
        healthGet: (name) => q.healthGet.get(name),
        healthAll: () => q.healthAll.all(),
        healthPut: (row) => { q.healthUpsert.run(row); },
        demuxJobGet: (id) => q.demuxJobGet.get(id),
        demuxJobPut: (row) => { q.demuxJobUpsert.run(row); },
        demuxJobTouch: (id, expiresAt, at) => { q.demuxJobTouch.run(expiresAt, at, id); },
        demuxJobPrune: (at) => q.demuxJobPrune.run(at).changes,
        canaryGet: (name) => q.canaryGet.get(name),
        canaryAll: () => q.canaryAll.all(),
        canaryPut: (row) => { q.canaryUpsert.run(row); },
        lkgPut: (row) => { q.lkgUpsert.run(row); },
        lkgFor: (k, at) => q.lkgFor.all(k.tmdb_id, k.type, k.season, k.episode, at),
        lkgEvict: (k, provider, id) => q.lkgEvict.run(k.tmdb_id, k.type, k.season, k.episode, provider, id).changes,
        lkgPrune: (at) => q.lkgPrune.run(at).changes,
        playStatsByProvider: () => q.playStatsByProvider.all(),
        ...eventsSqlite(db), // events section
        ...healLedgerSqlite(db), // heal ledger section
        ...require('../lib/metrics/storeSection').metricsSqlite(db), // metrics history section
        ...require('../lib/plays/storeSection').playsSqlite(db), // play counts section
        ...require('../lib/selfheal/storeSection').selfhealSqlite(db), // self-heal learning section (drops, variants, header profiles)
        ...require('../lib/providers/storeSection').providerSqlite(db), // provider admin section (lib/providers/store.js)
        ...require('../lib/media/lengthStore').lengthSqlite(db), // measured file lengths (lib/media/lengthStore.js)
        // Admin analytics: playback reports (one row per source) updated since `at`.
        playbackSince: (at) => db.prepare('select provider, startup_ms, play_fails, stall_count, updated_at, played_ok_at, audio_lang from source_stats where updated_at>=?').all(at),
        close: () => db.close(),
    };
}

// ---- JSON fallback backend ------------------------------------------------
//
// Same helpers over plain objects, flushed to one JSON file (write-then-rename
// so a crash mid-write never leaves half a file). Only used when better-sqlite3
// cannot load; slower and coarser, but it still survives a restart.

function jsonBackend(file) {
    const empty = () => ({ version: MIGRATIONS.length, source_stats: {}, audio_evidence: [], provider_health: {},
        castle_demux_job: {}, provider_canary: {}, last_known_good: {}, provider_heal_state: {},
        ...EVENTS_JSON_EMPTY() });
    let data = empty();
    let writable = file !== ':memory:';
    if (writable) {
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            if (fs.existsSync(file)) data = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
        } catch (e) {
            console.error(`[store] JSON store unreadable at ${file}: ${e.message} - starting empty`);
        }
    }
    let timer = null;
    const flushNow = () => {
        timer = null;
        if (!writable) return;
        try {
            const tmp = `${file}.tmp-${process.pid}`;
            fs.writeFileSync(tmp, JSON.stringify(data));
            fs.renameSync(tmp, file);
        } catch (e) {
            writable = false;
            console.error(`[store] JSON store cannot be written at ${file}: ${e.message} - IN MEMORY ONLY from now`);
        }
    };
    const flush = () => { if (!timer) { timer = setTimeout(flushNow, 200); timer.unref?.(); } };
    const statsId = (k) => [k.tmdb_id, k.type, k.season, k.episode, k.provider, k.media_identity].join('|');
    const lkgId = statsId;
    let nextId = data.audio_evidence.reduce((m, r) => Math.max(m, r.id || 0), 0) + 1;

    return {
        kind: 'json',
        healsGet: key => data.provider_heal_state[key] == null ? null : JSON.parse(JSON.stringify(data.provider_heal_state[key])),
        healsPut: (key, doc) => {
            data.provider_heal_state[key] = JSON.parse(JSON.stringify(doc));
            if (timer) clearTimeout(timer);
            flushNow();
            if (file !== ':memory:' && !writable) throw new Error('Provider heal store is not persistent');
        },
        userVersion: () => data.version,
        statsGet: (k) => data.source_stats[statsId(k)],
        statsForTitle: (k) => Object.values(data.source_stats).filter((r) =>
            r.tmdb_id === k.tmdb_id && r.type === k.type && r.season === k.season && r.episode === k.episode),
        statsPut: (row) => { data.source_stats[statsId(row)] = { ...row }; flush(); },
        evidencePut: (row) => {
            const i = data.audio_evidence.findIndex((r) => r.media_identity === row.media_identity
                && r.provider === row.provider && r.source === row.source && r.lang === row.lang);
            if (i >= 0) data.audio_evidence[i] = { ...data.audio_evidence[i], ...row, id: data.audio_evidence[i].id };
            else data.audio_evidence.push({ ...row, id: nextId++ });
            flush();
        },
        evidenceFor: (id) => data.audio_evidence.filter((r) => r.media_identity === id)
            .sort((a, b) => a.at - b.at || a.id - b.id),
        healthGet: (name) => data.provider_health[name],
        healthAll: () => Object.values(data.provider_health),
        healthPut: (row) => { data.provider_health[row.provider] = { ...row }; flush(); },
        demuxJobGet: (id) => data.castle_demux_job[id],
        demuxJobPut: (row) => { data.castle_demux_job[row.id] = { ...row }; flush(); },
        demuxJobTouch: (id, expiresAt, at) => {
            const r = data.castle_demux_job[id];
            if (r) { r.expires_at = expiresAt; r.updated_at = at; flush(); }
        },
        demuxJobPrune: (at) => {
            let n = 0;
            for (const [id, r] of Object.entries(data.castle_demux_job)) {
                if (r.expires_at < at) { delete data.castle_demux_job[id]; n++; }
            }
            if (n) flush();
            return n;
        },
        canaryGet: (name) => data.provider_canary[name],
        canaryAll: () => Object.values(data.provider_canary),
        canaryPut: (row) => { data.provider_canary[row.provider] = { ...row }; flush(); },
        lkgPut: (row) => { data.last_known_good[lkgId(row)] = { ...row }; flush(); },
        lkgFor: (k, at) => Object.values(data.last_known_good).filter((r) => r.tmdb_id === k.tmdb_id
            && r.type === k.type && r.season === k.season && r.episode === k.episode && r.expires_at > at)
            .sort((a, b) => b.stored_at - a.stored_at),
        lkgEvict: (k, provider, id) => {
            const key = lkgId({ ...k, provider, media_identity: id });
            if (!data.last_known_good[key]) return 0;
            delete data.last_known_good[key]; flush(); return 1;
        },
        lkgPrune: (at) => {
            let n = 0;
            for (const [id, r] of Object.entries(data.last_known_good)) {
                if (r.expires_at <= at) { delete data.last_known_good[id]; n++; }
            }
            if (n) flush();
            return n;
        },
        playStatsByProvider: () => {
            const m = new Map();
            for (const r of Object.values(data.source_stats)) {
                const e = m.get(r.provider) || { provider: r.provider, ok: 0, fail: 0 };
                if (r.played_ok_at != null && !r.play_fails) e.ok++;
                if (r.play_fails > 0) e.fail++;
                m.set(r.provider, e);
            }
            return [...m.values()];
        },
        ...eventsJson(() => data, flush), // events section
        ...healLedgerJson(() => data, flush), // heal ledger section
        ...require('../lib/metrics/storeSection').metricsJson(), // metrics history section
        ...require('../lib/plays/storeSection').playsJson(), // play counts section
        ...require('../lib/selfheal/storeSection').selfhealJson(() => data, flush), // self-heal learning section
        // provider admin section: written at once, the last good copy must survive a crash.
        ...require('../lib/providers/storeSection').providerJson(() => data, () => { if (timer) clearTimeout(timer); flushNow(); }),
        ...require('../lib/media/lengthStore').lengthJson(), // measured file lengths: none on the JSON fallback
        playbackSince: (at) => Object.values(data.source_stats).filter((r) => r.updated_at >= at),
        close: () => { if (timer) { clearTimeout(timer); flushNow(); } },
    };
}

// ==== events: backend pieces and store API (lib/events) ====================
//
// Device events v1 (docs/api/events.md). Additive: tables from migration v6,
// one helper set per backend, one API object spread into the store.

const DEVICE_OUTCOMES = ['ok', 'empty', 'error', 'skipped', 'timeout'];
const EVENTS_JSON_EMPTY = () => ({ event_seen: {}, device_provider_stats: {}, device_heal_hint: {} });

function eventsSqlite(db) {
    const q = {
        seenAdd: db.prepare('insert or ignore into event_seen (id, at) values (?, ?)'),
        seenDel: db.prepare('delete from event_seen where id=?'),
        seenPrune: db.prepare('delete from event_seen where at < ?'),
        devGet: db.prepare('select * from device_provider_stats where provider=?'),
        devAll: db.prepare('select * from device_provider_stats'),
        devPut: db.prepare(`insert into device_provider_stats
            (provider,ok,empty,error,skipped,timeout,last_outcome,last_note,last_ms,last_at)
            values (@provider,@ok,@empty,@error,@skipped,@timeout,@last_outcome,@last_note,@last_ms,@last_at)
            on conflict (provider) do update set ok=excluded.ok, empty=excluded.empty, error=excluded.error,
             skipped=excluded.skipped, timeout=excluded.timeout, last_outcome=excluded.last_outcome,
             last_note=excluded.last_note, last_ms=excluded.last_ms, last_at=excluded.last_at`),
        hintGet: db.prepare('select * from device_heal_hint where provider=? and field=? and value=?'),
        hintAll: db.prepare('select * from device_heal_hint order by last_at desc'),
        hintPut: db.prepare(`insert into device_heal_hint (provider,field,value,status,count,first_at,last_at)
            values (@provider,@field,@value,@status,@count,@first_at,@last_at)
            on conflict (provider,field,value) do update set status=excluded.status, count=excluded.count,
             last_at=excluded.last_at`),
        seenCount: db.prepare('select count(*) n from event_seen'),
        seenCap: db.prepare('delete from event_seen where id in (select id from event_seen order by at desc, id desc limit -1 offset ?)'),
        devCount: db.prepare('select count(*) n from device_provider_stats'),
        devCap: db.prepare('delete from device_provider_stats where provider in (select provider from device_provider_stats order by last_at desc, provider limit -1 offset ?)'),
        hintCount: db.prepare('select count(*) n from device_heal_hint'),
        hintCap: db.prepare(`delete from device_heal_hint where rowid in
            (select rowid from device_heal_hint order by last_at desc, rowid desc limit -1 offset ?)`),
        hintPrune: db.prepare('delete from device_heal_hint where last_at < ?'),
        // Review 2 2026-12-19 N2: what the open report routes write.
        statsCount: db.prepare('select count(*) n from source_stats'),
        statsCap: db.prepare(`delete from source_stats where rowid in
            (select rowid from source_stats order by updated_at desc, rowid desc limit -1 offset ?)`),
        statsPrune: db.prepare('delete from source_stats where updated_at < ?'),
        devEvCount: db.prepare(`select count(*) n from audio_evidence where ${DEVICE_EVIDENCE_SQL}`),
        devEvCap: db.prepare(`delete from audio_evidence where id in (select id from audio_evidence
            where ${DEVICE_EVIDENCE_SQL} order by at desc, id desc limit -1 offset ?)`),
        devEvPrune: db.prepare(`delete from audio_evidence where ${DEVICE_EVIDENCE_SQL} and at < ?`),
    };
    return {
        eventSeenAdd: (id, at) => q.seenAdd.run(id, at).changes === 1,
        eventSeenDel: (id) => { q.seenDel.run(id); },
        eventSeenPrune: (before) => q.seenPrune.run(before).changes,
        deviceProviderGet: (name) => q.devGet.get(name),
        deviceProviderAll: () => q.devAll.all(),
        deviceProviderPut: (row) => { q.devPut.run(row); },
        healHintGet: (k) => q.hintGet.get(k.provider, k.field, k.value),
        healHintAll: () => q.hintAll.all(),
        healHintPut: (row) => { q.hintPut.run(row); },
        eventSeenCount: () => q.seenCount.get().n,
        eventSeenCap: (max) => q.seenCap.run(max).changes,
        deviceProviderCount: () => q.devCount.get().n,
        deviceProviderCap: (max) => q.devCap.run(max).changes,
        healHintCount: () => q.hintCount.get().n,
        healHintCap: (max) => q.hintCap.run(max).changes,
        healHintPrune: (before) => q.hintPrune.run(before).changes,
        statsCount: () => q.statsCount.get().n,
        statsCap: (max) => q.statsCap.run(max).changes,
        statsPrune: (before) => q.statsPrune.run(before).changes,
        deviceEvidenceCount: () => q.devEvCount.get().n,
        deviceEvidenceCap: (max) => q.devEvCap.run(max).changes,
        deviceEvidencePrune: (before) => q.devEvPrune.run(before).changes,
    };
}

// Device audio evidence: the legacy `viewer` rows (old /api/playback-report)
// and manifest rows marked detail.by='device' (lib/events/ingest.js, apiServer).
const DEVICE_EVIDENCE_SQL = `(source='viewer' or (source='manifest' and detail like '%"by":"device"%'))`;
function isDeviceEvidenceRow(r) {
    if (r.source === 'viewer') return true;
    if (r.source !== 'manifest' || !r.detail) return false;
    const d = typeof r.detail === 'string' ? safeParse(r.detail) : r.detail;
    return Boolean(d && d.by === 'device');
}

// Keep the newest `max` entries of an object map, by `atOf(value)`. Returns the count removed.
function capJsonMap(obj, max, atOf) {
    const keys = Object.keys(obj);
    if (keys.length <= max) return 0;
    keys.sort((a, b) => atOf(obj[b]) - atOf(obj[a]) || (a < b ? 1 : -1));
    for (const k of keys.slice(max)) delete obj[k];
    return keys.length - max;
}

function eventsJson(data, flush) {
    const hintId = (k) => [k.provider, k.field, k.value].join('|');
    const devEv = () => data().audio_evidence.filter(isDeviceEvidenceRow);
    const dropEv = (rows) => {
        if (!rows.length) return 0;
        const gone = new Set(rows);
        data().audio_evidence = data().audio_evidence.filter((r) => !gone.has(r));
        flush();
        return rows.length;
    };
    return {
        statsCount: () => Object.keys(data().source_stats).length,
        statsCap: (max) => { const n = capJsonMap(data().source_stats, max, (r) => r.updated_at); if (n) flush(); return n; },
        statsPrune: (before) => {
            let n = 0;
            for (const [k, r] of Object.entries(data().source_stats)) if (r.updated_at < before) { delete data().source_stats[k]; n++; }
            if (n) flush();
            return n;
        },
        deviceEvidenceCount: () => devEv().length,
        deviceEvidenceCap: (max) => dropEv(devEv().sort((a, b) => b.at - a.at || b.id - a.id).slice(max)),
        deviceEvidencePrune: (before) => dropEv(devEv().filter((r) => r.at < before)),
        eventSeenAdd: (id, at) => {
            if (data().event_seen[id] != null) return false;
            data().event_seen[id] = at; flush(); return true;
        },
        eventSeenDel: (id) => { delete data().event_seen[id]; flush(); },
        eventSeenPrune: (before) => {
            let n = 0;
            for (const [id, at] of Object.entries(data().event_seen)) if (at < before) { delete data().event_seen[id]; n++; }
            if (n) flush();
            return n;
        },
        deviceProviderGet: (name) => data().device_provider_stats[name],
        deviceProviderAll: () => Object.values(data().device_provider_stats),
        deviceProviderPut: (row) => { data().device_provider_stats[row.provider] = { ...row }; flush(); },
        healHintGet: (k) => data().device_heal_hint[hintId(k)],
        healHintAll: () => Object.values(data().device_heal_hint).sort((a, b) => b.last_at - a.last_at),
        healHintPut: (row) => { data().device_heal_hint[hintId(row)] = { ...row }; flush(); },
        eventSeenCount: () => Object.keys(data().event_seen).length,
        eventSeenCap: (max) => { const n = capJsonMap(data().event_seen, max, (at) => at); if (n) flush(); return n; },
        deviceProviderCount: () => Object.keys(data().device_provider_stats).length,
        deviceProviderCap: (max) => { const n = capJsonMap(data().device_provider_stats, max, (r) => r.last_at); if (n) flush(); return n; },
        healHintCount: () => Object.keys(data().device_heal_hint).length,
        healHintCap: (max) => { const n = capJsonMap(data().device_heal_hint, max, (r) => r.last_at); if (n) flush(); return n; },
        healHintPrune: (before) => {
            let n = 0;
            for (const [k, r] of Object.entries(data().device_heal_hint)) if (r.last_at < before) { delete data().device_heal_hint[k]; n++; }
            if (n) flush();
            return n;
        },
    };
}

// Review 2026-12-19 finding 4: the endpoint is open, so every events table is
// bounded. Caps keep the newest rows; the ingest prunes by age on a timer.
const EVENT_SEEN_MAX = 200000;
const HEAL_HINT_MAX = 500;
const DEVICE_PROVIDER_MAX = 100;
const HEAL_HINT_TTL_MS = 30 * 86400000;
// Review 2 2026-12-19 N2: source_stats and device audio evidence are written
// by the open report routes. Newest rows kept; older than the TTL pruned.
const SOURCE_STATS_MAX = 200000;
const DEVICE_EVIDENCE_MAX = 100000;
const LEARNING_TTL_MS = 180 * 86400000;

function eventsApi(b, now) {
    let seenAdds = 0;
    return {
        EVENT_SEEN_MAX, HEAL_HINT_MAX, DEVICE_PROVIDER_MAX, SOURCE_STATS_MAX, DEVICE_EVIDENCE_MAX, LEARNING_TTL_MS,
        /** True when `id` is new (and now marked); false for a duplicate. */
        markEventSeen: (id, at = now()) => {
            const added = b.eventSeenAdd(String(id), Math.trunc(at));
            // Cheap count check every 1000 adds keeps event_seen under its cap
            // between timer prunes.
            if (added && ++seenAdds % 1000 === 0 && b.eventSeenCount() > EVENT_SEEN_MAX) b.eventSeenCap(EVENT_SEEN_MAX);
            return added;
        },
        /** Forget an id whose apply failed, so the device retry lands. */
        unmarkEventSeen: (id) => b.eventSeenDel(String(id)),
        pruneEventsSeen: (before) => b.eventSeenPrune(Math.trunc(before)),
        /**
         * Age and size prune of every events table. before: event_seen cutoff
         * (ms). Returns the event_seen rows removed.
         */
        pruneEvents({ before, maxSeen = EVENT_SEEN_MAX, at = now(), maxStats = SOURCE_STATS_MAX,
            maxDeviceEvidence = DEVICE_EVIDENCE_MAX } = {}) {
            let n = before != null ? b.eventSeenPrune(Math.trunc(before)) : 0;
            if (b.eventSeenCount() > maxSeen) n += b.eventSeenCap(maxSeen);
            b.healHintPrune(Math.trunc(at - HEAL_HINT_TTL_MS));
            if (b.healHintCount() > HEAL_HINT_MAX) b.healHintCap(HEAL_HINT_MAX);
            if (b.deviceProviderCount() > DEVICE_PROVIDER_MAX) b.deviceProviderCap(DEVICE_PROVIDER_MAX);
            b.statsPrune(Math.trunc(at - LEARNING_TTL_MS));
            if (b.statsCount() > maxStats) b.statsCap(maxStats);
            b.deviceEvidencePrune(Math.trunc(at - LEARNING_TTL_MS));
            if (b.deviceEvidenceCount() > maxDeviceEvidence) b.deviceEvidenceCap(maxDeviceEvidence);
            return n;
        },
        /** Rows the open report routes can grow (review 2 N2). */
        learningCounts: () => ({ sourceStats: b.statsCount(), deviceEvidence: b.deviceEvidenceCount() }),
        /** Device-seen provider outcome. Never read by the server breaker. */
        recordDeviceProviderOutcome({ provider, outcome, ms = null, note = null }) {
            if (!DEVICE_OUTCOMES.includes(outcome)) throw new Error(`bad device outcome: ${outcome}`);
            const key = lc(provider);
            const prev = b.deviceProviderGet(key) || { provider: key, ok: 0, empty: 0, error: 0, skipped: 0, timeout: 0 };
            const row = { ...prev, provider: key, [outcome]: (prev[outcome] || 0) + 1, last_outcome: outcome,
                last_note: note, last_ms: ms, last_at: now() };
            b.deviceProviderPut(row);
            if (!prev.last_at && b.deviceProviderCount() > DEVICE_PROVIDER_MAX) b.deviceProviderCap(DEVICE_PROVIDER_MAX);
            return row;
        },
        deviceProviderStats: () => b.deviceProviderAll(),
        /** A device heal hint and what the server did with it (offered | recorded). */
        recordDeviceHealHint({ provider, field, value, status }) {
            const k = { provider: lc(provider), field: String(field), value: String(value).slice(0, 300) };
            const prev = b.healHintGet(k);
            const at = now();
            const row = { ...k, status: String(status), count: ((prev && prev.count) || 0) + 1,
                first_at: (prev && prev.first_at) || at, last_at: at };
            b.healHintPut(row);
            if (!prev && b.healHintCount() > HEAL_HINT_MAX) b.healHintCap(HEAL_HINT_MAX);
            return row;
        },
        deviceHealHints: () => b.healHintAll(),
    };
}

// ==== end events ==============================================================

// ==== heal ledger: backend pieces and store API (lib/selfheal/ledger.js) ======
//
// Additive: table from migration v7. healLedgerPut takes a full row; the
// ledger module owns the merge and the rules.

const HEAL_LEDGER_COLS = ['provider', 'state', 'kind', 'attempts', 'failed', 'waits', 'fail_since', 'last_result',
    'last_error', 'last_attempt_at', 'next_allowed_at', 'last_ok_at', 'quarantined_at', 'heal_how', 'updated_at'];
const HEAL_LEDGER_EMPTY = { state: null, kind: null, attempts: 0, failed: 0, waits: 0, fail_since: null, last_result: null,
    last_error: null, last_attempt_at: null, next_allowed_at: null, last_ok_at: null, quarantined_at: null, heal_how: null };
const healLedgerRow = (row) => Object.fromEntries(HEAL_LEDGER_COLS.map((c) => [c, row[c] === undefined ? (HEAL_LEDGER_EMPTY[c] ?? null) : row[c]]));

function healLedgerSqlite(db) {
    const q = {
        get: db.prepare('select * from provider_heal_ledger where provider=?'),
        all: db.prepare('select * from provider_heal_ledger order by provider'),
        put: db.prepare(`insert into provider_heal_ledger (${HEAL_LEDGER_COLS.join(',')})
            values (${HEAL_LEDGER_COLS.map((c) => `@${c}`).join(',')})
            on conflict (provider) do update set ${HEAL_LEDGER_COLS.filter((c) => c !== 'provider').map((c) => `${c}=excluded.${c}`).join(', ')}`),
    };
    return {
        healLedgerGet: (name) => q.get.get(name),
        healLedgerAll: () => q.all.all(),
        healLedgerPut: (row) => { q.put.run(row); },
    };
}

function healLedgerJson(data, flush) {
    const t = () => (data().provider_heal_ledger ||= {});
    return {
        healLedgerGet: (name) => (t()[name] ? { ...t()[name] } : undefined),
        healLedgerAll: () => Object.values(t()).map((r) => ({ ...r })).sort((a, b) => a.provider.localeCompare(b.provider)),
        healLedgerPut: (row) => { t()[row.provider] = { ...row }; flush(); },
    };
}

function healLedgerApi(b, now) {
    return {
        healLedgerGet: (name) => b.healLedgerGet(lc(name)) || null,
        healLedgerAll: () => b.healLedgerAll(),
        /** Full row write (merged over the stored row); returns the row as stored. */
        healLedgerPut: (row) => {
            const key = lc(row.provider);
            const full = healLedgerRow({ ...HEAL_LEDGER_EMPTY, ...(b.healLedgerGet(key) || {}), ...row, provider: key, updated_at: now() });
            b.healLedgerPut(full);
            return full;
        },
    };
}

// ==== end heal ledger ==========================================================

// ---- the store ------------------------------------------------------------

function openStore(file = DEFAULT_PATH, { backend } = {}) {
    let b = null;
    let warning = null;
    if (backend !== 'json') {
        try { b = sqliteBackend(file); }
        catch (e) {
            warning = `better-sqlite3 unavailable (${String(e.message).split('\n')[0]})`;
        }
    }
    if (!b) {
        const jsonFile = file === ':memory:' ? file : file.replace(/\.sqlite$/, '') + '.json';
        b = jsonBackend(jsonFile);
        if (warning) {
            console.error(`[store] !!! ${warning} - FALLING BACK to JSON file ${jsonFile}. `
                + 'Learning survives restarts but is slower; fix the native module.');
        }
    }
    const now = () => Date.now();

    /**
     * Record what a browser saw when it tried a source. A success clears the
     * failure count (a source that failed once on bad wifi and plays now is
     * not a failing source); a failure adds one. Input must already be
     * bounded - see clampPlaybackReport in apiServer.js.
     */
    function recordPlayback(r) {
        const k = { ...titleKey(r), provider: lc(r.provider), media_identity: String(r.mediaIdentity || '') };
        const prev = b.statsGet(k) || {};
        const at = now();
        // r.noPreferred: it played, but in another language than the preferred
        // one (656908, 2026-12-19: a Russian-only insertunit play confirmed the
        // row and lifted it above the Hindi rows). Such a play clears failures
        // (the bytes work) but never confirms the row (played_ok_at).
        const confirms = r.ok && !r.noPreferred;
        const row = {
            ...k,
            played_ok_at: confirms ? at : (prev.played_ok_at ?? null),
            play_failed_at: r.ok ? (prev.play_failed_at ?? null) : at,
            play_fail_reason: r.ok ? null : (r.reason || 'unknown'),
            play_fails: r.ok ? 0 : (prev.play_fails || 0) + 1,
            // On a failure the clients send the time since the stream started, which
            // mid-film is minutes: keep the last real startup.
            startup_ms: r.ok ? (r.startupMs ?? null) : (prev.startup_ms ?? null),
            wait_ms: r.waitMs ?? prev.wait_ms ?? null,
            stall_count: r.stallCount ?? null,
            stall_ms: r.stallMs ?? null,
            recovery_count: r.recoveryCount ?? null,
            play_device: r.device ?? null,
            play_connection: r.connection ?? null,
            audio_lang: r.audioLang ?? prev.audio_lang ?? null,
            updated_at: at,
        };
        b.statsPut(row);
        return row;
    }

    /** Every source_stats row for one title (all providers, all identities). */
    function sourceStatsFor(title) { return b.statsForTitle(titleKey(title)); }

    function putAudioEvidence(ev) {
        const source = String(ev.source || '');
        if (!AUDIO_SOURCES.includes(source)) throw new Error(`bad audio evidence source: ${source}`);
        if (!ev.mediaIdentity) return null;
        const t = ev.tmdbId != null ? titleKey(ev) : { tmdb_id: null, type: null, season: 0, episode: 0 };
        const row = {
            tmdb_id: t.tmdb_id, type: t.type, s: t.season, e: t.episode,
            provider: lc(ev.provider),
            media_identity: String(ev.mediaIdentity).slice(0, 300),
            lang: String(ev.lang || ''),
            source,
            confidence: ev.confidence != null ? Number(ev.confidence) : SOURCE_CONFIDENCE[source],
            refuted: ev.refuted ? 1 : 0,
            detail: ev.detail == null ? null : JSON.stringify(ev.detail),
            at: now(),
        };
        b.evidencePut(row);
        return row;
    }

    function audioEvidenceFor(mediaIdentity) {
        if (!mediaIdentity) return [];
        return b.evidenceFor(String(mediaIdentity)).map((r) => ({
            ...r, detail: r.detail ? safeParse(r.detail) : null,
        }));
    }

    function providerHealth(name) { return b.healthGet(lc(name)) || null; }
    function allProviderHealth() { return b.healthAll(); }
    function saveProviderHealth(name, fields) {
        const key = lc(name);
        const prev = b.healthGet(key) || { provider: key, attempts: 0, successes: 0, ema_latency_ms: null,
            consecutive_misses: 0, tripped_until: null, trips: 0, last_miss_title: null, last_ok_at: null };
        const row = { ...prev, ...fields, provider: key, updated_at: now() };
        b.healthPut(row);
        return row;
    }

    // castle-demux job specs (lib/media/republish.js). The spec is JSON the
    // caller owns; this layer only stores it with an expiry.
    function putDemuxJob(id, spec, expiresAt) {
        b.demuxJobPut({ id: String(id), spec: JSON.stringify(spec), expires_at: Math.trunc(expiresAt), updated_at: now() });
    }
    function getDemuxJob(id) {
        const r = b.demuxJobGet(String(id));
        if (!r || r.expires_at < now()) return null;
        return safeParse(r.spec);
    }
    function touchDemuxJob(id, expiresAt) { b.demuxJobTouch(String(id), Math.trunc(expiresAt), now()); }
    function pruneDemuxJobs() { return b.demuxJobPrune(now()); }

    // provider canary rows (lib/selfheal/canary.js). canaryPut merges fields
    // into the provider's row.
    const CANARY_EMPTY = { state: null, kind: null, last_run_at: null, last_ok_at: null, next_due_at: null,
        last_error: null, telugu_ok: null, heal_how: null, heal_at: null, runs: 0, fails: 0 };
    function canaryGet(name) { return b.canaryGet(lc(name)) || null; }
    function canaryAll() { return b.canaryAll(); }
    function canaryPut(name, fields) {
        const key = lc(name);
        const row = { ...CANARY_EMPTY, ...(b.canaryGet(key) || {}), ...fields, provider: key };
        b.canaryPut(row);
        return row;
    }

    // last-known-good rows (lib/mmhub/lastKnownGood.js). The row JSON is the
    // caller's; this layer stores it with an expiry and never reads tags.
    function lkgPut(e) {
        const k = { ...titleKey(e), provider: lc(e.provider), media_identity: String(e.mediaIdentity || '').slice(0, 300) };
        b.lkgPut({ ...k, row: JSON.stringify(e.row), expires_at: Math.trunc(e.expiresAt), stored_at: Math.trunc(e.storedAt ?? now()) });
    }
    function lkgFor(title, at = now()) {
        return b.lkgFor(titleKey(title), at).map((r) => ({ provider: r.provider, mediaIdentity: r.media_identity,
            row: safeParse(r.row), expiresAt: r.expires_at, storedAt: r.stored_at })).filter((r) => r.row);
    }
    function lkgEvict(title, provider, mediaIdentity) {
        return b.lkgEvict(titleKey(title), lc(provider), String(mediaIdentity || ''));
    }
    function lkgPrune(at = now()) { return b.lkgPrune(at); }
    // Playback-report outcomes per provider across every title: rows whose last
    // report played (ok) and rows with failures (fail). Learned ranking input.
    function playStatsByProvider() { return b.playStatsByProvider(); }

    return {
        get backend() { return b.kind; },
        // Why sqlite was not used, or null. Health reports it so a silent
        // JSON fallback (native module failed to load) is visible.
        warning,
        file,
        userVersion: () => b.userVersion(),
        healsGet: key => b.healsGet(String(key)),
        healsPut: (key, doc) => {
            const text = JSON.stringify(doc);
            if (!doc || Array.isArray(doc) || typeof doc !== 'object' || Buffer.byteLength(text) > 262144)
                throw new Error('Invalid or oversized provider heal snapshot');
            b.healsPut(String(key), JSON.parse(text));
        },
        recordPlayback, sourceStatsFor,
        putAudioEvidence, audioEvidenceFor,
        providerHealth, allProviderHealth, saveProviderHealth,
        putDemuxJob, getDemuxJob, touchDemuxJob, pruneDemuxJobs,
        canaryGet, canaryAll, canaryPut,
        lkgPut, lkgFor, lkgEvict, lkgPrune, playStatsByProvider,
        ...eventsApi(b, now), // events section
        ...healLedgerApi(b, now), // heal ledger section
        // metrics history section (lib/metrics/storeSection.js): false on the JSON fallback.
        get metricsHistory() { return b.metricsHistory === true; },
        metricsMinuteAdd: (rows) => b.metricsMinuteAdd(rows),
        metricsMinuteRange: (from, to, provider = null) => b.metricsMinuteRange(from, to, provider ? lc(provider) : null),
        requestsMinuteAdd: (rows) => b.requestsMinuteAdd(rows),
        requestsMinuteRange: (from, to) => b.requestsMinuteRange(from, to),
        requestTitlesAdd: (rows) => b.requestTitlesAdd(rows),
        requestTitlesCount: (sinceDay) => b.requestTitlesCount(sinceDay),
        metricsPrune: (beforeMin, beforeDay) => b.metricsPrune(beforeMin, beforeDay),
        playbackSince: (at) => b.playbackSince(at),
        // play counts section (lib/plays/storeSection.js): false on the JSON fallback.
        get playsHistory() { return b.playsHistory === true; },
        playsAdd: (ops) => b.playsAdd(ops),
        playsRange: (sinceDay) => b.playsRange(sinceDay),
        playsPrune: (beforeDay, maxRows, perDay) => b.playsPrune(beforeDay, maxRows, perDay),
        playsCount: () => b.playsCount(),
        playTitleGet: (type, tmdbId) => b.playTitleGet(normType(type), Math.trunc(tmdbId)),
        playTitlePut: (row) => b.playTitlePut(row),
        // self-heal learning section (lib/selfheal/storeSection.js): no user_version bump, created on open.
        selfhealDropsPut: (row) => b.selfhealDropsPut({ ...row, provider: lc(row.provider) }),
        selfhealDropsFor: (provider) => b.selfhealDropsFor(lc(provider)),
        selfhealVariantList: (provider) => b.selfhealVariantList(lc(provider)),
        selfhealVariantPut: (row) => b.selfhealVariantPut({ ...row, provider: lc(row.provider) }),
        selfhealHeaderGet: (host) => b.selfhealHeaderGet(lc(host)),
        selfhealHeaderPut: (row) => b.selfhealHeaderPut({ ...row, host: lc(row.host) }),
        selfhealVariantAll: () => b.selfhealVariantAll(),
        selfhealVariantCount: () => b.selfhealVariantCount(),
        selfhealHeaderAll: () => b.selfhealHeaderAll(),
        selfhealHeaderCount: () => b.selfhealHeaderCount(),
        // repair history (lib/selfheal/history.js): local cache and outbox of Supabase chitram_selfheal_history.
        selfhealHistoryAdd: (row) => b.selfhealHistoryAdd({ ...row, provider: lc(row.provider) }),
        selfhealHistoryList: (opts) => b.selfhealHistoryList(opts),
        selfhealHistoryUnpushed: (limit) => b.selfhealHistoryUnpushed(limit),
        selfhealHistoryMarkPushed: (ids) => b.selfhealHistoryMarkPushed(ids),
        selfhealHistoryUndone: (provider, field, since) => b.selfhealHistoryUndone(lc(provider), field, since),
        selfhealHistoryPrune: (opts) => b.selfhealHistoryPrune(opts),
        // app failure window and app repair candidates (lib/selfheal/deviceRepair.js): counts only, no reporter identity.
        deviceFailAdd: (row) => b.deviceFailAdd({ ...row, provider: lc(row.provider) }),
        deviceFailSince: (hour) => b.deviceFailSince(hour),
        deviceFailPrune: (beforeHour) => b.deviceFailPrune(beforeHour),
        deviceRepairGet: (id) => b.deviceRepairGet(id),
        deviceRepairPut: (row) => b.deviceRepairPut({ ...row, provider: lc(row.provider) }),
        deviceRepairList: (opts) => b.deviceRepairList({ ...(opts || {}), provider: opts && opts.provider ? lc(opts.provider) : null }),
        deviceRepairPrune: (opts) => b.deviceRepairPrune(opts),
        // provider admin section (lib/providers/storeSection.js): created on open, no user_version bump.
        providerAdminRows: () => b.providerAdminRows(),
        providerAdminWrite: (row, audit, expected) => b.providerAdminWrite(row, audit, expected),
        providerAdminAuditAdd: (a) => b.providerAdminAuditAdd(a),
        providerAdminAudit: (id, limit) => b.providerAdminAudit(lc(id), limit),
        providerAdminUnpushed: (limit) => b.providerAdminUnpushed(limit),
        providerAdminMarkPushed: (ids) => b.providerAdminMarkPushed(ids),
        providerAdminTestGet: (hash) => b.providerAdminTestGet(hash),
        providerAdminTestPut: (hash, providerId, result) => b.providerAdminTestPut(hash, lc(providerId), result),
        providerAdminPendingAll: () => b.providerAdminPendingAll(),
        providerAdminPendingGet: (id) => b.providerAdminPendingGet(lc(id)),
        providerAdminPendingPut: (p) => b.providerAdminPendingPut({ ...p, id: lc(p.id) }),
        providerAdminPendingDel: (id) => b.providerAdminPendingDel(lc(id)),
        providerSeenGet: (id) => b.providerSeenGet(lc(id)),
        providerSeenPut: (id, stamp, on, at) => b.providerSeenPut(lc(id), stamp, on, at),
        // measured file lengths (lib/media/lengthStore.js): false on the JSON fallback.
        get lengthHistory() { return b.lengthHistory === true; },
        lengthGet: (provider, mediaIdentity) => b.lengthGet(lc(provider), String(mediaIdentity || '')),
        lengthPut: (row) => b.lengthPut({ ...row, provider: lc(row.provider), media_identity: String(row.media_identity || '') }),
        lengthPrune: (at) => b.lengthPrune(at),
        close: () => b.close(),
    };
}

function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }

/**
 * Read stored evidence for one file.
 *
 * Returns the stored probe answer (when one exists with enough confidence)
 * plus the language claims layered on top of it:
 *   positive  languages a viewer confirmed, or a provider/manifest stated
 *   refuted   languages some report disputed. Informational only: a
 *             refutation never removes a positive claim or a label
 *             (review 2026-12-19 finding 1, CLAUDE.md rule 1). The device
 *             computes langOk from track tags and /api/events is open, so one
 *             anonymous `langOk:false` must not strip Telugu for everyone.
 */
//   trusted   the positive languages some non-device source stated
//             (provider, ffprobe-grade manifest from the server). Review 2
//             2026-12-19 N1: device evidence (`viewer`, or a manifest row with detail.by='device', isDeviceEvidenceRow)
//             comes from the open report endpoints, so it may only name a
//             track nothing trusted names; it never changes or clears one.
function resolveAudioEvidence(rows, kind) {
    let probe = null;
    const positive = new Set();
    const trusted = new Set();
    const refuted = new Set();
    for (const r of rows) {           // oldest first, so later rows overwrite
        if (r.source === 'ffprobe' && !r.lang) {
            if (r.confidence >= MIN_SKIP_CONFIDENCE && r.detail && r.detail.kind === kind) probe = r.detail.value;
            continue;
        }
        if (!r.lang) continue;
        const key = r.lang.toLowerCase();
        if (r.refuted) { refuted.add(key); continue; }
        if (r.confidence < MIN_SKIP_CONFIDENCE && r.source !== 'provider') continue;
        positive.add(key);
        if (!isDeviceEvidenceRow(r)) trusted.add(key);
    }
    return { probe, positive, trusted, refuted };
}

let singleton = null;
function storePathFromEnv() {
    if (process.env.TMDB_STORE_PATH) return process.env.TMDB_STORE_PATH;
    // Under `node --test` with no explicit path, never touch the real data/
    // file: each test process gets its own throwaway in-memory DB.
    if (process.env.NODE_TEST_CONTEXT) return ':memory:';
    return DEFAULT_PATH;
}

/** The process-wide store, opened on first use. Never throws. */
function getStore() {
    if (singleton) return singleton;
    const file = storePathFromEnv();
    try {
        singleton = openStore(file);
    } catch (e) {
        console.error(`[store] !!! cannot open ${file}: ${e.message} - LEARNING IS IN MEMORY ONLY this run`);
        singleton = openStore(':memory:');
        singleton.inMemoryOnly = true;
    }
    if (file !== ':memory:') console.log(`[store] ${singleton.backend} store at ${file} (schema v${singleton.userVersion()})`);
    return singleton;
}

/**
 * Store state for /api/health: "sqlite", or "json-fallback" when the native
 * module failed and learning went to the JSON file. "memory" when even the
 * file could not be opened. Never throws.
 */
function storeStatus() {
    try {
        const s = getStore();
        const mode = s.inMemoryOnly ? 'memory' : (s.backend === 'sqlite' ? 'sqlite' : 'json-fallback');
        return { store: mode, storeWarning: s.warning || null };
    } catch (e) {
        return { store: 'error', storeWarning: String(e && e.message) };
    }
}

/** Tests only: swap the process-wide store. */
function _setStore(s) { singleton = s; }

module.exports = {
    openStore, getStore, storeStatus, _setStore, mediaIdentityOf, resolveAudioEvidence,
    SOURCE_CONFIDENCE, MIN_SKIP_CONFIDENCE, DEFAULT_PATH, MIGRATIONS,
};
