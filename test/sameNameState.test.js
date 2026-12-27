'use strict';
// Same-name lookup state on /api/streams (docs/api/streams.md "sameNameState").
//
// Leo 949229 (TMDB 163 min): the right film is 9688 s; a 6407 s Telugu file is
// Netflix's animated Leo (102 min). Review 2026-12-26 (engine2c F1): when the
// same-name lookup was late or failed, the answer carried neither
// sameNameFilm nor lengthSuspect, and web and app played the 6407 s file as a
// "Shorter version". Agreed rule: 0.6 to 0.82 plays with a note only when no
// film with the same name exists. Rows come from a code server (castletv) and
// from a real engine 2 record run (providers/types/json-source.js).
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const row = (provider, lang, durationSec, name) => ({ provider, name: provider, title: `${provider} ${name}`, quality: '720p',
    url: `https://cdn.example/${provider}/${name}.mp4?sig=${Math.random()}`, container: 'mp4',
    languages: lang ? [lang] : [], ...(durationSec ? { durationSec } : {}) });

// Engine 2: a real record run, as in review probe p1-leo.js.
const J = require('../providers/types/json-source');
const { mp4Head } = require('./fixtures/json-source/scenarios');
const engineRec = { id: 'enginetwo', label: 'Engine Two', type: 'json-source', state: 'on', hostRoutes: [],
    source: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.t.example',
        requests: [{ name: 'get', url: '{base}/f/{tmdb}' }], pick: { item: '', titleId: 'id' }, output: 'files',
        fields: { list: 'files', url: 'url', language: 'lang' } } };
async function engineRows(tmdbId, sec, runtimeMin) {
    const read = async (url, o = {}) => {
        if (o.bytes) return { status: 206, bytes: mp4Head(sec), url };
        return { status: 200, text: JSON.stringify({ id: String(tmdbId), files: [{ url: `https://cdn.t.example/${tmdbId}-${sec}.mp4`, lang: 'Telugu' }] }), url };
    };
    const deps = { read, secret: () => null, runtimeMinutes: async () => runtimeMin, cachedTags: () => null, probeLater: () => {},
        now: () => Date.now(), imdbOf: async () => null };
    return J.create(engineRec, { deps, trial: true }).resolveTitle(String(tmdbId), 'movie');
}

const plan = {};
const NAMES = ['castletv', 'enginetwo', 'multimovies'];
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true,
    fetch: async (ctx) => { const f = plan[ctx.tmdbId] && plan[ctx.tmdbId][name]; return f ? f() : []; },
}]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/republish.js', { registerCastleDemuxRoutes: () => {}, buildCastleDemuxEntry: async () => null });
const realVerify = require('../lib/media/segmentVerify');
stub('lib/media/segmentVerify.js', { ...realVerify, verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
process.env.PRIMARY_PROVIDERS = 'castletv';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
process.env.EARLY_ANSWER_FLOOR_MS = '300';
process.env.FIRST_ANSWER_GRACE_MS = '100';
process.env.REQUEST_BUDGET_MS = '3000';
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt15654328' });

// TMDB through filmIdentity's seam. Each "Leo" id has its own lookup timing.
const fi = require('../lib/media/filmIdentity');
const LEO = { title: 'Leo', original_title: 'லியோ', release_date: '2023-09-18', runtime: 163 };
const IDS = {
    949229: 'finished', // the lookup settles before the providers answer
    949250: 'late',     // settles 1200 ms in: after the answer is otherwise ready, inside the budget
    949251: 'hangs',    // never settles
    949252: 'fails',    // TMDB 503
};
const UNIQUE = { title: 'Naa Wife Missing', original_title: 'నా వైఫ్ మిస్సింగ్', release_date: '2026-10-22', runtime: 138 };
const MOVIES = {
    1075794: { title: 'Leo', original_title: 'Leo', release_date: '2023-11-17', runtime: 102 },
    1793054: UNIQUE, // unique name, lookup late (900 ms)
};
fi._setDeps({
    details: async (type, id) => {
        const how = IDS[id];
        if (how === 'hangs') return new Promise(() => {});
        if (how === 'fails') throw new Error('TMDB request failed 503');
        if (how === 'late') { await sleep(1200); return LEO; }
        if (how === 'finished') return LEO;
        if (String(id) === '1793054') { await sleep(900); return UNIQUE; }
        return MOVIES[id];
    },
    search: async (q, year) => [
        ...(q === 'Leo' && (!year || year === 2023) ? [{ id: 1075794, title: 'Leo', original_title: 'Leo', release_date: '2023-11-17' }] : []),
        ...(q === 'Naa Wife Missing' && (!year || year === 2026) ? [{ id: 1793054, title: UNIQUE.title, original_title: UNIQUE.original_title, release_date: UNIQUE.release_date }] : []),
    ],
});

// Every Leo id: a Castle (code server) Telugu file and an engine 2 Telugu
// file of the animated Leo (6407 s), and the right film's Telugu file.
const leoPlan = (id) => ({
    castletv: () => [row('castletv', 'Telugu', 6407, `castle-te-${id}`)],
    enginetwo: () => engineRows(id, 6407, 163),
    multimovies: async () => { await sleep(150); return [row('multimovies', 'Telugu', 9690, `mm-te-${id}`)]; },
});
for (const id of Object.keys(IDS)) plan[id] = leoPlan(id);
// Unique name: every copy is 99.4 of 138 min (a real shorter version).
plan[1793054] = {
    castletv: () => [row('castletv', 'Telugu', 5964, 'nwm-castle-te')],
    enginetwo: () => engineRows(1793054, 5964, 138),
};

const app = require('../apiServer');
let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const lines = [];
const log = console.log;
console.log = (...a) => { lines.push(a.join(' ')); log(...a); };
const get = async (id, q = '') => {
    const t0 = Date.now();
    const d = await (await fetch(`${base}/api/streams/movie/${id}${q}`)).json();
    return { d, ms: Date.now() - t0 };
};
const byProvider = (d, p) => d.streams.find((s) => String(s.provider).toLowerCase() === p);

// The players' rule, as web runtimeCheck.lengthVerdict and APK PlayPolicy.lengthVerdict:
// old apps (1.2.107, 1.2.108) read only `sameNameFilm`.
const oldAppVerdict = (d, runtimeMin, sec) => {
    const min = sec / 60;
    if (min >= runtimeMin * 0.82) return 'ok';
    if (d.sameNameFilm === true) return 'mismatch';
    return min >= Math.min(40, runtimeMin * 0.6) && min >= runtimeMin * 0.6 ? 'shorter' : 'mismatch';
};

function rowsKept(d, id) {
    const castle = byProvider(d, 'castletv');
    const engine = byProvider(d, 'enginetwo');
    assert.ok(castle && engine, `both short rows kept for ${id}: ${JSON.stringify(d.streams.map((s) => s.provider))}`);
    for (const s of [castle, engine]) {
        assert.deepStrictEqual(s.languages, ['Telugu'], `${s.provider} keeps its language`);
        assert.strictEqual(s.durationSec, 6407, `${s.provider} keeps its length`);
    }
    assert.ok(byProvider(d, 'multimovies'), 'the right film is kept');
    return { castle, engine };
}

test('finished lookup: found, both short rows flagged, old apps strict', async () => {
    const { d } = await get(949229);
    const { castle, engine } = rowsKept(d, 949229);
    assert.strictEqual(d.sameNameFilm, true);
    assert.strictEqual(d.sameNameState, 'found');
    assert.strictEqual(castle.lengthSuspect, true);
    assert.strictEqual(engine.lengthSuspect, true);
    assert.strictEqual(oldAppVerdict(d, 163, 6407), 'mismatch');
});

test('late lookup: the answer waits for it inside the budget, then flags as when finished', async () => {
    const { d, ms } = await get(949250);
    const { castle, engine } = rowsKept(d, 949250);
    assert.strictEqual(castle.lengthSuspect, true, 'code server row flagged');
    assert.strictEqual(engine.lengthSuspect, true, 'engine 2 row flagged');
    assert.strictEqual(d.sameNameFilm, true);
    assert.strictEqual(d.sameNameState, 'found');
    assert.ok(ms >= 1150 && ms < 3000, `answer at ${ms} ms`);
    const w = lines.find((l) => /\[same-name\] waited \d+ms tmdbId=949250 state=found/.test(l));
    assert.ok(w, 'the wait is logged');
    log(`MEASURE late lookup: answer ${ms} ms; ${w}`);
});

test('lookup still running at the budget: answer marked pending, old apps strict, rows kept with their language', async () => {
    const { d, ms } = await get(949251);
    rowsKept(d, 949251);
    assert.strictEqual(oldAppVerdict(d, 163, 6407), 'mismatch', 'old apps must not play it as shorter');
    assert.strictEqual(d.sameNameFilm, true, 'old apps read only sameNameFilm: strict until no namesake is known');
    assert.strictEqual(d.sameNameState, 'pending');
    assert.strictEqual(oldAppVerdict(d, 163, 9690), 'ok', 'the right film still plays');
    assert.ok(ms < 3600, `answer bounded by the request budget: ${ms} ms`);
    log(`MEASURE hung lookup: answer ${ms} ms (REQUEST_BUDGET_MS 3000)`);
    // Memo or a repeat: still pending, never 'none', and it does not wait the budget again.
    const again = await get(949251);
    assert.strictEqual(again.d.sameNameState, 'pending');
    assert.strictEqual(again.d.sameNameFilm, true);
    assert.ok(again.ms < 1000, `a repeat does not wait for the same hung run: ${again.ms} ms`);
});

test('failed lookup: answer marked failed, old apps strict, rows kept; a repeat stays failed', async () => {
    const { d } = await get(949252);
    rowsKept(d, 949252);
    assert.strictEqual(oldAppVerdict(d, 163, 6407), 'mismatch', 'old apps must not play it as shorter');
    assert.strictEqual(d.sameNameFilm, true);
    assert.strictEqual(d.sameNameState, 'failed');
    const again = await get(949252);
    assert.strictEqual(again.d.sameNameState, 'failed');
    assert.strictEqual(again.d.sameNameFilm, true);
});

test('unique name, late lookup: waits, says none, the shorter copies still play as a shorter version', async () => {
    const { d, ms } = await get(1793054);
    assert.strictEqual(d.sameNameState, 'none');
    assert.strictEqual('sameNameFilm' in d, false);
    const castle = byProvider(d, 'castletv');
    const engine = byProvider(d, 'enginetwo');
    for (const s of [castle, engine]) {
        assert.ok(s, 'kept');
        assert.deepStrictEqual(s.languages, ['Telugu']);
        assert.strictEqual(s.durationSec, 5964);
        assert.strictEqual(s.lengthSuspect, undefined);
    }
    assert.strictEqual(oldAppVerdict(d, 138, 5964), 'shorter');
    log(`MEASURE unique late lookup (900 ms): answer ${ms} ms`);
    const memo = await get(1793054);
    assert.strictEqual(memo.d.cached, true);
    assert.strictEqual(memo.d.sameNameState, 'none');
    assert.strictEqual('sameNameFilm' in memo.d, false);
});

// Review 2026-12-26 (combine): a refusal made only because the state is
// pending or failed is no proof against the row. A "runtime mismatch" report
// in the shorter band (0.6 to 0.82) sank the row for every viewer
// (lib/pipeline/rank.js runtimeBad). Apps 1.2.107/1.2.108 send that same text.
const { getStore } = require('../utils/store');
const { openStore } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');
const report = (tmdbId, reason, type = 'movie') => fetch(`${base}/api/playback-report`, { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tmdbId, type, provider: 'enginetwo', ok: false, reason, mediaIdentity: `id-${tmdbId}-${reason.length}` }) }).then((r) => r.json());
const fails = (tmdbId, type = 'movie') => getStore().sourceStatsFor({ tmdbId, type, season: null, episode: null })
    .filter((r) => r.provider === 'enginetwo' && r.play_fails > 0).length;

test('a shorter-band mismatch report while pending or failed is not stored; found, below 0.6 and episodes still are', async () => {
    assert.strictEqual(fails(949251), 0);
    await report(949251, 'runtime mismatch (107m vs 163m)'); // pending
    await report(949252, 'runtime mismatch (107m vs 163m)'); // failed
    assert.strictEqual(fails(949251), 0, 'pending: no fail stored');
    assert.strictEqual(fails(949252), 0, 'failed: no fail stored');
    await report(949229, 'runtime mismatch (107m vs 163m)'); // found: the namesake
    assert.strictEqual(fails(949229), 1, 'found: proof, stored');
    await report(949251, 'runtime mismatch (10m vs 163m)'); // below 0.6: a wrong file in any state
    assert.strictEqual(fails(949251), 1, 'below 0.6: stored');
    await report(949252, 'playback error HTTP 403'); // not a length refusal
    assert.strictEqual(fails(949252), 1, 'other failures: stored');
    await report(949253, 'runtime mismatch (35m vs 50m)', 'tv');
    assert.strictEqual(fails(949253, 'tv'), 1, 'episodes keep one level: stored');
});

test('the events route (app 1.2.108 and later) follows the same rule', () => {
    const s = openStore(':memory:');
    const NOW = Date.now();
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: () => {}, timer: false, knownProvider: () => true });
    const ev = (id, tmdb, reason) => ({ id, at: NOW - 1000, kind: 'play', t: 'movie', tmdb, provider: 'enginetwo', identity: `i-${id}`, ok: false, reason });
    ingest(parseBatch({ v: 1, app: '1.2.108', dev: 'phone', events: [
        ev('evt-same-0001', 949252, 'runtime mismatch (107m vs 163m)'),
        ev('evt-same-0002', 949229, 'runtime mismatch (107m vs 163m)'),
    ] }, { now: NOW }), { ip: '2.2.2.2' });
    const failed = (tmdbId) => s.sourceStatsFor({ tmdbId, type: 'movie', season: null, episode: null }).filter((r) => r.play_fails > 0).length;
    assert.strictEqual(failed(949252), 0, 'failed state: not stored');
    assert.strictEqual(failed(949229), 1, 'found: stored');
});

// A cached (memo) answer must not hold the viewer for the whole budget when
// the lookup has to run again (a failed entry expired after 10 min, TMDB slow).
test('memo hit with a lookup to run again: waits at most SAME_NAME_MEMO_WAIT_MS, then goes out pending', async () => {
    plan[949260] = leoPlan(949260);
    IDS[949260] = 'finished';
    await get(949260); // memo stored, lookup settled
    // The lookup entry is gone (as after FAIL_TTL or an eviction) and TMDB is now slow.
    IDS[949260] = 'late';
    fi._setDeps(fi._deps());
    const { d, ms } = await get(949260);
    assert.strictEqual(d.cached, true);
    assert.strictEqual(d.sameNameState, 'pending');
    assert.strictEqual(d.sameNameFilm, true);
    assert.ok(ms < 800, `memo answer at ${ms} ms`);
    log(`MEASURE memo hit, slow lookup: answer ${ms} ms`);
});
