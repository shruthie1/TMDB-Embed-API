'use strict';
// Shared engine vectors (test/fixtures/engine-shared/): the files a Kotlin
// test reads too, so Node engine 1 and the app engine give the same values
// and the same rows (review clients.md F3; framework CONTRACT.md).
//
// since 1 grammar cases: checked against engine 1 (json-source.js at,
// assertRunnable, subtitlesOf, patternFns.firstGroup, row quality, pick).
// since 2 grammar cases: checked against lib/providers/valueGrammar.js when
// it exists; skipped with a reason until then.
// records.json: full engine 1 runs with mocked answers.
// ENGINE_SHARED_WRITE=1 writes each records.json `expected` from the engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jsonSource = require('../providers/types/json-source');
const patternFns = require('../lib/providers/patternFns');
const { cut } = require('../lib/providers/patternSandbox');
const { canonicalLanguage, knownLanguage } = require('../utils/streamSchema');

const DIR = path.join(__dirname, 'fixtures/engine-shared');
const load = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const WRITE = process.env.ENGINE_SHARED_WRITE === '1';
let grammar = null;
try { grammar = require('../lib/providers/valueGrammar'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
const NO_V2 = 'no Node function yet: engine 2 (lib/providers/valueGrammar.js absent)';
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

// A minimal valid record; `patch` replaces source fields.
const baseSource = () => ({ engine: 1, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example',
    requestUrls: { movie: '{base}/m/{tmdb}' }, output: 'files', fields: { list: 'files', url: 'url' } });
const runnable = (patch) => { try { jsonSource.assertRunnable({ id: 'g', source: { ...baseSource(), ...patch } }); return true; } catch { return false; } };

/** Runs `check` for a since 1 case; for since 2, the valueGrammar function `fn` or a skip. */
function grammarCase(file, c, check1, fn, check2) {
    test(`${file} ${c.name}`, (t) => {
        assert.ok(c.since === 1 || c.since === 2, 'since is 1 or 2');
        if (c.since === 1) return check1();
        if (!grammar || typeof grammar[fn] !== 'function') return t.skip(NO_V2);
        return check2(grammar[fn]);
    });
}
function uniqueNames(file, cases) {
    test(`${file}: names are unique, at least 12 cases`, () => {
        const names = cases.map((c) => c.name);
        assert.equal(new Set(names).size, names.length);
        assert.ok(cases.length >= 12);
    });
}

{
    const { cases } = load('base64.json'); uniqueNames('base64.json', cases);
    for (const c of cases) grammarCase('base64.json', c, () => assert.fail('base64 has no engine 1 function'), 'base64', (f) => {
        const got = f(c.input, c.mode);
        if (c.error) assert.equal(got, null); else assert.equal(Buffer.from(got).toString('hex'), c.hex);
    });
}
{
    const { cases } = load('dates.json'); uniqueNames('dates.json', cases);
    for (const c of cases) grammarCase('dates.json', c, () => assert.fail('dates have no engine 1 function'), 'date', (f) => assert.equal(f(c.input), c.epochMs));
}
{
    const { cases } = load('numbers.json'); uniqueNames('numbers.json', cases);
    for (const c of cases) grammarCase('numbers.json', c, () => assert.fail('numbers have no engine 1 function'), 'int', (f) => assert.equal(f(c.input), c.int));
}
{
    const { cases } = load('addresses.json'); uniqueNames('addresses.json', cases);
    for (const c of cases) grammarCase('addresses.json', c, () => {
        assert.equal(runnable({ base: c.input }), c.ok, 'assertRunnable source.base');
        const sub = jsonSource.subtitlesOf([{ url: c.input }]);
        assert.equal(sub.length ? sub[0].url : undefined, c.ok ? c.href : undefined, 'href');
    }, 'httpsUrl', (f) => assert.equal(f(c.input), c.ok ? c.href : null));
}
{
    const { cases } = load('patterns.json'); uniqueNames('patterns.json', cases);
    for (const c of cases) grammarCase('patterns.json', c, () => {
        assert.equal(runnable({ extract: { from: 'pattern', pattern: c.pattern } }), c.valid, 'assertRunnable extract.pattern');
        if (c.valid) assert.equal(patternFns.firstGroup(c.pattern, 'i', cut(c.text)), c.group1);
    }, 'patternValid', (f) => {
        assert.equal(f(c.pattern), c.valid);
        if (c.valid) assert.equal(patternFns.firstGroup(c.pattern, 'i', cut(c.text)), c.group1);
    });
}
{
    const { cases } = load('paths.json'); uniqueNames('paths.json', cases);
    for (const c of cases) grammarCase('paths.json', c, () => {
        assert.equal(runnable({ fields: { list: 'files', url: c.path } }), c.valid, 'path grammar');
        const v = jsonSource.at(c.object, c.path);
        if ('value' in c) assert.deepEqual(v, c.value); else assert.equal(v, undefined);
    }, 'at', () => assert.fail('paths are since 1'));
}
{
    const { cases } = load('strings.json');
    uniqueNames('strings.json', cases);
    // Engine 1 row quality: one files link through readHost (fileRow), no runtime check.
    const quality1 = async (input) => {
        const rec = { id: 'q', label: 'Q', checks: { runtime: false }, source: baseSource() };
        const ftyp = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex');
        const deps = { read: async () => ({ status: 206, bytes: ftyp }), cachedTags: () => undefined, probeLater: () => {}, now: () => 0, runtimeMinutes: async () => null };
        const e = jsonSource.create(rec, { deps });
        const s = e.setup('movie', null, null, '1');
        const rows = await quiet(() => e.readHost(s, { kind: 'files', links: [{ url: 'https://cdn.example/q.mp4', quality: input }], subtitles: [] }));
        return rows[0].quality;
    };
    // Engine 1 season match: DEFAULTS.pick on a one-season page.
    const season1 = (a, b) => {
        const root = { seasons: [{ n: a, eps: [{ e: 1, url: 'https://cdn.example/e.mp4' }] }] };
        const source = { ...baseSource(), output: 'master', fields: { url: 'url' },
            pick: { item: '', episodes: { seasons: 'seasons', seasonNumber: 'n', list: 'eps', episodeNumber: 'e' } } };
        const r = jsonSource.DEFAULTS.pick(root, { source, title: { type: 'tv', season: b, episode: 1 }, ids: { tmdb: '1' } });
        return !r.notListed;
    };
    for (const c of cases) {
        if (c.kind === 'quality') {
            grammarCase('strings.json', c, async () => assert.equal(await quality1(c.input), c.quality), 'quality', (f) => assert.equal(f(c.input, c.engine), c.quality));
        } else if (c.kind === 'seasonMatch') {
            grammarCase('strings.json', c, () => assert.equal(season1(c.a, c.b), c.match), 'seasonMatch', (f) => assert.equal(f(c.a, c.b), c.match));
        } else {
            grammarCase('strings.json', c, () => assert.fail('string form has no engine 1 function'), 'str', (f) => assert.equal(f(c.input), c.string));
        }
    }
}
{
    const { cases } = load('languages.json'); uniqueNames('languages.json', cases);
    for (const c of cases) grammarCase('languages.json', c, () => {
        assert.equal(canonicalLanguage(c.input), c.canonical, 'canonicalLanguage');
        assert.equal(knownLanguage(c.input), c.known, 'knownLanguage');
    }, 'canonicalLanguage', () => assert.fail('languages are since 1'));
}

// ---- records.json --------------------------------------------------------------

/** Mocked engine deps from a case's answers. Same url more than once: list order, the last repeats. */
function mockDeps(c) {
    const requests = [];
    const used = new Map();
    async function read(url, opts = {}) {
        requests.push({ url, headers: { ...(opts.headers || {}) } });
        const all = c.answers.filter((a) => a.url === url);
        if (!all.length) throw new Error(`unexpected request ${url}`);
        const n = used.get(url) || 0; used.set(url, n + 1);
        const a = all[Math.min(n, all.length - 1)];
        const h = Object.fromEntries(Object.entries(a.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
        const body = a.bytesBase64 != null ? Buffer.from(a.bytesBase64, 'base64') : Buffer.from(a.text || '', 'utf8');
        const retryAfter = h['retry-after'] || null;
        return opts.bytes ? { status: a.status, bytes: body, retryAfter, url } : { status: a.status, text: body.toString('utf8'), retryAfter, url };
    }
    return {
        requests,
        deps: {
            read,
            imdbOf: async () => c.imdb,
            runtimeMinutes: async () => c.runtimeMinutes,
            cachedTags: () => undefined,
            probeLater: () => {},
            now: () => c.now,
        },
    };
}

const projectRow = (r) => ({
    provider: r.provider, url: r.url, quality: r.quality, container: r.container, languages: r.languages,
    audio: (r.audio || []).map((a) => ({ language: a.language, name: a.name })),
    subtitles: (r.subtitles || []).map((s) => ({ url: s.url, lang: s.lang, label: s.label })),
    headers: r.headers,
});

async function runRecord(c) {
    const { requests, deps } = mockDeps(c);
    let engine;
    try { engine = jsonSource.create(c.record, { deps }); } catch (e) {
        if (e.code === 'RECORD_INVALID' && /needs engine \d+/.test(e.message)) return { outcome: 'skipped', requests };
        throw e;
    }
    const t = c.title;
    try {
        const rows = await quiet(() => engine.resolveTitle(t.tmdbId, t.type, t.season, t.episode));
        if (rows.titleMiss) return { outcome: 'wrongFilm', requests };
        if (rows.notListed) return { outcome: 'notListed', requests };
        return { outcome: 'rows', rows: rows.map(projectRow), requests };
    } catch (e) {
        if (/^unexpected request /.test(e.message)) throw e;
        const throttledErr = e.throttleScope === 'provider';
        return { outcome: 'error', error: { ...(e.status ? { status: e.status } : {}), throttled: throttledErr, ...(throttledErr ? { retryAfterSec: e.retryAfter } : {}) }, requests };
    }
}

{
    const file = path.join(DIR, 'records.json');
    const doc = load('records.json');
    test('records.json: names are unique, at least 10 cases, every outcome present', () => {
        const names = doc.cases.map((c) => c.name);
        assert.equal(new Set(names).size, names.length);
        assert.ok(doc.cases.length >= 10);
    });
    let pending = doc.cases.length;
    for (const c of doc.cases) {
        test(`records.json ${c.name}`, async () => {
            const got = JSON.parse(JSON.stringify(await runRecord(c)));
            if (WRITE) c.expected = got;
            else {
                assert.ok(c.expected, 'expected written (ENGINE_SHARED_WRITE=1)');
                assert.deepEqual(got, c.expected);
            }
            if (WRITE && --pending === 0) fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
        });
    }
    test('records.json: the outcomes cover rows, notListed, error, wrongFilm, skipped', { skip: WRITE && 'writing' }, () => {
        const outcomes = new Set(doc.cases.map((c) => c.expected && c.expected.outcome));
        for (const o of ['rows', 'notListed', 'error', 'wrongFilm', 'skipped']) assert.ok(outcomes.has(o), o);
    });
}

// ---- hooknames.json (hook name rule, both engines) ------------------------------------------
{
    const doc = load('hooknames.json'); uniqueNames('hooknames.json', doc.cases);
    const hooks = require('../providers/types/jsonSourceHooks');
    test('hooknames.json: ids are every shipped and retired record id', () => {
        assert.deepEqual([...doc.ids].sort(), [...hooks.recordIds()].sort());
    });
    for (const c of doc.cases) test(`hooknames.json ${c.name}`, () => {
        assert.equal(hooks.nameProblem(c.hook, doc.ids) === null, c.ok, `${c.hook}: ${hooks.nameProblem(c.hook, doc.ids)}`);
        if (!c.ok) assert.throws(() => hooks._registerForTests('decode', c.hook, (t) => t), /hook name/);
    });
}

// ---- records2.json (engine 2, expected written from docs/provider-engine-spec.md) -----------------
// Runs only when Node json-source is engine 2 or later. Never written by
// ENGINE_SHARED_WRITE: a failure here is a spec-vs-Node difference to report.
{
    const doc = load('records2.json');
    const v2Skip = jsonSource.ENGINE_VERSION >= 2 ? false : `Node json-source is engine ${jsonSource.ENGINE_VERSION}; records2 needs engine 2`;
    test('records2.json: names unique, every case since 2, expected from the spec or Node engine 2', () => {
        const names = doc.cases.map((c) => c.name);
        assert.equal(new Set(names).size, names.length);
        for (const c of doc.cases) { assert.equal(c.since, 2, c.name); assert.match(c.expectedFrom, /^(spec|node-engine2@[0-9a-f]{7,40})$/, c.name); }
    });
    const mockDeps2 = (c) => {
        const requests = [];
        const used = new Map();
        const { nextHop } = require('../lib/providers/safeFetch');
        function answer(url) {
            const all = c.answers.filter((a) => a.url === url);
            if (!all.length) throw new Error(`unexpected request ${url}`);
            const n = used.get(url) || 0; used.set(url, n + 1);
            return all[Math.min(n, all.length - 1)];
        }
        // Follows 3xx answers with a Location the way safeFetch.request does
        // (its nextHop rule); every hop is its own entry in requests.
        async function read(url, opts = {}) {
            let at = url;
            let method = opts.method || 'GET';
            let body = opts.body == null ? undefined : (typeof opts.body === 'string' ? opts.body : Buffer.isBuffer(opts.body) ? opts.body.toString('utf8') : JSON.stringify(opts.body));
            let headers = { ...(opts.headers || {}) };
            for (let hop = 0; hop <= 5; hop++) {
                requests.push({ url: at, headers: { ...headers }, ...(method !== 'GET' ? { method } : {}), ...(body !== undefined ? { body } : {}) });
                const a = answer(at);
                const h = Object.fromEntries(Object.entries(a.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
                if (a.status >= 300 && a.status < 400 && h.location) {
                    const next = new URL(h.location, at).href;
                    ({ method, body, headers } = nextHop({ status: a.status, method, body, headers, from: at, to: next, secretValues: opts.secretValues || [] }));
                    at = next;
                    continue;
                }
                const buf = a.bytesBase64 != null ? Buffer.from(a.bytesBase64, 'base64') : Buffer.from(a.text || '', 'utf8');
                const out = { status: a.status, retryAfter: h['retry-after'] || null, url: a.finalUrl || at };
                return opts.bytes ? { ...out, bytes: buf } : { ...out, text: buf.toString('utf8') };
            }
            throw new Error(`too many redirects from ${url}`);
        }
        read.acceptsBody = true;
        return { requests, deps: {
            read, imdbOf: async () => c.imdb, runtimeMinutes: async () => c.runtimeMinutes,
            titleInfo: async () => ({ title: c.title.titleText == null ? null : c.title.titleText, year: c.title.year == null ? null : c.title.year }),
            secret: () => 'fixture-secret', cachedTags: () => undefined, probeLater: () => {}, now: () => c.now,
        } };
    };
    // Engine 2 rows also carry durationSec when the engine measured a shorter copy (spec 6).
    const projectRow2 = (r) => (r.durationSec != null ? { ...projectRow(r), durationSec: r.durationSec } : projectRow(r));
    const runRecord2 = async (c) => {
        const { requests, deps } = mockDeps2(c);
        let engine;
        try { engine = jsonSource.create(c.record, { deps }); } catch (e) {
            if (e.code !== 'RECORD_INVALID') throw e;
            if (/needs engine \d+; this server has engine/.test(e.message)) return { outcome: 'skipped', requests };
            return { outcome: 'invalid', message: e.message, requests };
        }
        const t = c.title;
        try {
            const rows = await quiet(() => engine.resolveTitle(t.tmdbId, t.type, t.season, t.episode));
            if (rows.titleMiss) return { outcome: 'wrongFilm', requests };
            if (rows.notListed) return { outcome: 'notListed', requests };
            return { outcome: 'rows', rows: rows.map(projectRow2), requests };
        } catch (e) {
            if (/^unexpected request /.test(e.message)) throw e;
            const th = e.throttleScope === 'provider';
            return { outcome: 'error', message: e.message, error: { ...(e.status ? { status: e.status } : {}), throttled: th, ...(th ? { retryAfterSec: e.retryAfter } : {}) }, requests };
        }
    };
    const key = (r) => JSON.stringify(r);
    // ENGINE_SHARED_WRITE2=<source tag> (engine 2 only): expected blocks come from
    // Node. A case marked nodeDiffers keeps its spec value; invalid keeps its
    // { path, contains } form; requestsUnordered is kept.
    const WRITE2 = !v2Skip && process.env.ENGINE_SHARED_WRITE2;
    if (WRITE2) {
        test('records2.json: write expected from Node engine 2', async () => {
            const diffs = [];
            for (const c of doc.cases) {
                if (c.runsOn === 'device' || c.nodeDiffers) continue;
                const got = JSON.parse(JSON.stringify(await runRecord2(c)));
                const next = got.outcome === 'invalid' ? { outcome: 'invalid', invalid: c.expected.invalid, requests: got.requests } : got;
                if (next.outcome !== 'error') delete next.message;
                if (c.expected.requestsUnordered) next.requestsUnordered = c.expected.requestsUnordered;
                if (key(next) !== key(c.expected)) diffs.push(c.name);
                c.expected = next; c.expectedFrom = WRITE2;
            }
            fs.writeFileSync(path.join(DIR, 'records2.json'), JSON.stringify(doc, null, 2) + '\n');
            console.log(`records2 written from ${WRITE2}; changed: ${diffs.join(', ') || 'none'}`);
        });
    }
    // Engine 3 step 1 (engine3 SPEC section 1): every engine 2 case again with source.engine 3
    // gives the case's own expected block.
    const asEngine3 = (c) => ({ ...c, name: `${c.name} as engine 3`, record: { ...c.record, source: { ...c.record.source, engine: 3 } } });
    const runs = [...doc.cases, ...doc.cases.filter((c) => c.record.source.engine === 2).map(asEngine3)];
    if (!WRITE2) for (const c of runs) {
        const skip = v2Skip || (c.runsOn === 'device' && 'device-only rule: Node runs server-side');
        test(`records2.json ${c.name}`, { skip }, async () => {
            const got = JSON.parse(JSON.stringify(await runRecord2(c)));
            const want = c.expected;
            assert.equal(got.outcome, want.outcome, 'outcome (spec vs Node)');
            if (want.outcome === 'invalid') {
                assert.ok(got.message.includes(`${want.invalid.path}:`), `error names ${want.invalid.path}: ${got.message}`);
                if (want.invalid.contains) assert.ok(got.message.includes(want.invalid.contains), got.message);
            }
            if (want.rows) assert.deepEqual(got.rows, want.rows, 'rows (spec vs Node)');
            if (want.error) assert.deepEqual(got.error, want.error, 'error (spec vs Node)');
            if (want.message !== undefined) assert.equal(got.message, want.message, 'error text (spec vs Node)');
            const from = want.requestsUnordered ? want.requestsUnordered.from : want.requests.length;
            assert.deepEqual(got.requests.slice(0, from), want.requests.slice(0, from), 'ordered requests (spec vs Node)');
            assert.deepEqual(got.requests.slice(from).map(key).sort(), want.requests.slice(from).map(key).sort(), 'unordered requests (spec vs Node)');
        });
    }
}

// ---- records3.json (engine 3 blocks, expected written from engine3 SPEC.md) -----------------
// Node is the server side: runsOn "device" cases are skipped, expectedDevice is ignored.
// Never written by ENGINE_SHARED_WRITE: a failure is a spec-vs-Node difference to report.
{
    const doc = load('records3.json');
    let js3 = null;
    try { js3 = require('../providers/types/jsonSourceBlocks'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
    const { nextHop } = require('../lib/providers/safeFetch');
    test('records3.json: names unique, every case since 3, expected from the spec or Node engine 3', () => {
        const names = doc.cases.map((c) => c.name);
        assert.equal(new Set(names).size, names.length);
        for (const c of doc.cases) { assert.equal(c.since, 3, c.name); assert.match(c.expectedFrom, /^(spec|node-engine3@[0-9a-f]{7,40})$/, c.name); }
    });
    const mockDeps3 = (c, clock) => {
        const requests = [];
        const used = new Map();
        function answer(url) {
            const all = c.answers.filter((a) => a.url === url);
            if (!all.length) throw new Error(`unexpected request ${url}`);
            const n = used.get(url) || 0; used.set(url, n + 1);
            return all[Math.min(n, all.length - 1)];
        }
        async function read(url, opts = {}) {
            let at = url;
            let method = opts.method || 'GET';
            let body = opts.body == null ? undefined : String(opts.body);
            let headers = { ...(opts.headers || {}) };
            for (let hop = 0; hop <= 5; hop++) {
                requests.push({ url: at, headers: { ...headers }, ...(method !== 'GET' ? { method } : {}), ...(body !== undefined ? { body } : {}) });
                const a = answer(at);
                if (a.fail === 'reset') throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
                if (a.fail === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'AbortError', stepTimeout: true });
                // slowMs (wave 2 C7, server cases): the answer comes after slowMs; a read whose
                // timeoutMs is below that times out at once, as the reader's own step timer would (rb8 form).
                if (Number.isFinite(a.slowMs) && Number(opts.timeoutMs) < a.slowMs) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'AbortError', stepTimeout: true });
                const h = Object.fromEntries(Object.entries(a.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
                if (a.status >= 300 && a.status < 400 && h.location) {
                    if (opts.followRedirects === false) return { status: a.status, text: '', retryAfter: h['retry-after'] || null, url: at, location: h.location };
                    const next = new URL(h.location, at).href;
                    ({ method, body, headers } = nextHop({ status: a.status, method, body, headers, from: at, to: next, secretValues: opts.secretValues || [] }));
                    at = next;
                    continue;
                }
                const buf = a.bytesBase64 != null ? Buffer.from(a.bytesBase64, 'base64') : Buffer.from(a.text || '', 'utf8');
                const out = { status: a.status, retryAfter: h['retry-after'] || null, url: a.finalUrl || at };
                return opts.bytes ? { ...out, bytes: buf } : { ...out, text: buf.toString('utf8') };
            }
            throw new Error(`too many redirects from ${url}`);
        }
        read.acceptsBody = true;
        const secrets = c.secrets || {};
        return { requests, deps: {
            read,
            imdbOf: c.imdbLate ? () => new Promise(() => {}) : async () => c.imdb,
            runtimeMinutes: async () => c.runtimeMinutes,
            titleInfo: async (type, id) => {
                const t = clock.title || {};
                void type; void id;
                return { title: t.titleText == null ? null : t.titleText, year: t.year == null ? null : t.year };
            },
            secret: (ref) => (Object.prototype.hasOwnProperty.call(secrets, ref) ? secrets[ref] : 'fixture-secret'),
            cachedTags: () => undefined, probeLater: () => {}, now: () => clock.now,
            storeBase: () => (c.storeAnswer === undefined ? true : c.storeAnswer),
            renewBase: () => false,
            baseOf: (id, seed) => seed,
        } };
    };
    // alsoCompare (wave 2): row fields a case also compares, null when absent (videoCodec, selectableAudio).
    const projectRow3 = (r, extra = []) => ({
        ...projectRow(r), ...(r.durationSec != null ? { durationSec: r.durationSec } : {}), serverLabel: r.serverLabel,
        ...(r.thumbnails ? { thumbnails: { vtt: r.thumbnails.vtt, ...(r.thumbnails.sprite ? { sprite: r.thumbnails.sprite } : {}), headers: r.thumbnails.headers } } : {}),
        ...Object.fromEntries(extra.map((k) => [k, r[k] === undefined ? null : r[k]])),
    });
    const build = (c, deps) => jsonSource.create(c.record, { deps });
    const runCase3 = async (c) => {
        if (js3) js3._reset();
        const titles = c.titles || [c.title];
        const nows = Array.isArray(c.now) ? c.now : titles.map(() => c.now);
        const clock = { now: nows[0], title: titles[0] };
        const { requests, deps } = mockDeps3(c, clock);
        let engine;
        try { engine = build(c, deps); } catch (e) {
            if (e.code !== 'RECORD_INVALID') throw e;
            return [{ outcome: 'invalid', message: e.message, requests: [] }];
        }
        const out = [];
        for (let i = 0; i < titles.length; i++) {
            const t = titles[i];
            clock.now = nows[i]; clock.title = t;
            const from = requests.length;
            const got = await quiet(async () => {
                try {
                    const rows = await engine.resolveTitle(t.tmdbId, t.type, t.season, t.episode);
                    if (rows.titleMiss) return { outcome: 'wrongFilm' };
                    if (rows.notListed) return { outcome: 'notListed', ...(rows.why ? { why: rows.why } : {}) };
                    return { outcome: 'rows', rows: rows.map((r) => projectRow3(r, c.alsoCompare || [])), ...(rows.upstreamError ? { upstreamError: rows.upstreamError } : {}) };
                } catch (e) {
                    if (/^unexpected request /.test(e.message)) throw e;
                    const th = e.throttleScope === 'provider';
                    return { outcome: 'error', message: e.message, error: { ...(e.status ? { status: e.status } : {}), throttled: th, ...(th ? { retryAfterSec: e.retryAfter } : {}) } };
                }
            });
            got.requests = requests.slice(from);
            out.push(got);
        }
        return out;
    };
    for (const c of doc.cases) {
        const wants = Array.isArray(c.expected) ? c.expected : [c.expected];
        const invalid = wants[0].outcome === 'invalid';
        const skip = (c.runsOn === 'device' && 'device-only case: Node runs server-side')
            || (!js3 && 'providers/types/jsonSourceBlocks.js absent');
        test(`records3.json ${c.name}`, { skip }, async () => {
            const gots = JSON.parse(JSON.stringify(await runCase3(c)));
            if (invalid) {
                assert.equal(gots[0].outcome, 'invalid', gots[0].message);
                assert.ok(gots[0].message.includes(`${wants[0].invalid.path}:`), `error names ${wants[0].invalid.path}: ${gots[0].message}`);
                if (wants[0].invalid.contains) assert.ok(gots[0].message.includes(wants[0].invalid.contains), gots[0].message);
                return;
            }
            assert.equal(gots.length, wants.length);
            wants.forEach((want, i) => {
                const got = gots[i]; const at = `call ${i + 1}`;
                assert.equal(got.outcome, want.outcome, `${at} outcome: ${got.message || got.why || ''}`);
                if (want.why !== undefined) assert.equal(got.why, want.why, `${at} why`);
                if (want.rows) assert.deepEqual(got.rows, want.rows, `${at} rows`);
                if (want.upstreamError !== undefined || got.upstreamError !== undefined) assert.equal(got.upstreamError, want.upstreamError, `${at} upstreamError`);
                if (want.error) assert.deepEqual(got.error, want.error, `${at} error`);
                if (want.message !== undefined) assert.equal(got.message, want.message, `${at} error text`);
                const from = want.requestsUnordered ? want.requestsUnordered.from : want.requests.length;
                assert.deepEqual(got.requests.slice(0, from), want.requests.slice(0, from), `${at} ordered requests`);
                assert.deepEqual(got.requests.slice(from).map(key3).sort(), want.requests.slice(from).map(key3).sort(), `${at} unordered requests`);
            });
        });
    }
    const key3 = (r) => JSON.stringify(r);
}
