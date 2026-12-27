'use strict';
// Wave 1 review 2 (2026-12-27): failures behave as the old code (76c71ec) did.
// F1 gate.coolDown.fromBody, F2 gate.throttle 'plainError', F4 lengthProof.wrongFilm 'notListed',
// the optional IMDb id asked only when the title's type uses it, pageProof.otherEpisodeInPath,
// and what the env switch back does to the served record.
const test = require('node:test');
const assert = require('node:assert/strict');

const jsonSource = require('../providers/types/json-source');
const records = require('../lib/providers/records');
const quiet = async (fn) => { const log = console.log; const warn = console.warn; console.log = () => {}; console.warn = () => {}; try { return await fn(); } finally { console.log = log; console.warn = warn; } };

const T0 = 1798250000000;
const MIDNIGHT = Date.UTC(new Date(T0).getUTCFullYear(), new Date(T0).getUTCMonth(), new Date(T0).getUTCDate() + 1);
const TO_MIDNIGHT = Math.ceil((MIDNIGHT - T0) / 1000);
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv.m3u8\n';

function rec(extra = {}, checks = { runtime: false }) {
    return { id: 'fx3-r2', label: 'Fx3R2', type: 'json-source', state: 'on', checks, hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {}, requestUrls: { movie: '{base}/m/{tmdb}' },
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, ...extra } };
}
async function run(r, answers, { now = T0, id = '9050', type = 'movie', season = null, episode = null, runtime = null, imdbOf = async () => null } = {}) {
    const seen = [];
    const deps = { read: async (url) => { seen.push(url); const a = answers[url]; if (!a) throw new Error(`unexpected ${url}`); return { url, retryAfter: null, ...a }; },
        imdbOf, runtimeMinutes: async () => runtime, now: () => now, cachedTags: () => undefined, probeLater: () => {} };
    const out = await quiet(() => jsonSource.create(r, { deps, trial: true }).resolveTitle(id, type, season, episode).then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, seen };
}
const reset = () => require('../providers/types/jsonSource3')._reset();
const invalid = (r) => { try { jsonSource.assertRunnable(r); return ''; } catch (e) { return e.message; } };

// ---- F1: a quota or rate-limit body on a non-429 answer is a throttle (old quotaError) ----
const COOL = { defaultSec: 900, dailyLimit: true, quotaSec: 3600 };
test('F1: own origin 403 with a plan-limit body parks the provider until 00:00 UTC', async () => {
    reset();
    const r = rec({ gate: { coolDown: { ...COOL, fromBody: true } } });
    const a = await run(r, { 'https://api.example/m/9050': { status: 403, text: 'The owner has reached their plan limits' } });
    assert.ok(a.e, 'throws');
    assert.equal(a.e.status, 429);
    assert.equal(a.e.throttleScope, 'provider');
    assert.equal(a.e.retryAfter, TO_MIDNIGHT);
    const b = await run(r, {}, { now: T0 + 1000, id: '9051' });
    assert.match(b.e.message, /upstream cooldown/);
    assert.deepEqual(b.seen, []);
});
test('F1: own origin 503 with error code 1027 parks the provider until 00:00 UTC; a quota word waits quotaSec', async () => {
    reset();
    const r = rec({ gate: { coolDown: { ...COOL, fromBody: true } } });
    const a = await run(r, { 'https://api.example/m/9050': { status: 503, text: '<html>error code: 1027</html>' } });
    assert.equal(a.e.status, 429);
    assert.equal(a.e.throttleScope, 'provider');
    assert.equal(a.e.retryAfter, TO_MIDNIGHT);
    reset();
    const q = await run(r, { 'https://api.example/m/9050': { status: 403, text: 'monthly quota exceeded' } });
    assert.equal(q.e.status, 429);
    assert.equal(q.e.retryAfter, 3600);
    reset();
    const t = await run(r, { 'https://api.example/m/9050': { status: 503, text: 'rate limited, slow down' } });
    assert.equal(t.e.status, 429);
    assert.equal(t.e.retryAfter, 900);
});
test('F1: without fromBody, or a plain 403 or 503 body, stays a broken answer', async () => {
    reset();
    const off = await run(rec({ gate: { coolDown: COOL } }), { 'https://api.example/m/9050': { status: 403, text: 'The owner has reached their plan limits' } });
    assert.equal(off.e.status, 403);
    assert.equal(off.e.throttleScope, undefined);
    reset();
    const plain = await run(rec({ gate: { coolDown: { ...COOL, fromBody: true } } }), { 'https://api.example/m/9050': { status: 403, text: 'Forbidden' } });
    assert.equal(plain.e.status, 403);
    assert.equal(plain.e.throttleScope, undefined);
    reset();
    const ok = await run(rec({ gate: { coolDown: { ...COOL, fromBody: true } } }), { 'https://api.example/m/9050': { status: 200, text: '{"data":{"id":"9050","masters":[],"note":"daily quota"}}' } });
    assert.equal(ok.e && ok.e.status, undefined, 'a 2xx body never counts');
});
test('F1: a master host 403 with a plan-limit body is a host quota until 00:00 UTC; its relays are not asked', async () => {
    reset();
    const r = rec({ gate: { coolDown: { ...COOL, fromBody: true } }, hosts: { relays: { list: ['https://h2.example.com'] } } });
    const page = { status: 200, text: JSON.stringify({ data: { id: '9050', masters: [{ url: 'https://h1.example.com/a/1.m3u8' }] } }) };
    const a = await run(r, { 'https://api.example/m/9050': page, 'https://h1.example.com/a/1.m3u8': { status: 403, text: 'The owner has reached their plan limits' } });
    assert.ok(a.e, 'throws');
    assert.equal(a.e.status, 429);
    assert.equal(a.e.throttleScope, undefined);
    assert.equal(a.e.host, 'https://h1.example.com');
    assert.equal(a.e.retryAfter, TO_MIDNIGHT);
    assert.deepEqual(a.seen, ['https://api.example/m/9050', 'https://h1.example.com/a/1.m3u8']);
});
test('F1: fromBody is checked; hubcloud sets it', () => {
    assert.match(invalid(rec({ gate: { coolDown: { fromBody: 'yes' } } })), /gate\.coolDown\.fromBody: true or absent/);
    assert.equal(records.get('hubcloud').source.gate.coolDown.fromBody, true);
});

// ---- F2: a throttled answer is a plain error: no status, no window, no provider scope ----
test('F2: plainError: a 429 from a step or a master is a plain error and parks nothing', async () => {
    reset();
    const r = rec({ gate: { throttle: 'plainError' } });
    const a = await run(r, { 'https://api.example/m/9050': { status: 429, text: '', retryAfter: '120' } });
    assert.equal(a.e && a.e.message, 'Fx3R2 request HTTP 429');
    assert.equal(a.e.status, undefined);
    assert.equal(a.e.retryAfter, undefined);
    assert.equal(a.e.throttleScope, undefined);
    const page = { status: 200, text: JSON.stringify({ data: { id: '9051', masters: [{ url: 'https://cdn.example.com/a/1.m3u8' }] } }) };
    const m = await run(r, { 'https://api.example/m/9051': page, 'https://cdn.example.com/a/1.m3u8': { status: 429, text: '' } }, { id: '9051' });
    assert.equal(m.e && m.e.message, 'Fx3R2 master HTTP 429');
    assert.equal(m.e.status, undefined);
    assert.equal(m.e.throttleScope, undefined);
    assert.equal(m.e.retryAfter, undefined);
});
test('F2: vidout: a catalogue 429 is a plain error with no window', async () => {
    reset();
    const CAT = 'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main';
    const a = await run(records.get('vidout'), { [`${CAT}/hls/movie/579974`]: { status: 429, text: '', retryAfter: '120' } }, { id: '579974' });
    assert.ok(a.e, 'throws');
    assert.match(a.e.message, /catalogue HTTP 429/);
    assert.equal(a.e.status, undefined);
    assert.equal(a.e.throttleScope, undefined);
    assert.equal(a.e.retryAfter, undefined);
});
test('F2: gate.throttle is checked and never goes with gate.coolDown', () => {
    assert.match(invalid(rec({ gate: { throttle: 'plain' } })), /gate\.throttle: 'plainError' or absent/);
    assert.match(invalid(rec({ gate: { throttle: 'plainError', coolDown: {} } })), /gate\.throttle: not with gate\.coolDown/);
    assert.equal(records.get('vidout').source.gate.throttle, 'plainError');
});

// ---- F4: a wrong film by length is "not listed" to the route (old hubcloud, old catalogue-hls primary) ----
const VARIANT_25M = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:1500,\ns.ts\n#EXT-X-ENDLIST\n';
const pageOne = (id) => ({ status: 200, text: JSON.stringify({ data: { id, masters: [{ url: 'https://h1.example.com/a/m.m3u8' }] } }) });
const wrongAnswers = (id) => ({ [`https://api.example/m/${id}`]: pageOne(id), 'https://h1.example.com/a/m.m3u8': { status: 200, text: MASTER },
    'https://h1.example.com/a/v.m3u8': { status: 200, text: VARIANT_25M } });
test('F4: wrongFilm notListed: the answer is notListed (titleMiss kept) with no drop account', async () => {
    reset();
    const r = await run(rec({ lengthProof: { rule: 'oneLevel', wrongFilm: 'notListed' } }, { runtime: true }), wrongAnswers('9060'), { id: '9060', runtime: 163 });
    assert.equal(r.e, undefined, r.e && r.e.message);
    assert.equal(r.rows.length, 0);
    assert.equal(r.rows.notListed, true);
    assert.equal(r.rows.titleMiss, true);
    assert.equal(r.rows.drops, undefined);
    const c = require('../lib/providers/contract').fromArray(r.rows);
    assert.equal(c.status, 'not_listed');
});
test('F4: perSource: every master a wrong film is notListed; without the key it stays a dropped film', async () => {
    reset();
    const per = await run(rec({ lengthProof: { perSource: true, rule: 'oneLevel', wrongFilm: 'notListed' }, sources: { mode: 'inTurn' } }, { runtime: true }), wrongAnswers('9061'), { id: '9061', runtime: 163 });
    assert.equal(per.rows && per.rows.notListed, true, per.e && per.e.message);
    reset();
    const off = await run(rec({ lengthProof: { rule: 'oneLevel' } }, { runtime: true }), wrongAnswers('9062'), { id: '9062', runtime: 163 });
    assert.equal(off.rows.titleMiss, true);
    assert.equal(off.rows.notListed, undefined);
    assert.equal(off.rows.drops && off.rows.drops.state, 'dropped-all');
});
// Old HubCloud: no row, a wrong film and a failed master (partial) threw "no verified playable source",
// or the host 429 when one master ended on it; never "not listed" and never dropped-all.
const twoMasters = (id, first) => ({ [`https://api.example/m/${id}`]: { status: 200, text: JSON.stringify({ data: { id, masters: [{ url: 'https://h2.example.com/a/x.m3u8' }, { url: 'https://h1.example.com/a/m.m3u8' }] } }) },
    'https://h2.example.com/a/x.m3u8': first, 'https://h3.example.com/a/x.m3u8': { status: 404, text: '' }, 'https://h3.example.com/a/m.m3u8': { status: 404, text: '' }, 'https://h1.example.com/a/m.m3u8': { status: 200, text: MASTER }, 'https://h1.example.com/a/v.m3u8': { status: 200, text: VARIANT_25M } });
const perRec = (wrongFilm) => rec({ lengthProof: { perSource: true, rule: 'oneLevel', ...(wrongFilm ? { wrongFilm } : {}) }, sources: { mode: 'inTurn' },
    hosts: { relays: { list: ['https://h3.example.com'] } } }, { runtime: true });
test('F4: perSource: a wrong film plus a failed master is an error, as old HubCloud', async () => {
    reset();
    const a = await run(perRec('notListed'), twoMasters('9063', { status: 404, text: '' }), { id: '9063', runtime: 163 });
    assert.ok(a.e, `throws, got ${a.rows && JSON.stringify({ n: a.rows.length, notListed: a.rows.notListed, drops: a.rows.drops && a.rows.drops.state })}`);
    assert.equal(a.e.message, 'Fx3R2 has no verified playable source');
    assert.equal(a.e.status, undefined);
    assert.equal(a.e.throttleScope, undefined);
    reset();
    const h = await run(perRec('notListed'), twoMasters('9064', { status: 429, text: '' }), { id: '9064', runtime: 163 });
    assert.ok(h.e, 'throws');
    assert.equal(h.e.status, 429);
    assert.equal(h.e.host, 'https://h2.example.com');
    assert.equal(h.e.throttleScope, undefined);
    reset();
    const off = await run(perRec(null), twoMasters('9065', { status: 404, text: '' }), { id: '9065', runtime: 163 });
    assert.equal(off.rows && off.rows.drops && off.rows.drops.state, 'dropped-all', 'without the key: dropped-all as before');
});
test('F4: vidout: a wrong film in the first folder is notListed; in a later folder it stays dropped-all', async () => {
    const CAT = 'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main';
    const VARIANT = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' + '#EXTINF:600,\ns.ts\n'.repeat(18) + '#EXTINF:300,\ns.ts\n#EXT-X-ENDLIST\n';
    const film = { 'https://cdn.example.com/m/master.m3u8': { status: 200, text: MASTER }, 'https://cdn.example.com/m/v.m3u8': { status: 200, text: VARIANT } };
    reset();
    const first = await run(records.get('vidout'), { [`${CAT}/hls/movie/579974`]: { status: 200, text: 'https://cdn.example.com/m/master.m3u8\n' }, ...film }, { id: '579974', runtime: 267 });
    assert.equal(first.e, undefined, first.e && first.e.message);
    assert.equal(first.rows.notListed, true);
    assert.equal(first.rows.drops, undefined);
    reset();
    const later = {
        [`${CAT}/hls/movie/579974`]: { status: 404, text: '' }, [`${CAT}/orion/movie/579974`]: { status: 200, text: 'https://cdn.example.com/m/master.m3u8\n' },
        [`${CAT}/bigbang/movie/579974`]: { status: 404, text: '' }, [`${CAT}/kisskh/movie/579974`]: { status: 404, text: '' }, ...film };
    const l = await run(records.get('vidout'), later, { id: '579974', runtime: 267 });
    assert.equal(l.e, undefined, l.e && l.e.message);
    assert.equal(l.rows.notListed, undefined);
    assert.equal(l.rows.drops && l.rows.drops.state, 'dropped-all');
});
test('F4: lengthProof.wrongFilm is checked; hubcloud and vidout set it', () => {
    assert.match(invalid(rec({ lengthProof: { rule: 'oneLevel', wrongFilm: 'error' } })), /lengthProof\.wrongFilm: 'notListed' or absent/);
    assert.equal(records.get('hubcloud').source.lengthProof.wrongFilm, 'notListed');
    assert.equal(records.get('vidout').source.lengthProof.wrongFilm, 'notListed');
});

// ---- fix 4: an optional IMDb id is asked only when the title's type uses {imdb} ----
test('ids.imdb optional: a series whose address has no {imdb} asks no IMDb id; a film does', async () => {
    const asked = [];
    const imdbOf = async (type) => { asked.push(type); return 'tt0903747'; };
    const r = rec({ ids: { imdb: { optional: true, fallback: 'tmdb-{tmdb}', waitMs: 1500 } } });
    r.source.accepts = { movie: true, tv: true, id: 'tmdb' };
    r.source.requestUrls = { movie: '{base}/m/{imdb}', tv: '{base}/t/{tmdb}/{season}/{episode}' };
    reset();
    await run(r, { 'https://api.example/t/9070/1/1': { status: 404, text: '' } }, { id: '9070', type: 'tv', season: 1, episode: 1, imdbOf });
    assert.deepEqual(asked, []);
    reset();
    await run(r, { 'https://api.example/m/tt0903747': { status: 404, text: '' } }, { id: '9071', imdbOf });
    assert.deepEqual(asked, ['movie']);
});

// ---- fix 5: the trailing-path-numbers rule has its own key ----
async function mmRun(pageProof, data, finalUrl) {
    const deps = { read: async (url) => ({ url: finalUrl || url, retryAfter: null, status: 200, text: JSON.stringify({ data }) }),
        imdbOf: async () => null, runtimeMinutes: async () => null, now: () => T0, cachedTags: () => undefined, probeLater: () => {} };
    const r = rec({ pageProof });
    r.source.accepts = { movie: false, tv: true, id: 'tmdb' };
    r.source.requestUrls = { tv: '{base}/t/{tmdb}/s-{season}/ep-{episode}' };
    r.source.pick = { item: 'data' };
    reset();
    return quiet(() => jsonSource.create(r, { deps, trial: true }).resolveTitle('9081', 'tv', 1, 2).then((rows) => ({ rows }), (e) => ({ e })));
}
const PROOF = { idOnPage: { path: 'tmdb_id', required: true }, episodeOnPage: { season: 'season', episode: 'episode' }, mismatch: 'error' };
const OTHER_EP = { tmdb_id: '9081', season: 1, episode: 3, masters: [] };
test('otherEpisodeInPath: mismatch error alone keeps another episode an error, even at an address naming it', async () => {
    const e = await mmRun(PROOF, OTHER_EP, 'https://api.example/t/9081/s-01/ep-03');
    assert.equal(e.e && e.e.message, 'Fx3R2 episode identity mismatch');
    const n = await mmRun({ ...PROOF, otherEpisodeInPath: 'notListed' }, OTHER_EP, 'https://api.example/t/9081/s-01/ep-03');
    assert.equal(n.rows && n.rows.notListed, true, n.e && n.e.message);
    const x = await mmRun({ ...PROOF, otherEpisodeInPath: 'notListed' }, OTHER_EP, null);
    assert.equal(x.e && x.e.message, 'Fx3R2 episode identity mismatch');
});
test('otherEpisodeInPath is checked; hubcloud sets it', () => {
    const tvRec = (pageProof) => { const r = rec({ pageProof }); r.source.accepts = { movie: false, tv: true, id: 'tmdb' }; r.source.requestUrls = { tv: '{base}/t/{tmdb}/{season}/{episode}' }; r.source.pick = { item: 'data' }; return r; };
    assert.match(invalid(tvRec({ ...PROOF, otherEpisodeInPath: true })), /pageProof\.otherEpisodeInPath: 'notListed' or absent/);
    const { mismatch, ...noMismatch } = PROOF;   // eslint-disable-line no-unused-vars
    assert.match(invalid(tvRec({ ...noMismatch, otherEpisodeInPath: 'notListed' })), /pageProof\.otherEpisodeInPath: needs pageProof\.mismatch 'error' and pageProof\.episodeOnPage/);
    assert.equal(records.get('hubcloud').source.pageProof.otherEpisodeInPath, 'notListed');
});

// ---- fix 6: the env switch back does not change the served record (S/moves/wave1/switch-back.md) ----
test('switch back: PROVIDER_ENGINE_LEGACY and engine legacy leave the served vidout record as it is', () => {
    const clientDoc = require('../lib/providers/clientDoc');
    const served = () => JSON.stringify(clientDoc.providerList().find((p) => p.id === 'vidout'));
    const before = served();
    assert.equal(JSON.parse(before).source.engine, 3, 'the app gets the engine 3 source');
    const old = process.env.PROVIDER_ENGINE_LEGACY;
    process.env.PROVIDER_ENGINE_LEGACY = 'vidout';
    try { assert.equal(served(), before); } finally { if (old === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = old; }
    const realGet = records.get;
    records.get = (name) => { const r = realGet.call(records, name); return name === 'vidout' ? { ...r, engine: 'legacy' } : r; };
    try { assert.equal(served(), before); } finally { records.get = realGet; }
});
