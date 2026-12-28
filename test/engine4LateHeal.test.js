'use strict';
// P0B-REQUESTS D9: the partial-heal check of step part "catalogue" (steps/lateSteps.js watchHeal and
// lateEnd) against the rule of the server code it replaces (providers/multimovies.js at dae6da1,
// lines 1404-1443 and 1452-1480). Old rule: heal only when no provider back-off ran, no source was
// skipped for its own back-off, every unheard source was still asking, every late answer was 2xx with
// no new master dropped on a 5xx, timeout or network error (a 4xx or no-variant drop still heals), and
// no master of this call was dropped on such an error. The part now keeps that rule (P0B.md D9): the ask
// part marks skipped asks (skippedAsks), the engine gives master drops (ctx.masterDrops, late drops).
// Each test below runs the real engine flow (jsonSource.create(...).resolveTitle, a real local server)
// with the real part file and a stub of the ask part, and asserts the old outcome.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const CATALOGUE = require('../providers/types/steps/2catalogue');
const books = require('../providers/types/jsonSourceBooks');
const partialHeal = require('../lib/mmhub/partialHeal');
const J3 = require.resolve('../providers/types/jsonSource3');

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

/** A real local server: routes(host, path) gives { status, body, delayMs }. The read maps https://<host> to it. */
async function localSource(routes) {
    const open = new Set();
    const srv = http.createServer((req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        const r = routes(req.headers['x-host'], new URL(req.url, 'http://x').pathname);
        setTimeout(() => { if (!res.destroyed) { res.writeHead(r.status || 200); res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)); } }, r.delayMs || 0);
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const read = async (url, o = {}) => {
        const u = new URL(url);
        const signals = [AbortSignal.timeout(o.timeoutMs || 2500), ...(o.signal ? [o.signal] : []), ...(o.cancel ? [o.cancel] : [])];
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.any(signals) });
        return { status: r.status, text: await r.text(), retryAfter: r.headers.get('retry-after'), url };
    };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, close };
}

// Stub of the ask part: askPlan leaves out sources in back-off (session.skip, as part A's sourceCoolDown
// does) or, under a provider back-off (session.throttled), every source but the plain ones ('p*'); the
// phase ends at a step cap and a cut source runs on; finishRows marks the answer partial for the
// skipped sources (part A's partialText) and marks them skippedAsks as steps/1asks.js does (test "D9 (1, 2)
// part A marks"). It runs before the catalogue part, as steps/1asks.js does.
const ASK_STUB = { name: 'askStub', owns: ['session'], checkKeys() {},
    settingsOf: (src) => (src.session ? { stepMs: src.session.stepMs, skip: src.session.skip || [], throttled: Boolean(src.session.throttled) } : null),
    steps: {
        askPlan: async (s, ctx, plan) => {
            const set = ctx.settings;
            const list = set.throttled ? plan.list.filter((v) => v.startsWith('p')) : plan.list.filter((v) => !set.skip.includes(v));
            ctx.title.skipped = plan.list.filter((v) => !list.includes(v));
            return { ...plan, list };
        },
        finishRows: async (s, ctx, rows) => {
            if (ctx.title.skipped && ctx.title.skipped.length && rows.length) rows.upstreamError = `${s.rec.id}: not heard: ${ctx.title.skipped.join(',')}`;
            if (ctx.title.skipped && ctx.title.skipped.length) {
                Object.defineProperty(rows, 'skippedAsks', { value: { throttled: ctx.settings.throttled, paused: ctx.settings.throttled ? [] : ctx.title.skipped }, enumerable: false, configurable: true });
            }
            return rows;
        },
    },
    runMode: { phased: async (s, ctx, runs) => {
        const results = new Array(runs.length);
        const promises = runs.map((run, i) => run(null, { outlive: 3000 }).then((rows) => { results[i] = { rows }; }, (e) => { results[i] = { e }; }));
        const timer = setTimeout(() => ctx.phase.end('step cap'), ctx.settings.stepMs);
        Promise.all(promises).then(() => ctx.phase.end('all answered'));
        await ctx.phase.ended;
        clearTimeout(timer);
        await Promise.all(promises.filter((p, i) => ctx.phase.info(i) && !ctx.phase.info(i).cut));
        const out = runs.map((r, i) => (ctx.phase.info(i) && ctx.phase.info(i).cut ? { e: Object.assign(new Error('cut'), { name: 'AbortError' }) } : results[i]));
        return require(J3).joinSources(s, out);
    } } };

const lateRecord = (id, list, session = {}) => ({ id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
    source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', session: { stepMs: 300, ...session },
        requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'sources', url: 'url', language: 'language' },
        sources: { mode: 'phased', askEach: { as: 'src', list, fromStep: 'answer' } },
        late: { lateRows: { keepMs: 300000, titlesMax: 500 } } } });
const depsOf = (read) => ({ read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {} });

/**
 * One title through the flow. answers: { <src>: { masters: [names], delayMs } }, a master name 'x!503'
 * or 'x!404' answers that status on its read. Gives the rows and the heals reported for the title.
 */
async function oneTitle(id, tmdb, list, answers, session, { calls = 1 } = {}) {
    const heals = [];
    partialHeal.onHealed((h) => { if (h.provider === id && h.tmdbId === tmdb) heals.push(h); });
    const src = await localSource((host, p) => {
        if (host === 'media.example') { const m = /!(\d{3})\.m3u8$/.exec(p); return m ? { status: Number(m[1]), body: 'no' } : { body: MASTER }; }
        const [, , t, which] = p.split('/');
        const a = answers[which];
        if (!a) return { status: 404, body: 'no' };
        return { status: 200, delayMs: a.delayMs || 0, body: { data: { id: t, sources: a.masters.map((n) => ({ url: `https://media.example/${t}/${n}.m3u8`, language: 'Telugu' })) } } };
    });
    const out = [];
    try {
        const rec = lateRecord(id, list, session);
        for (let i = 0; i < calls; i++) {
            out.push(await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle(tmdb, 'movie')));
            await quiet(() => wait(1200));
        }
    } finally { await src.close(); }
    return { out, heals };
}
const names = (rows) => rows.map((r) => r.url.split('/').pop()).sort();

test('D9 baseline: a cut source that answers late with every master built heals the partial answer (old rule)', async () => {
    const undo = STEPS._use([ASK_STUB, CATALOGUE]);
    try {
        books._reset();
        const { out, heals } = await oneTitle('fx4-heal0', '9100', ['a', 'b'], { a: { masters: ['a'] }, b: { masters: ['b'], delayMs: 700 } });
        assert.deepEqual(names(out[0]), ['a.m3u8']);
        assert.ok(out[0].upstreamError);
        assert.equal(heals.length, 1, 'old: healed');
    } finally { undo(); }
});

test('D9 (1): a source skipped for its own back-off keeps the answer partial (old: !paused.length)', async () => {
    const undo = STEPS._use([ASK_STUB, CATALOGUE]);
    try {
        books._reset();
        const { out, heals } = await oneTitle('fx4-heal1', '9101', ['a', 'b', 'c'], { a: { masters: ['a'] }, b: { masters: ['b'], delayMs: 700 }, c: { masters: ['c'] } }, { skip: ['c'] });
        assert.deepEqual(names(out[0]), ['a.m3u8']);
        assert.match(String(out[0].upstreamError), /not heard: c/);
        assert.equal(heals.length, 0, 'old: no heal while c was skipped');
    } finally { undo(); }
});

test('D9 (2): under a provider back-off only the plain asks run; a cut plain ask leaves the answer partial (old: !throttled)', async () => {
    const undo = STEPS._use([ASK_STUB, CATALOGUE]);
    try {
        books._reset();
        const { out, heals } = await oneTitle('fx4-heal2', '9102', ['a', 'p1', 'p2'], { a: { masters: ['a'] }, p1: { masters: ['p1'] }, p2: { masters: ['p2'], delayMs: 700 } }, { throttled: true });
        assert.deepEqual(names(out[0]), ['p1.m3u8']);
        assert.match(String(out[0].upstreamError), /not heard: a/);
        assert.equal(heals.length, 0, 'old: no heal under the back-off');
    } finally { undo(); }
});

test('D9 (3): a master of this call dropped on a 5xx stops the heal (old: masterDrops)', async () => {
    const undo = STEPS._use([ASK_STUB, CATALOGUE]);
    try {
        books._reset();
        const { out, heals } = await oneTitle('fx4-heal3', '9103', ['a', 'b'], { a: { masters: ['a', 'a2!503'] }, b: { masters: ['b'], delayMs: 700 } });
        assert.deepEqual(names(out[0]), ['a.m3u8'], 'the 503 master is dropped, the source keeps its other row');
        assert.ok(out[0].upstreamError);
        assert.equal(heals.length, 0, 'old: no heal after a 503 master drop');
    } finally { undo(); }
});

test('D9 (4): a late master dropped on a 4xx still heals; on a 5xx it does not (old: a 4xx drop is not a blip)', async () => {
    const undo = STEPS._use([ASK_STUB, CATALOGUE]);
    try {
        books._reset();
        const { out, heals } = await oneTitle('fx4-heal4', '9104', ['a', 'b'], { a: { masters: ['a'] }, b: { masters: ['b', 'b2!404'], delayMs: 700 } });
        assert.deepEqual(names(out[0]), ['a.m3u8']);
        assert.ok(out[0].upstreamError);
        assert.equal(heals.length, 1, 'old: healed after a 4xx drop');
        const blip = await oneTitle('fx4-heal4b', '9114', ['a', 'b'], { a: { masters: ['a'] }, b: { masters: ['b', 'b2!503'], delayMs: 700 } });
        assert.equal(blip.heals.length, 0, 'old: a late 5xx drop never heals');
        const all4 = await oneTitle('fx4-heal4c', '9124', ['a', 'b'], { a: { masters: ['a'] }, b: { masters: ['b!404'], delayMs: 700 } });
        assert.equal(all4.heals.length, 1, 'old: every new master dropped on a 4xx, no row built, still heals');
    } finally { undo(); }
});

test('D9 (5): the next call carries the kept late row; the same link late again heals again (old rule)', async () => {
    const undo = STEPS._use([ASK_STUB, CATALOGUE]);
    try {
        books._reset();
        const { out, heals } = await oneTitle('fx4-heal5', '9105', ['a', 'b'], { a: { masters: ['a'] }, b: { masters: ['b'], delayMs: 700 } }, {}, { calls: 2 });
        assert.deepEqual(names(out[0]), ['a.m3u8']);
        assert.deepEqual(names(out[1]), ['a.m3u8', 'b.m3u8'], 'call 2 carries the late row of call 1');
        assert.ok(out[1].upstreamError);
        assert.equal(heals.length, 2, 'old: both calls heal');
    } finally { undo(); }
});

test('D9 (1, 2) part A marks: finishRows of steps/1asks.js marks skipped asks, not enumerable; none when nothing was skipped', async () => {
    const asks = require('../providers/types/steps/1asks');
    const s = { label: 'fx', rec: { id: 'fx' }, title: { tmdbId: '1' } };
    const run = (title) => asks.steps.finishRows(s, { settings: {}, title: { infos: {}, ...title } }, Object.assign([{ url: 'https://x.example/a.m3u8' }], { upstreamError: 'partial' }));
    const paused = await run({ skipped: { paused: ['c'], cooled: [] }, throttled: false });
    assert.deepEqual(paused.skippedAsks, { throttled: false, paused: ['c'] });
    assert.equal(Object.keys(paused).includes('skippedAsks'), false);
    const thr = await run({ skipped: { paused: [], cooled: [] }, throttled: true });
    assert.deepEqual(thr.skippedAsks, { throttled: true, paused: [] });
    const none = await run({ skipped: { paused: [], cooled: ['d'] }, throttled: false });
    assert.equal(none.skippedAsks, undefined, 'a cooled item is not a back-off skip');
});
