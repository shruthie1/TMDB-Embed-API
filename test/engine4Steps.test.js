'use strict';
// Wave 4 interface (moves/w4-design/INTERFACE.md): step parts in providers/types/steps/.
// A dummy part, written to a temporary folder, owns a new block, a key in a built block,
// a key inside an existing key (languages.oneClaimWins), a value name before the first
// step and a sources.mode. It runs at every call point. No shared file is edited for it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const Books = require('../providers/types/jsonSourceBooks');

const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };

const DUMMY = `'use strict';
const calls = [];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
module.exports = {
    name: 'dummy', calls,
    owns: ['playback', 'sources.dummyOrder', 'languages.oneClaimWins.evidence'],
    valuesBefore: (source) => (isObj(source.playback) ? ['token', 'front'] : []),
    checkKeys(source, c) {
        if (source.playback !== undefined && !(isObj(source.playback) && source.playback.tag === 'x')) c.err('source.playback.tag', "'x'");
        if (source.sources && source.sources.dummyOrder !== undefined && source.sources.dummyOrder !== 'reverse') c.err('source.sources.dummyOrder', "'reverse'");
    },
    settingsOf: (source) => (isObj(source.playback) ? { reverse: Boolean(source.sources && source.sources.dummyOrder) } : null),
    runMode: {
        phased: async (s, ctx, runs, plan) => {
            calls.push('mode:' + plan.list.join(','));
            const out = [];
            for (const run of runs) { const rows = await run(null); if (Array.isArray(rows)) out.push(...rows); }
            return out;
        },
    },
    steps: {
        hostOrder: async (s, ctx, order) => { calls.push('hostOrder:' + order.length); return [...order].reverse(); },
        onHost: async (s, ctx, host) => { calls.push('onHost:' + host); return { front: host.replace('https://', '') }; },
        hostsFailed: async (s, ctx, info) => { calls.push('hostsFailed:' + info.errors.length); return Object.assign(new Error('dummy: ranked ' + info.errors.map((x) => x.error.status).join(',')), { status: info.errors[0].error.status }); },
        session: async (s, ctx) => { calls.push('session'); ctx.books.book('seen', { ttlMs: 60000, max: 5 }).set('t', 1); return { values: { token: 'tok1' } }; },
        askPlan: async (s, ctx, plan) => { calls.push('askPlan'); return ctx.settings.reverse ? { ...plan, list: [...plan.list].reverse() } : plan; },
        onAnswer: async (s, ctx, found) => {
            calls.push('onAnswer:' + ctx.value);
            for (const l of found.links) l.plan = { language: ctx.value === 'a' ? 'Telugu' : null, drop: ctx.value !== 'a', reason: ctx.value === 'a' ? null : 'test' };
            return found;
        },
        masterRead: async (s, ctx, m) => { calls.push('masterRead:' + ctx.value + ':' + (m.text.includes('#EXTM3U') ? 'text' : '-')); return m.row; },
        rowOf: (s, ctx, row) => { calls.push('rowOf:' + ctx.value); return { ...row, dummy: ctx.value }; },
        checkRow: async (s, ctx, row) => { calls.push('checkRow:' + ctx.value); return row; },
        finishRows: async (s, ctx, rows) => { calls.push('finishRows:' + rows.length); const out = rows.slice(); out.upstreamError = 'dummy: note'; return out; },
    },
};
`;

function withDummy() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steps-'));
    fs.writeFileSync(path.join(dir, '1dummy.js'), DUMMY);
    const loaded = STEPS.loadFrom(dir);
    const undo = STEPS._use(loaded.parts);
    return { part: loaded.parts[0], undo: () => { undo(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
function record(extra = {}) {
    return { id: 'fx4-steps', label: 'Fx4Steps', type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {},
            requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}?t={v.token}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url', language: 'language' },
            sources: { mode: 'phased', askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer' }, dummyOrder: 'reverse' },
            languages: { oneClaimWins: { language: 'Telugu', evidence: { mpd: true } } },
            playback: { tag: 'x' }, ...extra } };
}

test('no step part: the registry is empty and changes nothing', () => {
    // Without a step part, as today (a loaded part may own some of these keys).
    const undo = STEPS._use([]);
    try {
        assert.deepEqual(STEPS.parts().map((p) => p.name), []);
        const src = { engine: 3, sources: { mode: 'all' } };
        assert.equal(STEPS.baseView(src), src);
        assert.equal(STEPS.settingsOf(src), null);
        assert.deepEqual(STEPS.valuesBefore(src), []);
        // Without the part, every key it owns is refused as today.
        const msg = errorOf(record());
        for (const want of ['source.playback: unknown field', 'source.sources.mode: not built yet', 'source.sources.dummyOrder: unknown field', 'source.languages.oneClaimWins.language']) assert.ok(msg.includes(want), `${want} in ${msg}`);
    } finally { undo(); }
});

test('a dummy part in a folder: its keys check, the record runs, every call point runs in order', async () => {
    const { part, undo } = withDummy();
    try {
        assert.equal(errorOf(record()), null);
        // The part checks its own keys; the engine's checks still run on the rest.
        assert.match(errorOf(record({ playback: { tag: 'y' } })), /source\.playback\.tag: 'x'/);
        assert.match(errorOf(record({ playback: { tag: 'x' }, sources: { mode: 'phased', askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer' }, dummyOrder: 'up' } })), /dummyOrder: 'reverse'/);
        // Server only.
        assert.match(errorOf(record({ playback: { tag: 'x', on: 'device' } })), /source\.playback\.on: shared engine steps run on the server only/);
        // A key the part does not own in that key is still refused by the engine.
        assert.match(errorOf(record({ languages: { oneClaimWins: { language: 'Telugu', other: 1 } } })), /oneClaimWins\.language/);

        const seen = [];
        const answer = (src) => ({ status: 200, text: JSON.stringify({ data: { id: '9041', masters: [{ url: `https://h1.example.com/${src}/1.m3u8`, language: 'Tamil' }] } }) });
        const answers = {
            'https://api.example/m/9041/a?t=tok1': answer('a'), 'https://api.example/m/9041/b?t=tok1': answer('b'),
            'https://h1.example.com/a/1.m3u8': { status: 200, text: MASTER }, 'https://h1.example.com/b/1.m3u8': { status: 200, text: MASTER },
        };
        const deps = { read: async (url) => { seen.push(url); const a = answers[url]; if (!a) throw new Error(`unexpected ${url}`); return { url, retryAfter: null, ...a }; },
            imdbOf: async () => null, runtimeMinutes: async () => null, now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
        require('../providers/types/jsonSourceBlocks')._reset();
        part.calls.length = 0;
        const rows = await quiet(() => jsonSource.create(record(), { deps }).resolveTitle('9041', 'movie'));
        // askPlan reversed the list; the part's mode ran the sources in that order.
        assert.deepEqual(part.calls, ['session', 'askPlan', 'mode:b,a', 'onAnswer:b', 'masterRead:b:text', 'rowOf:b', 'checkRow:b',
            'onAnswer:a', 'masterRead:a:text', 'rowOf:a', 'checkRow:a', 'finishRows:2']);
        assert.deepEqual(seen.filter((u) => u.includes('api.example')), ['https://api.example/m/9041/b?t=tok1', 'https://api.example/m/9041/a?t=tok1']);
        assert.equal(rows.length, 2);
        // The language plan decides the label (link.plan): a is Telugu, b is dropped to none (not Tamil).
        const byDummy = Object.fromEntries(rows.map((r) => [r.dummy, r]));
        assert.deepEqual(byDummy.a.languages, ['Telugu']);
        assert.ok(!(byDummy.b.languages || []).includes('Tamil'), JSON.stringify(byDummy.b.languages));
        assert.equal(rows.upstreamError, 'dummy: note');
        // Books: the part wrote its own scope of this record's store.
        assert.equal(Books.of(record()).scope('dummy').book('seen').get('t'), 1);
        // A trial writes no book.
        require('../providers/types/jsonSourceBlocks')._reset();
        await quiet(() => jsonSource.create(record(), { deps, trial: true }).resolveTitle('9041', 'movie'));
        assert.equal(Books.of(record()).scope('dummy').book('seen').get('t'), undefined);
    } finally { undo(); }
});

test('host walk call points: order, values per host, the error when all fail', async () => {
    const { part, undo } = withDummy();
    try {
        const rec = record({ hosts: { walk: { list: ['https://w2.example'] } } });
        rec.source.base = 'https://w1.example';
        rec.source.sources = { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'answer' } };
        rec.source.requests = [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}?t={v.token}&f={v.front}' } }];
        assert.equal(errorOf(rec), null);
        const seen = [];
        const deps = { read: async (url) => { seen.push(url); return { url, retryAfter: null, status: url.includes('w2') ? 503 : 500, text: '' }; },
            imdbOf: async () => null, runtimeMinutes: async () => null, now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
        require('../providers/types/jsonSourceBlocks')._reset();
        part.calls.length = 0;
        const err = await quiet(() => jsonSource.create(rec, { deps, trial: true }).resolveTitle('9041', 'movie').then(() => null, (e) => e));
        assert.deepEqual(seen, ['https://w2.example/m/9041/a?t=tok1&f=w2.example', 'https://w1.example/m/9041/a?t=tok1&f=w1.example']);
        assert.deepEqual(part.calls.filter((c) => /^host|^onHost/.test(c)), ['hostOrder:2', 'onHost:https://w2.example', 'onHost:https://w1.example', 'hostsFailed:2']);
        assert.match(String(err && err.message), /dummy: ranked 503,500/);
    } finally { undo(); }
});

test('a record that writes none of the part keys runs exactly as with no part', async () => {
    const { part, undo } = withDummy();
    try {
        const rec = record();
        delete rec.source.playback; delete rec.source.languages;
        rec.source.sources = { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'answer' } };
        rec.source.requests = [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }];
        assert.equal(errorOf(rec), null);
        assert.equal(STEPS.settingsOf(rec.source), null);
        const answers = { 'https://api.example/m/9041/a': { status: 200, text: JSON.stringify({ data: { id: '9041', masters: [{ url: 'https://h1.example.com/a/1.m3u8' }] } }) },
            'https://h1.example.com/a/1.m3u8': { status: 200, text: MASTER } };
        const deps = { read: async (url) => ({ url, retryAfter: null, ...(answers[url] || { status: 404, text: '' }) }), imdbOf: async () => null,
            runtimeMinutes: async () => null, now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
        part.calls.length = 0;
        const withPart = await quiet(() => jsonSource.create(rec, { deps, trial: true }).resolveTitle('9041', 'movie'));
        assert.deepEqual(part.calls, []);
        undo();
        const without = await quiet(() => jsonSource.create(rec, { deps, trial: true }).resolveTitle('9041', 'movie'));
        assert.deepEqual(JSON.parse(JSON.stringify(withPart)), JSON.parse(JSON.stringify(without)));
    } finally { undo(); }
});

test('the registry refuses a bad part: unknown call point, an engine key, a key owned twice', () => {
    const ok = { name: 'one', owns: ['sources.oneKey'], checkKeys() {}, settingsOf: () => null };
    assert.throws(() => STEPS._use([{ ...ok, steps: { nowhere: () => {} } }]), /not a call point/);
    assert.throws(() => STEPS._use([{ ...ok, owns: ['sources.askEach'] }]), /the engine owns this key/);
    assert.throws(() => STEPS._use([{ ...ok, owns: ['gate'] }]), /the engine runs this block/);
    assert.throws(() => STEPS._use([ok, { ...ok, name: 'two' }]), /is owned by one/);
    assert.throws(() => STEPS._use([{ ...ok, runMode: { hedge: async () => [] } }]), /a new sources.mode value/);
});

test('request header cap: 10 by default, up to 16 when the record asks (wave 4 decision 1)', () => {
    const headers = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`X-H${i}`, 'v']));
    const rec = (n, max) => ({ id: 'fx4-h', label: 'Fx4H', type: 'json-source', state: 'on', hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example', ...(max ? { requestHeadersMax: max } : {}),
            requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' }, headers: headers(n) }],
            pick: { item: '', titleId: 'id' }, output: 'files', fields: { list: 'files', url: 'url' }, playbackHeaders: headers(n) } });
    assert.match(errorOf(rec(13)), /requests\.0\.headers: at most 10 headers/);
    const thirteen = errorOf(rec(13, 13));
    assert.ok(!/requests\.0\.headers/.test(thirteen || ''), thirteen);
    // Row headers keep the cap of 10.
    assert.match(thirteen, /playbackHeaders: at most 10 headers/);
    assert.match(errorOf(rec(3, 17)), /requestHeadersMax: a whole number 11 to 16/);
    const e2 = rec(3, 13); e2.source.engine = 2;
    assert.match(errorOf(e2), /requestHeadersMax: unknown field/);
});

test('books: life, size cap, scope per part, new store when the source changes', () => {
    let now = 1000;
    const b = Books._newBook({ ttlMs: 100, max: 2, now: () => now });
    b.set('a', 1); b.set('b', 2); b.set('c', 3);
    assert.deepEqual(b.keys(), ['b', 'c']);
    now += 100;
    assert.equal(b.get('b'), undefined);
    Books._reset();
    const rec = { id: 'fx4-b', source: { x: 1 } };
    Books.of(rec).scope('p1').book('k').set('a', 1);
    assert.equal(Books.of(rec).scope('p2').book('k').get('a'), undefined);
    assert.equal(Books.of(rec).scope('p1').book('k').get('a'), 1);
    assert.equal(Books.of({ ...rec, source: { x: 2 } }).scope('p1').book('k').get('a'), undefined);
});

test('deploy guard lists the step part folder', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'runtime-deps.js'), 'utf8');
    assert.match(src, /PROVIDER_DIRS = \[[^\]]*'types\/steps'/);
    const files = require('../scripts/runtime-deps').requiredFiles(path.join(__dirname, '..'), 'apiServer.js');
    assert.ok(files.includes('providers/types/jsonSourceSteps.js') && files.includes('providers/types/jsonSourceBooks.js'));
});

// ---- P0b (moves/w4-design/P0B.md): additions for parts A to D -------------------------------
const http = require('node:http');
const J3 = require.resolve('../providers/types/jsonSourceBlocks');

/** A real local server: routes(host, url) gives { status, body, delayMs } or 'hang'. The read maps https://<host> to it. */
async function localSource(routes) {
    const open = new Set();
    const srv = http.createServer((req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        const r = routes(req.headers['x-host'], req.url, req.headers);
        if (r === 'hang') return;
        setTimeout(() => { if (!res.destroyed) { res.writeHead(r.status || 200); res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)); } }, r.delayMs || 0);
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const seen = [];
    const read = async (url, o = {}) => {
        seen.push(url);
        const u = new URL(url);
        const signals = [AbortSignal.timeout(o.timeoutMs || 1500), ...(o.signal ? [o.signal] : []), ...(o.cancel ? [o.cancel] : [])];
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.any(signals) });
        return { status: r.status, text: await r.text(), retryAfter: r.headers.get('retry-after'), url };
    };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, seen, close };
}
const depsOf = (read) => ({ read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {} });

const STUB_A = `'use strict';
// Stub of part A: session values, list at run time, query text, cross product, fallback, phased mode.
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ae = (src) => (src.sources && isObj(src.sources.askEach) ? src.sources.askEach : {});
module.exports = {
    name: 'asksStub',
    owns: ['session', 'sources.askEach.listPath', 'sources.askEach.query', 'sources.askEach.times', 'sources.askEach.fallbackWithout', 'throttle'],
    givesList: (src) => Boolean(ae(src).listPath),
    valuesBefore: (src) => [...(src.session ? ['token'] : []), ...(ae(src).query ? ['q'] : []), ...(ae(src).times ? ['track', 'res'] : [])],
    queryValues: (src) => (ae(src).query ? ['q'] : []),
    checkKeys() {},
    settingsOf: (src) => (src.session || ae(src).listPath || ae(src).query || src.throttle ? { session: src.session || null, ask: ae(src), throttle: Boolean(src.throttle) } : null),
    steps: {
        session: async (s, ctx) => {
            if (!ctx.settings.session) return null;
            const r = await s.read(ctx.settings.session.url.replace('{tmdb}', s.title.tmdbId), {});
            const j = JSON.parse(r.text);
            ctx.title.ids = j.ids;
            return { values: { token: j.token } };
        },
        askPlan: async (s, ctx, plan) => {
            const a = ctx.settings.ask;
            let list = plan.list;
            if (a.listPath && a.listPath.from === 'session') list = ['plain', ...ctx.title.ids];
            if (a.listPath && a.listPath.from === 'step') list = ((plan.answer || {})[a.listPath.path] || []).map((t) => String(t[a.listPath.idPath]));
            const out = { ...plan, list };
            if (a.times) { out.list = list.flatMap((id) => a.times.list.map((r) => id + '.' + r)); if (a.fallbackWithout) out.whenEmpty = a.times.list.map((r) => 'shared.' + r); }
            if (ctx.settings.throttle) out.throttleScope = 'item';
            return out;
        },
        askValues: async (s, ctx, value) => {
            const a = ctx.settings.ask;
            if (a.times) { const [track, res] = value.split('.'); return { track, res }; }
            if (a.query) return { q: value === 'plain' ? '' : a.query.each.replace('{v.src}', value) };
            return null;
        },
        onReply: async (s, ctx, reply) => (reply.status === 200 && /Just a moment/.test(reply.text) ? { blocked: 'cf-mitigated' } : null),
        hostsFailed: async (s, ctx, info) => { s.run.walkErrors = info.errors.map((x) => [x.host, x.error.status, Boolean(x.error.blocked)]); return info.error; },
    },
    runMode: {
        phased: async (s, ctx, runs, plan) => {
            const results = new Array(runs.length);
            const promises = runs.map((run, i) => run(null).then((rows) => { results[i] = { rows }; }, (e) => { results[i] = { e }; }));
            const timer = setTimeout(() => ctx.phase.end('step cap'), ctx.settings.session.stepMs);
            Promise.all(promises).then(() => ctx.phase.end('all answered'));
            await ctx.phase.ended;
            clearTimeout(timer);
            // Sources done before the end are read to the end; a cut source runs on as a late answer.
            await Promise.all(promises.filter((p, i) => ctx.phase.info(i) && !ctx.phase.info(i).cut));
            const out = runs.map((r, i) => (ctx.phase.info(i) && ctx.phase.info(i).cut ? { e: Object.assign(new Error('cut'), { name: 'AbortError' }) } : results[i]));
            return require(${JSON.stringify(J3)}).joinSources(s, out);
        },
    },
};
`;
// Stub of part D: a source the phase cut gets one late sourceDone with its rows (D5); kept while the config holds.
const STUB_D = `'use strict';
module.exports = {
    name: 'lateStub', owns: ['late.lateRows'],
    checkKeys() {}, settingsOf: (src) => (src.late && src.late.lateRows ? {} : null),
    steps: {
        sourceDone: async (s, ctx, info) => {
            (ctx.title.done = ctx.title.done || []).push([info.value, info.ok, Boolean(info.cut), Boolean(info.late)]);
            if (!info.late) return;
            const urls = await ctx.returnedUrls();
            (globalThis.lateSeenP0b = globalThis.lateSeenP0b || []).push({ value: info.value, rows: info.rows.map((r) => r.url), error: Boolean(info.error), returned: urls, same: ctx.sameConfig() });
            if (!ctx.sameConfig()) return;
            const b = ctx.books.book('late', { ttlMs: 300000, max: 500 });
            b.set(s.title.tmdbId, [...(b.get(s.title.tmdbId) || []), ...info.rows.filter((r) => !urls.includes(r.url)).map((r) => ({ ...r }))]);
        },
        finishRows: async (s, ctx, rows) => {
            const kept = ctx.books.book('late', { ttlMs: 300000, max: 500 }).get(s.title.tmdbId) || [];
            return [...rows, ...kept.filter((k) => !rows.some((r) => r.url === k.url))];
        },
    },
};
`;
// Stub of part C: one plan over every answer of the phase; the last Telugu claim wins; a late claim is not stamped.
const STUB_C = `'use strict';
const planFor = (t, link, late) => {
    if (link.language !== 'Telugu') return { language: link.language || null, drop: false, reason: null };
    if (late) return { language: null, drop: true, reason: 'duplicate' };
    const claims = t.order.flatMap((v) => (t.answers[v] || []).filter((l) => l.language === 'Telugu').map((l) => l.url));
    const win = claims[claims.length - 1];
    return link.url === win ? { language: 'Telugu', drop: false, reason: null } : { language: null, drop: true, reason: 'duplicate' };
};
module.exports = {
    name: 'planStub', owns: ['languages.oneClaimWins.evidence'],
    takes: (src) => (src.languages && src.languages.oneClaimWins && src.languages.oneClaimWins.evidence ? ['languages.oneClaimWins'] : []),
    checkKeys() {}, settingsOf: (src) => (src.languages && src.languages.oneClaimWins && src.languages.oneClaimWins.evidence ? {} : null),
    steps: {
        askPlan: async (s, ctx, plan) => { ctx.title.order = plan.list; ctx.title.answers = {}; return plan; },
        sourceDone: async (s, ctx, info) => { if (info.ok && !info.late) ctx.title.answers[info.value] = info.links; },
        onAnswer: async (s, ctx, found) => {
            const late = ctx.phase.why() !== null && ctx.phase.info(ctx.phase.names.indexOf(ctx.value)) && ctx.phase.info(ctx.phase.names.indexOf(ctx.value)).cut;
            const when = ctx.phase.parallel && !late ? ctx.phase.ended : Promise.resolve();
            for (const l of found.links) l.planWait = when.then(() => planFor(ctx.title, l, late));
            return found;
        },
        checkRow: async (s, ctx, row) => (/pmt/.test(row.url) && !row.languages.length ? { ...row, languages: ['Telugu'], languageSource: 'ts-pmt' } : row),
    },
};
`;
// Stub of part B: rows carry a mark; a row whose language changed after its name is named again.
const STUB_B = `'use strict';
module.exports = {
    name: 'rowsStub', owns: ['playback'],
    checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
    steps: {
        rowOf: (s, ctx, row) => ({ ...row, name: 'Stub | ' + row.quality + ' | ' + (row.languages.join('/') || '?') }),
        nameRow: (s, ctx, row) => ({ ...row, name: 'Stub | ' + row.quality + ' | ' + (row.languages.join('/') || '?') }),
    },
};
`;

function withStubs() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steps-p0b-'));
    fs.writeFileSync(path.join(dir, '1asks.js'), STUB_A);
    fs.writeFileSync(path.join(dir, '2late.js'), STUB_D);
    fs.writeFileSync(path.join(dir, '3plan.js'), STUB_C);
    fs.writeFileSync(path.join(dir, '4rows.js'), STUB_B);
    // A helper beside the parts is not a part (R1).
    fs.writeFileSync(path.join(dir, 'asksHelper.js'), 'module.exports = { notAPart: true };');
    const loaded = STEPS.loadFrom(dir);
    const undo = STEPS._use(loaded.parts);
    return { names: loaded.parts.map((p) => p.name), undo: () => { undo(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const ENGINE3 = { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {} };
const rec4 = (id, source) => ({ id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [], source: { ...ENGINE3, ...source } });

test('P0b R1: only numbered files in the step folder are parts; a helper beside them is not loaded', () => {
    const { names, undo } = withStubs();
    try { assert.deepEqual(names, ['asksStub', 'lateStub', 'planStub', 'rowsStub']); } finally { undo(); }
    assert.ok(STEPS.PART_FILE.test('1asks.js') && !STEPS.PART_FILE.test('asksHelper.js') && !STEPS.PART_FILE.test('proofPlan.js'));
});

test('P0b draft record 1 (session, list from the session, query text, phased): fail, hang, late, one plan on every row', async () => {
    const { undo } = withStubs();
    const late = { status: 200, delayMs: 700, body: { data: { id: '9041', sources: [{ url: 'https://media.example/l.m3u8', language: 'Telugu' }] } } };
    const ans = (sources) => ({ status: 200, body: { data: { id: '9041', sources } } });
    const src = await localSource((host, url) => {
        if (host === 'media.example') return { status: 200, body: MASTER };
        if (url === '/embed/9041') return { status: 200, body: { token: 'tk1', ids: ['ok1', 'ok2', 'bad', 'hang', 'late'] } };
        const only = (/only=([a-z0-9]+)/.exec(url) || [])[1];
        if (!only) return ans([{ url: 'https://media.example/p.m3u8', language: 'Tamil' }]);
        if (only === 'ok1') return ans([{ url: 'https://media.example/a.m3u8', language: 'Telugu' }, { url: 'https://media.example/pmt.m3u8' }]);
        if (only === 'ok2') return ans([{ url: 'https://media.example/b.m3u8', language: 'Telugu' }]);
        if (only === 'bad') return { status: 500, body: 'no' };
        if (only === 'hang') return 'hang';
        return late;
    });
    try {
        const rec = rec4('fx4-p0b-m', { base: 'https://api.example',
            session: { url: 'https://api.example/embed/{tmdb}', stepMs: 400 },
            requests: [{ name: 'resolve', url: { movie: '{base}/resolve/{tmdb}?t={v.token}{v.q?}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'sources', url: 'url', language: 'language' },
            sources: { mode: 'phased', askEach: { as: 'src', fromStep: 'resolve', listPath: { from: 'session' }, query: { each: '&only={v.src}' } } },
            languages: { oneClaimWins: { language: 'Telugu', evidence: {} } }, late: { lateRows: {} }, playback: {}, throttle: {} });
        assert.equal(errorOf(rec), null);
        Books._reset();
        globalThis.lateSeenP0b = [];
        const t0 = Date.now();
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        const took = Date.now() - t0;
        // The phase ended at the step cap (400 ms): the hanging and the late source did not hold the answer.
        assert.ok(took < 1200, `took ${took}`);
        const asked = src.seen.filter((u) => u.includes('/resolve/'));
        assert.deepEqual(asked.slice().sort(), ['https://api.example/resolve/9041?t=tk1', ...['ok1', 'ok2', 'bad', 'hang', 'late'].map((x) => `https://api.example/resolve/9041?t=tk1&only=${x}`)].sort());
        const by = Object.fromEntries(rows.map((r) => [r.url.split('/').pop(), r]));
        assert.deepEqual(Object.keys(by).sort(), ['a.m3u8', 'b.m3u8', 'p.m3u8', 'pmt.m3u8']);
        // One plan over every answer: the last Telugu claim (ok2) wins, ok1's claim is dropped to no label.
        assert.deepEqual(by['b.m3u8'].languages, ['Telugu']);
        assert.deepEqual(by['a.m3u8'].languages, []);
        assert.deepEqual(by['p.m3u8'].languages, ['Tamil']);
        // checkRow labelled the untagged row; nameRow named it again (R8).
        assert.deepEqual(by['pmt.m3u8'].languages, ['Telugu']);
        assert.match(by['pmt.m3u8'].name, /\| Telugu$/);
        assert.match(by['a.m3u8'].name, /\| \?$/);
        assert.match(String(rows.upstreamError), /some sources were unavailable/);
        // The late source answers after the phase: one late sourceDone with its built row (labelled by the finished
        // plan), after the title returned its four urls; the next call carries it.
        await new Promise((ok) => setTimeout(ok, 1700));
        const lateOne = (globalThis.lateSeenP0b || []).filter((x) => x.value === 'late');
        assert.equal(lateOne.length, 1);
        assert.deepEqual(lateOne[0].rows, ['https://media.example/l.m3u8']);
        assert.deepEqual(lateOne[0].returned.slice().sort(), ['a.m3u8', 'b.m3u8', 'p.m3u8', 'pmt.m3u8'].map((x) => `https://media.example/${x}`).sort());
        assert.equal(lateOne[0].same, true);
        // The hanging source ends on its read limit: a late call with an error and no rows.
        for (const h of (globalThis.lateSeenP0b || []).filter((x) => x.value === 'hang')) assert.deepEqual([h.rows, h.error], [[], true]);
        const again = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        const l = again.find((r) => r.url.endsWith('/l.m3u8'));
        assert.ok(l, again.map((r) => r.url).join(' '));
        assert.deepEqual(l.languages, []);
    } finally { await src.close(); undo(); }
});

test('P0b draft record 1: sourceDone once per source (cut, then late), before onAnswer; ctx.title per title', async () => {
    const seen = [];
    const titles = new Set();
    const part = { name: 'probe', owns: ['sources.probeKey'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.probeKey ? {} : null),
        steps: {
            sourceDone: async (s, ctx, info) => { titles.add(ctx.title); seen.push(`done:${info.value}:${info.ok}`); },
            onAnswer: async (s, ctx, found) => { titles.add(ctx.title); seen.push(`answer:${ctx.value}`); return found; },
            checkRow: async (s, ctx, row) => { seen.push(`check:${ctx.value}`); return row; },
        } };
    const undo = STEPS._use([part]);
    const src = await localSource((host, url) => {
        if (host === 'media.example') return { status: 200, body: MASTER };
        if (url.endsWith('/a')) return { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/a.m3u8' }] } } };
        if (url.endsWith('/b')) return { status: 500, body: 'x' };
        return { status: 404, body: '' };
    });
    try {
        const rec = rec4('fx4-p0b-done', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'all', askEach: { as: 'src', list: ['a', 'b', 'c'], fromStep: 'answer' }, probeKey: 1 } });
        assert.equal(errorOf(rec), null);
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.equal(rows.length, 1);
        assert.deepEqual(seen.filter((x) => x.startsWith('done')).sort(), ['done:a:true', 'done:b:false', 'done:c:false']);
        assert.ok(seen.indexOf('done:a:true') < seen.indexOf('answer:a') && seen.indexOf('answer:a') < seen.indexOf('check:a'));
        assert.equal(titles.size, 1);
        await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.equal(titles.size, 2, 'a second title gets its own ctx.title');
    } finally { await src.close(); undo(); }
});

test('P0b draft record 2 (host walk, hedge, plain ask last, challenge page): blocked never parsed, next source wins', async () => {
    const { undo } = withStubs();
    const src = await localSource((host, url) => {
        if (host === 'media.example') return { status: 200, body: MASTER };
        const sources = (/sources=([a-z0-9]+)/.exec(url) || [])[1] || 'default';
        if (sources === 's4') return host === 'w1.example' ? { status: 503, body: '' } : { status: 200, body: '<html>Just a moment...</html>' };
        return { status: 200, body: { data: { id: '9041', masters: [{ url: `https://media.example/${sources}.m3u8` }] } } };
    });
    try {
        const rec = rec4('fx4-p0b-s', { base: 'https://w1.example', hosts: { walk: { list: ['https://w2.example'] } },
            requests: [{ name: 'answer', url: { movie: '{base}/movie?id={tmdb}&mode=json{v.q?}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'hedge', afterMs: 200, askEach: { as: 'src', list: ['s4', 's1', 'plain'], fromStep: 'answer', query: { each: '&sources={v.src}' } } } });
        assert.equal(errorOf(rec), null);
        const deps = depsOf(src.read);
        const rows = await quiet(() => jsonSource.create(rec, { deps, trial: true }).resolveTitle('9041', 'movie'));
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/s1.m3u8']);
        const s4 = src.seen.filter((u) => u.includes('sources=s4'));
        assert.deepEqual(s4.map((u) => new URL(u).hostname).sort(), ['w1.example', 'w2.example']);
        // The plain ask (blank query text) went out with no query part.
        assert.ok(src.seen.some((u) => /mode=json$/.test(u)));
    } finally { await src.close(); undo(); }
});

test('P0b: onReply blocked keeps the status and marks blocked; a part error keeps its own fields (R6)', async () => {
    const thrown = Object.assign(new Error('dead first segment'), { status: 403, code: 'DEAD', retryAfter: 7 });
    const part = { name: 'probe', owns: ['sources.probeKey'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.probeKey ? {} : null),
        steps: {
            onReply: async (s, ctx, reply) => (/challenge/.test(reply.text) ? { blocked: 'cf-mitigated' } : null),
            checkRow: async () => { throw thrown; },
        } };
    const undo = STEPS._use([part]);
    const src = await localSource((host, url) => (host === 'media.example' ? { status: 200, body: MASTER }
        : url.endsWith('/a') ? { status: 200, body: 'challenge' } : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/b.m3u8' }] } } }));
    try {
        const rec = (list) => rec4('fx4-p0b-r6', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'inTurn', askEach: { as: 'src', list, fromStep: 'answer' }, probeKey: 1 } });
        const e1 = await quiet(() => jsonSource.create(rec(['a']), { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie').then(() => null, (e) => e));
        assert.equal(e1.blocked, true);
        assert.equal(e1.status, 200);
        assert.match(e1.message, /challenge page \(cf-mitigated\)/);
        const e2 = await quiet(() => jsonSource.create(rec(['b']), { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie').then(() => null, (e) => e));
        assert.equal(e2, thrown);
        assert.deepEqual([e2.status, e2.code, e2.retryAfter], [403, 'DEAD', 7]);
    } finally { await src.close(); undo(); }
});

test('P0b draft record 3 (list from an earlier answer, cross product, fallback when empty, mode all)', async () => {
    const { undo } = withStubs();
    let tracksGive = true;
    const src = await localSource((host, url) => {
        if (host === 'media.example') return { status: 200, body: MASTER };
        if (url === '/details/9041') return { status: 200, body: { data: { id: '9041' }, tracks: [{ id: 7 }, { id: 9 }] } };
        const m = /^\/video\/9041\/([a-z0-9]+)\/(\d)$/.exec(url);
        if (!m) return { status: 404, body: '' };
        if (m[1] === '9' && m[2] === '1') return { status: 500, body: 'x' };
        if (m[1] !== 'shared' && !tracksGive) return { status: 200, body: { data: { id: '9041', masters: [] } } };
        return { status: 200, body: { data: { id: '9041', masters: [{ url: `https://media.example/${m[1]}-${m[2]}.m3u8` }] } } };
    });
    try {
        const rec = rec4('fx4-p0b-c', { base: 'https://api.example',
            requests: [{ name: 'details', url: { movie: '{base}/details/{tmdb}' }, take: { cid: 'data.id' } }, { name: 'video', url: { movie: '{base}/video/{tmdb}/{v.track}/{v.res}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'all', askEach: { as: 'item', fromStep: 'video', listPath: { from: 'step', path: 'tracks', idPath: 'id' },
                times: { as: 'res', list: ['3', '2', '1'] }, fallbackWithout: { field: 'track' } } } });
        assert.equal(errorOf(rec), null);
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.deepEqual(rows.map((r) => r.url.split('/').pop()).sort(), ['7-1.m3u8', '7-2.m3u8', '7-3.m3u8', '9-2.m3u8', '9-3.m3u8']);
        assert.match(String(rows.upstreamError), /some sources were unavailable/);
        tracksGive = false;
        src.seen.length = 0;
        const shared = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.deepEqual(shared.map((r) => r.url.split('/').pop()).sort(), ['shared-1.m3u8', 'shared-2.m3u8', 'shared-3.m3u8']);
        assert.match(String(shared.upstreamError), /some sources were unavailable/, 'a failed first-round call keeps the answer partial');
    } finally { await src.close(); undo(); }
});

test('P0b: {v.q?} only for query text a part gives; blank is nothing; other text is refused at run time', async () => {
    const part = { name: 'probe', owns: ['sources.probeKey'], checkKeys() {}, valuesBefore: () => ['q'], queryValues: (src) => (src.sources && src.sources.probeKey ? ['q'] : []),
        settingsOf: (src) => (src.sources && src.sources.probeKey ? {} : null),
        steps: { askValues: async (s, ctx, v) => ({ q: v === 'a' ? '' : v === 'b' ? '&only=b' : '/../x#y' }) } };
    const undo = STEPS._use([part]);
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER } : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/1.m3u8' }] } } }));
    try {
        const rec = (url, list = ['a', 'b']) => rec4('fx4-p0b-q', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: url } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'all', askEach: { as: 'src', list, fromStep: 'answer' }, probeKey: 1 } });
        assert.equal(errorOf(rec('{base}/m/{tmdb}?x=1{v.q?}')), null);
        assert.match(errorOf(rec('{base}/m/{tmdb}?x=1{v.other?}')), /\{v\.other\?\}: only query text a step part gives/);
        const plain = rec('{base}/m/{tmdb}?x=1{v.q?}'); delete plain.source.sources.probeKey;
        assert.match(errorOf(plain), /\{v\.q\?\}/);
        await quiet(() => jsonSource.create(rec('{base}/m/{tmdb}?x=1{v.q?}'), { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.deepEqual(src.seen.filter((u) => u.includes('/m/')).sort(), ['https://api.example/m/9041?x=1', 'https://api.example/m/9041?x=1&only=b']);
        const bad = await quiet(() => jsonSource.create(rec('{base}/m/{tmdb}?x=1{v.q?}', ['c']), { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.equal(bad.notListed, true, 'text that is not query text is never put in the address');
    } finally { await src.close(); undo(); }
});

test('P0b: throttleScope item fails one source on a 429; without it one 429 stops the provider', async () => {
    const part = (scope) => ({ name: 'probe', owns: ['sources.probeKey'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.probeKey ? {} : null),
        steps: { askPlan: async (s, ctx, plan) => (scope ? { ...plan, throttleScope: scope } : plan) } });
    const src = await localSource((host, url) => (host === 'media.example' ? { status: 200, body: MASTER }
        : url.endsWith('/a') ? { status: 429, body: 'slow down' } : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/b.m3u8' }] } } }));
    const rec = rec4('fx4-p0b-429', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
        sources: { mode: 'inTurn', askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer' }, probeKey: 1 } });
    try {
        let undo = STEPS._use([part('item')]);
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        undo();
        assert.equal(rows.length, 1);
        assert.match(String(rows.upstreamError), /some sources were unavailable/);
        undo = STEPS._use([part(null)]);
        const e = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie').then(() => null, (x) => x));
        undo();
        assert.equal(e && e.throttleScope, 'provider');
    } finally { await src.close(); }
});

test('P0b: ctx.leftMs counts down the title budget; ctx.fillHeaders fills from this source', async () => {
    const got = [];
    const part = { name: 'probe', owns: ['sources.probeKey'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.probeKey ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => { got.push(ctx.leftMs(), ctx.fillHeaders({ Referer: '{base}/', 'X-Src': '{tmdb}' })); return found; } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER } : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/1.m3u8' }] } } }));
    try {
        const rec = rec4('fx4-p0b-left', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'answer' }, probeKey: 1 } });
        await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.ok(got[0] > 0 && got[0] <= 20000, String(got[0]));
        assert.deepEqual(got[1], { Referer: 'https://api.example/', 'X-Src': '9041' });
    } finally { await src.close(); undo(); }
});

// ---- P0b second round: D1 to D5, B1 ----------------------------------------------------------------

test('P0b D1, D2: a part brings its own body hook; decode.keyPart gives it the title values and one config field', async () => {
    const H = require('../providers/types/jsonSourceHooks');
    const seen = [];
    const part = { name: 'keyed', owns: ['decode.body.dataField'], checkKeys() {},
        valuesBefore: (src) => (src.decode && src.decode.keyPart ? ['session'] : []),
        settingsOf: (src) => (src.decode && src.decode.keyPart ? {} : null),
        hooks: { decode: { 'decrypt.testKeyed': { takes: 'body', about: 'test only', fn: (body, ctx) => {
            let other = null;
            try { ctx.config('other'); } catch (e) { other = e.message; }
            seen.push([ctx.values.session, ctx.config('keySuffix'), other, Object.isFrozen(ctx.values)]);
            const j = JSON.parse(body);
            return JSON.parse(Buffer.from(j[ctx.source.decode.body.dataField], 'base64').toString('utf8'));
        } } } },
        steps: { session: async () => ({ values: { session: 'S1' } }) } };
    // A part hook may not take an engine hook's name.
    assert.throws(() => STEPS._use([{ ...part, hooks: { decode: { 'decrypt.aesCbc': { takes: 'body', fn: () => ({}) } } } }]), /registered twice/);
    assert.throws(() => STEPS._use([{ ...part, hooks: { decode: { 'vidrock.key': { takes: 'body', fn: () => ({}) } } } }]), /not which server/);
    const undo = STEPS._use([part]);
    const answer = Buffer.from(JSON.stringify({ data: { id: '9041', masters: [{ url: 'https://media.example/a.m3u8' }] } })).toString('base64');
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER } : { status: 200, body: { data: answer } }));
    try {
        assert.ok(H.blockNames('decode').includes('decrypt.testKeyed'));
        assert.equal(H.blockTakes('decode', 'decrypt.testKeyed'), 'body');
        const rec = rec4('fx4-p0b-key', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
            decode: { hook: 'decrypt.testKeyed', body: { dataField: 'data' }, keyPart: { field: 'keySuffix' } },
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' } });
        assert.equal(errorOf(rec), null);
        // The engine checks keyPart: a body hook only, a value given before the steps.
        assert.match(errorOf({ ...rec, source: { ...rec.source, decode: { ...rec.source.decode, keyPart: { field: 'keySuffix', value: 'nope' } } } }), /decode\.keyPart\.value: names a value/);
        assert.match(errorOf({ ...rec, source: { ...rec.source, decode: { hook: 'decrypt.testKeyed', body: true, keyPart: { field: 'k', bytes: 15 } } } }), /decode\.keyPart\.bytes: 16, 24 or 32/);
        const deps = { ...depsOf(src.read), healValue: (id, field, fb) => (field === 'keySuffix' ? 'HEAL1' : fb) };
        const rows = await quiet(() => jsonSource.create(rec, { deps }).resolveTitle('9041', 'movie'));
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/a.m3u8']);
        assert.deepEqual(seen, [['S1', 'HEAL1', 'Fx4-p0b-key config other is not decode.keyPart.field'.replace('Fx4-p0b-key', 'fx4-p0b-key'), true]]);
    } finally { await src.close(); undo(); }
    assert.ok(!H.blockNames('decode').includes('decrypt.testKeyed'), 'a part hook leaves with its part');
});

test('P0b D3: one part\'s session values reach the next part\'s session', async () => {
    const order = [];
    const a = { name: 'first', owns: ['session'], checkKeys() {}, settingsOf: (src) => (src.session ? {} : null), valuesBefore: () => ['token'],
        steps: { session: async () => { order.push('first'); return { values: { token: 'T9' } }; } } };
    const b = { name: 'second', owns: ['find.titleSearch.byPart'], checkKeys() {}, settingsOf: (src) => (src.session ? {} : null), valuesBefore: () => ['seen'],
        steps: { session: async (s, ctx) => { order.push(`second:${ctx.values.token}`); return { values: { seen: `${ctx.values.token}x` } }; } } };
    const undo = STEPS._use([a, b]);
    const src = await localSource((host, url) => (host === 'media.example' ? { status: 200, body: MASTER }
        : { status: 200, body: { data: { id: '9041', masters: [{ url: `https://media.example/${url.split('/').pop()}.m3u8` }] } } }));
    try {
        const rec = rec4('fx4-p0b-sess', { base: 'https://api.example', session: {}, requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.seen}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' } });
        assert.equal(errorOf(rec), null);
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.deepEqual(order, ['first', 'second:T9']);
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/T9x.m3u8']);
    } finally { await src.close(); undo(); }
});

test('P0b D4: findTitle asks record steps and reads details; null runs the engine titleSearch; notListed stops', async () => {
    let mode = 'pick';
    const asked = [];
    const part = { name: 'finder', owns: ['find.titleSearch.byPart'], checkKeys() {}, valuesBefore: () => ['kw'], queryValues: () => ['kw'],
        settingsOf: (src) => (src.find && src.find.titleSearch && src.find.titleSearch.byPart ? {} : null),
        steps: { findTitle: async (s, ctx, api) => {
            if (mode === 'engine') return null;
            if (mode === 'none') return { notListed: 'no catalogue row' };
            const details = await api.titleDetails();
            const a = await api.ask('search', { kw: `&kw=${encodeURIComponent(details.original_title)}` });
            const b = await api.ask('search', { kw: '&kw=other' });
            asked.push(a.results.length, b.results.length, await api.ask('missing', {}).then(() => 'answer', (e) => e.message));
            return { item: a.results.find((r) => r.name === details.original_title), values: {} };
        } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host, url) => {
        if (host === 'media.example') return { status: 200, body: MASTER };
        if (url.startsWith('/s?')) return { status: 200, body: { results: url.includes('kw=Rise') ? [{ name: 'Wrong', id: '1' }, { name: 'Rise Roar Revolt', id: '77' }] : url.includes('q=RRR') ? [{ name: 'RRR', id: '55' }] : [] } };
        const id = url.split('/').pop();
        return { status: 200, body: { data: { id: '9041', masters: [{ url: `https://media.example/${id}.m3u8` }] } } };
    });
    const deps = { ...depsOf(src.read), titleInfo: async () => ({ title: 'RRR', year: '2022' }), titleDetails: async () => ({ original_title: 'Rise Roar Revolt' }) };
    try {
        const source = { base: 'https://api.example',
            requests: [{ name: 'search', url: { movie: '{base}/s?q={title}{v.kw?}' }, take: { titleId: 'id' } }, { name: 'play', url: { movie: '{base}/p/{v.titleId}' } }],
            find: { titleSearch: { step: 'search', list: 'results', title: 'name', byPart: true } }, pageProof: { sameTitle: {} },
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' } };
        const rec = rec4('fx4-p0b-find', source);
        assert.equal(errorOf(rec), null);
        const run = () => quiet(() => jsonSource.create(rec, { deps }).resolveTitle('9041', 'movie'));
        assert.deepEqual((await run()).map((r) => r.url), ['https://media.example/77.m3u8']);
        assert.deepEqual(asked, [2, 1, 'fx4-p0b-find findTitle: no step missing']);
        mode = 'engine';
        assert.deepEqual((await run()).map((r) => r.url), ['https://media.example/55.m3u8']);
        mode = 'none';
        const none = await run();
        assert.deepEqual([none.length, Boolean(none.notListed)], [0, true]);
    } finally { await src.close(); undo(); }
});

test('P0b D5: ctx.sameConfig turns false after a clear of the record; ctx.returnedUrls gives the returned urls', async () => {
    const seen = [];
    let returned = null;
    const part = { name: 'probe', owns: ['sources.probeKey'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.probeKey ? {} : null),
        steps: { checkRow: async (s, ctx, row) => {
            seen.push(ctx.sameConfig());
            Books.clearRecord(s.rec.id);
            seen.push(ctx.sameConfig());
            returned = ctx.returnedUrls();
            return row;
        } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER } : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/a.m3u8' }] } } }));
    try {
        const rec = rec4('fx4-p0b-gen', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'answer' }, probeKey: 1 } });
        await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.deepEqual(seen, [true, false]);
        assert.deepEqual(await returned, ['https://media.example/a.m3u8']);
    } finally { await src.close(); undo(); }
});

test('P0b B1: link.rowWait gives the row (no master or segment read); null reads as before; a rejection fails that master', async () => {
    const verified = [];
    const part = { name: 'rowsProbe', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => {
            for (const l of found.links) {
                if (l.url.endsWith('/own.mpd')) l.rowWait = Promise.resolve({ url: l.url, name: 'own', quality: '1080p', languages: ['Telugu'], headers: {} });
                else if (l.url.endsWith('/bad.m3u8')) l.rowWait = Promise.reject(Object.assign(new Error('route failed'), { status: 502 }));
                else l.rowWait = Promise.resolve(null);
            }
            return found;
        } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER }
        : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/own.mpd' }, { url: 'https://media.example/a.m3u8' }, { url: 'https://media.example/bad.m3u8' }] } } }));
    try {
        const rec = rec4('fx4-p0b-roww', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            verify: { firstSegment: { dead: 'mark' } }, playback: {} });
        assert.equal(errorOf(rec), null);
        const deps = { ...depsOf(src.read), verifyBytes: async (row) => { verified.push(row.url); return { ok: true }; } };
        const rows = await quiet(() => jsonSource.create(rec, { deps }).resolveTitle('9041', 'movie'));
        assert.deepEqual(rows.map((r) => r.url).sort(), ['https://media.example/a.m3u8', 'https://media.example/own.mpd']);
        assert.deepEqual(rows.find((r) => r.name === 'own').languages, ['Telugu']);
        assert.ok(!src.seen.some((u) => u.endsWith('/own.mpd') || u.endsWith('/bad.m3u8')), src.seen.join(' '));
        assert.deepEqual(verified, ['https://media.example/a.m3u8']);
    } finally { await src.close(); undo(); }
});

// ---- P0b B7 (P0B-REQUESTS): with fields.kind set, a kind a part states through its own key (keepsKinds) reaches the parts --
test('P0b B7: an mp4 entry of a mixed answer reaches the parts and becomes a row when a part keeps that kind; otherwise it stays dropped', async () => {
    const reached = [];
    const part = { name: 'kindProbe', owns: ['fields.probeKinds'], checkKeys() {}, settingsOf: (src) => (src.fields && src.fields.probeKinds ? {} : null),
        keepsKinds: (src) => src.fields.probeKinds,
        steps: { onAnswer: async (s, ctx, found) => {
            for (const l of found.links) {
                reached.push(`${new URL(l.url).pathname}:${l.kind || '-'}`);
                if (l.kind === 'mp4') l.rowWait = Promise.resolve({ url: l.url, name: 'file', quality: '1080p', languages: ['Telugu'], headers: {} });
            }
            return found;
        } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER }
        : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/a.m3u8', type: 'hls' }, { url: 'https://media.example/f.mp4', type: 'mp4' }, { url: 'https://media.example/d.mkv', type: 'mkv' }] } } }));
    const recOf = (id, kinds) => rec4(id, { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fileKind: 'hls', fields: { list: 'masters', url: 'url', kind: 'type', ...(kinds ? { probeKinds: kinds } : {}) } });
    try {
        const on = recOf('fx4-p0b-b7', ['mp4']);
        assert.equal(errorOf(on), null);
        const rows = await quiet(() => jsonSource.create(on, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.deepEqual(reached, ['/a.m3u8:-', '/f.mp4:mp4'], 'the mkv entry stays dropped: no part keeps it');
        assert.deepEqual(rows.map((r) => r.url).sort(), ['https://media.example/a.m3u8', 'https://media.example/f.mp4']);
        assert.deepEqual(rows.find((r) => r.name === 'file').languages, ['Telugu']);
        assert.ok(!src.seen.some((u) => u.endsWith('/f.mp4')), 'the part built the row: no read');
        reached.length = 0;
        const off = recOf('fx4-p0b-b7-off', null);
        assert.equal(errorOf(off), null);
        const old = await quiet(() => jsonSource.create(off, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.deepEqual(reached, [], 'no part on: the parts see nothing');
        assert.deepEqual(old.map((r) => r.url), ['https://media.example/a.m3u8'], 'opt-in: without the part key the mp4 entry is dropped as before');
    } finally { await src.close(); undo(); }
});

// ---- P0b round 3: part A requests A1 to A6 and the blank header (moves/w4-design/P0B-REQUESTS.md) ----

const walkRec = (id, extra = {}) => rec4(id, { base: 'https://h1.example', hosts: { walk: { list: ['https://h2.example', 'https://h3.example'] } },
    requests: [{ name: 'answer', url: { movie: '{base}/movie?id={tmdb}&src={v.src}' } }], pick: { item: 'source', titleId: 'id', notHereWhen: { path: 'source', is: 'null' } },
    output: 'master', fields: { list: 'list', url: 'url' }, ...extra });
const probePart = (steps, extra = {}) => ({ name: 'probe', owns: ['sources.probeKey'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.probeKey ? {} : null), steps, ...extra });
const srcHost = (url) => { const u = new URL(url); return `${u.searchParams.get('src')}@${u.hostname}`; };

test('P0b A3: two sources that walk hosts at once each ask every host once (own base per source)', async () => {
    // h3 answers, h1 and h2 fail; onHost of a waits at h2 so b moves on meanwhile (scratchpad w4a/race.js).
    const src = await localSource((host, url) => ({ status: host === 'h3.example' ? 200 : 503, body: { source: null }, delayMs: /src=b/.test(url) ? 20 : 0 }));
    const undo = STEPS._use([probePart({ onHost: async (s, ctx, host) => { if (ctx.value === 'a' && host.includes('h2')) await new Promise((ok) => setTimeout(ok, 80)); return null; } })]);
    try {
        const rec = walkRec('fx4-p0b-race', { sources: { mode: 'all', askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer' }, probeKey: 1 } });
        await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie').catch(() => null));
        assert.deepEqual(src.seen.map(srcHost).sort(), ['a@h1.example', 'a@h2.example', 'a@h3.example', 'b@h1.example', 'b@h2.example', 'b@h3.example']);
    } finally { await src.close(); undo(); }
});

// Today's mirror rule (check12 scenarios A, B, C): a 2xx answer ends a source's walk; later sources ask the first
// source's answering host when it is known, else their first host and then that host after the first source ended.
const mirrorPart = () => {
    const firstEnd = {};
    return probePart({
        hostOrder: async (s, ctx, order) => {
            const first = ctx.phase.names[0];
            const t = ctx.title;
            if (ctx.value !== first && t.answered && t.answered[first]) return [t.answered[first]];
            return order;
        },
        onHost: async (s, ctx, host) => {
            const t = ctx.title; t.answered = t.answered || {}; t.tried = t.tried || {};
            const first = ctx.phase.names[0];
            if (t.answered[ctx.value]) return 'answered on another host';
            const n = (t.tried[ctx.value] = (t.tried[ctx.value] || 0) + 1);
            if (ctx.value === first || n === 1) return null;
            if (!t.firstDone) t.firstDone = new Promise((ok) => { firstEnd.ok = ok; if (ctx.phase.isDone(0)) ok(); });
            await t.firstDone;
            return t.answered[first] === host ? null : 'not the first source\'s host';
        },
        onReply: async (s, ctx, reply) => {
            if (reply.status >= 200 && reply.status < 300) { const t = ctx.title; t.answered = t.answered || {}; t.answered[ctx.value] = new URL(reply.url).origin; }
            return null;
        },
        sourceDone: async (s, ctx, info) => { if (info.value === ctx.phase.names[0] && firstEnd.ok) firstEnd.ok(); else if (info.value === ctx.phase.names[0]) ctx.title.firstDone = Promise.resolve(); },
        hostsFailed: async (s, ctx, info) => (info.notHere ? { notListed: 'a host answered: not here' } : info.error),
    });
};

test('P0b A1, A2: onHost skip and hostsFailed not listed give today\'s mirror requests (10, 6, 5, all not listed)', async () => {
    const M = ['h1.example', 'h2.example', 'h3.example'];
    const scen = {
        A: (host, url) => (host === M[0] ? { status: 503, delayMs: /src=s4/.test(url) ? 300 : 0 } : { status: 200, body: { source: null } }),
        B: (host) => (host === M[0] ? { status: 503 } : { status: 200, body: { source: null } }),
        C: () => ({ status: 200, body: { source: null } }),
    };
    // Today's requests (showsst.js at dae6da1, scratchpad w4a/check12.js, mirrors renamed h1 h2 h3).
    const list = ['s4', 's1', 's3', 's2', 'plain'];
    const today = { A: [...list.map((v) => `${v}@h1.example`), ...list.map((v) => `${v}@h2.example`)], B: ['s4@h1.example', ...list.map((v) => `${v}@h2.example`)], C: list.map((v) => `${v}@h1.example`) };
    for (const n of ['A', 'B', 'C']) {
        const src = await localSource(scen[n]);
        const undo = STEPS._use([mirrorPart()]);
        try {
            const rec = walkRec(`fx4-p0b-mirror${n.toLowerCase()}`, { sources: { mode: 'hedge', afterMs: 100, firstErrorStops: true, askEach: { as: 'src', list, fromStep: 'answer' }, probeKey: 1 } });
            const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
            assert.deepEqual(src.seen.map(srcHost).sort(), today[n].sort(), n);
            assert.equal(Boolean(rows.notListed), true, n);
        } finally { await src.close(); undo(); }
    }
});

test('P0b A1, A2, A4: a skip reason, not listed only with a not-here host, https origins of the part only', async () => {
    const src = await localSource((host) => (host === 'extra.example' ? { status: 200, body: { source: null } } : { status: 503 }));
    const run = async (steps) => {
        const undo = STEPS._use([probePart(steps)]);
        src.seen.length = 0;
        try {
            const rec = walkRec('fx4-p0b-walk', { sources: { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'answer' }, probeKey: 1 } });
            return await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie').then((rows) => ({ rows }), (e) => ({ e })));
        } finally { undo(); }
    };
    try {
        // A4: a host the part adds is asked; a not-here answer there with failures before = the joined error, unless the part says not listed.
        let r = await run({ hostOrder: async (s, ctx, order) => [...order, 'https://extra.example'] });
        assert.deepEqual(src.seen.map(srcHost), ['a@h1.example', 'a@h2.example', 'a@h3.example', 'a@extra.example']);
        assert.match(String(r.e && r.e.message), /every host failed/);
        r = await run({ hostOrder: async () => ['https://extra.example'], hostsFailed: async () => ({ notListed: 'x' }) });
        assert.equal(r.rows && r.rows.notListed, true);
        // Without a not-here host, { notListed } is refused.
        r = await run({ hostOrder: async () => ['https://h1.example'], hostsFailed: async () => ({ notListed: 'x' }) });
        assert.match(String(r.e && r.e.message), /hostsFailed.*an Error/);
        r = await run({ hostOrder: async () => ['https://extra.example/path'] });
        assert.match(String(r.e && r.e.message), /hostOrder.*https origins/);
        // A1: every host skipped: nothing asked, not listed with the reason.
        r = await run({ onHost: async () => 'skip all' });
        assert.deepEqual(src.seen, []);
        assert.equal(r.rows && r.rows.notListed, true);
        assert.match(String(r.rows.why), /skip all/);
    } finally { await src.close(); }
});

test('P0b A5, A6: a part mode adds a source once; a run may outlive the title budget and answers late', async () => {
    const late = [];
    const part = { name: 'modeProbe', owns: ['sources.modeProbe'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.modeProbe ? {} : null),
        runMode: { probeMode: async (s, ctx, runs) => {
            const first = runs[0](null).then((rows) => ({ rows }), (e) => ({ e }));
            const added = runs.add('z');
            assert.equal(runs.add('z'), null);
            assert.throws(() => runs.add(''), /runs.add takes a value/);
            assert.throws(() => runs[0](null, { outlive: 0 }), /outlive/);
            // The slow source reads past the 1000 ms budget on its own limit; the phase cuts it first.
            const slow = runs.add('slow');
            assert.deepEqual(ctx.phase.names, ['a', 'z', 'slow']);
            slow(null, { outlive: 4000 }).catch(() => {});
            const got = await Promise.all([first, added(null).then((rows) => ({ rows }), (e) => ({ e }))]);
            ctx.phase.end('enough');
            return require(J3).joinSources(s, got);
        } },
        steps: { sourceDone: async (s, ctx, info) => { if (info.late) late.push({ value: info.value, rows: info.rows.map((r) => r.url) }); } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host, url) => (host === 'media.example' ? { status: 200, body: MASTER }
        : { status: 200, delayMs: /\/slow/.test(url) ? 1500 : 0, body: { data: { id: '9041', masters: [{ url: `https://media.example/${(/\/m\/9041\/([a-z]+)/.exec(url) || [])[1]}.m3u8` }] } } }));
    try {
        const rec = rec4('fx4-p0b-mode', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'probeMode', askEach: { as: 'src', list: ['a'], fromStep: 'answer' }, modeProbe: 1 } });
        rec.limits = { budgetMs: 1000 };
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.deepEqual(rows.map((r) => r.url).sort(), ['https://media.example/a.m3u8', 'https://media.example/z.m3u8']);
        await quiet(() => new Promise((ok) => setTimeout(ok, 1900)));
        assert.deepEqual(late, [{ value: 'slow', rows: ['https://media.example/slow.m3u8'] }]);
        assert.equal(src.seen.filter((u) => /\/m\/9041\/z/.test(u)).length, 1);
    } finally { await src.close(); undo(); }
});

test('P0b: with a part on, a header whose {v.<name>} value is blank or missing is left out; other headers stay', async () => {
    const got = [];
    const read = async (url, o = {}) => { got.push({ ...(o.headers || {}) }); return { status: 200, text: JSON.stringify({ data: { id: '9041', masters: [] } }), url }; };
    const source = { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' }, headers: { 'X-Sess': '{v.sess}', 'X-Pair': '{v.sess}-{tmdb}', Accept: '*/*' } }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, sources: { probeKey: 1 } };
    for (const given of [undefined, '', 'S1']) {
        const undo = STEPS._use([probePart({ session: async () => (given === undefined ? null : { values: { sess: given } }) }, { valuesBefore: () => ['sess'] })]);
        try { await quiet(() => jsonSource.create(rec4('fx4-p0b-hdr', source), { deps: depsOf(read) }).resolveTitle('9041', 'movie').catch(() => null)); } finally { undo(); }
    }
    assert.deepEqual(got, [{ Accept: '*/*' }, { Accept: '*/*' }, { 'X-Sess': 'S1', 'X-Pair': 'S1-9041', Accept: '*/*' }]);
});

// ---- P0b round 4: part B (B2, B3), part A final (A8, A9, A11, A12), part C (C1, C3) ----

const masterAns = (masters, extra = {}) => ({ status: 200, body: { data: { id: '9041', masters, ...extra } } });
const logged = async (fn) => {
    const lines = []; const log = console.log;
    console.log = (...a) => lines.push(a.map(String).join(' '));
    try { return { out: await fn().catch((e) => e), lines }; } finally { console.log = log; }
};

test('P0b B2: link.entry gives the raw entry (frozen, not enumerable); it never reaches a row or a log line', async () => {
    const seen = [];
    const part = { name: 'entryProbe', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => {
            for (const l of found.links) {
                seen.push({ keys: Object.keys(l), entry: l.entry, frozen: Object.isFrozen(l.entry) && Object.isFrozen(l.entry.extra), json: JSON.stringify(l) });
                assert.throws(() => { 'use strict'; l.entry.gate = false; });
            }
            return found;
        } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER }
        : masterAns([{ url: 'https://media.example/a.m3u8', res: 1080, gate: true, desc: 'entrySecretText', extra: { url2: 'https://media.example/b.m3u8' } }])));
    try {
        const rec = rec4('fx4-p0b-entry', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, playback: {} });
        assert.equal(errorOf(rec), null);
        const { out: rows, lines } = await logged(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.equal(seen.length, 1);
        assert.deepEqual(seen[0].keys, ['url', 'language', 'label']);
        assert.deepEqual(seen[0].entry, { url: 'https://media.example/a.m3u8', res: 1080, gate: true, desc: 'entrySecretText', extra: { url2: 'https://media.example/b.m3u8' } });
        assert.ok(seen[0].frozen);
        assert.ok(!seen[0].json.includes('entrySecretText'));
        assert.equal(rows.length, 1);
        assert.ok(!JSON.stringify(rows).includes('entrySecretText') && !('entry' in rows[0]));
        assert.ok(!lines.some((x) => x.includes('entrySecretText')), lines.join('\n'));
    } finally { await src.close(); undo(); }
});

// finish.subtitles: the side request; the answer may hold subtitles of its own.
const subsRec = (id, extra = {}) => rec4(id, { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
    subtitles: { list: 'subs', request: { url: '{base}/subs/{tmdb}' } }, finish: { subtitles: { waitMs: 400 } }, ...extra });
const subsServer = (withOwn) => localSource((host, url) => {
    if (host === 'media.example') return { status: 200, body: MASTER };
    if (url.startsWith('/subs/')) return { status: 200, body: { subs: [{ url: `https://media.example/${host}.vtt`, label: 'Telugu' }] } };
    return masterAns([{ url: 'https://media.example/a.m3u8' }], withOwn ? { subs: [{ url: 'https://media.example/own.vtt', label: 'English' }] } : {});
});

test('P0b B3: askSubtitles after the find: false skips the subtitle request, { base } sends it to that host, null asks as before', async () => {
    const answers = [];
    const part = { name: 'subsProbe', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        steps: { askSubtitles: async (s, ctx, found) => {
            answers.push(found.subtitles.length);
            if (found.subtitles.length) return false;
            return s.source.playback.host ? { base: s.source.playback.host } : null;
        } } };
    const undo = STEPS._use([part]);
    try {
        // The answer holds subtitles: no side request.
        let src = await subsServer(true);
        let rows = await quiet(() => jsonSource.create(subsRec('fx4-p0b-subs1', { playback: {} }), { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.ok(!src.seen.some((u) => u.includes('/subs/')), src.seen.join(' '));
        assert.deepEqual(rows[0].subtitles.map((x) => x.url), ['https://media.example/own.vtt']);
        await src.close();
        // No subtitles in the answer: asked after the answer, on the host the part names.
        src = await subsServer(false);
        rows = await quiet(() => jsonSource.create(subsRec('fx4-p0b-subs2', { playback: { host: 'https://mirror.example' } }), { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.deepEqual(src.seen.filter((u) => u.includes('/subs/')), ['https://mirror.example/subs/9041']);
        assert.ok(src.seen.indexOf('https://api.example/m/9041') < src.seen.indexOf('https://mirror.example/subs/9041'));
        assert.deepEqual(rows[0].subtitles.map((x) => x.url), ['https://media.example/mirror.example.vtt']);
        await src.close();
        // null: the record's own host.
        src = await subsServer(false);
        rows = await quiet(() => jsonSource.create(subsRec('fx4-p0b-subs3', { playback: {} }), { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.deepEqual(src.seen.filter((u) => u.includes('/subs/')), ['https://api.example/subs/9041']);
        assert.deepEqual(rows[0].subtitles.map((x) => x.url), ['https://media.example/api.example.vtt']);
        await src.close();
        assert.deepEqual(answers, [1, 0, 0]);
        // A wrong answer is a code fault of the part.
        STEPS._use([{ ...part, name: 'subsBad', steps: { askSubtitles: async () => ({ base: 'http://x.example' }) } }]);
        src = await subsServer(false);
        const e = await quiet(() => jsonSource.create(subsRec('fx4-p0b-subs4', { playback: {} }), { deps: depsOf(src.read) }).resolveTitle('9041', 'movie').catch((x) => x));
        assert.match(String(e && e.message), /askSubtitles must return null, false or \{ base: <https origin>, late: true \} \(either or both\)/);
        await src.close();
    } finally { undo(); STEPS._use([]); }
});

test('P0b B2, B3, C1, C3: a record with no step key gets the same requests, order and rows with the parts loaded', async () => {
    const touched = [];
    const part = { name: 'noKeyProbe', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        steps: {
            onAnswer: async (s, ctx, f) => { touched.push('onAnswer'); f.headers = { 'User-Agent': 'x' }; return f; },
            askSubtitles: async () => { touched.push('askSubtitles'); return false; },
        } };
    const runOnce = async (parts) => {
        const undo = STEPS._use(parts);
        const src = await subsServer(false);
        try {
            const rec = subsRec('fx4-p0b-nokey', { playbackHeaders: { Referer: 'https://page.example/' } });
            const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
            return { rows: JSON.stringify(rows), seen: [...src.seen], keys: Object.keys(rows[0]) };
        } finally { await src.close(); undo(); }
    };
    const without = await runOnce([]);
    const withPart = await runOnce([part]);
    assert.deepEqual(touched, []);
    assert.equal(withPart.rows, without.rows);
    assert.deepEqual(withPart.seen.sort(), without.seen.sort());
    // finish.subtitles still starts beside the find: the side request is sent with no step key.
    assert.ok(without.seen.includes('https://api.example/subs/9041'));
    assert.ok(JSON.parse(without.rows)[0].headers.Referer === 'https://page.example/');
});

// A8, A9, A11: sources in turn, each asked as ?src=<value>.
const turnRec = (id, sources) => rec4(id, { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}?src={v.src}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
    sources: { mode: 'inTurn', askEach: { as: 'src', list: ['a', 'b', 'c'], fromStep: 'answer' }, ...sources } });
const turnServer = (by) => localSource((host, url) => {
    if (host === 'media.example') return /dead/.test(url) ? { status: 404, body: 'gone' } : { status: 200, body: MASTER };
    const v = new URL(`https://x${url}`).searchParams.get('src');
    const r = by[v];
    if (r === 'none') return { status: 200, body: { data: null } };
    if (typeof r === 'number') return { status: r, body: 'down' };
    return masterAns([{ url: `https://media.example/${r}.m3u8` }]);
});
const resolveTurn = async (rec, src) => quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie').catch((e) => e));

test('P0b A8: noRowsError firstSource: a later source error with no row anywhere is logged and gives []; default and source 0 still throw', async () => {
    const src = await turnServer({ a: 'none', b: 503, c: 'none' });
    try {
        const def = await resolveTurn(turnRec('fx4-p0b-a8d', {}), src);
        assert.ok(def instanceof Error && def.status === 503, String(def));
        const rec = turnRec('fx4-p0b-a8', { noRowsError: 'firstSource' });
        assert.equal(errorOf(rec), null);
        const { out, lines } = await logged(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.ok(Array.isArray(out) && out.length === 0 && !out.notListed, String(out));
        assert.ok(lines.some((x) => /a source failed, no source gave a row/.test(x)), lines.join('\n'));
    } finally { await src.close(); }
    const src0 = await turnServer({ a: 503, b: 'none', c: 'none' });
    try {
        const e = await resolveTurn(turnRec('fx4-p0b-a8f', { noRowsError: 'firstSource' }), src0);
        assert.ok(e instanceof Error && e.status === 503, String(e));
    } finally { await src0.close(); }
    const all = await turnServer({ a: 'none', b: 'none', c: 'none' });
    try {
        const r = await resolveTurn(turnRec('fx4-p0b-a8n', { noRowsError: 'firstSource' }), all);
        assert.ok(Array.isArray(r) && r.notListed, 'every source said not here: not listed');
    } finally { await all.close(); }
    assert.match(errorOf(turnRec('fx4-p0b-a8x', { noRowsError: 'other' })), /noRowsError: 'firstSource', 'countLast' or absent/);
});

test('P0b A11: noRowsError countLast: one error with the count and the last failure (its text and status); default: the first error', async () => {
    const src = await turnServer({ a: 403, b: 503, c: 'none' });
    try {
        const def = await resolveTurn(turnRec('fx4-p0b-a11d', {}), src);
        assert.equal(def.status, 403);
        const e = await resolveTurn(turnRec('fx4-p0b-a11', { noRowsError: 'countLast' }), src);
        assert.equal(e.status, 503);
        assert.match(e.message, /^2 call\(s\) failed, none returned a stream: .*503/);
    } finally { await src.close(); }
});

test('P0b A9: firstErrorStops find: a failed master read of source 0 moves to the next source; a find error still stops; true keeps its meaning', async () => {
    const src = await turnServer({ a: 'dead', b: 'good', c: 'none' });
    try {
        const stop = await resolveTurn(turnRec('fx4-p0b-a9t', { firstErrorStops: true }), src);
        assert.ok(stop instanceof Error && /master HTTP 404/.test(stop.message), String(stop));
        const rec = turnRec('fx4-p0b-a9', { firstErrorStops: 'find' });
        assert.equal(errorOf(rec), null);
        const rows = await resolveTurn(rec, src);
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/good.m3u8']);
    } finally { await src.close(); }
    const src2 = await turnServer({ a: 503, b: 'good', c: 'none' });
    try {
        const e = await resolveTurn(turnRec('fx4-p0b-a9f', { firstErrorStops: 'find' }), src2);
        assert.equal(e.status, 503);
        assert.ok(!src2.seen.some((u) => /src=b/.test(u)), src2.seen.join(' '));
    } finally { await src2.close(); }
    assert.match(errorOf(turnRec('fx4-p0b-a9x', { firstErrorStops: 'yes' })), /firstErrorStops: true or absent, or 'find'/);
});

test('P0b A12: with outlive, a source the phase did not cut still stops at the title budget (a slow master read does not hold the call)', async () => {
    const part = { name: 'outliveAll', owns: ['sources.outliveAll'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.outliveAll ? {} : null),
        runMode: { allLate: async (s, ctx, runs) => {
            const got = await Promise.all(runs.map((run) => run(null, { outlive: 4000 }).then((rows) => ({ rows }), (e) => ({ e }))));
            return require(J3).joinSources(s, got);
        } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER, delayMs: 2500 } : masterAns([{ url: 'https://media.example/a.m3u8' }])));
    try {
        const rec = rec4('fx4-p0b-a12', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            sources: { mode: 'allLate', askEach: { as: 'src', list: ['a'], fromStep: 'answer' }, outliveAll: 1 } });
        rec.limits = { budgetMs: 1000 };
        const t0 = Date.now();
        await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie').catch((e) => e));
        const ms = Date.now() - t0;
        assert.ok(ms < 1800, `the call took ${ms} ms against a 1000 ms budget`);
    } finally { await src.close(); undo(); }
});

test('P0b C1: onAnswer found.headers replace the page headers on every read and on the row (a CDN that answers 429 to a Referer)', async () => {
    const verified = [];
    const part = { name: 'hdrProbe', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => ({ ...found, headers: { 'User-Agent': 'UA-1' } }) } };
    const media = [];
    const src = await localSource((host, url, h) => {
        if (host !== 'media.example') return masterAns([{ url: 'https://media.example/a.m3u8' }]);
        media.push({ referer: h.referer || null, ua: h['user-agent'] });
        return h.referer ? { status: 429, body: 'no referer here' } : { status: 200, body: MASTER };
    });
    const rec = (playback) => rec4('fx4-p0b-c1', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
        playbackHeaders: { Referer: 'https://page.example/', 'User-Agent': 'UA-1' }, verify: { firstSegment: { dead: 'mark' } },
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, ...(playback ? { playback: {} } : {}) });
    const deps = { ...depsOf(src.read), verifyBytes: async (row) => { verified.push({ ...row.headers }); return { ok: true }; } };
    const undo = STEPS._use([part]);
    try {
        const before = await quiet(() => jsonSource.create(rec(false), { deps }).resolveTitle('9041', 'movie').catch((e) => e));
        assert.ok(before instanceof Error && /429/.test(before.message), String(before));
        assert.ok(media.every((m) => m.referer === 'https://page.example/'));
        media.length = 0; verified.length = 0;
        const rows = await quiet(() => jsonSource.create(rec(true), { deps }).resolveTitle('9041', 'movie'));
        assert.equal(rows.length, 1);
        assert.deepEqual(rows[0].headers, { 'User-Agent': 'UA-1' });
        assert.ok(media.length >= 1 && media.every((m) => m.referer === null && m.ua === 'UA-1'), JSON.stringify(media));
        assert.deepEqual(verified, [{ 'User-Agent': 'UA-1' }]);
        STEPS._use([{ ...part, name: 'hdrBad', steps: { onAnswer: async (s, ctx, f) => ({ ...f, headers: { 'Bad\nName': 'x' } }) } }]);
        const bad = await quiet(() => jsonSource.create(rec(true), { deps }).resolveTitle('9041', 'movie').catch((e) => e));
        assert.match(String(bad && bad.message), /found.headers must be/);
    } finally { await src.close(); undo(); STEPS._use([]); }
});

test('P0b C3: onAnswer sees the answer item (frozen, not enumerable), also after a body hook; never on a row or in a log line', async () => {
    const items = [];
    const part = { name: 'itemProbe', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        hooks: { decode: { 'decode.testItem': { takes: 'body', about: 'test only', fn: (body) => JSON.parse(Buffer.from(JSON.parse(body).blob, 'base64').toString('utf8')) } } },
        steps: { onAnswer: async (s, ctx, found) => { items.push({ item: found.item, frozen: Object.isFrozen(found.item), keys: Object.keys(found), json: JSON.stringify(found) }); return found; } } };
    const undo = STEPS._use([part]);
    const inner = { data: { id: '9041', noReferrer: true, note: 'itemSecretText', masters: [{ url: 'https://media.example/a.m3u8' }] } };
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER }
        : { status: 200, body: { blob: Buffer.from(JSON.stringify(inner)).toString('base64') } }));
    try {
        const rec = rec4('fx4-p0b-c3', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
            decode: { hook: 'decode.testItem', body: true }, pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, playback: {} });
        assert.equal(errorOf(rec), null);
        const { out: rows, lines } = await logged(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.equal(items.length, 1);
        assert.deepEqual(items[0].item, inner.data);
        assert.ok(items[0].frozen && !items[0].keys.includes('item') && !items[0].json.includes('itemSecretText'));
        assert.equal(rows.length, 1);
        assert.ok(!JSON.stringify(rows).includes('itemSecretText'));
        assert.ok(!lines.some((x) => x.includes('itemSecretText')), lines.join('\n'));
    } finally { await src.close(); undo(); }
});

test('P0b D6: with a part findTitle on, the titleSearch step url needs no {title} (no unused title sent); without it the check stays', async () => {
    const part = { name: 'finder6', owns: ['find.titleSearch.byPart'], checkKeys() {}, valuesBefore: () => ['kw'], queryValues: () => ['kw'],
        settingsOf: (src) => (src.find && src.find.titleSearch && src.find.titleSearch.byPart ? {} : null),
        steps: { findTitle: async (s, ctx, api) => {
            const a = await api.ask('search', { kw: '&kw=Jersey' });
            return { item: a.results[0], values: {} };
        } } };
    const undo = STEPS._use([part]);
    const src = await localSource((host, url) => {
        if (host === 'media.example') return { status: 200, body: MASTER };
        if (url.startsWith('/s?')) return { status: 200, body: { results: [{ name: 'Jersey', id: '77' }] } };
        return masterAns([{ url: 'https://media.example/77.m3u8' }]);
    });
    try {
        const ts = (byPart) => ({ titleSearch: { step: 'search', list: 'results', title: 'name', ...(byPart ? { byPart: true } : {}) } });
        const source = (byPart) => ({ base: 'https://api.example',
            requests: [{ name: 'search', url: { movie: '{base}/s?x=1{v.kw?}' }, take: { titleId: 'id' } }, { name: 'play', url: { movie: '{base}/p/{v.titleId}' } }],
            find: ts(byPart), pageProof: { sameTitle: {} }, pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' } });
        assert.match(errorOf(rec4('fx4-p0b-d6x', source(false))), /find\.titleSearch\.step: its url needs \{title\}/);
        const rec = rec4('fx4-p0b-d6', source(true));
        assert.equal(errorOf(rec), null);
        const rows = await quiet(() => jsonSource.create(rec, { deps: { ...depsOf(src.read), titleInfo: async () => ({ title: 'Jersey', year: '2019' }) } }).resolveTitle('9041', 'movie'));
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/77.m3u8']);
        assert.deepEqual(src.seen.filter((u) => u.includes('/s?')), ['https://api.example/s?x=1&kw=Jersey']);
    } finally { await src.close(); undo(); }
});

test('P0b D8: a part finishRows that returns a new list keeps its own marks (upstreamError); marks it did not set are copied', async () => {
    const part = { name: 'marks8', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        steps: { finishRows: async (s, ctx, rows) => Object.assign(rows.slice(), { upstreamError: 'fx4-p0b-d8 configuration changed during lookup' }) } };
    const undo = STEPS._use([part]);
    const src = await localSource((host, url) => (host === 'media.example' ? { status: 200, body: MASTER }
        : /src=b/.test(url) ? { status: 503, body: 'down' } : masterAns([{ url: 'https://media.example/a.m3u8' }])));
    try {
        const rec = rec4('fx4-p0b-d8', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}?src={v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, playback: {},
            sources: { mode: 'all', askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer' } } });
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.equal(rows.length, 1);
        assert.equal(rows.upstreamError, 'fx4-p0b-d8 configuration changed during lookup');
        STEPS._use([{ ...part, name: 'marks8b', steps: { finishRows: async (s, ctx, r) => r.slice() } }]);
        const plain = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        assert.equal(plain.upstreamError, 'fx4-p0b-d8: some sources were unavailable');
    } finally { await src.close(); undo(); STEPS._use([]); }
});

// ---- P0b D7: {config.<field>.<key>} -----------------------------------------------------------
const W3S = require('../providers/types/jsonSourceSearch');
const cfgRec = (id, extra = {}) => rec4(id, { base: 'https://api.example',
    configFields: { versions: { find: { rule: '^v[\\d.]+$', fallback: 'v1.0.0' } } },
    requests: [{ name: 'answer', url: { movie: '{base}/api/{config.versions.find}/m/{tmdb}' } }],
    find: { cacheMs: { ms: 60000, steps: ['answer'] } },
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, ...extra });
const allLogs = async (fn) => {
    const lines = []; const keep = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = (...a) => lines.push(a.map(String).join(' '));
    try { return { out: await fn().catch((e) => e), lines }; } finally { [console.log, console.warn, console.error] = keep; }
};

test('P0b D7: {config.<field>.<key>} reads the key per request; a value that fails the rule gives the fallback', async () => {
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER } : masterAns([{ url: 'https://media.example/a.m3u8' }])));
    let stored;
    const deps = () => ({ ...depsOf(src.read), healValue: (id, field, own) => { if (stored instanceof Error) throw stored; return field === 'versions' && stored !== undefined ? stored : own; } });
    const asked = () => src.seen.filter((u) => u.startsWith('https://api.example/')).pop();
    try {
        const run = async (id, extra) => { W3S._reset(); return quiet(() => jsonSource.create(cfgRec(id, extra), { deps: deps() }).resolveTitle('9041', 'movie')); };
        assert.equal(errorOf(cfgRec('fx4-d7')), null);
        stored = { find: 'v7.3.1' };
        assert.equal((await run('fx4-d7a')).length, 1);
        assert.equal(asked(), 'https://api.example/api/v7.3.1/m/9041', 'the stored key');
        for (const bad of [{ find: '7.3' }, { find: 'v1/../x' }, { find: 3 }, { other: 'v2' }, 'v2', null, { find: `v${'1'.repeat(70)}` }, new Error('store down')]) {
            stored = bad;
            await run('fx4-d7b');
            assert.equal(asked(), 'https://api.example/api/v1.0.0/m/9041', `fallback for ${JSON.stringify(String(bad && bad.message || JSON.stringify(bad)))}`);
        }
        // No stored value: the record's own config block, checked by the same rule.
        stored = undefined;
        await run('fx4-d7c', {});
        const own = cfgRec('fx4-d7d'); own.config = { versions: { find: 'v4.4' } };
        W3S._reset();
        await quiet(() => jsonSource.create(own, { deps: deps() }).resolveTitle('9041', 'movie'));
        assert.equal(asked(), 'https://api.example/api/v4.4/m/9041', 'the record config value');
    } finally { await src.close(); }
});

test('P0b D7: only declared fields and keys, in a find request address; an unknown one fails the check, not the request', () => {
    const err = (mut) => { const r = cfgRec('fx4-d7x'); mut(r.source); return errorOf(r); };
    assert.match(err((s) => { s.requests[0].url.movie = '{base}/api/{config.versions.other}/m/{tmdb}'; }), /not declared in source\.configFields \(request addresses only\): \{config\.versions\.other\}/);
    assert.match(err((s) => { s.requests[0].url.movie = '{base}/api/{config.nope.find}/m/{tmdb}'; }), /not declared in source\.configFields/);
    assert.match(err((s) => { delete s.configFields; }), /not declared in source\.configFields/);
    assert.match(err((s) => { s.requests[0].headers = { 'X-V': '{config.versions.find}' }; }), /not declared in source\.configFields \(request addresses only\)/);
    assert.match(err((s) => { s.fields.urlBase = 'answer'; }), /source\.fields\.urlBase: not 'answer' when a find request has a \{config/);
    assert.match(err((s) => { s.configFields.versions.spare = { rule: '^a$', fallback: 'a' }; }), /source\.configFields\.versions\.spare: not used by any find request address/);
    assert.match(err((s) => { s.configFields.versions.find.rule = '^(v\\d+)+$'; }), /rule: no groups, alternation or back references/);
    assert.match(err((s) => { s.configFields.versions.find.rule = 'v[\\d.]+'; }), /rule: starts with \^ and ends with \$/);
    assert.match(err((s) => { s.configFields.versions.find.fallback = 'x1'; }), /fallback: text of 1 to 64 characters that matches rule/);
    assert.match(err((s) => { s.configFields.versions.find.max = 3; }), /source\.configFields\.versions\.find\.max: unknown field/);
    assert.match(err((s) => { s.secrets = { K: { from: 'healField', field: 'versions' } }; s.requests[0].url.movie += '?k={secret.K}'; }), /source\.configFields\.versions: a field that holds a secret or a key part never goes into an address/);
    assert.match(errorOf({ ...cfgRec('fx4-d7e'), source: { ...cfgRec('fx4-d7e').source, engine: 2 } }), /configFields/);
});

test('P0b D7: the config value never reaches a log line, an error, a served row or a cache key', async () => {
    const VALUE = 'v7.3.1.9.4';
    let fail = false;
    const src = await localSource((host, url) => (host === 'media.example' ? { status: 200, body: MASTER }
        : fail ? { status: 500, body: 'down' } : masterAns([{ url: 'https://media.example/a.m3u8', note: 'n' }])));
    const deps = { ...depsOf(src.read), healValue: (id, field, own) => (field === 'versions' ? { find: VALUE } : own) };
    try {
        W3S._reset();
        const { out: rows, lines } = await allLogs(() => jsonSource.create(cfgRec('fx4-d7s'), { deps }).resolveTitle('9041', 'movie'));
        assert.ok(src.seen.includes(`https://api.example/api/${VALUE}/m/9041`), 'the value was sent');
        assert.equal(rows.length, 1);
        assert.ok(!JSON.stringify(rows).includes(VALUE));
        const kept = W3S._kept();
        assert.equal(kept.length, 1, 'the answer is kept');
        assert.match(kept[0].key, /^[0-9a-f]{64}$/, 'the cache key is a hash');
        assert.ok(!kept[0].key.includes(VALUE));
        fail = true; W3S._reset();
        const { out: e, lines: more } = await allLogs(() => jsonSource.create(cfgRec('fx4-d7s2', { find: { retry: { on: ['5xx'], times: 1, delayMs: 1 } } }), { deps }).resolveTitle('9041', 'movie'));
        assert.ok(e instanceof Error, 'the title fails');
        assert.match(e.message, /HTTP 500/);
        for (const t of [e.message, String(e.stack), ...lines, ...more]) assert.ok(!t.includes(VALUE), t);
        assert.ok(more.some((l) => l.includes('try 1 failed')), 'the retry log line was written without the value');
    } finally { await src.close(); }
});

test('find.retry.on empty (opt-in): one empty HTTP 200 answer is asked again; without it the empty answer stands', async () => {
    let n = 0;
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER }
        : (n++ === 0 ? { status: 200, body: '' } : masterAns([{ url: 'https://media.example/a.m3u8' }]))));
    const deps = depsOf(src.read);
    try {
        const on = cfgRec('fx4-empty-on', { find: { retry: { on: ['network', '5xx', 'empty'], times: 2, delayMs: 1 } } });
        assert.equal(errorOf(on), null);
        W3S._reset();
        const { out: rows, lines } = await allLogs(() => jsonSource.create(on, { deps }).resolveTitle('9041', 'movie'));
        assert.ok(Array.isArray(rows) && rows.length === 1, String(rows && rows.message));
        assert.equal(n, 2, 'asked twice');
        assert.ok(lines.some((l) => l.includes('try 1 failed: empty answer')), lines.join('\n'));
        n = 0; W3S._reset();
        const { out: e } = await allLogs(() => jsonSource.create(cfgRec('fx4-empty-off', { find: { retry: { on: ['5xx'], times: 2, delayMs: 1 } } }), { deps }).resolveTitle('9041', 'movie'));
        assert.equal(n, 1, 'not listed: asked once');
        assert.ok(!Array.isArray(e) || e.length === 0, 'the empty answer gives no rows');
        assert.match(String(errorOf(cfgRec('fx4-empty-bad', { find: { retry: { on: ['blank'], times: 1, delayMs: 1 } } }))), /find\.retry\.on/);
    } finally { await src.close(); }
});

test('P0b B2, C3: link.entry and found.item never reach the find cache, a served row or a log line (also on a cache hit)', async () => {
    const seen = [];
    const part = { name: 'cacheProbe', owns: ['playback'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => {
            seen.push({ item: found.item && found.item.note, entry: found.links.map((l) => l.entry && l.entry.desc) });
            return found;
        } } };
    const undo = STEPS._use([part]);
    const reply = masterAns([{ url: 'https://media.example/a.m3u8', desc: 'entryMarkText' }], { note: 'itemMarkText' });
    const src = await localSource((host) => (host === 'media.example' ? { status: 200, body: MASTER } : reply));
    try {
        const rec = rec4('fx4-p0b-cache', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
            find: { cacheMs: { ms: 60000, steps: ['answer'] } }, pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, playback: {} });
        assert.equal(errorOf(rec), null);
        W3S._reset();
        const runs = [];
        for (let i = 0; i < 2; i++) runs.push(await allLogs(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie')));
        assert.equal(src.seen.filter((u) => u.startsWith('https://api.example/')).length, 1, 'the second call reads the kept answer');
        assert.deepEqual(seen, [{ item: 'itemMarkText', entry: ['entryMarkText'] }, { item: 'itemMarkText', entry: ['entryMarkText'] }], 'the part sees both, also on the hit');
        const kept = W3S._kept();
        assert.equal(kept.length, 1);
        const res = kept[0].res;
        assert.deepEqual(Object.keys(res).sort(), ['retryAfter', 'status', 'text', 'url'], 'the reply as read, nothing added');
        assert.deepEqual(Object.getOwnPropertySymbols(res), []);
        assert.equal(res.text, JSON.stringify(reply.body), 'the raw text, not a copy that holds the picked objects');
        for (const { out: rows, lines } of runs) {
            assert.equal(rows.length, 1);
            const json = JSON.stringify(rows);
            assert.ok(!json.includes('entryMarkText') && !json.includes('itemMarkText'), json);
            for (const r of rows) {
                assert.ok(!('entry' in r) && !('item' in r));
                assert.deepEqual(Object.getOwnPropertySymbols(r), []);
            }
            assert.ok(!Object.getOwnPropertySymbols(rows).length);
            assert.ok(!lines.some((l) => l.includes('entryMarkText') || l.includes('itemMarkText')), lines.join('\n'));
        }
    } finally { await src.close(); undo(); }
});
