'use strict';
// The json-source engine (providers/types/json-source.js): contract results,
// engine version, accepts, strict schema, the hook point and the expiry rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');
const jsonSource = require('../providers/types/json-source');
const hooks = require('../providers/types/jsonSourceHooks');
const { SCENARIOS, mockDeps } = require('./fixtures/json-source/scenarios');

const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const ctx = (tmdbId, type = 'movie', season = null, episode = null) => ({ title: { tmdbId, type, season, episode } });
const scenario = (name) => SCENARIOS.find((s) => s.name === name);
const resolveWith = (id, sc, record = records.get(id)) => quiet(() => jsonSource.create(record, { deps: mockDeps(sc), trial: true }).resolve(ctx(...sc.args)));

test('a wrong film is a policy drop with its reason, not "empty, cause unknown"', async () => {
    for (const name of ['atl short clip', 'sl short clip']) {
        const sc = scenario(name);
        const r = await resolveWith(sc.provider, sc);
        assert.equal(r.status, 'not_listed', name);
        assert.match(r.reason, /^our filter kept none of [1-9]/, name);
        const drops = r.rows.drops || (await quiet(() => jsonSource.create(records.get(sc.provider), { deps: mockDeps(sc), trial: true }).legacy(...sc.args))).drops;
        assert.equal(drops.state, 'dropped-all', name);
        assert.ok(drops.drops.policy >= 1, name);
    }
});

test('the right film and a not-listed title keep their contract status', async () => {
    let r = await resolveWith('atlantic', scenario('atl rec RRR'));
    assert.equal(r.status, 'ok');
    assert.equal(r.rows.length, 10);
    r = await resolveWith('silverline', scenario('sl other film'));
    assert.equal(r.status, 'not_listed');
    assert.equal(r.reason, 'not in its catalogue');
    r = await resolveWith('atlantic', scenario('atl 429'));
    assert.equal(r.status, 'throttled');
    assert.equal(r.retryAfterSec, 30);
});

test('a record that needs a newer engine is refused, with the field in the message', () => {
    const rec = JSON.parse(JSON.stringify(records.get('atlantic')));
    rec.source.engine = jsonSource.ENGINE_VERSION + 1;
    assert.throws(() => jsonSource.create(rec, {}), new RegExp(`source\\.engine: needs engine ${jsonSource.ENGINE_VERSION + 1}; this server has engine ${jsonSource.ENGINE_VERSION}`));
});

test('accepts: a title type the record cannot serve sends no request', async () => {
    const rec = JSON.parse(JSON.stringify(records.get('atlantic')));
    rec.source.accepts.tv = false;
    const sc = scenario('atl rec Dhootha S1E1');
    const deps = mockDeps(sc);
    const rows = await quiet(() => jsonSource.create(rec, { deps }).legacy(...sc.args));
    assert.equal(rows.notListed, true);
    assert.equal(deps.calls.length, 0);
});

test('accepts.id imdb: the id is looked up first; none means no request', async () => {
    const rec = JSON.parse(JSON.stringify(records.get('atlantic')));
    rec.source.accepts.id = 'imdb';
    rec.source.requestUrls = { movie: '{base}/mbox?imdb={imdb}&type=movie', tv: '{base}/mbox?imdb={imdb}&type=tv&s={season}&e={episode}' };
    const sc = scenario('atl rec RRR');
    let deps = { ...mockDeps(sc), imdbOf: async () => 'tt8178634' };
    const rows = await quiet(() => jsonSource.create(rec, { deps }).legacy(...sc.args));
    assert.equal(rows.length, 10);
    assert.equal(deps.calls[0].query, 'imdb=tt8178634&type=movie');
    deps = { ...mockDeps(sc), imdbOf: async () => null };
    const none = await quiet(() => jsonSource.create(rec, { deps }).legacy(...sc.args));
    assert.equal(none.notListed, true);
    assert.equal(deps.calls.length, 0);
});

test('strict schema: unknown keys, hooks and values fail with their path', async () => {
    const { validateCreate } = require('../lib/providers/schema');
    const source = JSON.parse(JSON.stringify(records.get('atlantic').source));
    const bad = { ...source, extra: 1, pick: { item: '', filter: 'x' }, fields: { ...source.fields, colour: 'c', url: '__proto__.x' },
        hooks: { decode: 'nope', inject: 'x' }, extract: { from: 'json', script: 'x' }, statuses: { gone: [410] }, engine: 9 };
    const r = await validateCreate({ id: 'badsrc', label: 'Bad', type: 'json-source', source: bad });
    assert.equal(r.ok, false);
    const fields = r.errors.map((e) => e.field);
    for (const f of ['source.extra', 'source.pick.filter', 'source.fields.colour', 'source.fields.url', 'source.hooks.decode', 'source.hooks.inject',
        'source.extract.script', 'source.statuses.gone', 'source.engine']) assert.ok(fields.includes(f), `${f} in ${JSON.stringify(fields)}`);
});

test('the shipped records pass the admin checks as they are', async () => {
    const { validateCreate } = require('../lib/providers/schema');
    const guard = require('../lib/net/addressGuard');
    // Name checks only: the DNS answer is not under test here.
    const save = guard.saveProblem; guard.saveProblem = async () => null;
    try {
        for (const id of ['atlantic', 'silverline']) {
            const r = await validateCreate({ id: `${id}copy`, label: 'Copy', type: 'json-source', source: records.get(id).source }, { types: ['json-source'] });
            assert.equal(r.ok, true, `${id}: ${JSON.stringify(r.errors)}`);
        }
    } finally { guard.saveProblem = save; }
});

test('a hook named in the record runs at its point, and the engine still checks its answer', async () => {
    // Test-only hook: the answer body arrives base64-encoded.
    const undo = hooks._registerForTests('decode', 'test-base64', (text) => Buffer.from(text, 'base64').toString('utf8'));
    try {
        const rec = JSON.parse(JSON.stringify(records.get('atlantic')));
        rec.source.hooks = { decode: 'test-base64' };
        const sc = scenario('atl rec RRR');
        const encoded = { ...sc, api: { status: 200, text: Buffer.from(sc.api.text).toString('base64') } };
        const rows = await quiet(() => jsonSource.create(rec, { deps: mockDeps(encoded) }).legacy(...sc.args));
        assert.equal(rows.length, 10);
        assert.ok(rows.some((r) => r.languages.includes('Telugu')));
        // A hook cannot skip the checks: a short clip is still dropped after it.
        const short = { ...scenario('atl short clip') };
        short.api = { status: 200, text: Buffer.from(short.api.text).toString('base64') };
        const miss = await quiet(() => jsonSource.create(rec, { deps: mockDeps(short) }).legacy(...short.args));
        assert.equal(miss.length, 0);
        assert.equal(miss.titleMiss, true);
    } finally { undo(); }
    // Unregistered: the record no longer validates or runs.
    const rec = JSON.parse(JSON.stringify(records.get('atlantic')));
    rec.source.hooks = { decode: 'test-base64' };
    assert.throws(() => jsonSource.create(rec, {}), /source\.hooks\.decode: unknown hook/);
});

test('a label hook cannot call an Original track Telugu', async () => {
    const undo = hooks._registerForTests('label', 'test-liar', (link) => ({ original: true, audioName: 'Original', language: 'Telugu', languages: ['Telugu'] }));
    try {
        const rec = JSON.parse(JSON.stringify(records.get('atlantic')));
        rec.source.hooks = { label: 'test-liar' };
        const sc = scenario('atl rec RRR');
        const rows = await quiet(() => jsonSource.create(rec, { deps: mockDeps(sc) }).legacy(...sc.args));
        assert.ok(rows.length > 0);
        assert.ok(rows.every((r) => r.languages.length === 0), JSON.stringify(rows.map((r) => r.languages)));
    } finally { undo(); }
});

test('paths are plain field names: no prototype walk', () => {
    assert.equal(jsonSource.at({ a: { b: 1 } }, 'a.b'), 1);
    assert.equal(jsonSource.at({ a: [{ b: 2 }] }, 'a.0.b'), 2);
    assert.equal(jsonSource.at({}, 'constructor.name'), undefined);
    assert.equal(jsonSource.at({ a: 1 }, 'toString'), undefined);
});

test('the link expiry comes from the record, for the hosts in its hostRoutes', () => {
    const ue = require('../lib/urlExpiry');
    const t = 1798271910;
    const link = `https://bcdnt.hakunaymatata.com/a.mp4?sign=x&t=${t}`;
    assert.equal(ue.urlExpiresAt(link, t * 1000, 'atlantic'), (t + 10500) * 1000);
    assert.equal(ue.urlExpiresAt(`https://elsewhere.example/a.mp4?t=${t}`, t * 1000, 'atlantic'), null);
    // Another provider's row on the same host keeps its life: no one measured it.
    const later = (t + 4 * 3600) * 1000;
    assert.deepEqual(ue.dropExpiredStreams([{ provider: 'multimovies', url: link }, { provider: 'atlantic', url: link }], 0, later).map((r) => r.provider), ['multimovies']);
});

test('a long file list keeps every Telugu file and one of every language', () => {
    const { defaults } = pickOf();
    const file = (language, i) => ({ url: `https://a.example/${language}${i}.mp4`, lang: language, quality: '720p' });
    const names = ['Arabic', 'Bengali', 'English', 'French', 'Hindi', 'Tamil'];
    const tracks = [...names.flatMap((n) => Array.from({ length: 9 }, (_, i) => file(n, i))), file('Telugu', 1), file('Telugu', 2)];
    const out = defaults.pick({ tracks }, filesCtx());
    assert.equal(out.links.length, 40);
    const langs = out.links.map((l) => l.language);
    assert.equal(langs.filter((l) => l === 'Telugu').length, 2);
    for (const n of names) assert.ok(langs.includes(n), n);
});

test('files or a master we cannot use are a changed answer; none at all is a missing title', () => {
    const { defaults } = pickOf();
    assert.throws(() => defaults.pick({ tracks: [{ url: '/relative.mp4', lang: 'Telugu' }] }, filesCtx()), /answer shape changed/);
    assert.equal(defaults.pick({ tracks: [] }, filesCtx()).notListed, true);
    const master = { ...filesCtx(), source: { output: 'master', fields: { url: 'hls' }, pick: {} } };
    assert.throws(() => defaults.pick({ hls: 'http://a.example/m.m3u8' }, master), /answer shape changed/);
    assert.equal(defaults.pick({ hls: null }, master).notListed, true);
});

const pickOf = () => ({ defaults: jsonSource.DEFAULTS });
const filesCtx = () => ({ label: 'T', title: { type: 'movie' }, ids: { tmdb: '1' },
    source: { output: 'files', fileKind: 'mp4', fields: { list: 'tracks', url: 'url', quality: 'quality', language: 'lang' }, pick: {} } });
