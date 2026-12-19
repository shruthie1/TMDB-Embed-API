const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { openStore } = require('../utils/store');
const { createRowsSignal, buildRowsSignal, langCode, ASK_DAYS, PLAY_DAYS, TTL_MS } = require('../lib/rowsSignal');
const { registerRowsSignalRoute } = require('../routes/rowsSignal');

const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 19, 12);
const dayStart = (t) => Math.floor(t / DAY) * DAY;

/** A real SQLite store on disk, read back through a separate read-only handle. */
function fixture(fill) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rows-signal-'));
    const file = path.join(dir, 'store.sqlite');
    const store = openStore(file);
    fill(store);
    store.close();
    const Database = require('better-sqlite3');
    return { file, open: () => new Database(file, { readonly: true, fileMustExist: true }) };
}

test('langCode maps names and codes to the TMDB code and keeps an unknown name', () => {
    assert.equal(langCode('Telugu'), 'te');
    assert.equal(langCode('tel'), 'te');
    assert.equal(langCode('TA'), 'ta');
    assert.equal(langCode('English'), 'en');
    assert.equal(langCode('Marathi'), 'mr');
    assert.equal(langCode('Klingon'), 'Klingon');
    assert.equal(langCode(''), null);
    assert.equal(langCode(null), null);
    // L8: qualifiers and track words map to the code, as the stream schema reads track names.
    assert.equal(langCode('Telugu (Original)'), 'te');
    assert.equal(langCode('Hindi AAC 5.1'), 'hi');
    // Two languages or an unknown word: kept as named, never dropped or guessed.
    assert.equal(langCode('Telugu-Hindi'), 'Telugu-hindi');
});

/** play_day ops for lib/plays/storeSection.js: one row per day/title/provider/client/language. */
const play = (tmdbId, lang, ok, fail, { type = 'movie', provider = 'p', client = 'web', day = dayStart(NOW), at = NOW } = {}) =>
    ({ row: { day, type, tmdb_id: tmdbId, season: type === 'tv' ? 1 : 0, episode: type === 'tv' ? 1 : 0,
        provider, client, audio_lang: lang }, ok, fail, at });

test('per title: 7-day asks and the languages that played well, nothing private', () => {
    const { open } = fixture((s) => {
        s.requestTitlesAdd([
            { day: dayStart(NOW), title: 'movie:100:0:0', hits: 3 },
            { day: dayStart(NOW) - 6 * DAY, title: 'movie:100::', hits: 2 },
            { day: dayStart(NOW) - 8 * DAY, title: 'movie:100::', hits: 50 }, // older than 7 days
            { day: dayStart(NOW), title: 'series:200:1:2', hits: 1 },
            { day: dayStart(NOW), title: 'series:200:1:3', hits: 4 },
            { day: dayStart(NOW), title: 'movie:300::', hits: 1 },
        ]);
        s.playsAdd([
            play(100, 'Telugu', 2, 0, { provider: 'netmirror', client: 'apk' }),
            play(100, 'Hindi', 1, 0, { provider: 'castle' }),
            play(500, 'Telugu', 0, 1),                                  // failed play: not a success
            play(600, 'ta', 1, 0, { type: 'tv' }),
            play(700, '', 3, 0),                                        // unknown language: no label
            play(800, 'Telugu', 1, 0, { day: dayStart(NOW) - 14 * DAY }), // older than 14 days
        ]);
    });
    const sig = buildRowsSignal(open(), NOW);
    assert.equal(sig.available, true);
    assert.deepEqual(sig.windows, { asksDays: ASK_DAYS, playsDays: PLAY_DAYS });
    const m100 = sig.titles.find((t) => t.type === 'movie' && t.id === 100);
    assert.deepEqual(m100, { type: 'movie', id: 100, asks: 5, okLangs: ['te', 'hi'] });
    assert.equal(sig.titles.some((t) => t.id === 500), false, 'failed play is not a success');
    assert.deepEqual(sig.titles.find((t) => t.id === 600), { type: 'tv', id: 600, asks: 0, okLangs: ['ta'] });
    assert.equal(sig.titles.some((t) => t.id === 700), false, 'no language, nothing to lift');
    assert.equal(sig.titles.some((t) => t.id === 800), false, 'outside the 14-day window');
    assert.deepEqual(sig.titles.find((t) => t.id === 200), { type: 'tv', id: 200, asks: 5, okLangs: [] });
    const text = JSON.stringify(sig);
    for (const leak of ['netmirror', 'castle', 'apk', 'provider', 'client']) {
        assert.equal(text.includes(leak), false, `leaks ${leak}`);
    }
});

test('M3: a later play in another language does not erase the first one (counts, not a last-write column)', () => {
    const { open } = fixture((s) => s.playsAdd([
        play(100, 'Telugu', 1, 0, { at: NOW - 1000 }),
        play(100, 'Russian', 1, 0, { at: NOW }),
    ]));
    const t = buildRowsSignal(open(), NOW).titles.find((x) => x.id === 100);
    assert.deepEqual(t.okLangs.slice().sort(), ['ru', 'te']);
});

test('M3: a language counts only when its ok sessions are at least its failed ones', () => {
    const { open } = fixture((s) => s.playsAdd([
        play(1, 'Telugu', 1, 2),                      // mostly failing: not "played well"
        play(2, 'Telugu', 2, 2),                      // half: counts
        play(3, 'Telugu', 1, 0, { provider: 'a' }),   // summed across providers and days
        play(3, 'Telugu', 0, 1, { provider: 'b', day: dayStart(NOW) - DAY }),
        play(3, 'Hindi', 0, 3, { provider: 'b' }),
    ]));
    const titles = buildRowsSignal(open(), NOW).titles;
    assert.equal(titles.some((t) => t.id === 1), false);
    assert.deepEqual(titles.find((t) => t.id === 2).okLangs, ['te']);
    assert.deepEqual(titles.find((t) => t.id === 3).okLangs, ['te']);
});

test('M3: a store without play_day (fresh DB) gives no languages and no error', () => {
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    db.exec('create table request_title_day (day integer, title text, hits integer)');
    db.prepare('insert into request_title_day values (?,?,?)').run(dayStart(NOW), 'movie:9::', 4);
    const sig = buildRowsSignal(db, NOW);
    assert.equal(sig.available, true);
    assert.deepEqual(sig.titles, [{ type: 'movie', id: 9, asks: 4, okLangs: [] }]);
});

test('L6: the cap keeps titles that played well even with few asks', () => {
    const { open } = fixture((s) => {
        s.requestTitlesAdd(Array.from({ length: 30 }, (_, i) => ({ day: dayStart(NOW), title: `movie:${i + 1}::`, hits: i + 2 })));
        s.requestTitlesAdd([{ day: dayStart(NOW), title: 'movie:99::', hits: 1 }]);
        s.playsAdd([play(99, 'Telugu', 1, 0)]);
    });
    const sig = buildRowsSignal(open(), NOW, { cap: 10 });
    assert.equal(sig.titles.length, 10);
    assert.deepEqual(sig.titles.find((t) => t.id === 99), { type: 'movie', id: 99, asks: 1, okLangs: ['te'] });
});

test('caps the list and ranks by asks', () => {
    const { open } = fixture((s) => {
        s.requestTitlesAdd(Array.from({ length: 30 }, (_, i) => ({ day: dayStart(NOW), title: `movie:${i + 1}::`, hits: i + 1 })));
    });
    const sig = buildRowsSignal(open(), NOW, { cap: 10 });
    assert.equal(sig.titles.length, 10);
    assert.equal(sig.titles[0].id, 30);
    assert.equal(sig.titles[9].id, 21);
});

test('rebuilds at most every 10 minutes; a missing store answers unavailable', () => {
    let opens = 0;
    let clock = NOW;
    const { open } = fixture((s) => s.requestTitlesAdd([{ day: dayStart(NOW), title: 'movie:1::', hits: 1 }]));
    const db = open();
    // Count builds: each build prepares its two queries once.
    const counted = { prepare: (sql) => { if (/request_title_day/.test(sql)) opens++; return db.prepare(sql); } };
    const sig = createRowsSignal({ openDb: () => counted, now: () => clock });
    sig.get(); sig.get();
    clock += TTL_MS - 1; sig.get();
    assert.equal(opens, 1);
    clock += 2; sig.get();
    assert.equal(opens, 2);

    const none = createRowsSignal({ openDb: () => null, now: () => clock });
    assert.deepEqual(none.get(), { v: 1, available: false, builtAt: clock,
        windows: { asksDays: ASK_DAYS, playsDays: PLAY_DAYS }, titles: [] });
    const broken = createRowsSignal({ openDb: () => { throw new Error('no such table'); }, now: () => clock });
    assert.equal(broken.get().available, false);
});

test('GET /api/rows-signal is public, cacheable and never calls a provider', async () => {
    const app = express();
    const body = { v: 1, available: true, builtAt: NOW, windows: { asksDays: 7, playsDays: 14 },
        titles: [{ type: 'movie', id: 1, asks: 2, okLangs: ['te'] }] };
    registerRowsSignalRoute(app, { signal: { get: () => body } });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
        const r = await fetch(`http://127.0.0.1:${server.address().port}/api/rows-signal`);
        assert.equal(r.status, 200);
        assert.match(r.headers.get('cache-control'), /public/);
        assert.match(r.headers.get('cache-control'), /max-age=\d+/);
        assert.deepEqual(await r.json(), body);
    } finally { server.close(); }
});

test('L11: an unavailable signal is not cached by a CDN', async () => {
    const app = express();
    registerRowsSignalRoute(app, { signal: { get: () => ({ v: 1, available: false, builtAt: NOW, titles: [] }) } });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
        const r = await fetch(`http://127.0.0.1:${server.address().port}/api/rows-signal`);
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('cache-control'), 'no-store');
    } finally { server.close(); }
});

test('apiServer registers the route', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'apiServer.js'), 'utf8');
    assert.match(src, /registerRowsSignalRoute\(app/);
});
