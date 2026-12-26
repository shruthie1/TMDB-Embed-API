'use strict';
require('./helpers/netmirrorOnServer'); // NetMirror as a server fan-out member (app only since 2026-12-26)
// Route level: same-name films over /api/streams (docs/api/streams.md).
//
// Leo 949229 shape, measured 2026-12-24 before the Castle fix: Castle's
// Telugu file and VidBolt's Telugu mp4 were Netflix's animated Leo (6407 s,
// frames checked by eye); VidBolt's Kannada mp4 (9686.8 s) and showsst
// (9694.7 s) were Vijay's Leo. TMDB lists another "Leo" of 2023 (1075794,
// 102 min). Naa Wife Missing 1793054 (138 min): every copy is 99.4 min and
// TMDB has no other film of that name - its Telugu rows stay on top.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const row = (provider, lang, durationSec, name) => ({ provider, name: provider, title: `${provider} ${name || lang}`, quality: '720p',
    url: `https://cdn.example/${provider}/${name || lang}.mp4?sig=${Math.random()}`, container: 'mp4',
    languages: lang ? [lang] : [], ...(durationSec ? { durationSec } : {}) });

const plan = {};
const calls = { netmirror: [] };
const NAMES = ['castletv', 'netmirror', 'multimovies', 'showsst'];
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true,
    fetch: async (ctx) => {
        if (name === 'netmirror') calls.netmirror.push(String(ctx.tmdbId));
        const f = plan[ctx.tmdbId] && plan[ctx.tmdbId][name];
        return f ? f() : [];
    },
}]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    PROVIDER_DEADLINE_MS: 20000,
});
// Castle's demux needs real playlists; here it offers the Castle rows'
// languages, as it does live, and the length of the file it read (the real
// one reads it from that file's playlist, lib/media/republish.js).
stub('lib/media/republish.js', {
    registerCastleDemuxRoutes: () => {},
    buildCastleDemuxEntry: async (rows) => (rows && rows.length
        ? { provider: 'CastleTV', name: 'CastleTV [Telugu]', language: 'Telugu', quality: '720p',
            ...(rows[0].durationSec ? { durationSec: rows[0].durationSec, durationSource: 'hls-playlist' } : {}),
            url: `http://127.0.0.1:1/castle-demux/${Math.random()}/master.m3u8` } : null),
});
const realVerify = require('../lib/media/segmentVerify');
// The last-known-good check (lib/mmhub/lastKnownGood.js) of the lkg-* files answers ok without the network.
stub('lib/media/segmentVerify.js', { ...realVerify, verifyTopStreams: async (s) => s, prewarmTopStreams: () => [],
    cachedVerify: async (r, o) => (/\/lkg-/.test(String(r && r.url)) ? { ok: true } : realVerify.cachedVerify(r, o)) });
process.env.PRIMARY_PROVIDERS = 'castletv';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
process.env.EARLY_ANSWER_FLOOR_MS = '300';
process.env.FIRST_ANSWER_GRACE_MS = '100';
process.env.REQUEST_BUDGET_MS = '6000';
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt15654328' });

// TMDB through filmIdentity's seam (no network under node --test).
const fi = require('../lib/media/filmIdentity');
const MOVIES = {
    949229: { title: 'Leo', original_title: 'லியோ', release_date: '2023-09-18', runtime: 163 },
    1075794: { title: 'Leo', original_title: 'Leo', release_date: '2023-11-17', runtime: 102 },
    1793054: { title: 'Naa Wife Missing', original_title: 'నా వైఫ్ మిస్సింగ్', release_date: '2026-10-22', runtime: 138 },
    949230: { title: 'Leo Late', original_title: 'Leo Late', release_date: '2023-09-18', runtime: 163 },
    949231: { title: 'Leo Down', original_title: 'Leo Down', release_date: '2023-09-18', runtime: 163 },
    // A same-year namesake (60 min) that a 99.4-min cut does not fit.
    1793060: { title: 'Cut Film', original_title: 'Cut Film', release_date: '2026-10-22', runtime: 138 },
    1793061: { title: 'Cut Film', original_title: 'Cut Film', release_date: '2026-05-01', runtime: 60 },
    // Length order inside a language group (no namesake): Krack's Castle
    // Telugu file is 6150 s of 154 min; Maharaja had a 600.7 s fragment at #1.
    784572: { title: 'Krack', original_title: 'Krack', release_date: '2021-01-09', runtime: 154 },
    1118224: { title: 'Maharaja', original_title: 'Maharaja', release_date: '2024-06-14', runtime: 141 },
    // Kalki 610096 (te 2019, 142 min): Castle's only 2019 "Kalki" says
    // firstLanguage Malayalam and is the Malayalam Kalki 619593 (frames,
    // 2026-12-24); vidrock and VidBolt serve the same 8342.2 s file.
    // Directors (TMDB credits, 2026-12-24): Prasanth Varma 1967161, Praveen Prabharam 2375315.
    610096: { title: 'Kalki', original_title: 'కల్కి', release_date: '2019-06-28', runtime: 142, original_language: 'te', credits: { crew: [{ id: 1967161, job: 'Director' }] } },
    // Last-known-good copy of a measured file (review 2026-12-24).
    949240: { title: 'Lkg Leo', original_title: 'Lkg Leo', release_date: '2023-09-18', runtime: 163 },
    949241: { title: 'Lkg Leo', original_title: 'Lkg Leo', release_date: '2023-11-17', runtime: 102 },
    619593: { title: 'Kalki', original_title: 'കൽക്കി', release_date: '2019-08-08', runtime: 152, original_language: 'ml', credits: { crew: [{ id: 2375315, job: 'Director' }] } },
};
fi._setDeps({
    details: async (type, id) => {
        if (String(id) === '949230') return new Promise(() => {}); // never answers
        if (String(id) === '949231') throw new Error('TMDB request failed 503');
        return MOVIES[id];
    },
    search: async (q, year) => Object.entries(MOVIES)
        .filter(([, m]) => (m.title === q || m.original_title === q) && (!year || m.release_date.startsWith(String(year))))
        .map(([id, m]) => ({ id: Number(id), title: m.title, original_title: m.original_title, release_date: m.release_date, original_language: m.original_language })),
});

const leoPlan = () => ({
    castletv: () => [row('castletv', 'Telugu', 6407, 'castle-te'), row('castletv', 'Hindi', 6407, 'castle-hi')],
    multimovies: async () => { await sleep(1200); return [row('multimovies', 'Telugu', 6407.4, 'mm-te-animated'),
        row('multimovies', 'Telugu', 9690, 'mm-te-right'), row('multimovies', 'Kannada', 9686.8, 'mm-kn')]; },
    showsst: async () => { await sleep(50); return [row('showsst', null, 9694.7, 'showsst')]; },
});
plan[949229] = leoPlan();
plan[949230] = leoPlan();
plan[949231] = leoPlan();
plan[1793060] = {
    castletv: () => [row('castletv', 'Telugu', 5964, 'cut-castle-te')],
    multimovies: async () => { await sleep(100); return [row('multimovies', 'Telugu', 5964, 'cut-mm-te'), row('multimovies', 'Hindi', 8300, 'cut-mm-hi')]; },
};
plan[1793054] = {
    castletv: () => [row('castletv', 'Telugu', 5964, 'castle-te')],
    multimovies: async () => { await sleep(100); return [row('multimovies', 'Telugu', 5964, 'mm-te'), row('multimovies', 'Hindi', 8300, 'mm-hi')]; },
    showsst: async () => [row('showsst', 'English', null, 'showsst')],
};

plan[784572] = {
    castletv: () => [row('castletv', 'Telugu', 6150, 'krack-castle-te')],
    multimovies: async () => { await sleep(100); return [row('multimovies', 'Telugu', null, 'krack-mm-te-unknown'),
        row('multimovies', 'Telugu', 9051.6, 'krack-mm-te'), row('multimovies', 'Hindi', 9120.5, 'krack-mm-hi')]; },
};
plan[1118224] = {
    castletv: () => [row('castletv', 'Telugu', 600.7, 'maharaja-fragment-te')],
    multimovies: async () => { await sleep(100); return [row('multimovies', 'Telugu', null, 'maharaja-mm-te-unknown'),
        row('multimovies', 'Telugu', 8455.4, 'maharaja-mm-te'), row('multimovies', 'Hindi', 300, 'maharaja-hi-clip'), row('multimovies', 'Hindi', 8455.4, 'maharaja-mm-hi')]; },
};

const rowLength = require('../lib/media/rowLength');
plan[610096] = {
    castletv: () => {
        const rows = [row('castletv', 'Telugu', 8342.2, 'kalki-castle-te'), row('castletv', 'Hindi', 7302.1, 'kalki-castle-hi')];
        for (const r of rows) rowLength.noteCatalogueLanguage(r.url, 'Malayalam'); // as providers/castletv.js does
        return rows;
    },
    multimovies: async () => { await sleep(100); return [row('multimovies', 'Telugu', 8342.9, 'kalki-mm-te-same-file'),
        row('multimovies', null, null, 'kalki-mm-untagged'), row('multimovies', 'Tamil', 8600, 'kalki-mm-ta-other')]; },
};

const app = require('../apiServer');
let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const get = async (id, q = '') => {
    const t0 = Date.now();
    const d = await (await fetch(`${base}/api/streams/movie/${id}${q}`)).json();
    return { d, ms: Date.now() - t0,
        rows: d.streams.map((s) => `${s.provider}:${(s.languages || []).join('/') || '-'}:${s.durationSec ?? '-'}${s.lengthSuspect ? ':SUSPECT' : ''}`) };
};

test('Leo: the other film sorts below every row not known wrong, across languages; its Telugu does not end the wait or skip NetMirror', async () => {
    const { d, rows } = await get(949229);
    assert.strictEqual(d.sameNameFilm, true);
    assert.strictEqual(rows[0], 'multimovies:Telugu:9690', `the right-film Telugu row leads: ${rows.join(' | ')}`);
    const firstSuspect = rows.findIndex((r) => r.endsWith(':SUSPECT'));
    assert.ok(firstSuspect > 0);
    assert.ok(rows.slice(firstSuspect).every((r) => r.endsWith(':SUSPECT')), rows.join(' | '));
    assert.ok(rows.includes('multimovies:Kannada:9686.8') && rows.indexOf('multimovies:Kannada:9686.8') < firstSuspect);
    assert.ok(rows.includes('showsst:-:9694.7') && rows.indexOf('showsst:-:9694.7') < firstSuspect);
    // the Castle demux plays Castle's file: it carries its length and the flag
    assert.ok(d.streams.some((s) => /castle-demux/.test(s.url) && s.durationSec === 6407 && s.lengthSuspect === true));
    assert.strictEqual(d.streams.length, 7, 'nothing dropped: 2 Castle + demux + 3 MultiMovies + showsst');
    assert.deepStrictEqual(calls.netmirror, ['949229'], 'Castle\'s demux of the other film does not skip NetMirror');
    // Memo hit: same flag, same order.
    const again = await get(949229);
    assert.strictEqual(again.d.cached, true);
    assert.strictEqual(again.d.sameNameFilm, true);
    assert.deepStrictEqual(again.rows, rows);
});

test('Naa Wife Missing: no same-name film, short copies keep their Telugu rows on top, no flag', async () => {
    const { d, rows } = await get(1793054);
    assert.strictEqual('sameNameFilm' in d, false);
    assert.strictEqual(d.sameNameState, 'none');
    assert.ok(rows[0].startsWith('CastleTV:Telugu') || rows[0].startsWith('castletv:Telugu') || rows[0].startsWith('multimovies:Telugu'), rows.join(' | '));
    assert.ok(d.streams.every((s) => s.lengthSuspect === undefined));
    assert.ok(d.streams.some((s) => s.durationSec === 5964));
    const lastTelugu = Math.max(...d.streams.map((s, i) => ((s.languages || []).includes('Telugu') ? i : -1)));
    const firstOther = d.streams.findIndex((s) => !(s.languages || []).includes('Telugu'));
    assert.ok(lastTelugu < firstOther, rows.join(' | '));
    assert.ok(!calls.netmirror.includes('1793054'), 'a right-film Castle Telugu demux still skips NetMirror');
});

test('TMDB late: the answer waits up to the request budget, then goes out marked pending (strict for every client)', async (t) => {
    const lines = [];
    const log = console.log;
    console.log = (...a) => { lines.push(a.join(' ')); log(...a); };
    t.after(() => { console.log = log; });
    const { d, ms } = await get(949230);
    assert.strictEqual(d.sameNameFilm, true, 'apps 1.2.107/1.2.108 read only sameNameFilm');
    assert.strictEqual(d.sameNameState, 'pending');
    assert.ok(d.streams.every((s) => s.lengthSuspect === undefined), 'no row is called another film without evidence');
    assert.ok(d.streams.some((s) => s.provider === 'castletv' && (s.languages || []).includes('Telugu') && s.durationSec === 6407),
        'the short Telugu row stays with its language and length');
    assert.ok(ms < 6000 + 1500, `answer took ${ms} ms (budget 6000)`);
    assert.ok(lines.some((l) => /\[same-name\] pending tmdbId=949230/.test(l)));
});

test('TMDB down: marked failed (strict), never a false, one failure log line', async (t) => {
    const lines = [];
    const log = console.log;
    console.log = (...a) => { lines.push(a.join(' ')); log(...a); };
    t.after(() => { console.log = log; });
    const { d } = await get(949231);
    assert.strictEqual(d.sameNameFilm, true);
    assert.strictEqual(d.sameNameState, 'failed');
    assert.ok(d.streams.every((s) => s.lengthSuspect === undefined));
    assert.strictEqual(lines.filter((l) => /\[same-name\] tmdb lookup failed for movie:949231/.test(l)).length, 1);
});

test('sameNameFilm with a short cut that fits no namesake: the cut keeps its Telugu place, no flag', async () => {
    const { d, rows } = await get(1793060);
    assert.strictEqual(d.sameNameFilm, true);
    assert.ok(d.streams.every((s) => s.lengthSuspect === undefined), rows.join(' | '));
    assert.ok(/Telugu:5964$/.test(rows[0]), rows.join(' | '));
    const firstOther = d.streams.findIndex((s) => !(s.languages || []).includes('Telugu'));
    assert.ok(d.streams.slice(0, firstOther).every((s) => (s.languages || []).includes('Telugu')), rows.join(' | '));
});

const names = (d) => d.streams.map((s) => /\/(?:castletv|multimovies)\/([^.]+)\./.exec(s.url || '') ? /\/(?:castletv|multimovies)\/([^.]+)\./.exec(s.url)[1] : s.provider);

test('Krack: a known shorter copy goes below its language\'s known full-length rows; unknown keeps its place, no flag', async () => {
    const { d, rows } = await get(784572);
    const n = names(d);
    assert.ok(d.streams.every((s) => s.lengthSuspect === undefined), rows.join(' | '));
    assert.ok(n.indexOf('krack-castle-te') > n.indexOf('krack-mm-te'), n.join(' | '));
    assert.ok(n.indexOf('krack-castle-te') < n.indexOf('krack-mm-hi'), 'never below another language: ' + n.join(' | '));
    assert.strictEqual(d.streams.length, 5, 'nothing dropped (the Castle demux carries its file length too): ' + n.join(' | '));
});

test('Maharaja: a known fragment goes below every row of its language, unknown included, never across languages', async () => {
    const { d } = await get(1118224);
    const n = names(d);
    const te = n.filter((x) => /-te/.test(x));
    assert.strictEqual(te[te.length - 1], 'maharaja-fragment-te', n.join(' | '));
    assert.ok(n.indexOf('maharaja-fragment-te') < n.indexOf('maharaja-mm-hi'), n.join(' | '));
    assert.ok(n.indexOf('maharaja-hi-clip') > n.indexOf('maharaja-mm-hi'), 'the Hindi clip sinks in the Hindi group: ' + n.join(' | '));
    assert.strictEqual(d.streams.length, 6, 'nothing dropped (the Castle demux carries its file length too): ' + n.join(' | '));
});

test('Kalki: Castle\'s entry is the Malayalam namesake by its catalogue language; the same file elsewhere follows; nothing dropped', async () => {
    calls.netmirror.length = 0;
    const { d } = await get(610096);
    const n = names(d);
    const flagged = d.streams.filter((s) => s.lengthSuspect).map((s, i) => n[d.streams.indexOf(s)]);
    assert.strictEqual(d.sameNameFilm, true);
    for (const x of ['kalki-castle-te', 'kalki-castle-hi', 'kalki-mm-te-same-file', 'CastleTV']) assert.ok(flagged.includes(x), `${x} flagged: ${n.join(' | ')}`);
    assert.ok(!flagged.includes('kalki-mm-ta-other') && !flagged.includes('kalki-mm-untagged'), n.join(' | '));
    const firstFlag = d.streams.findIndex((s) => s.lengthSuspect);
    assert.ok(d.streams.slice(firstFlag).every((s) => s.lengthSuspect), 'flagged rows sort last: ' + n.join(' | '));
    assert.strictEqual(d.streams.length, 6, 'nothing dropped: ' + n.join(' | '));
    assert.deepStrictEqual(calls.netmirror, ['610096'], 'a namesake Castle demux does not skip NetMirror');
});

// Review 2026-12-24: a remembered last-known-good row goes through JSON in
// the store and lost the length's source. Served again, its old length read
// as a fresh measurement: no played-fine rule, and the store re-stamped.
test('last-known-good: a served row\'s stored length is not re-measured; played-fine wins; the store keeps its time', async () => {
    const { getStore, mediaIdentityOf } = require('../utils/store');
    const store = getStore();
    const url = 'https://cdn.example/multimovies/lkg-te.mp4';
    const id = mediaIdentityOf(url);
    store.lengthPut({ provider: 'multimovies', media_identity: id, duration_sec: 6407.4, source: 'mp4-mvhd', tmdb_id: 949240, type: 'movie', verdict: 'suspect' });
    const before = store.lengthGet('multimovies', id);
    let n = 0;
    plan[949240] = { multimovies: async () => (n++ === 0
        ? [{ ...row('multimovies', 'Telugu', null, 'lkg-te'), url }, row('multimovies', 'Kannada', 9690, 'lkg-kn')]
        : [row('multimovies', 'Kannada', 9690, 'lkg-kn')]) };
    const first = await get(949240);
    assert.ok(first.rows.includes('multimovies:Telugu:6407.4:SUSPECT'), first.rows.join(' | '));
    await sleep(5);
    store.recordPlayback({ tmdbId: 949240, type: 'movie', season: null, episode: null, provider: 'multimovies', mediaIdentity: id, ok: true });
    await sleep(5);
    const second = await get(949240, '?refresh=1');
    const lkg = second.d.streams.find((s) => s.lastKnownGood);
    assert.ok(lkg, `the kept Telugu row is served: ${second.rows.join(' | ')}`);
    assert.ok(!lkg.lengthSuspect, 'played fine after the measurement: not flagged from the old length');
    assert.ok(!(lkg.durationSec > 0), 'the replaced length is not shown');
    assert.ok(!('durationSource' in lkg));
    const after = store.lengthGet('multimovies', id);
    assert.strictEqual(after.measured_at, before.measured_at, 'the stored measurement is not re-stamped');
    assert.strictEqual(after.source, 'mp4-mvhd');
});
