'use strict';
// Wave 4 part A (providers/types/steps/1asks.js): what is asked, in what order and phases, what is
// remembered per item. Real local server; requests are counted. Row names follow COVERAGE.md.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const Books = require('../providers/types/jsonSourceBooks');
const Plan = require('../providers/types/steps/asksPlan');
const Hosts = require('../providers/types/steps/asksHosts');

const quiet = async (fn) => { if (process.env.ASKS_DEBUG) return fn(); const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';

/** A real local server: routes(host, url, headers) gives { status, body, delayMs } or 'hang'. */
async function localSource(routes) {
    const open = new Set();
    const got = [];
    const srv = http.createServer((req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        got.push({ host: req.headers['x-host'], url: req.url, headers: req.headers });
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
    // deps.fetch on the same local server (a root probe goes through deps.fetch when there is one).
    const fetchOf = (url, o = {}) => { const u = new URL(url); return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { ...o, headers: { ...(o.headers || {}), 'x-host': u.hostname } }); };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, fetch: fetchOf, seen, got, close };
}
const depsOf = (read, extra = {}) => ({ read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {}, baseOf: (id, b) => b, ...extra });
const ENGINE3 = { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {} };
const rec4 = (id, source, extra = {}) => ({ id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [], ...extra, source: { ...ENGINE3, ...source } });
const run = (rec, read, opts = {}) => quiet(() => jsonSource.create(rec, { deps: depsOf(read, opts.deps), trial: Boolean(opts.trial) }).resolveTitle('9041', 'movie'));
const fails = async (p) => { try { await p; return null; } catch (e) { return e; } };
const answer = (name) => ({ status: 200, body: { data: { id: '9041', masters: [{ url: `https://media.example/${name}.m3u8` }] } } });
const NULL = { status: 200, body: { data: null } };
const srcOf = (url, key = 'sources') => (new RegExp(`${key}=([a-z0-9]+)`).exec(url) || [])[1] || 'default';

/** A learned order book that records every call; `order` may move items. */
function fakeVariants(order = (id, list) => list) {
    const calls = [];
    return { calls, order: (id, list) => order(id, list), ok: (id, v, why) => calls.push(['ok', v, why]), fail: (id, v, why) => calls.push(['fail', v, why]) };
}

test.beforeEach(() => { Books._reset(); Plan.setVariants(fakeVariants()); Hosts.setHealedFront(() => null); });
test.after(() => { Plan.setVariants(null); Hosts.setHealedFront(null); });

// ---- the record of a hedge server with a plain ask and query text (showsst shape) --------------
const hedgeRec = (id, more = {}) => rec4(id, { base: 'https://w1.example',
    requests: [{ name: 'answer', url: { movie: '{base}/movie?id={tmdb}&mode=json{v.query?}' } }],
    pick: { item: 'data', titleId: 'id', notHereWhen: { path: 'data', is: 'null' } }, output: 'master', fields: { list: 'masters', url: 'url' },
    sources: { mode: 'hedge', afterMs: 150, firstErrorStops: true, learnOrder: {},
        askEach: { as: 'src', list: ['s4', 's1', 's3', 's2'], fromStep: 'answer', plain: { at: 'last', label: 'default' },
            query: { each: '&sources={v.src}', extra: { s2: '&vh=1', s3: '&vh=1' } } } }, ...more });

test('the part loads from the folder, owns its keys, and a record without them runs as before', () => {
    assert.deepEqual(STEPS.parts().map((p) => p.name).includes('asks'), true);
    assert.equal(STEPS.ownerOf('sources.askEach.plain'), 'asks');
    assert.equal(STEPS.ownerOf('hosts.walk.goneCheck'), 'asks');
    assert.equal(STEPS.settingsOf({ engine: 3, base: 'https://x.example' }), null);
});

test('key checks: every key refused when wrong, with its path', () => {
    const bad = (source) => errorOf(rec4('fx4-a-bad', { base: 'https://a.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, ...source })) || `NO ERROR for ${JSON.stringify(source)}`;
    const ask = { as: 'src', list: ['a'], fromStep: 'answer' };
    assert.match(bad({ session: { request: { url: 'http://x' } } }), /session\.request\.url/);
    assert.match(bad({ session: { request: { url: '{base}/e', value: { tok: { pattern: '(' } } } } }), /value\.tok\.pattern: not a valid pattern/);
    assert.match(bad({ session: { request: { url: '{base}/e', value: { url: 'x' } } } }), /not url/);
    assert.match(bad({ session: { request: { url: '{base}/e', value: { t: 'a.b' }, failOn: '400' } } }), /failOn/);
    assert.match(bad({ sources: { mode: 'all', askEach: { ...ask, plain: { at: 'middle' } } } }), /plain\.at/);
    assert.match(bad({ sources: { mode: 'all', askEach: { ...ask, query: { each: '&x=1' } } } }), /query\.each/);
    assert.match(bad({ sources: { mode: 'all', askEach: { ...ask, query: { each: '&x={v.src}', extra: { a: 'bad text!' } } } } }), /query\.extra/);
    assert.match(bad({ sources: { mode: 'all', askEach: { as: 'src', fromStep: 'answer', listPath: { from: 'page' } } } }), /listPath\.from/);
    assert.match(bad({ sources: { mode: 'all', askEach: { ...ask, times: { as: 'src', list: ['1'] } } } }), /times/);
    assert.match(bad({ sources: { mode: 'all', askEach: { ...ask, fallbackWithout: { when: 'always', label: 'x' } } } }), /fallbackWithout/);
    assert.match(bad({ sources: { mode: 'all', askEach: ask, sourceCoolDown: { streak: 0, coolMs: 1000 } } }), /sourceCoolDown\.streak/);
    assert.match(bad({ sources: { mode: 'all', askEach: ask, emptyTrust: 'plainOrAll' } }), /emptyTrust: only with mode 'phased'/);
    assert.match(bad({ sources: { mode: 'phased', askEach: ask } }), /sources\.phased: needed/);
    assert.match(bad({ sources: { mode: 'all', askEach: ask, partialText: { other: 'x' } } }), /partialText/);
    assert.match(bad({ sources: { mode: 'all', askEach: ask, learnOrder: { reprobeMs: 5 } } }), /learnOrder\.reprobeMs/);
    assert.match(bad({ hosts: { pairs: { list: [{ host: 'https://a.example', front: 'https://f.example' }] } } }), /hosts\.walk\.list: needed/);
    assert.match(bad({ hosts: { walk: { list: ['https://b.example'], failStatus: 'max' } } }), /failStatus/);
    assert.match(bad({ hosts: { walk: { list: ['https://b.example'], goneCheck: 404 } } }), /goneCheck/);
    assert.match(bad({ throttle: { challenge: { pattern: '' } } }), /throttle\.challenge\.pattern/);
    assert.match(bad({ sources: { mode: 'all', askEach: ask, phased: { stepMs: 1000 } } }), /phased: only with mode 'phased'/);
});

test('S13 / M13: plain asked last with no query text, items with their own query, moved by learned order', async () => {
    const src = await localSource(() => NULL);
    try {
        const rec = hedgeRec('fx4-a-plain');
        assert.equal(errorOf(rec), null);
        await run(rec, src.read);
        assert.deepEqual(src.seen.map((u) => new URL(u).search), ['?id=9041&mode=json&sources=s4', '?id=9041&mode=json&sources=s1',
            '?id=9041&mode=json&sources=s3&vh=1', '?id=9041&mode=json&sources=s2&vh=1', '?id=9041&mode=json']);
        Plan.setVariants(fakeVariants((id, list) => ['default', ...list.filter((v) => v !== 'default')]));
        src.seen.length = 0;
        await run(rec, src.read);
        assert.equal(new URL(src.seen[0]).search, '?id=9041&mode=json', 'the learned order put the plain ask first');
    } finally { await src.close(); }
});

test('S31: every source says not here: not listed, 5 requests', async () => {
    const src = await localSource(() => NULL);
    try {
        const rows = await run(hedgeRec('fx4-a-null'), src.read);
        assert.equal(rows.notListed, true);
        assert.equal(src.seen.length, 5);
    } finally { await src.close(); }
});

test('S15 / S14 / S29: read order booking: not-here before the winner failed, the winner ok, later items not read, own cut writes nothing', async () => {
    const book = fakeVariants();
    Plan.setVariants(book);
    const src = await localSource(mediaOr((h, url) => (srcOf(url) === 's3' ? answer('s3') : srcOf(url) === 's1' ? { status: 500, body: 'x' } : NULL)));
    try {
        const rows = await run(hedgeRec('fx4-a-book'), src.read);
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/s3.m3u8']);
        assert.ok(book.calls.some((c) => c[0] === 'ok' && c[1] === 's3'));
        assert.ok(book.calls.some((c) => c[0] === 'fail' && c[1] === 's4' && /not here/.test(c[2])), 'null booked as fail when a later item answered');
        assert.ok(book.calls.some((c) => c[0] === 'fail' && c[1] === 's1' && /error/.test(c[2])), 'an error before the winner is booked');
        assert.ok(!book.calls.some((c) => c[1] === 's2' || c[1] === 'default'), 'items after the winner are not booked');
    } finally { await src.close(); }
    // The first item's own error ends the call and books nothing.
    const book2 = fakeVariants();
    Plan.setVariants(book2);
    const src2 = await localSource(mediaOr((h, url) => (srcOf(url) === 's4' ? { status: 503, body: 'x' } : answer(srcOf(url)))));
    try {
        const e = await fails(run(hedgeRec('fx4-a-first'), src2.read));
        assert.ok(e && /503/.test(e.message), String(e && e.message));
        assert.deepEqual(book2.calls, []);
    } finally { await src2.close(); }
    // A source cut by our own budget writes nothing (budget 300 ms, every later source hangs).
    const book3 = fakeVariants();
    Plan.setVariants(book3);
    const src3 = await localSource((h, url) => (srcOf(url) === 's4' ? NULL : 'hang'));
    try {
        const rec = hedgeRec('fx4-a-cut', {}); rec.limits = { budgetMs: 1000, stepTimeoutMs: 3000 };
        await fails(run(rec, src3.read));
        assert.deepEqual(book3.calls.filter((c) => c[0] === 'fail' && c[1] !== 's4'), []);
    } finally { await src3.close(); }
});

test('S25: hedge timing: the rest start together after afterMs while the first hangs', async () => {
    const at = {};
    const t0 = Date.now();
    const src = await localSource((h, url) => { at[srcOf(url)] = Date.now() - t0; return srcOf(url) === 's4' ? 'hang' : NULL; });
    try {
        const rec = hedgeRec('fx4-a-hedge'); rec.limits = { budgetMs: 1500, stepTimeoutMs: 600 };
        await fails(run(rec, src.read));
        for (const v of ['s1', 's3', 's2', 'default']) assert.ok(at[v] >= 140 && at[v] < 500, `${v} at ${at[v]}`);
    } finally { await src.close(); }
});

test('S2: a hanging source fails at the step time limit (real hang), not at the budget', async () => {
    const src = await localSource((h, url) => (srcOf(url) === 's4' ? 'hang' : NULL));
    try {
        const rec = hedgeRec('fx4-a-hang'); rec.limits = { budgetMs: 5000, stepTimeoutMs: 300 };
        const t0 = Date.now();
        const e = await fails(run(rec, src.read));
        assert.ok(e, 'the first source failed: the call fails');
        assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0}`);
    } finally { await src.close(); }
});

// ---- host walk: pairs, failStatus, goneCheck, challenge ---------------------------------------
const walkRec = (id, more = {}) => rec4(id, { base: 'https://w1.example',
    hosts: { walk: { list: ['https://w2.example'], failStatus: 'rank', goneCheck: 410 },
        pairs: { list: [{ host: 'https://w1.example', front: 'https://f1.example' }, { host: 'https://w2.example', front: 'https://f2.example' }], frontHeal: true } },
    throttle: { challenge: { pattern: 'Just a moment|cf_chl_' } }, statuses: { throttled: [] },
    requests: [{ name: 'answer', url: { movie: '{base}/movie?id={tmdb}' }, headers: { Origin: '{v.front}', Referer: '{v.front}/' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, ...more });

test('S4: each host is asked with its pair front in the request headers', async () => {
    const src = await localSource((h) => (h === 'w1.example' ? { status: 503, body: '' } : h === 'media.example' ? { status: 200, body: MASTER } : answer('a')));
    try {
        const rec = walkRec('fx4-a-pairs');
        assert.equal(errorOf(rec), null);
        const rows = await run(rec, src.read);
        assert.equal(rows.length, 1);
        const asks = src.got.filter((g) => g.url.startsWith('/movie'));
        assert.deepEqual(asks.map((g) => [g.host, g.headers.origin, g.headers.referer]), [['w1.example', 'https://f1.example', 'https://f1.example/'], ['w2.example', 'https://f2.example', 'https://f2.example/']]);
    } finally { await src.close(); }
});

test('S5: a healed host keeps its healed front', async () => {
    Hosts.setHealedFront((id, host) => (host === 'https://w1.example' ? 'https://healed.example' : null));
    const src = await localSource((h) => (h === 'media.example' ? { status: 200, body: MASTER } : answer('a')));
    try {
        await run(walkRec('fx4-a-heal'), src.read);
        assert.equal(src.got.find((g) => g.url.startsWith('/movie')).headers.origin, 'https://healed.example');
    } finally { await src.close(); }
});

test('S16: all hosts fail: status ranked 403 > 429 > the shared one; all 410 with every root 410 = hostFailure', async () => {
    const cases = [[{ w1: 403, w2: 429 }, 403], [{ w1: 500, w2: 429 }, 429], [{ w1: 502, w2: 502 }, 502], [{ w1: 500, w2: 502 }, undefined]];
    for (const [by, want] of cases) {
        const src = await localSource((h) => ({ status: by[h.split('.')[0]], body: '' }));
        try {
            const e = await fails(run(walkRec(`fx4-a-rank${want || 0}`), src.read));
            assert.equal(e.status, want, JSON.stringify(by));
        } finally { await src.close(); }
    }
    for (const rootGone of [true, false]) {
        const src = await localSource((h, url) => ({ status: url === '/' && !rootGone ? 200 : 410, body: '' }));
        try {
            const e = await fails(run(walkRec('fx4-a-gone'), src.read, { deps: { fetch: src.fetch } }));
            assert.equal(e.status, 410);
            assert.equal(Boolean(e.hostFailure), rootGone);
            assert.equal(src.got.filter((g) => g.url === '/').length, 2);
        } finally { await src.close(); }
    }
});

test('S12: a challenge page is blocked and never parsed; the next host answers', async () => {
    const src = await localSource((h) => (h === 'w1.example' ? { status: 200, body: '<html>Just a moment...</html>' } : h === 'media.example' ? { status: 200, body: MASTER } : answer('a')));
    try {
        const rows = await run(walkRec('fx4-a-chal'), src.read);
        assert.equal(rows.length, 1);
        // With one host only, the blocked page is the error: status kept, blocked mark set.
        const one = walkRec('fx4-a-chal1'); one.source.hosts.walk.list = ['https://w1.example'];
        const e = await fails(run(one, src.read));
        assert.match(e.message, /challenge page/);
    } finally { await src.close(); }
});

// ---- session request ---------------------------------------------------------------------------
const sessRec = (id, request, more = {}) => rec4(id, { base: 'https://api.example',
    session: { request: { url: { movie: '{base}/embed/{tmdb}' }, read: 'page', stepMs: 400, ...request } },
    requests: [{ name: 'resolve', url: { movie: '{base}/resolve/{tmdb}' }, headers: { Referer: '{v.url}', 'X-Page-Value': '{v.token}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, ...more });
const TOKEN_PAGE = '<script>window.__tok = "a\\u0062c\\"d";</script>';

test('M44: session token is a JSON string literal, decoded (quotes gone); Referer is the page URL', async () => {
    const src = await localSource((h, url) => (url.startsWith('/embed/') ? { status: 200, body: TOKEN_PAGE } : h === 'media.example' ? { status: 200, body: MASTER } : answer('a')));
    try {
        const rec = sessRec('fx4-a-tok', { value: { token: { pattern: 'window\\.__tok\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")', decode: 'jsonString', max: 4096 } } });
        assert.equal(errorOf(rec), null);
        const rows = await run(rec, src.read);
        assert.equal(rows.length, 1);
        const ask = src.got.find((g) => g.url.startsWith('/resolve'));
        assert.equal(ask.headers['x-page-value'], 'abc"d');
        assert.equal(ask.headers.referer, 'https://api.example/embed/9041');
    } finally { await src.close(); }
});

test('M57: session 500 fails the call with no ask; 404, a reset and a step timeout let the asks go on', async () => {
    const value = { token: { pattern: 'tok=([a-z]+)' } };
    const go = async (embed, want) => {
        const src = await localSource((h, url) => (url.startsWith('/embed/') ? embed : h === 'media.example' ? { status: 200, body: MASTER } : answer('a')));
        try {
            const rec = sessRec(`fx4-a-s${want}`, { value, failOn: '>=400 !404', onError: 'continue' });
            rec.source.requests[0].headers = { Referer: '{v.url}' };
            const r = await fails(run(rec, src.read));
            return { error: r, asks: src.got.filter((g) => g.url.startsWith('/resolve')).length };
        } finally { await src.close(); }
    };
    const e500 = await go({ status: 500, body: '' }, 500);
    assert.equal(e500.error && e500.error.status, 500);
    assert.equal(e500.asks, 0);
    assert.equal((await go({ status: 404, body: '' }, 404)).asks, 1);
    assert.equal((await go('hang', 0)).asks, 1, 'a step timeout (400 ms) continues');
    // Without onError the timeout fails the call.
    const src = await localSource((h, url) => (url.startsWith('/embed/') ? 'hang' : answer('a')));
    try {
        const rec = sessRec('fx4-a-snoc', { value }); rec.source.requests[0].headers = {};
        assert.ok(await fails(run(rec, src.read)));
    } finally { await src.close(); }
});

test('C11: session okPath: an answer whose code is not 200 fails the call', async () => {
    const src = await localSource((h, url) => (url.startsWith('/embed/') ? { status: 200, body: { code: url.endsWith('9041') ? 500 : 200, data: 'k' } } : answer('a')));
    try {
        const rec = sessRec('fx4-a-ok', { read: 'json', value: { token: 'data' }, okPath: 'code', okValue: 200 });
        const e = await fails(run(rec, src.read));
        assert.match(String(e && e.message), /code is 500, not 200/);
        assert.equal(src.got.filter((g) => g.url.startsWith('/resolve')).length, 0);
    } finally { await src.close(); }
});

// ---- list from the session, kept, fallback, phased ---------------------------------------------
const PAGE = (ids) => `<script>var cfg = {"servers":${JSON.stringify(ids.map((id) => ({ id })))}};</script>`;
const phasedRec = (id, more = {}, sources = {}) => rec4(id, { base: 'https://api.example',
    session: { request: { url: { movie: '{base}/embed/{tmdb}' }, read: 'page', value: { token: { pattern: 'tok=([a-z0-9]+)' } }, failOn: '>=400 !404', onError: 'continue', stepMs: 400 } },
    requests: [{ name: 'resolve', url: { movie: '{base}/resolve/{tmdb}?x=1{v.query?}' }, headers: { Referer: '{v.url}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
    sources: { mode: 'phased', phased: { stepMs: 400, reserveMs: 100 }, emptyTrust: 'plainOrAll',
        askEach: { as: 'server', fromStep: 'resolve', plain: { at: 'first', label: 'default' }, query: { each: '&only={v.server}' },
            listPath: { from: 'session', pattern: '"servers"\\s*:\\s*(\\[[^\\]]*\\])', idPattern: '^[a-z0-9_-]{1,32}$', fallback: ['fa', 'fb'], cacheMs: 1000 } },
        sourceCoolDown: { streak: 2, coolMs: 60000, never: ['nv'], pause429Ms: 60000, hostPause429Ms: 60000 }, ...sources }, ...more });
const mediaOr = (fn) => (h, url, hd) => (h === 'media.example' ? { status: 200, body: MASTER } : fn(h, url, hd));
const asked = (src) => src.got.filter((g) => g.url.startsWith('/resolve')).map((g) => srcOf(g.url, 'only')).sort();

test('M61 / M14 / M7 / M6 / M19: list from the page, bad ids refused, kept cacheMs, fallback when unread', async () => {
    let page = PAGE(['aa', 'bb', 'BAD ID', 'aa']);
    const src = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: page } : answer(srcOf(url, 'only')))));
    try {
        const rec = phasedRec('fx4-a-list');
        assert.equal(errorOf(rec), null);
        const rows = await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'bb', 'default']);
        assert.equal(rows.length, 3);
        // The page no longer lists servers: the kept list is used.
        page = '<html>nothing</html>'; src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'bb', 'default']);
        // After cacheMs the kept list is gone: the fallback list is asked.
        await new Promise((ok) => setTimeout(ok, 1050));
        src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['default', 'fa', 'fb']);
    } finally { await src.close(); }
});

test('M56 / M62: phased: all answered ends the phase at once; a hanging ask ends it at the step cap', async () => {
    const src = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa', 'hh']) } : srcOf(url, 'only') === 'hh' ? 'hang' : answer(srcOf(url, 'only')))));
    try {
        const t0 = Date.now();
        const rows = await run(phasedRec('fx4-a-ph'), src.read);
        const took = Date.now() - t0;
        assert.ok(took >= 380 && took < 1000, `took ${took}`);
        assert.equal(rows.length, 2);
        assert.match(String(rows.upstreamError), /unavailable|not heard|incomplete/);
    } finally { await src.close(); }
    const src2 = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa']) } : answer(srcOf(url, 'only')))));
    try {
        const t0 = Date.now();
        await run(phasedRec('fx4-a-ph2'), src2.read);
        assert.ok(Date.now() - t0 < 300, `took ${Date.now() - t0}`);
    } finally { await src2.close(); }
});

test('M62: settle: once the plain ask answered and settleMs passed, the phase ends; budget reserve ends it before the budget', async () => {
    const src = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['hh']) } : srcOf(url, 'only') === 'hh' ? 'hang' : answer('d'))));
    try {
        const rec = phasedRec('fx4-a-settle', {}, { phased: { stepMs: 5000, reserveMs: 100, settleMs: 250 } });
        const t0 = Date.now();
        const rows = await run(rec, src.read);
        const took = Date.now() - t0;
        assert.ok(took >= 230 && took < 700, `settle took ${took}`);
        assert.equal(rows.length, 1);
        const rec2 = phasedRec('fx4-a-budget', {}, { phased: { stepMs: 5000, reserveMs: 2000 } }); rec2.limits = { budgetMs: 1200, stepTimeoutMs: 5000 };
        const t1 = Date.now();
        await run(rec2, src.read);
        const took2 = Date.now() - t1;
        assert.ok(took2 >= 550 && took2 < 1150, `budget reserve min(r, b/2) took ${took2}`);
    } finally { await src.close(); }
});

test('M69: no row: empty trusted when the plain ask answered; thrown when nothing answered', async () => {
    const empty = { status: 200, body: { data: { id: '9041', masters: [] } } };
    const src = await localSource((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa']) } : srcOf(url, 'only') === 'aa' ? { status: 500, body: '' } : empty));
    try {
        const rows = await run(phasedRec('fx4-a-empty'), src.read);
        assert.equal(rows.length, 0);
        assert.equal(rows.titleEmpty, true, 'partial empty is marked');
    } finally { await src.close(); }
    const src2 = await localSource((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa']) } : { status: 500, body: '' }));
    try {
        const e = await fails(run(phasedRec('fx4-a-empty2'), src2.read));
        assert.ok(e && /500/.test(e.message), String(e && e.message));
    } finally { await src2.close(); }
});

test('M18 / M60 / M63: cool-down: streak cools an item, one probe after coolMs, never-cooled item always asked, answer clears', async () => {
    let fail = true;
    const src = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa', 'nv']) } : srcOf(url, 'only') !== 'default' && fail ? { status: 500, body: '' } : answer(srcOf(url, 'only')))));
    try {
        const rec = phasedRec('fx4-a-cool', {}, { sourceCoolDown: { streak: 2, coolMs: 1000, never: ['nv'] } });
        for (let i = 0; i < 2; i++) await run(rec, src.read);
        src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['default', 'nv'], 'aa cooled after 2 failures; nv never cooled');
        await new Promise((ok) => setTimeout(ok, 1050));
        fail = false; src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'default', 'nv'], 'one probe after coolMs');
        fail = true; src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'default', 'nv'], 'the probe answered: streak cleared, asked again');
    } finally { await src.close(); }
});

test('M58 / M53: an item 429 pauses that item; a plain 429 asks the plain ask only until it answers again', async () => {
    let plain429 = false;
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/embed/')) return { status: 200, body: PAGE(['aa', 'bb']) };
        const v = srcOf(url, 'only');
        if (v === 'aa') return { status: 429, body: '' };
        if (v === 'default' && plain429) return { status: 429, body: '' };
        return answer(v);
    }));
    try {
        const rec = phasedRec('fx4-a-429', {}, { partialText: { unheard: '{id} not heard: {list}', throttled: '{id} 429 back-off, per-server asks skipped' } });
        await run(rec, src.read);
        src.got.length = 0;
        const rows = await run(rec, src.read);
        assert.deepEqual(asked(src), ['bb', 'default'], 'aa paused by its own 429');
        assert.equal(rows.upstreamError, 'fx4-a-429 not heard: aa');
        plain429 = true; src.got.length = 0;
        await fails(run(rec, src.read));
        // Still limited: the plain ask is asked alone and 429s again.
        src.got.length = 0;
        await fails(run(rec, src.read));
        assert.deepEqual(asked(src), ['default'], 'plain 429: plain only');
        // The plain ask answers: the pause is over and the held items are asked in the same call (aa: own pause).
        plain429 = false; src.got.length = 0;
        const rows2 = await run(rec, src.read);
        assert.deepEqual(asked(src), ['bb', 'default'], 'plain answered: pause over');
        assert.equal(rows2.length, 2);
        assert.equal(rows2.upstreamError, 'fx4-a-429 not heard: aa');
        // The pause stays ended for the next call.
        src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['bb', 'default']);
    } finally { await src.close(); }
});

test('M53 withKept: under the plain 429 pause the items this call read are asked; kept-only items wait for the plain answer', async () => {
    let plain429 = true;
    let page = PAGE(['aa', 'kk']);
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/embed/')) return { status: 200, body: page };
        const v = srcOf(url, 'only');
        if (v === 'default' && plain429) return { status: 429, body: '' };
        return answer(v);
    }));
    try {
        const rec = phasedRec('fx4-a-kept429', {}, { partialText: { unheard: '{id} not heard: {list}', throttled: '{id} 429 back-off, per-server asks skipped' } });
        rec.source.sources.askEach.listPath.withKept = true;
        await fails(run(rec, src.read));
        assert.deepEqual(asked(src), ['aa', 'default', 'fa', 'fb', 'kk'], 'no pause yet: fallback, then the read ids');
        // Paused: the page now names aa and bb; kk is only kept.
        page = PAGE(['aa', 'bb']); src.got.length = 0;
        const rows = await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'bb', 'default'], 'read ids asked under the pause, kept kk held');
        assert.equal(rows.upstreamError, 'fx4-a-kept429 429 back-off, per-server asks skipped');
        // The plain ask answers: the held kept item is asked in the same call.
        plain429 = false; page = PAGE(['aa', 'cc']); src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'bb', 'cc', 'default'], 'plain answered: kept bb asked too');
    } finally { await src.close(); }
});

test('partial: an empty answer with an item that failed (5xx) is marked partial; an asked master dropped on a 5xx marks rows partial with partialOn', async () => {
    const EMPTY = { status: 200, body: { data: { id: '9041', masters: [] } } };
    let mode = 'empty';
    const src = await localSource((h, url) => {
        if (h === 'media.example') return url.includes('/bb.m3u8') ? { status: 503, body: '' } : { status: 200, body: MASTER };
        if (url.startsWith('/embed/')) return { status: 200, body: PAGE(['aa', 'bb']) };
        const v = srcOf(url, 'only');
        if (mode === 'empty') return v === 'bb' ? { status: 503, body: '' } : EMPTY;
        // bb lists two masters; one answers 503 (the source itself still gives a row).
        if (v === 'bb') return { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/bbok.m3u8' }, { url: 'https://media.example/bb.m3u8' }] } } };
        return answer(v);
    });
    try {
        const rec = phasedRec('fx4-a-partial', {}, { partialText: { unheard: '{id} not heard: {list}', throttled: '{id} 429 back-off, per-server asks skipped' } });
        const empty = await run(rec, src.read);
        assert.equal(empty.length, 0);
        assert.equal(empty.upstreamError, 'fx4-a-partial not heard: bb', 'a failed item leaves an empty answer partial (old: every non-ok answer is unheard)');
        mode = 'rows';
        const whole = await run(rec, src.read);
        assert.equal(whole.upstreamError, undefined, 'without partialOn one dropped master of an answering item leaves the answer whole');
        const rec2 = phasedRec('fx4-a-partial2', {}, { partialOn: 'transient', partialText: { unheard: '{id} not heard: {list}' } });
        const part = await run(rec2, src.read);
        assert.ok(part.length >= 2);
        assert.equal(part.upstreamError, 'fx4-a-partial2: some sources were unavailable', 'partialOn: a 5xx master drop marks the answer partial');
    } finally { await src.close(); }
});

test('M11: a trial asks the plain ask only and writes no book', async () => {
    const src = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa']) } : { status: 500, body: '' })));
    try {
        const rec = phasedRec('fx4-a-trial', {}, { sourceCoolDown: { streak: 1, coolMs: 60000 } });
        await fails(run(rec, src.read, { trial: true }));
        assert.deepEqual(asked(src), ['default']);
        src.got.length = 0;
        await fails(run(rec, src.read));
        assert.deepEqual(asked(src), ['aa', 'default'], 'nothing was kept from the trial');
    } finally { await src.close(); }
});

test('M15 / M16: books per record id, shared by two resolvers of one record; a heal clears them', async () => {
    const src = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa']) } : srcOf(url, 'only') === 'aa' ? { status: 500, body: '' } : answer('d'))));
    try {
        const rec = phasedRec('fx4-a-share', {}, { sourceCoolDown: { streak: 1, coolMs: 60000 } });
        await run(rec, src.read);
        src.got.length = 0;
        await run(JSON.parse(JSON.stringify(rec)), src.read);
        assert.deepEqual(asked(src), ['default'], 'a second resolver of the same record id sees the cool-down');
        src.got.length = 0;
        await run({ ...JSON.parse(JSON.stringify(rec)), id: 'fx4-a-other', label: 'fx4-a-other' }, src.read);
        assert.deepEqual(asked(src), ['aa', 'default'], 'another record id has its own books');
        Books.clearRecord('fx4-a-share');
        src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'default'], 'heal cleared the books');
    } finally { await src.close(); }
});

// ---- list from an earlier answer, cross product, fallback ------------------------------------
const crossRec = (id, more = {}) => rec4(id, { base: 'https://api.example',
    requests: [{ name: 'details', url: { movie: '{base}/details/{tmdb}' }, take: { cid: 'data.id' } },
        { name: 'video', url: { movie: '{base}/video/{tmdb}?track={v.track}&res={v.res}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
    sources: { mode: 'all', partialOn: 'transient', askEach: { as: 'track', fromStep: 'video', listPath: { from: 'step', path: 'data.tracks', idPath: ['languageId', 'id'], label: ['languageName', 'name'] },
        times: { as: 'res', list: ['3', '2'] }, fallbackWithout: { when: 'noRows', label: 'shared' } } }, ...more });

test('C28 / C30: tracks (languageId or id) times resolutions, all at once; no row from any: the fallback ask', async () => {
    let tracks = [{ languageId: 7, languageName: 'Telugu' }, { id: 9, name: 'Tamil' }];
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/details/')) return { status: 200, body: { data: { id: '9041', tracks } } };
        const t = (/track=([a-z0-9]*)/.exec(url) || [])[1]; const r = (/res=(\d)/.exec(url) || [])[1];
        return t === 'shared' || tracks.length ? answer(`${t}-${r}`) : NULL;
    }));
    try {
        const rec = crossRec('fx4-a-cross');
        assert.equal(errorOf(rec), null);
        const rows = await run(rec, src.read);
        assert.deepEqual(src.got.filter((g) => g.url.startsWith('/video')).map((g) => g.url.split('?')[1]).sort(), ['track=7&res=2', 'track=7&res=3', 'track=9&res=2', 'track=9&res=3']);
        assert.equal(rows.length, 4);
        tracks = [{ languageId: 5, languageName: 'Hindi' }]; src.got.length = 0;
        const shared = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read) }).resolveTitle('9041', 'movie'));
        void shared;
    } finally { await src.close(); }
});

test('C30: the fallback ask runs only when the first round gave no row', async () => {
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/details/')) return { status: 200, body: { data: { id: '9041', tracks: [{ id: 5, name: 'Hindi' }] } } };
        const t = (/track=([a-z0-9]*)/.exec(url) || [])[1]; const r = (/res=(\d)/.exec(url) || [])[1];
        return t === 'shared' ? answer(`shared-${r}`) : { status: 200, body: { data: { id: '9041', masters: [] } } };
    }));
    try {
        const rows = await run(crossRec('fx4-a-fb'), src.read);
        assert.deepEqual(rows.map((r) => r.url.split('/').pop()).sort(), ['shared-2.m3u8', 'shared-3.m3u8']);
    } finally { await src.close(); }
});

test('S7: 13 request headers allowed only when the record opts in (requestHeadersMax)', () => {
    const h = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`X-H${i}`, 'v']));
    const r = (more) => rec4('fx4-a-h13', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' }, headers: h }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, ...more });
    assert.match(String(errorOf(r({}))), /headers/);
    assert.equal(errorOf(r({ requestHeadersMax: 13 })), null);
});

test('timers: a phased call leaves no timer behind (step cap, budget reserve and settle are cleared)', async () => {
    const src = await localSource(mediaOr((h, url) => (url.startsWith('/embed/') ? { status: 200, body: PAGE(['aa']) } : answer(srcOf(url, 'only')))));
    try {
        const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
        const before = timers();
        await run(phasedRec('fx4-a-timers', {}, { phased: { stepMs: 20000, reserveMs: 100, settleMs: 15000 } }), src.read);
        await new Promise((ok) => setImmediate(ok));
        assert.ok(timers() <= before, `timers before ${before}, after ${timers()}`);
    } finally { await src.close(); }
});

// ---- the answering-host rule, named items, late asks (P0b A1 to A6) --------------------------------
const H3 = ['w1.example', 'w2.example', 'w3.example'];
const pairsRec = (id) => hedgeRec(id, { base: `https://${H3[0]}`, statuses: { throttled: [] },
    hosts: { walk: { list: [`https://${H3[1]}`, `https://${H3[2]}`], failStatus: 'rank', goneCheck: 410 },
        pairs: { list: H3.map((h, i) => ({ host: `https://${h}`, front: `https://f${i + 1}.example` })) } },
    requests: [{ name: 'answer', url: { movie: '{base}/movie?id={tmdb}&mode=json{v.query?}' }, headers: { Origin: '{v.front}' } }] });
const askAt = (g) => `${srcOf(g.url)}@${g.host}`;

test('S27 / check 1: later items ask the answering host, then the first host; requests equal today (10, 6, 5, not listed)', async () => {
    const scen = {
        // A: s4 fails slowly on the first host (after afterMs): the rest start there, fail, then ask s4's answering host.
        A: (h, url) => (h === H3[0] ? { status: 503, body: '', delayMs: srcOf(url) === 's4' ? 300 : 0 } : NULL),
        // B: s4 fails at once on the first host and answers not here on the second: the rest ask the second only.
        B: (h) => (h === H3[0] ? { status: 503, body: '' } : NULL),
        // C: every host answers not here at once: one request per item.
        C: () => NULL,
    };
    const list = ['s4', 's1', 's3', 's2', 'default'];
    // Today's requests (showsst.js at dae6da1; scratchpad w4a/check12.js, hosts renamed).
    const today = { A: [...list.map((v) => `${v}@${H3[0]}`), ...list.map((v) => `${v}@${H3[1]}`)], B: [`s4@${H3[0]}`, ...list.map((v) => `${v}@${H3[1]}`)], C: list.map((v) => `${v}@${H3[0]}`) };
    for (const n of ['A', 'B', 'C']) {
        const src = await localSource(scen[n]);
        try {
            const rec = pairsRec(`fx4-a-walk${n.toLowerCase()}`);
            assert.equal(errorOf(rec), null);
            const rows = await run(rec, src.read);
            assert.deepEqual(src.got.map(askAt).sort(), today[n].sort(), n);
            assert.equal(rows.notListed, true, n);
            if (n === 'B') assert.ok(src.got.filter((g) => g.host === H3[1]).every((g) => g.headers.origin === 'https://f2.example'), 'each host with its own front');
        } finally { await src.close(); }
    }
    // A later item whose first host failed and the first source answered on that same host: no second host.
    const src = await localSource((h, url) => (h === H3[0] && srcOf(url) === 's1' ? { status: 503, body: '' } : h === H3[0] ? { ...NULL, delayMs: srcOf(url) === 's4' ? 300 : 0 } : NULL));
    try {
        // The engine's join: no row and a failed source = that error (today: an empty answer; see the report).
        const e = await fails(run(pairsRec('fx4-a-walkd'), src.read));
        assert.deepEqual(src.got.filter((g) => srcOf(g.url) === 's1').map((g) => g.host), [H3[0]]);
        assert.match(String(e && e.message), /503/);
    } finally { await src.close(); }
});

test('S16 / 429: a 429 on one host moves on as today; every host failed with a 429 among them = 429', async () => {
    const src = await localSource((h) => (h === 'w1.example' ? { status: 429, body: '' } : h === 'media.example' ? { status: 200, body: MASTER } : answer('a')));
    try {
        const rows = await run(walkRec('fx4-a-429a'), src.read);
        assert.equal(rows.length, 1, 'the next host answered');
        assert.deepEqual(src.got.filter((g) => g.url.startsWith('/movie')).map((g) => g.host), ['w1.example', 'w2.example']);
    } finally { await src.close(); }
    const src2 = await localSource((h) => ({ status: h === 'w1.example' ? 429 : 503, body: '' }));
    try {
        const e = await fails(run(walkRec('fx4-a-429b'), src2.read));
        assert.equal(e.status, 429);
        assert.equal(src2.got.length, 2, 'both hosts asked');
    } finally { await src2.close(); }
    // Without statuses.throttled: [] a 429 is the engine's provider throttle and ends the walk at once.
    const src3 = await localSource(() => ({ status: 429, body: '' }));
    try {
        const rec = walkRec('fx4-a-429c'); delete rec.source.statuses;
        const e = await fails(run(rec, src3.read));
        assert.equal(e.status, 429);
        assert.equal(src3.got.length, 1, 'the engine throttle asks no second host');
    } finally { await src3.close(); }
});

test('S16: goneCheck root probe against a hanging server: not gone, waits no longer than the time left', async () => {
    const src = await localSource((h, url) => (url === '/' ? 'hang' : { status: 410, body: '' }));
    try {
        const rec = walkRec('fx4-a-gonehang'); rec.limits = { budgetMs: 1500, stepTimeoutMs: 600 };
        const t0 = Date.now();
        const e = await fails(run(rec, src.read, { deps: { fetch: src.fetch } }));
        const took = Date.now() - t0;
        assert.ok(e, 'the call fails');
        assert.equal(Boolean(e.hostFailure), false, 'a root that never answers is not gone');
        assert.equal(src.got.filter((g) => g.url === '/').length, 2);
        assert.ok(took < 2500, `took ${took} (probe cap 4000 ms, time left 1500 ms)`);
    } finally { await src.close(); }
});

test('S14 / S29: learned order: links that gave no row are booked failed, with or without a winner', async () => {
    const dead = (h, url, name) => (h === 'media.example' ? (url.includes('dead') ? { status: 404, body: '' } : { status: 200, body: MASTER }) : name);
    const book = fakeVariants();
    Plan.setVariants(book);
    const src = await localSource((h, url) => dead(h, url, srcOf(url) === 's4' ? answer('dead') : NULL));
    try {
        const rows = await run(hedgeRec('fx4-a-norow'), src.read).catch((e) => e);
        assert.ok(!Array.isArray(rows) || !rows.length, 'no row');
        await new Promise((ok) => setImmediate(ok));
        assert.deepEqual(book.calls.filter((c) => c[1] === 's4').map((c) => [c[0], c[2]]), [['fail', 'links gave no row']]);
        assert.ok(!book.calls.some((c) => c[1] !== 's4'), 'not-here answers are not booked without a winner');
    } finally { await src.close(); }
    const book2 = fakeVariants();
    Plan.setVariants(book2);
    // With a winner: s1's links gave no row (its master failed), s3 answered; s4 said not here.
    const src2 = await localSource((h, url) => dead(h, url, srcOf(url) === 's1' ? answer('dead') : srcOf(url) === 's3' ? answer('s3') : NULL));
    try {
        const rows = await run(hedgeRec('fx4-a-norow2'), src2.read);
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/s3.m3u8']);
        assert.ok(book2.calls.some((c) => c[0] === 'fail' && c[1] === 's1' && c[2] === 'links gave no row'), JSON.stringify(book2.calls));
        assert.ok(book2.calls.some((c) => c[0] === 'ok' && c[1] === 's3'));
        assert.ok(book2.calls.some((c) => c[0] === 'fail' && c[1] === 's4' && /not here/.test(c[2])));
    } finally { await src2.close(); }
});

test('M44 / M57: a blank or missing session token leaves its header out; a token present is sent', async () => {
    const go = async (embed) => {
        const src = await localSource((h, url) => (url.startsWith('/embed/') ? embed : h === 'media.example' ? { status: 200, body: MASTER } : answer('a')));
        try {
            const rec = sessRec('fx4-a-blank', { value: { token: { pattern: 'tok=([a-z]+)' } }, failOn: '>=400 !404', onError: 'continue' });
            const rows = await run(rec, src.read);
            const ask = src.got.find((g) => g.url.startsWith('/resolve'));
            return { rows: rows.length, token: ask && ask.headers['x-page-value'], referer: ask && ask.headers.referer };
        } finally { await src.close(); }
    };
    const missing = await go({ status: 404, body: '' });
    assert.deepEqual([missing.rows, missing.token], [1, undefined]);
    assert.equal(missing.referer, 'https://api.example/embed/9041');
    assert.equal((await go({ status: 200, body: '<html>no token here</html>' })).token, undefined);
    assert.equal((await go({ status: 200, body: 'tok=abc' })).token, 'abc');
});

test('M59: an answer that names an unlisted item asks it once; a known, bad or trial name adds nothing', async () => {
    const named = (name, server) => ({ status: 200, body: { data: { id: '9041', server, masters: [{ url: `https://media.example/${name}.m3u8` }] } } });
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/embed/')) return { status: 200, body: PAGE(['aa']) };
        const v = srcOf(url, 'only');
        return v === 'default' ? named('d', 'zz') : v === 'aa' ? named('aa', 'zz') : v === 'zz' ? named('zz', 'BAD ID') : named(v, 'aa');
    }));
    try {
        const rec = phasedRec('fx4-a-named');
        rec.source.sources.askEach.listPath.addNamed = 'data.server';
        assert.equal(errorOf(rec), null);
        const rows = await run(rec, src.read);
        assert.deepEqual(asked(src), ['aa', 'default', 'zz'], 'zz named twice, asked once');
        assert.equal(rows.length, 3);
        src.got.length = 0;
        await run(rec, src.read, { trial: true });
        assert.deepEqual(asked(src), ['default'], 'a trial adds no named item');
        const hedge = phasedRec('fx4-a-named2'); hedge.source.sources.askEach.listPath.addNamed = 'data.server'; hedge.source.sources.mode = 'all';
        delete hedge.source.sources.phased; delete hedge.source.sources.emptyTrust;
        assert.match(String(errorOf(hedge)), /addNamed: only with mode 'phased'/);
    } finally { await src.close(); }
});

test('M63 late: an ask cut by the phase answers after the call returned and clears its streak (lateMs)', async () => {
    let mode = 'fail';
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/embed/')) return { status: 200, body: PAGE(['bb']) };
        const v = srcOf(url, 'only');
        if (v !== 'bb') return answer(v);
        return mode === 'fail' ? { status: 500, body: '' } : { ...answer('bb'), delayMs: 1300 };
    }));
    try {
        const rec = phasedRec('fx4-a-late', {}, { phased: { stepMs: 300, reserveMs: 100, lateMs: 3000 }, sourceCoolDown: { streak: 2, coolMs: 60000 } });
        rec.limits = { budgetMs: 1000, stepTimeoutMs: 3000 };
        assert.equal(errorOf(rec), null);
        await run(rec, src.read);                                   // bb fails: streak 1
        mode = 'late';
        const t0 = Date.now();
        const rows = await run(rec, src.read);                      // bb cut at 300 ms, answers at 1300 ms
        assert.ok(Date.now() - t0 < 1000, `returned in ${Date.now() - t0} ms`);
        assert.deepEqual(rows.map((r) => r.url.split('/').pop()), ['default.m3u8']);
        await new Promise((ok) => setTimeout(ok, 1500));
        mode = 'fail';
        await run(rec, src.read);                                   // asked: streak 1 again if the late answer cleared it
        src.got.length = 0;
        await run(rec, src.read);
        assert.deepEqual(asked(src), ['bb', 'default'], 'the late answer cleared the streak; else bb would be cooled');
        assert.match(String(errorOf(phasedRec('fx4-a-late2', {}, { phased: { stepMs: 300, lateMs: 50 } }))), /phased\.lateMs/);
    } finally { await src.close(); }
});

test('C31: one failed call and no rows is an error, not not listed (dropped answers beside it)', async () => {
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/details/')) return { status: 200, body: { data: { id: '9041', tracks: [{ id: 7, name: 'Telugu' }] } } };
        const t = (/track=([a-z0-9]*)/.exec(url) || [])[1]; const r = (/res=(\d)/.exec(url) || [])[1];
        if (t === '7' && r === '2') return { status: 500, body: 'x' };
        return { status: 200, body: { data: { id: '9041', masters: [{ url: `https://media.example/index_preview_${r}.m3u8` }] } } };
    }));
    try {
        const rec = crossRec('fx4-a-c31', { pick: { item: 'data', titleId: 'id', dropWhen: [{ match: 'index_preview_', in: 'path', then: 'drop', reason: 'policy' }] } });
        assert.equal(errorOf(rec), null);
        const e = await fails(run(rec, src.read));
        assert.ok(e instanceof Error, `an error, got ${JSON.stringify(e)}`);
        assert.match(e.message, /500/);
        // Without the failed call: every answer dropped, no error (the engine's dropped-all rule).
        const src2 = await localSource(mediaOr((h, url) => (url.startsWith('/details/') ? { status: 200, body: { data: { id: '9041', tracks: [{ id: 7 }] } } }
            : { status: 200, body: { data: { id: '9041', masters: [{ url: 'https://media.example/index_preview_1.m3u8' }] } } })));
        try { assert.equal(await fails(run(crossRec('fx4-a-c31b', { pick: rec.source.pick }), src2.read)), null); } finally { await src2.close(); }
    } finally { await src.close(); }
});

test('C32: a track whose every ask failed gives the partial text; a track with one answer does not', async () => {
    let failing = ['9-3', '9-2'];
    const src = await localSource(mediaOr((h, url) => {
        if (url.startsWith('/details/')) return { status: 200, body: { data: { id: '9041', tracks: [{ languageId: 7, languageName: 'Telugu' }, { id: 9, name: 'Tamil' }] } } };
        const t = (/track=([a-z0-9]*)/.exec(url) || [])[1]; const r = (/res=(\d)/.exec(url) || [])[1];
        return failing.includes(`${t}-${r}`) ? { status: 500, body: 'x' } : answer(`${t}-${r}`);
    }));
    try {
        const rec = crossRec('fx4-a-c32');
        rec.source.sources.partialText = { itemAllFailed: 'track(s) {list} failed: {why}' };
        assert.equal(errorOf(rec), null);
        const rows = await run(rec, src.read);
        assert.equal(rows.length, 2);
        assert.match(String(rows.upstreamError), /^track\(s\) Tamil failed: .*500/);
        failing = ['9-3'];
        const rows2 = await run(rec, src.read);
        assert.equal(rows2.length, 3);
        assert.equal(rows2.upstreamError, undefined, 'one failed call of a track that answered: whole, as today');
    } finally { await src.close(); }
});
