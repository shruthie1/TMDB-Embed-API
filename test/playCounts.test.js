'use strict';
// Play counts (lib/plays, docs/api/admin.md "Plays"): the play_day store
// section (migration v10), session counting, cross-route dedupe, the admin
// report and title cache, and the daily Supabase backup.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openStore, MIGRATIONS } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');
const {
    createPlayCounter, fingerprint, clientOfReport, langOfEvent, DAY_MS,
} = require('../lib/plays/counter');
const { createTitleCache } = require('../lib/plays/titles');
const { playsReport } = require('../lib/plays/report');
const { createPlayBackup, backupRows, TOP_N } = require('../lib/plays/backup');

const NOW = 1766131200000; // 2025-12-19T08:00:00Z
const DAY = Math.floor(NOW / DAY_MS) * DAY_MS;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plays-')), 'learning.sqlite');
const mem = () => openStore(tmpFile());
const quiet = () => {};

const base = (over = {}) => ({ client: 'web', ip: '1.1.1.1', type: 'movie', tmdbId: 579974, season: 0, episode: 0,
    provider: 'castletv', ok: true, appVersion: null, resolvePath: null, lang: 'Telugu', at: NOW, ...over });

function rows(s) { return s.playsRange(0); }
function sum(s, k) { return rows(s).reduce((n, r) => n + r[k], 0); }

// ---- store -------------------------------------------------------------------

test('store: migration v10 adds play_day and play_title after the current last migration', () => {
    const s = mem();
    assert.strictEqual(s.userVersion(), MIGRATIONS.length);
    assert.ok(MIGRATIONS.length >= 10);
    assert.match(MIGRATIONS[MIGRATIONS.length - 1], /create table if not exists play_day/);
    assert.match(MIGRATIONS[MIGRATIONS.length - 1], /create table if not exists play_title/);
    assert.strictEqual(s.playsHistory, true);
});

test('store: playsAdd upsert-increments one row per key; a decrement never goes below 0 or creates a row', () => {
    const s = mem();
    const k = { day: DAY, type: 'movie', tmdb_id: 1, season: 0, episode: 0, provider: 'castletv', client: 'web',
        app_version: '', resolve_path: '', audio_lang: 'Telugu' };
    s.playsAdd([{ row: k, ok: 1, fail: 0, at: NOW }]);
    s.playsAdd([{ row: k, ok: 1, fail: 1, at: NOW + 5 }]);
    assert.strictEqual(rows(s).length, 1);
    assert.deepStrictEqual({ ok: rows(s)[0].play_ok, fail: rows(s)[0].play_fail, at: rows(s)[0].last_at }, { ok: 2, fail: 1, at: NOW + 5 });
    s.playsAdd([{ row: k, ok: 0, fail: -5, at: NOW + 9 }]);
    assert.strictEqual(rows(s)[0].play_fail, 0);
    assert.strictEqual(rows(s)[0].last_at, NOW + 5, 'a decrement does not move last_at');
    s.playsAdd([{ row: { ...k, provider: 'other' }, ok: 0, fail: -1, at: NOW }]);
    assert.strictEqual(rows(s).length, 1, 'a decrement of a missing row writes nothing');
});

test('store: playsPrune drops days older than the cutoff and caps rows, keeping the newest', () => {
    const s = mem();
    const k = (day, id, at) => ({ row: { day, type: 'movie', tmdb_id: id, season: 0, episode: 0, provider: 'p', client: 'apk',
        app_version: '1.2.79', resolve_path: 'device', audio_lang: '' }, ok: 1, fail: 0, at });
    s.playsAdd([k(DAY - 31 * DAY_MS, 1, NOW - 31 * DAY_MS), k(DAY, 2, NOW - 3), k(DAY, 3, NOW - 2), k(DAY, 4, NOW - 1)]);
    assert.strictEqual(s.playsPrune(DAY - 30 * DAY_MS, 2), 2);
    assert.deepStrictEqual(rows(s).map((r) => r.tmdb_id).sort(), [3, 4]);
});

test('store: the title cache round-trips and the JSON fallback says it keeps no play history', () => {
    const s = mem();
    s.playTitlePut({ type: 'movie', tmdb_id: 7, title: 'Ala', poster_path: '/a.jpg', year: 2020, status: 'ok', resolved_at: NOW });
    assert.deepStrictEqual(s.playTitleGet('movie', 7), { type: 'movie', tmdb_id: 7, title: 'Ala', poster_path: '/a.jpg',
        year: 2020, status: 'ok', resolved_at: NOW });
    const j = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plays-')), 'l.json'), { backend: 'json' });
    assert.strictEqual(j.playsHistory, false);
    j.playsAdd([{ row: { day: DAY }, ok: 1, fail: 0, at: NOW }]);
    assert.deepStrictEqual(j.playsRange(0), []);
});

// ---- counting rules ------------------------------------------------------------

test('counter: one session is one play; repeated oks of the same session are not counted again', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    assert.strictEqual(c.record(base({ playId: 'p1-session' })), 'ok');
    assert.strictEqual(c.record(base({ playId: 'p1-session', provider: 'netmirror' })), 'same');
    assert.strictEqual(sum(s, 'play_ok'), 1);
    assert.strictEqual(c.record(base({ playId: 'p2-session' })), 'ok', 'another session on the same IP and title counts');
    assert.strictEqual(sum(s, 'play_ok'), 2);
});

test('counter: fail then ok in one session is one ok play; the provisional fail is taken back', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    assert.strictEqual(c.record(base({ playId: 'p1-session', ok: false, provider: 'netmirror' })), 'fail');
    assert.strictEqual(c.record(base({ playId: 'p1-session', ok: false, provider: 'vidrock' })), 'moved');
    assert.strictEqual(sum(s, 'play_fail'), 1, 'two failed sources, still one session');
    assert.strictEqual(rows(s).find((r) => r.play_fail === 1).provider, 'vidrock', 'the fail sits on the last source tried');
    assert.strictEqual(c.record(base({ playId: 'p1-session', ok: true, provider: 'castletv' })), 'recovered');
    assert.strictEqual(sum(s, 'play_fail'), 0);
    assert.strictEqual(sum(s, 'play_ok'), 1);
    assert.strictEqual(rows(s).find((r) => r.play_ok === 1).provider, 'castletv');
});

test('counter: without a playId the session is IP + client + title in memory, a fixed 30 min window; no IP is stored', () => {
    const s = mem();
    let t = NOW;
    const c = createPlayCounter({ store: () => s, now: () => t, log: quiet });
    c.record(base({ client: 'apk', at: t }));
    t += 10 * 60000; c.record(base({ client: 'apk', at: t }));
    assert.strictEqual(sum(s, 'play_ok'), 1);
    c.record(base({ client: 'apk', ip: '2.2.2.2', at: t }));
    assert.strictEqual(sum(s, 'play_ok'), 2, 'another IP is another viewer');
    t += 31 * 60000; c.record(base({ client: 'apk', at: t }));
    assert.strictEqual(sum(s, 'play_ok'), 3, 'after 30 quiet minutes it is a new play');
    const text = JSON.stringify(rows(s));
    assert.ok(!text.includes('1.1.1.1') && !text.includes('2.2.2.2'));
});

test('counter: the row keeps client, appVersion, resolvePath, audio language and the event day', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    c.record(base({ client: 'apk', appVersion: '1.2.79', resolvePath: 'device', lang: 'te', at: NOW - 2 * DAY_MS }));
    const r = rows(s)[0];
    assert.deepStrictEqual({ day: r.day, client: r.client, v: r.app_version, path: r.resolve_path, lang: r.audio_lang },
        { day: DAY - 2 * DAY_MS, client: 'apk', v: '1.2.79', path: 'device', lang: 'Telugu' });
});

test('counter: a bad record is refused without a write', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    assert.strictEqual(c.record(base({ tmdbId: 0 })), 'invalid');
    assert.strictEqual(c.record(base({ client: 'desktop' })), 'invalid');
    assert.strictEqual(rows(s).length, 0);
});

test('langOfEvent: a confirmed or unchecked play keeps the asked language; a refuted one takes the heard track', () => {
    assert.strictEqual(langOfEvent({ wantLang: 'Telugu', langOk: true, heardLangs: ['Telugu'] }), 'Telugu');
    assert.strictEqual(langOfEvent({ wantLang: 'Telugu', langOk: null, heardLangs: [] }), 'Telugu');
    assert.strictEqual(langOfEvent({ wantLang: 'Telugu', langOk: false, heardLangs: ['Hindi', 'Tamil'] }), 'Hindi');
    assert.strictEqual(langOfEvent({ wantLang: null, langOk: null, heardLangs: ['Tamil'] }), 'Tamil');
    assert.strictEqual(langOfEvent({ wantLang: 'Telugu', langOk: false, heardLangs: [] }), '');
});

test('clientOfReport: web bodies carry client web; an APK legacy body (with or without mediaUrl) is apk', () => {
    assert.strictEqual(clientOfReport({ client: 'web' }), 'web');
    // Review 2026-12-20: APK builds before 1.2.78 send mediaUrl (okhttp UA).
    assert.strictEqual(clientOfReport({ tmdbId: 1, mediaUrl: null }), 'apk');
    assert.strictEqual(clientOfReport({ tmdbId: 1, mediaUrl: null }, { 'user-agent': 'Mozilla/5.0' }), 'web');
    assert.strictEqual(clientOfReport({ tmdbId: 1, mediaIdentity: 'a/b', device: 'tv' }), 'apk');
});

// ---- dedupe across /api/events and the legacy fallback ------------------------------

test('fingerprint: an APK event and its legacy /api/playback-report body give the same key', () => {
    const ev = { id: 'evt-00000001', at: NOW - 1000, kind: 'play', t: 'tv', tmdb: 1399, s: 1, e: 2, provider: 'MultiMovies',
        identity: 'cdn.x/a.m3u8', ok: false, reason: 'boom', startupMs: 130000, waitMs: 4200, stalls: 1, stallMs: 300, recoveries: 0 };
    const parsed = parseBatch({ v: 1, events: [ev] }, { now: NOW }).items[0].event;
    // DeviceEvents.legacyBody (android EventQueue.kt) field names, after the
    // route's clamp (startup over 120 s is null on both routes).
    const legacy = { tmdbId: 1399, type: 'tv', season: 1, episode: 2, provider: 'multimovies', ok: false,
        startupMs: null, waitMs: 4200, stallMs: 300 };
    assert.strictEqual(fingerprint(parsed), fingerprint(legacy));
    assert.notStrictEqual(fingerprint(parsed), fingerprint({ ...legacy, waitMs: 4201 }));
    assert.match(fingerprint(parsed), /^fp:[0-9a-f]{20}$/);
});

test('ingest: a play event counts once; a resent id is a duplicate; the legacy copy of the same play is not counted', () => {
    const s = mem();
    const counter = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: quiet, timer: false, plays: counter });
    const ev = { id: 'evt-00000001', at: NOW - 1000, kind: 'play', t: 'movie', tmdb: 579974, provider: 'castletv',
        ok: true, startupMs: 2100, waitMs: 4000, stallMs: 0, wantLang: 'te', heardLangs: ['te'], langOk: true,
        appVersion: '1.2.79', resolvePath: 'server' };
    const b = { v: 1, app: '1.2.79', dev: 'tv', events: [ev] };
    ingest(parseBatch(b, { now: NOW }), { ip: '9.9.9.9' });
    ingest(parseBatch(b, { now: NOW }), { ip: '9.9.9.9' });
    assert.strictEqual(sum(s, 'play_ok'), 1);
    const r = rows(s)[0];
    assert.deepStrictEqual([r.client, r.app_version, r.resolve_path, r.audio_lang], ['apk', '1.2.79', 'server', 'Telugu']);
    // The same play arriving on the legacy route (APK fell back after a 404):
    const legacy = { tmdbId: 579974, type: 'movie', season: 0, episode: 0, provider: 'castletv', ok: true,
        startupMs: 2100, waitMs: 4000, stallMs: 0, audioLang: 'Telugu' };
    assert.strictEqual(counter.recordReport(legacy, { client: 'apk', ip: '5.5.5.5', at: NOW }), 'duplicate');
    assert.strictEqual(sum(s, 'play_ok'), 1);
});

test('ingest: an envelope app version is used when the event has none; a counting error never rejects the event', () => {
    const s = mem();
    const logs = [];
    const boom = { record() { throw new Error('disk'); }, recordEvent() { throw new Error('disk'); } };
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: (m) => logs.push(m), timer: false, plays: boom });
    const ev = { id: 'evt-00000002', at: NOW, kind: 'play', t: 'movie', tmdb: 5, provider: 'castletv', ok: true };
    const out = ingest(parseBatch({ v: 1, app: '1.2.70', events: [ev] }, { now: NOW }), { ip: '1.1.1.1' });
    assert.strictEqual(out.accepted, 1);
    assert.ok(logs.some((m) => /\[plays\] count failed: disk/.test(m)));

    const s2 = mem();
    const c2 = createPlayCounter({ store: () => s2, now: () => NOW, log: quiet });
    const i2 = createEventIngest({ store: () => s2, now: () => NOW, log: quiet, timer: false, plays: c2 });
    i2(parseBatch({ v: 1, app: '1.2.70', events: [{ ...ev, id: 'evt-00000003' }] }, { now: NOW }), { ip: '1.1.1.1' });
    assert.strictEqual(rows(s2)[0].app_version, '1.2.70');
});

test('recordReport: a web report counts by its playId; a web report is never fingerprint-deduped', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    const body = { tmdbId: 1, type: 'movie', season: 0, episode: 0, provider: 'castletv', ok: true, startupMs: 10, waitMs: 20,
        stallMs: 0, audioLang: 'Telugu' };
    assert.strictEqual(c.recordReport(body, { client: 'web', playId: 'aaaaaaaa1', ip: 'v', at: NOW }), 'ok');
    assert.strictEqual(c.recordReport(body, { client: 'web', playId: 'aaaaaaaa2', ip: 'v', at: NOW }), 'ok');
    assert.strictEqual(sum(s, 'play_ok'), 2, 'two viewers behind one Vercel egress IP');
    assert.strictEqual(c.recordReport(body, { client: 'web', playId: 'bad id!', ip: 'v', at: NOW }), 'ok');
    assert.strictEqual(c.recordReport(body, { client: 'web', playId: null, ip: 'v', at: NOW }), 'same',
        'an invalid playId falls back to the IP session (old web bundles send none)');
});

// ---- report -------------------------------------------------------------------

function seed(s) {
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    let n = 0;
    const play = (over) => c.record(base({ playId: `s${++n}-session`, ...over }));
    play({ tmdbId: 1, lang: 'Telugu', at: NOW - 1000 });
    play({ tmdbId: 1, lang: 'Telugu', client: 'apk', appVersion: '1.2.79', resolvePath: 'device', at: NOW - 2000 });
    play({ tmdbId: 1, lang: 'Hindi', ok: false, provider: 'netmirror', at: NOW - 3000 });
    play({ tmdbId: 2, lang: 'Hindi', at: NOW - 500 });
    play({ tmdbId: 3, type: 'tv', season: 1, episode: 1, lang: 'Telugu', at: NOW - 5 * DAY_MS });
}

test('report: totals, Telugu share, failure rate, breakdowns, recent and most played', () => {
    const s = mem();
    seed(s);
    const r = playsReport({ rows: s.playsRange(DAY - DAY_MS), range: '24h', at: NOW });
    assert.deepStrictEqual(r.totals, { plays: 4, ok: 3, fails: 1, failRate: 0.25, teluguPlays: 2, knownLangPlays: 3, teluguShare: 2 / 3 });
    assert.deepStrictEqual(r.byClient.map((x) => [x.key, x.plays]), [['web', 3], ['apk', 1]]);
    assert.deepStrictEqual(r.byLanguage.map((x) => [x.key, x.ok, x.fails]), [['Telugu', 2, 0], ['Hindi', 1, 1]]);
    assert.deepStrictEqual(r.byProvider.find((x) => x.key === 'netmirror'), { key: 'netmirror', plays: 1, ok: 0, fails: 1, failRate: 1 });
    assert.deepStrictEqual(r.byAppVersion.map((x) => x.key), ['-', '1.2.79']);
    assert.deepStrictEqual(r.byResolvePath.map((x) => x.key), ['-', 'device']);
    assert.deepStrictEqual(r.top.map((t) => [t.tmdbId, t.plays, t.fails]), [[1, 3, 1], [2, 1, 0]]);
    assert.deepStrictEqual(r.recent.map((t) => t.tmdbId), [2, 1]);
    assert.deepStrictEqual(r.top[0].languages, ['Telugu', 'Hindi']);
    assert.deepStrictEqual(r.top[0].clients, ['web', 'apk']);
    assert.strictEqual(r.top[0].lastAt, NOW - 1000);
    const r30 = playsReport({ rows: s.playsRange(DAY - 30 * DAY_MS), range: '30d', at: NOW });
    assert.strictEqual(r30.totals.plays, 5);
    assert.strictEqual(r30.recent.find((t) => t.tmdbId === 3).type, 'tv');
});

test('report: no plays gives zero totals and null rates', () => {
    const r = playsReport({ rows: [], range: '7d', at: NOW });
    assert.deepStrictEqual(r.totals, { plays: 0, ok: 0, fails: 0, failRate: null, teluguPlays: 0, knownLangPlays: 0, teluguShare: null });
    assert.deepStrictEqual([r.top, r.recent], [[], []]);
});

// ---- titles -------------------------------------------------------------------

test('titles: resolved lazily, cached in SQLite, bounded concurrency, a TMDB failure leaves the title null', async () => {
    const s = mem();
    let inFlight = 0; let peak = 0; const asked = [];
    const fetchDetails = async (type, id) => {
        asked.push(`${type}:${id}`);
        inFlight++; peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        if (id === 99) throw new Error('TMDB request failed 500');
        return type === 'tv' ? { name: `Show ${id}`, poster_path: `/s${id}.jpg`, first_air_date: '2019-01-02' }
            : { title: `Film ${id}`, poster_path: `/f${id}.jpg`, release_date: '2020-01-10' };
    };
    const t = createTitleCache({ store: () => s, fetchDetails, now: () => NOW, concurrency: 3, log: quiet });
    const want = [1, 2, 3, 4, 5, 6, 99].map((id) => ({ type: 'movie', tmdbId: id })).concat([{ type: 'tv', tmdbId: 7 }]);
    const m = await t.resolve(want);
    assert.ok(peak <= 3, `peak ${peak}`);
    assert.deepStrictEqual(m.get('movie:1'), { title: 'Film 1', posterPath: '/f1.jpg', year: 2020 });
    assert.deepStrictEqual(m.get('tv:7'), { title: 'Show 7', posterPath: '/s7.jpg', year: 2019 });
    assert.strictEqual(m.get('movie:99'), null);
    asked.length = 0;
    const again = await t.resolve(want);
    assert.deepStrictEqual(asked, [], 'found titles and a fresh failure are both cached');
    assert.strictEqual(again.get('movie:2').title, 'Film 2');
});

test('titles: the read budget returns what is ready and resolves the rest later', async () => {
    const s = mem();
    const fetchDetails = (type, id) => new Promise((r) => setTimeout(() => r({ title: `F${id}` }), id === 2 ? 200 : 1));
    const t = createTitleCache({ store: () => s, fetchDetails, now: () => NOW, concurrency: 2, budgetMs: 50, log: quiet });
    const m = await t.resolve([{ type: 'movie', tmdbId: 1 }, { type: 'movie', tmdbId: 2 }]);
    assert.strictEqual(m.get('movie:1').title, 'F1');
    assert.strictEqual(m.get('movie:2'), undefined, 'still pending, not cached as missing');
    await new Promise((r) => setTimeout(r, 250));
    assert.strictEqual(s.playTitleGet('movie', 2).title, 'F2');
});

// ---- Supabase daily backup -------------------------------------------------------

test('backup: top N titles of a finished day, aggregated across providers and clients, with top languages', () => {
    const s = mem();
    seed(s);
    const out = backupRows(s.playsRange(DAY - DAY_MS), { day: DAY, titles: new Map([['movie:1', { title: 'Ala' }]]), topN: 1 });
    assert.deepStrictEqual(out, [{ day: '2025-12-19', media_key: 'movie:1', type: 'movie', tmdb_id: 1, title: 'Ala',
        plays: 3, fails: 1, top_languages: [{ lang: 'Telugu', plays: 2 }, { lang: 'Hindi', plays: 1 }] }]);
    assert.strictEqual(TOP_N, 100);
});

test('backup: upserts yesterday, prunes past 90 days, and stays at a few KB a day', async () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    for (let i = 1; i <= 150; i++) c.record(base({ playId: `x${i}-session`, tmdbId: i, at: NOW - DAY_MS, lang: i % 2 ? 'Telugu' : 'Hindi' }));
    const calls = [];
    const fetch = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 201 }); };
    const b = createPlayBackup({ store: () => s, fetch, now: () => NOW, log: quiet,
        credentials: () => ({ url: 'https://abc.supabase.co', key: 'k' }), titles: { resolve: async () => new Map() } });
    const r = await b.runOnce();
    assert.strictEqual(r.rows, 100);
    const post = calls.find((x) => x.init.method === 'POST');
    assert.strictEqual(post.url, 'https://abc.supabase.co/rest/v1/chitram_play_daily?on_conflict=day,media_key');
    assert.match(post.init.headers.Prefer, /resolution=merge-duplicates/);
    const del = calls.find((x) => x.init.method === 'DELETE');
    assert.strictEqual(del.url, 'https://abc.supabase.co/rest/v1/chitram_play_daily?day=lt.2025-09-20');
    const bytes = Buffer.byteLength(post.init.body);
    assert.ok(bytes < 20000, `payload ${bytes} bytes`);
    assert.strictEqual((await b.runOnce()).skipped, 'done', 'one push a day');
});

test('backup: missing credentials or a missing table log once and do nothing', async () => {
    const s = mem();
    const logs = []; const calls = [];
    const none = createPlayBackup({ store: () => s, fetch: async () => { calls.push(1); }, now: () => NOW,
        log: (m) => logs.push(m), credentials: () => ({}) });
    assert.strictEqual((await none.runOnce()).skipped, 'no_credentials');
    await none.runOnce();
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(logs.filter((m) => /no Supabase credentials/.test(m)).length, 1);

    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    c.record(base({ playId: 'y-session', at: NOW - DAY_MS }));
    const logs2 = []; let n = 0;
    const missing = createPlayBackup({ store: () => s, now: () => NOW, log: (m) => logs2.push(m),
        credentials: () => ({ url: 'https://abc.supabase.co', key: 'k' }), titles: { resolve: async () => new Map() },
        fetch: async () => { n++; return new Response('{"code":"PGRST205"}', { status: 404 }); } });
    assert.strictEqual((await missing.runOnce()).skipped, 'no_table');
    assert.strictEqual((await missing.runOnce()).skipped, 'no_table');
    assert.strictEqual(n, 1, 'no second request once the table is known missing');
    assert.strictEqual(logs2.filter((m) => /chitram_play_daily missing/.test(m)).length, 1);
    assert.ok(!logs2.join('\n').includes('abc.supabase.co'), 'no URL in logs');
});

// ---- retention -------------------------------------------------------------------

test('retention: the hourly metrics prune also drops play_day rows older than 30 days', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    c.record(base({ playId: 'old1-session', tmdbId: 1, at: NOW - 31 * DAY_MS }));
    c.record(base({ playId: 'new1-session', tmdbId: 2, at: NOW - 29 * DAY_MS }));
    const { createHistory } = require('../lib/metrics/history');
    createHistory({ store: s, now: () => NOW }).prune(NOW);
    assert.deepStrictEqual(rows(s).map((r) => r.tmdb_id), [2]);
});

// ---- review 2026-12-19 (docs/diagnostics/2026-12-19-review-play-analytics.md) ----

const apkEvent = (over = {}) => ({ id: `evt-${Math.random().toString(36).slice(2, 12)}`, at: NOW, kind: 'play', t: 'movie',
    tmdb: 579974, provider: 'castletv', ok: true, startupMs: 1000, waitMs: 2000, wantLang: 'Telugu', heardLangs: ['Telugu'],
    langOk: true, ...over });

test('H2: APK plays count per playId; two viewers on one CGNAT IP and title are two plays', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    const ingest = createEventIngest({ store: () => s, timer: false, log: quiet, plays: c });
    const a = parseBatch({ v: 1, app: '1.2.80', events: [apkEvent({ playId: 'aaaaaaaa11112222' })] }, { now: NOW });
    assert.strictEqual(a.items[0].event.playId, 'aaaaaaaa11112222', 'schema keeps a valid playId');
    ingest(a, { ip: '100.64.0.1' });
    ingest(parseBatch({ v: 1, app: '1.2.80', events: [apkEvent({ playId: 'bbbbbbbb11112222', provider: 'netmirror' })] }, { now: NOW }), { ip: '100.64.0.1' });
    assert.strictEqual(sum(s, 'play_ok'), 2);
    // Same session again (another source confirmed): not a new play.
    ingest(parseBatch({ v: 1, app: '1.2.80', events: [apkEvent({ playId: 'aaaaaaaa11112222', provider: 'vidrock' })] }, { now: NOW }), { ip: '100.64.0.1' });
    assert.strictEqual(sum(s, 'play_ok'), 2);
    // The legacy copy of a session play (EventQueue.kt legacyBody carries playId) counts nothing more.
    const legacy = { tmdbId: 579974, type: 'movie', season: 0, episode: 0, provider: 'castletv', ok: true, startupMs: 1000, waitMs: 2000 };
    assert.strictEqual(c.recordReport(legacy, { client: 'apk', ip: '100.64.0.1', playId: 'aaaaaaaa11112222', at: NOW }), 'same');
    assert.strictEqual(parseBatch({ v: 1, events: [apkEvent({ playId: 'bad id!' })] }, { now: NOW }).items[0].event.playId, null);
});

test('H2: without a playId the IP window is not extended by later reports; a later session counts again', () => {
    const s = mem();
    let t = NOW;
    const c = createPlayCounter({ store: () => s, now: () => t, log: quiet });
    assert.strictEqual(c.record(base({ client: 'apk', at: t })), 'ok');
    t += 20 * 60000; assert.strictEqual(c.record(base({ client: 'apk', provider: 'netmirror', at: t })), 'same');
    t += 15 * 60000; assert.strictEqual(c.record(base({ client: 'apk', at: t })), 'ok', '35 min after the first report is a new play');
    assert.strictEqual(sum(s, 'play_ok'), 2);
});

test('M1: a TMDB failure never logs the api_key', async () => {
    const s = mem();
    const logs = [];
    const key = '0123456789abcdef0123456789abcdef';
    const cache = createTitleCache({ store: () => s, now: () => NOW, log: (m) => logs.push(m), fetchDetails: async () => {
        throw new Error(`request to https://api.themoviedb.org/3/movie/1?api_key=${key}&language=en failed, reason: connect ECONNREFUSED`);
    } });
    await cache.resolve([{ type: 'movie', tmdbId: 1 }]);
    assert.strictEqual(logs.length, 1);
    assert.ok(!logs[0].includes('0123456789'), logs[0]);
    assert.match(logs[0], /api_key=\*\*\*/);
});

test('M2: counting is not skipped by the per-IP report guard; its own budget is per new session', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet, sessionsPerIpPerDay: 2 });
    const ingest = createEventIngest({ store: () => s, timer: false, log: quiet, plays: c, playGuard: { take: () => false } });
    ingest(parseBatch({ v: 1, events: [apkEvent({ playId: 'cccccccc11112222' })] }, { now: NOW }), { ip: '9.9.9.9' });
    assert.strictEqual(sum(s, 'play_ok'), 1, 'a spent report guard does not drop the count');
    assert.strictEqual(c.record(base({ ip: '9.9.9.9', playId: 'dddddddd11112222', tmdbId: 2 })), 'ok');
    assert.strictEqual(c.record(base({ ip: '9.9.9.9', playId: 'eeeeeeee11112222', tmdbId: 3 })), 'capped');
    assert.strictEqual(c.record(base({ ip: '9.9.9.9', playId: 'dddddddd11112222', tmdbId: 2, provider: 'netmirror' })), 'same',
        'an open session is never capped');
    assert.strictEqual(c.record(base({ ip: '9.9.9.9', playId: 'ffffffff11112222', tmdbId: 4, shared: true })), 'ok',
        'a request through the Vercel rewrite has the larger shared budget');
    assert.strictEqual(c.stats().capped, 1);
});

test('M3: unknown providers, bad app versions and bad playIds cannot add rows or sessions', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    c.record(base({ playId: 'gggggggg11112222', provider: 'flood-provider-1' }));
    c.record(base({ playId: 'hhhhhhhh11112222', provider: 'flood-provider-2' }));
    assert.deepStrictEqual([...new Set(rows(s).map((r) => r.provider))], ['other'], 'not in the registry: one bucket');
    c.record(base({ playId: 'iiiiiiii11112222', tmdbId: 5, client: 'apk', appVersion: 'evil-version-string' }));
    c.record(base({ playId: 'jjjjjjjj11112222', tmdbId: 6, client: 'apk', appVersion: '1.2.80' }));
    assert.deepStrictEqual(rows(s).filter((r) => r.tmdb_id === 5 || r.tmdb_id === 6).map((r) => r.app_version).sort(), ['', '1.2.80']);
    assert.strictEqual(c.record(base({ playId: 'x', tmdbId: 7, ip: '5.5.5.5' })), 'ok');
    assert.strictEqual(c.record(base({ playId: 'y', tmdbId: 7, ip: '5.5.5.5' })), 'same', 'a too-short playId falls back to the IP session');
});

test('M3: a session flood evicts finished (ok) sessions first, so an open fail is not counted twice', () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet, maxSessions: 3 });
    c.record(base({ ip: 'v', playId: 'realsession1', tmdbId: 777, provider: 'netmirror', ok: false }));
    for (let i = 0; i < 5; i++) c.record(base({ ip: 'v', playId: `flood${i}xxxxxx`, tmdbId: 9000 + i }));
    assert.strictEqual(c.record(base({ ip: 'v', playId: 'realsession1', tmdbId: 777, provider: 'vidrock' })), 'recovered');
    const r777 = rows(s).filter((r) => r.tmdb_id === 777).map((r) => `${r.provider} ok=${r.play_ok} fail=${r.play_fail}`).sort();
    assert.deepStrictEqual(r777, ['netmirror ok=0 fail=0', 'vidrock ok=1 fail=0']);
    assert.ok(c._sessions() <= 3);
});

test('M3: the row cap evicts low-value rows of over-full days first, so a flood cannot push out real history', () => {
    const s = mem();
    const row = (day, id, ok, at) => ({ row: { day, type: 'movie', tmdb_id: id, season: 0, episode: 0, provider: 'castletv',
        client: 'web', app_version: '', resolve_path: '', audio_lang: 'Telugu' }, ok, fail: 0, at });
    // Real history: 3 rows yesterday with many plays, older last_at.
    s.playsAdd([row(DAY - DAY_MS, 1, 40, NOW - DAY_MS), row(DAY - DAY_MS, 2, 30, NOW - DAY_MS), row(DAY - DAY_MS, 3, 1, NOW - DAY_MS)]);
    // Flood today: 10 single-play rows, all newer.
    for (let i = 0; i < 10; i++) s.playsAdd([row(DAY, 100 + i, 1, NOW + i)]);
    s.playsPrune(DAY - 30 * DAY_MS, 6, 3); // maxRows 6, at most 3 rows a day
    const ids = rows(s).map((r) => r.tmdb_id);
    assert.ok(ids.includes(1) && ids.includes(2) && ids.includes(3), `real history kept: ${ids}`);
    assert.ok(rows(s).length <= 6);
});

test('M4: the play tables exist even when the store was migrated with a different migration order', () => {
    const Database = require('better-sqlite3');
    const f = tmpFile();
    const db = new Database(f);
    // A DB that recorded every migration index but never got the play tables.
    for (let v = 0; v < MIGRATIONS.length - 1; v++) db.exec(MIGRATIONS[v]);
    db.pragma(`user_version = ${MIGRATIONS.length}`);
    db.close();
    const s = openStore(f);
    s.playsAdd([{ row: { day: DAY, type: 'movie', tmdb_id: 1, provider: 'castletv', client: 'web' }, ok: 1, fail: 0, at: NOW }]);
    assert.strictEqual(s.playsCount(), 1);
});

test('M5 + L7: backup re-pushes the last 7 finished days each day, sends updated_at, never nulls a title', async () => {
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    for (let d = 1; d <= 9; d++) c.record(base({ playId: `day${d}-session`, tmdbId: d, at: NOW - d * DAY_MS }));
    const posts = [];
    let fail = true;
    const fetch = async (url, init) => {
        if (init.method === 'POST') { posts.push(JSON.parse(init.body)); if (fail) return new Response(null, { status: 503 }); }
        return new Response(null, { status: 201 });
    };
    const b = createPlayBackup({ store: () => s, fetch, now: () => NOW, log: quiet,
        credentials: () => ({ url: 'https://abc.supabase.co', key: 'k' }),
        titles: { resolve: async (list) => new Map(list.filter((t) => t.tmdbId % 2).map((t) => [`${t.type}:${t.tmdbId}`, { title: `T${t.tmdbId}` }])) } });
    assert.ok((await b.runOnce()).error, 'a failed push is retried on the next run');
    fail = false; posts.length = 0;
    const r = await b.runOnce();
    const days = [...new Set(posts.flat().map((x) => x.day))].sort();
    assert.strictEqual(days.length, 7, `days ${days}`);
    assert.strictEqual(days[0], new Date(DAY - 7 * DAY_MS).toISOString().slice(0, 10));
    assert.strictEqual(r.rows, 7);
    assert.ok(posts.flat().every((x) => typeof x.updated_at === 'string'));
    assert.ok(posts.flat().every((x) => !('title' in x) || x.title !== null), 'a missing title is left out, not sent as null');
    assert.strictEqual((await b.runOnce()).skipped, 'done');
});

test('L1 + 3b: the play language is the one heard: the wanted, then the preferred, then the first heard', () => {
    assert.strictEqual(langOfEvent({ wantLang: null, langOk: null, heardLangs: ['Hindi', 'Telugu'] }), 'Telugu');
    assert.strictEqual(langOfEvent({ wantLang: 'Tamil', langOk: false, heardLangs: ['Hindi', 'Telugu'] }), 'Telugu');
    assert.strictEqual(langOfEvent({ wantLang: 'Telugu', langOk: null, heardLangs: ['Hindi'] }), 'Hindi', 'heard tracks win over the request');
    assert.strictEqual(langOfEvent({ wantLang: 'Hindi', langOk: true, heardLangs: ['Telugu', 'Hindi'] }), 'Hindi');
    assert.strictEqual(langOfEvent({ wantLang: 'Telugu', langOk: false, heardLangs: [] }), '');
    // Web: a report that says the language is missing records no language.
    const s = mem();
    const c = createPlayCounter({ store: () => s, now: () => NOW, log: quiet });
    const r = { tmdbId: 11, type: 'movie', provider: 'castletv', ok: true, audioLang: 'Telugu', langOk: null };
    c.recordReport(r, { client: 'web', ip: 'w', playId: 'web1-session', prefOk: false });
    c.recordReport({ ...r, tmdbId: 12, langOk: false }, { client: 'web', ip: 'w', playId: 'web2-session' });
    c.recordReport({ ...r, tmdbId: 13 }, { client: 'web', ip: 'w', playId: 'web3-session', prefOk: true });
    assert.deepStrictEqual(rows(s).sort((a, b) => a.tmdb_id - b.tmdb_id).map((x) => x.audio_lang), ['', '', 'Telugu']);
});

test('L2 + L3: Telugu share divides by plays with a known language; since is the real start', () => {
    const at = NOW;
    const r = (lang, ok) => ({ day: DAY, type: 'movie', tmdb_id: 1, season: 0, episode: 0, provider: 'castletv', client: 'web',
        app_version: '', resolve_path: '', audio_lang: lang, play_ok: ok, play_fail: 0, last_at: at });
    const out = playsReport({ rows: [r('Telugu', 2), r('Hindi', 2), r('', 6)], range: '24h', at });
    assert.strictEqual(out.totals.teluguShare, 0.5);
    assert.strictEqual(out.totals.knownLangPlays, 4);
    assert.strictEqual(out.since, DAY - DAY_MS, 'rows are per UTC day: the range starts at the first day it reads');
});

test('L4: expired sessions are swept without waiting for the map to fill', () => {
    const s = mem();
    let t = NOW;
    const c = createPlayCounter({ store: () => s, now: () => t, log: quiet });
    c.record(base({ client: 'apk', ip: '2.2.2.2', at: t }));
    t += 48 * 3600e3;
    c.record(base({ client: 'apk', ip: '3.3.3.3', tmdbId: 2, at: t }));
    assert.strictEqual(c._sessions(), 1);
});

test('L6: a failing plays prune does not skip the metrics prune', () => {
    const { createHistory } = require('../lib/metrics/history');
    let metrics = 0;
    const s = { metricsHistory: true, playsHistory: true, playsPrune: () => { throw new Error('boom'); },
        metricsPrune: () => { metrics++; return 3; } };
    const h = createHistory({ store: s, now: () => NOW });
    h.prune(NOW);
    assert.strictEqual(metrics, 1);
});
