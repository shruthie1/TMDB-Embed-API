'use strict';
// json-source engine 2 (providers/types/jsonSource2.js, docs/provider-engine-spec.md):
// the validator's rules and the runtime's failure classes. Made-up hosts only.
const test = require('node:test');
const assert = require('node:assert/strict');
const jsonSource = require('../providers/types/json-source');
const hooks = require('../providers/types/jsonSourceHooks');
const template = require('../providers/types/template');
const { shapeDeps, recordOf, master, KEY_REF } = require('./fixtures/json-source/shapes');

const quiet = async (fn) => { const log = console.log; const lines = []; console.log = (...a) => lines.push(a.join(' ')); try { return { out: await fn(), lines }; } finally { console.log = log; } };
const TITLE = ['900001', 'movie'];

/** A small engine 2 film record (shape 1 like) with changes. */
const base = (over = {}) => ({ engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.t.example',
    requestUrls: { movie: '{base}/f/{tmdb}' }, pick: { item: '', titleId: 'id' }, output: 'files',
    fields: { list: 'files', url: 'url', language: 'lang', quality: 'q' }, playbackHeaders: {}, ...over });
const FILES = { id: '900001', files: [{ url: 'https://cdn.t.example/te.mp4', lang: 'Telugu', q: '1080p' }, { url: 'https://cdn.t.example/hi.mp4', lang: 'Hindi', q: 720 }] };
const shapeOf = (routes, n = 0) => ({ n, routes });
const json = (o, status = 200) => ({ status, text: JSON.stringify(o) });
const errorsOf = (source, extra = {}) => {
    try { jsonSource.assertRunnable({ id: 'x', label: 'X', type: 'json-source', source, ...extra }); return []; } catch (e) { return e.message.replace(/^x: /, '').split(/; (?=source)/); }
};
async function run(source, routes, { title = TITLE, deps = {}, record = {} } = {}) {
    const sh = shapeOf(routes);
    const d = { ...shapeDeps(sh), ...deps };
    const rec = { ...recordOf({ n: 0 }, source), ...record };
    let out; let error = null;
    const r = await quiet(async () => {
        try { out = await jsonSource.create(rec, { deps: d, trial: true }).legacy(...title); } catch (e) { error = e; }
    });
    return { rows: out, error, calls: d.calls, lines: r.lines };
}

test('engine version: this server runs engine 2', () => {
    assert.equal(jsonSource.ENGINE_VERSION, 2);
    assert.match(errorsOf(base({ engine: 3 })).join(), /source\.engine: needs engine 3; this server has engine 2/);
});

test('every engine 2 key with engine 1 says "needs engine 2" at its path', () => {
    const src = { ...base(), engine: 1, requestUrls: { movie: '{base}/f/{tmdb}' },
        requests: [{ name: 'a', url: '{base}/x' }], secrets: { k: 'SOME_KEY' },
        fields: { list: 'files', url: 'url', each: 'q', languageValue: 'Telugu', urlBase: 'answer' },
        subtitles: { list: 's', request: { url: '{base}/s' }, urlBase: 'answer' },
        hooks: { find: 'nope' }, pick: { item: 'cat.{tmdb}' } };
    const errs = errorsOf(src);
    for (const p of ['source.requests', 'source.secrets', 'source.fields.each', 'source.fields.languageValue', 'source.fields.urlBase',
        'source.subtitles.request', 'source.subtitles.urlBase', 'source.hooks.find', 'source.pick.item']) {
        assert.ok(errs.includes(`${p}: needs engine 2`), `${p} in ${JSON.stringify(errs)}`);
    }
});

test('time limits: refused in an engine 2 source, kept and clamped in an engine 1 source', async () => {
    assert.match(errorsOf(base({ budgetMs: 5000 })).join(), /source\.budgetMs: not with engine 2/);
    assert.match(errorsOf(base({ stepTimeoutMs: 5000 })).join(), /source\.stepTimeoutMs: not with engine 2/);
    const seen = [];
    const v1 = { ...base(), engine: 1, pick: { item: '' }, budgetMs: 2 ** 31 + 5, stepTimeoutMs: -1 };
    delete v1.playbackHeaders;
    assert.deepEqual(errorsOf(v1), []);
    const inner = shapeDeps(shapeOf((req) => (req.path === '/f/900001' ? json(FILES) : undefined)));
    const r = await run(v1, () => undefined, { deps: { read: async (url, o) => { seen.push(o.timeoutMs); return inner.read(url, o); } } });
    assert.equal(r.error, null);
    assert.equal(seen[0], 500, 'stepTimeoutMs -1 clamps to 500');
});

test('statuses: notListed only 404/410, throttled only 429/503, expired 4xx and apart', () => {
    const errs = errorsOf(base({ statuses: { notListed: [404, 503], throttled: [404] } })).join('\n');
    assert.match(errs, /source\.statuses\.notListed: only 404 and 410/);
    assert.match(errs, /source\.statuses\.throttled: only 429 and 503/);
    assert.match(errorsOf(base({ statuses: { expired: [429] } })).join(), /source\.statuses\.expired: must not repeat/);
    assert.match(errorsOf(base({ statuses: { expired: [500] } })).join(), /source\.statuses\.expired: statuses 400 to 499/);
    assert.deepEqual(errorsOf(base({ statuses: { notListed: [404, 410], throttled: [429, 503], expired: [403] } })), []);
});

test('proof: a series needs an id; a film needs an id or the runtime check', () => {
    const series = base({ accepts: { movie: false, tv: true, id: 'tmdb' }, requestUrls: { tv: '{base}/s/{tmdb}/{season}/{episode}' }, pick: { item: '' } });
    assert.match(errorsOf(series).join(), /source\.pick\.titleId: a series needs proof/);
    assert.deepEqual(errorsOf({ ...series, pick: { item: '', titleId: 'id' } }), []);
    const film = base({ pick: { item: '' } });
    assert.deepEqual(errorsOf(film), [], 'runtime check on by default');
    assert.match(errorsOf(film, { checks: { runtime: false } }).join(), /a film needs proof/);
    // A choose.where comparing with {imdb} is proof.
    const chose = base({ requestUrls: undefined, pick: { item: '' }, requests: [
        { name: 'search', url: '{base}/q', choose: { list: 'r', where: [{ path: 'imdb', equals: '{imdb}' }] }, take: { id: 'id' } },
        { name: 'get', url: '{base}/g/{v.id}' }] });
    delete chose.requestUrls;
    assert.deepEqual(errorsOf(chose, { checks: { runtime: false } }), []);
});

test('secrets: named, used, server only, read at run time, never in rows', async () => {
    // Fix brief R5: record x names only its own secrets (X or X_<WORD>).
    const XREF = 'X_KEY';
    const withSecret = base({ requestUrls: { movie: '{base}/f/{tmdb}?k={secret.apiKey}' }, secrets: { apiKey: XREF } });
    assert.deepEqual(errorsOf(withSecret), []);
    assert.match(errorsOf(base({ requestUrls: { movie: '{base}/f/{secret.other}' } })).join(), /not named in source\.secrets/);
    assert.match(errorsOf(base({ secrets: { apiKey: XREF } })).join(), /source\.secrets\.apiKey: not used/);
    assert.match(errorsOf(base({ secrets: { apiKey: 'lower' }, requestUrls: { movie: '{base}/f/{secret.apiKey}' } })).join(), /a reference like/);
    assert.match(errorsOf(withSecret, { resolveOn: 'device' }).join(), /server only/);
    const routes = (req) => (req.path === '/f/900001' && req.query.get('k') ? json(FILES) : undefined);
    const key = shapeDeps({ n: 0, routes }).secret(KEY_REF);
    const ok = await run(withSecret, routes, { record: { id: 'x' }, deps: { secret: (ref) => (ref === XREF ? key : null) } });
    assert.equal(ok.rows.length, 2);
    assert.ok(!JSON.stringify(ok.rows).includes(key) && !ok.lines.join('\n').includes(key), 'the key is in no row and no log line');
    const missing = await run(withSecret, routes, { record: { id: 'x' }, deps: { secret: () => null } });
    assert.match(missing.error.message, /missing secret apiKey/);
});

test('patterns: engine 2 takes the shared subset; engine 1 keeps its rules', () => {
    const p = (pattern) => errorsOf(base({ extract: { from: 'pattern', pattern } })).join();
    assert.match(p('(?<=x)(\\{.*\\})'), /no lookbehind/);
    assert.match(p('(a)\\1(\\{.*\\})'), /no back-references/);
    assert.match(p('é(\\{.*\\})'), /ASCII characters only/);
    assert.match(p('(?i)(\\{.*\\})'), /no inline flags|does not compile|Invalid/);
    assert.match(p('\\p{L}(\\{.*\\})'), /no \\p/);
    assert.deepEqual(errorsOf(base({ extract: { from: 'pattern', pattern: 'data = (\\{.*?\\});' } })), []);
    const v1 = { ...base(), engine: 1, pick: { item: '' }, extract: { from: 'pattern', pattern: '(?<=x)(\\{.*\\})' } };
    delete v1.playbackHeaders;
    assert.deepEqual(errorsOf(v1), []);
});

test('headers: placeholders are filled in engine 2, sent as written in engine 1; engine-set names refused', async () => {
    assert.match(errorsOf(base({ requestHeaders: { Host: 'x.example' } })).join(), /source\.requestHeaders\.Host: this header is set by the engine/);
    assert.match(errorsOf(base({ requestHeaders: { 'Content-Type': 'text/plain' } })).join(), /Content-Type/);
    assert.match(errorsOf(base({ playbackHeaders: { Referer: '{secret.k}' } })).join(), /source\.playbackHeaders\.Referer/);
    const routes = (req) => (req.path === '/f/900001' ? json(FILES) : undefined);
    const two = await run(base({ requestHeaders: { Referer: '{base}/w/{tmdb}' }, playbackHeaders: { Referer: '{base}/' } }), routes);
    assert.equal(two.calls[0].headers.Referer, 'https://api.t.example/w/900001');
    assert.ok(two.rows.every((r) => r.headers.Referer === 'https://api.t.example/'));
    const v1 = { ...base(), engine: 1, pick: { item: '' }, requestHeaders: { Referer: '{base}/' } };
    const one = await run(v1, routes);
    assert.equal(one.calls[0].headers.Referer, '{base}/', 'engine 1: unchanged, sent as written');
    // A filled value with a line break is a broken answer.
    const nl = await run(base({ requestUrls: { movie: '{base}/f/{tmdb}?t={title}' }, requestHeaders: { 'X-Title': '{title}' } }), routes,
        { deps: { titleInfo: async () => ({ title: 'A\r\nB: c', year: '2021' }) } });
    assert.match(nl.error.message, /header X-Title has a line break/);
});

test('links present but none usable is a changed answer (engine 1 and 2 since 86b1840)', async () => {
    const http = { id: '900001', files: [{ url: 'http://cdn.t.example/te.mp4', lang: 'Telugu' }, { url: '/rel/hi.mp4', lang: 'Hindi' }] };
    const routes = (req) => (req.path === '/f/900001' ? json(http) : undefined);
    const two = await run(base(), routes);
    assert.match(two.error.message, /answer shape changed/);
    const one = await run({ ...base(), engine: 1, pick: { item: '' } }, routes);
    assert.match(one.error.message, /answer shape changed/);
    // An empty list stays "not listed".
    const empty = await run(base(), (req) => (req.path === '/f/900001' ? json({ id: '900001', files: [] }) : undefined));
    assert.equal(empty.rows.notListed, true);
});

test('urlBase: relative links resolve against the answer address (after redirects) or a template', async () => {
    const answer = { id: '900001', files: [{ url: 'te.mp4', lang: 'Telugu' }, { url: '../up/hi.mp4', lang: 'Hindi' }, { url: '//cdn2.t.example/ta.mp4', lang: 'Tamil' }] };
    const routes = (req) => (req.path === '/f/900001' ? { ...json(answer), url: 'https://moved.t.example/a/b/list.json' } : undefined);
    const r = await run(base({ fields: { ...base().fields, urlBase: 'answer' } }), routes);
    assert.deepEqual(r.rows.map((x) => x.url).sort(), ['https://cdn2.t.example/ta.mp4', 'https://moved.t.example/a/b/te.mp4', 'https://moved.t.example/a/up/hi.mp4']);
    const t = await run(base({ fields: { ...base().fields, urlBase: '{base}/files/{tmdb}/' } }), (req) => (req.path === '/f/900001' ? json(answer) : undefined));
    assert.ok(t.rows.some((x) => x.url === 'https://api.t.example/files/900001/te.mp4'));
});

test('requests: choose and take; no match, a missing value and a non-list each say why', async () => {
    const src = base({ requests: [
        { name: 'list', url: '{base}/list', choose: { list: 'items', where: [{ path: 'tmdb', equals: '{tmdb}' }, { path: 'kind', equals: 'FILM' }] }, take: { slug: 'slug' } },
        { name: 'get', url: '{base}/get/{v.slug}' }], pick: { item: '', titleId: 'id' } });
    delete src.requestUrls;
    assert.deepEqual(errorsOf(src), []);
    const items = [{ tmdb: 900001, kind: 'show', slug: 'no' }, { tmdb: 900001, kind: ' film ', slug: 'yes one' }];
    const routes = (list) => (req) => (req.path === '/list' ? json(list) : req.path === '/get/yes one' ? json(FILES) : undefined);
    const ok = await run(src, routes({ items }));
    assert.equal(ok.rows.length, 2);
    assert.equal(ok.calls[1].url, 'https://api.t.example/get/yes%20one');
    const none = await run(src, routes({ items: [items[0]] }));
    assert.equal(none.rows.why, 'no match in list');
    const blank = await run(src, routes({ items: [{ ...items[1], slug: '  ' }] }));
    assert.equal(blank.rows.why, 'list has no slug');
    const notList = await run(src, routes({ items: {} }));
    assert.match(notList.error.message, /answer shape changed/);
    // A step before the last needs choose or take; {v.x} only after the step that takes it.
    assert.match(errorsOf({ ...src, requests: [{ name: 'a', url: '{base}/a' }, { name: 'b', url: '{base}/b' }] }).join(), /a step before the last needs choose or take/);
    assert.match(errorsOf({ ...src, requests: [{ name: 'a', url: '{base}/a/{v.slug}' }] }).join(), /no earlier step takes this value/);
    assert.match(errorsOf({ ...src, requests: [{ name: 'a', url: '{base}/a', body: { type: 'json', fields: { a: 1 } } }] }).join(), /only with POST/);
});

test('requests: a step status names the step; throttled is a provider throttle', async () => {
    const src = base({ requests: [{ name: 'search', url: '{base}/s', take: { id: 'id' } }, { name: 'detail', url: '{base}/d/{v.id}' }] });
    delete src.requestUrls;
    const r500 = await run(src, (req) => (req.path === '/s' ? json({ id: 'a' }) : req.path === '/d/a' ? { status: 500, text: '' } : undefined));
    assert.equal(r500.error.message, 'Shape 0 detail HTTP 500');
    const r429 = await run(src, (req) => (req.path === '/s' ? { status: 429, text: '', retryAfter: '40' } : undefined));
    assert.equal(r429.error.throttleScope, 'provider');
    assert.equal(r429.error.retryAfter, 40);
    const r404 = await run(src, (req) => (req.path === '/s' ? json({ id: 'a' }) : undefined));
    assert.equal(r404.rows.why, 'detail HTTP 404');
});

test('a form POST body is form-encoded with its Content-Type', async () => {
    const src = base({ requests: [{ name: 'prep', method: 'POST', url: '{base}/prep', body: { type: 'form', fields: { q: '{title} {year}', n: 3 } }, take: { t: 'token' } },
        { name: 'get', url: '{base}/f/{tmdb}?t={v.t}' }] });
    delete src.requestUrls;
    const r = await run(src, (req) => (req.path === '/prep' ? json({ token: 'x' }) : req.path === '/f/900001' ? json(FILES) : undefined));
    assert.equal(r.calls[0].headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(r.calls[0].body, 'q=Made+Up+Film+2021&n=3');
    assert.equal(r.rows.length, 2);
});

test('{title} or {year} missing: not listed with the reason, no request', async () => {
    const r = await run(base({ requestUrls: { movie: '{base}/q?t={title}&y={year}' } }), () => undefined, { deps: { titleInfo: async () => ({ title: 'X', year: '' }) } });
    assert.equal(r.rows.why, 'no year');
    assert.equal(r.calls.length, 0);
});

test('fields: each + parent, languageValue, and a bare quality number', async () => {
    const src = base({ fields: { list: 'langs', each: 'files', parent: { language: 'name' }, url: 'u', quality: 'h', language: 'l' }, pick: { item: '', titleId: 'id' } });
    const answer = { id: 900001, langs: [{ name: 'Telugu', files: [{ u: 'https://c.t.example/1.mp4', h: 1080 }, { u: 'https://c.t.example/2.mp4', h: '480', l: 'Tamil' }] }] };
    const r = await run(src, (req) => (req.path === '/f/900001' ? json(answer) : undefined));
    assert.deepEqual(r.rows.map((x) => [x.quality, x.languages[0]]), [['1080p', 'Telugu'], ['480p', 'Tamil']]);
    const fixed = await run(base({ fields: { ...base().fields, language: undefined, languageValue: 'te' } }), (req) => (req.path === '/f/900001' ? json(FILES) : undefined));
    assert.ok(fixed.rows.every((x) => x.languages[0] === 'Telugu'));
    assert.match(errorsOf(base({ fields: { ...base().fields, languageValue: 'Klingon' } })).join(), /a known language/);
    // originalAudio still wins over languageValue: an Original track is never labelled from the record.
    const orig = await run(base({ originalAudio: ['original'], fields: { ...base().fields, languageValue: 'Telugu', mode: 'm' } }),
        (req) => (req.path === '/f/900001' ? json({ id: '900001', files: [{ url: 'https://c.t.example/o.mp4', m: 'original' }] }) : undefined));
    assert.deepEqual(orig.rows[0].languages, []);
});

test('pick path templates: a value with a dot is not listed', async () => {
    const src = base({ requestUrls: { movie: '{base}/cat' }, pick: { item: 'cat.{imdb}', titleId: 'id' } });
    const r = await run(src, () => json({ cat: {} }), { deps: { imdbOf: async () => 'tt1.2' } });
    assert.equal(r.rows.notListed, true);
});

test('several masters: each keeps its own language; one failing is dropped and named; all failing is the first error', async () => {
    const src = base({ output: 'master', fields: { list: 'm', url: 'u', language: 'l' } });
    const answer = { id: '900001', m: [{ u: 'https://a.t.example/m.m3u8', l: 'te' }, { u: 'https://b.t.example/m.m3u8', l: 'Hindi' }, { u: 'https://c.t.example/m.m3u8' }, { u: 'https://a.t.example/m.m3u8' }] };
    const ok = await run(src, (req) => (req.path === '/f/900001' ? json(answer) : req.host === 'c.t.example' ? { status: 403, text: '' } : /m\.m3u8$/.test(req.path) ? { status: 200, text: req.host === 'b.t.example' ? master(['tel']) : master([]) } : undefined));
    assert.equal(ok.rows.length, 2, 'duplicate URL counted once; the 403 master dropped');
    assert.deepEqual(ok.rows[0].languages, ['Telugu'], 'untagged master takes its stated language');
    assert.deepEqual(ok.rows[1].languages, ['Telugu'], 'a tagged master keeps its own tags');
    assert.ok(ok.lines.some((l) => /master 2 failed: Shape 0 master HTTP 403/.test(l)));
    const all = await run(src, (req) => (req.path === '/f/900001' ? json(answer) : req.host === 'a.t.example' ? { status: 429, text: '' } : { status: 403, text: '' }));
    assert.equal(all.error.throttleScope, 'provider', 'first failure (a throttle) is the error');
});

test('subtitles.request: its failure keeps every row; found subtitles merge after the main ones', async () => {
    const src = base({ subtitles: { list: 'subs', url: ['f'], language: ['l'], request: { url: '{base}/subs/{tmdb}' } } });
    const main = { ...FILES, subs: [{ f: 'https://s.t.example/en.vtt', l: 'en' }] };
    const okRoutes = (req) => (req.path === '/f/900001' ? json(main) : req.path === '/subs/900001' ? json({ subs: [{ f: 'https://s.t.example/te.vtt', l: 'te' }, { f: 'https://s.t.example/en.vtt', l: 'en' }] }) : undefined);
    const ok = await run(src, okRoutes);
    assert.deepEqual(ok.rows[0].subtitles.map((s) => s.lang), ['English', 'Telugu']);
    const bad = await run(src, (req) => (req.path === '/f/900001' ? json(main) : req.path === '/subs/900001' ? { status: 429, text: '' } : undefined));
    assert.equal(bad.error, null);
    assert.equal(bad.rows.length, 2);
    assert.deepEqual(bad.rows[0].subtitles.map((s) => s.lang), ['English']);
    assert.ok(bad.lines.some((l) => /subtitles failed/.test(l)));
});

test('hooks: find with ctx.request (at most 6 calls), whole-list label, describe()', async () => {
    const undo = [
        hooks._registerForTests('find', 'test-find', async (ctx) => { const r = await ctx.request({ url: `${ctx.source.base}/f/${ctx.ids.tmdb}` }); return JSON.parse(r.text); }, 'reads one address'),
        hooks._registerForTests('find', 'test-greedy', async (ctx) => { for (let i = 0; i < 7; i++) await ctx.request({ url: `${ctx.source.base}/x` }); return {}; }),
        hooks._registerForTests('label', 'test-list', (links) => links.map((l) => ({ audioName: `${l.language}!`, language: l.language, original: false }))),
        hooks._registerForTests('label', 'test-short', () => []),
        hooks._registerForTests('label', 'test-liar2', (links) => links.map(() => ({ audioName: 'Telugu', language: 'Telugu', original: false }))),
    ];
    try {
        const routes = (req) => (req.path === '/f/900001' ? json(FILES) : req.path === '/x' ? json({}) : undefined);
        const src = base({ hooks: { find: 'test-find' } });
        delete src.requestUrls;
        assert.deepEqual(errorsOf(src), []);
        assert.equal((await run(src, routes)).rows.length, 2);
        const greedy = await run({ ...src, hooks: { find: 'test-greedy' } }, routes);
        assert.match(greedy.error.message, /more than 6 requests/);
        const labelled = await run(base({ hooks: { label: 'test-list' } }), routes);
        assert.deepEqual(labelled.rows.map((r) => r.name.split(' | ')[2]), ['Telugu!', 'Hindi!']);
        assert.match((await run(base({ hooks: { label: 'test-short' } }), routes)).error.message, /answer shape changed/);
        const liar = await run(base({ originalAudio: ['original'], fields: { ...base().fields, mode: 'm' }, hooks: { label: 'test-liar2' } }),
            (req) => (req.path === '/f/900001' ? json({ id: '900001', files: [{ url: 'https://c.t.example/o.mp4', m: 'original' }] }) : undefined));
        assert.deepEqual(liar.rows[0].languages, [], 'a label hook cannot name the language of an original link');
        const d = hooks.describe();
        assert.deepEqual(Object.keys(d), ['buildRequest', 'find', 'decode', 'extract', 'pick', 'label']);
        assert.deepEqual(d.find.find((h) => h.name === 'test-find'), { name: 'test-find', about: 'reads one address' });
    } finally { undo.forEach((u) => u()); }
});

test('a hook that throws counts against the server and is named', async () => {
    const undo = hooks._registerForTests('decode', 'test-boom', () => { throw new Error('bad key'); });
    try {
        const r = await run(base({ hooks: { decode: 'test-boom' } }), (req) => (req.path === '/f/900001' ? json(FILES) : undefined));
        assert.match(r.error.message, /hook decode "test-boom" failed: bad key/);
    } finally { undo(); }
});

test('the default reader refuses a POST it cannot send a body with', async () => {
    const sf = require('../lib/providers/safeFetch');
    if (sf.read.acceptsBody) return; // the reader sends bodies now: nothing to refuse
    const read = jsonSource._internal.defaultDeps().read;
    await assert.rejects(read('https://x.example/', { method: 'POST', body: 'a=1' }), /POST needs a reader that sends a body/);
});

test('template: engine 2 placeholders and encoding', () => {
    assert.deepEqual(template.scanV2('{base}/a/{v.id}?t={title}', { values: ['id'] }), ['base', 'v.id', 'title']);
    assert.throws(() => template.scanV2('{base}/{v.id}'), /no earlier step takes this value/);
    assert.throws(() => template.scanV2('{base}/{nope}'), /unknown placeholder/);
    const look = (n) => ({ base: 'https://h.example/', 'v.u': 'https://x.example/p', title: 'A B/C' })[n];
    assert.equal(template.fillV2('{base}/{title}', look, 'url'), 'https://h.example/A%20B%2FC');
    assert.equal(template.fillV2('{v.u}/{title}', look, 'url'), 'https://x.example/p/A%20B%2FC');
    assert.equal(template.fillV2('{title}', look, 'raw'), 'A B/C');
    // Existing types keep their rules.
    assert.throws(() => template.placeholders('{base}/{title}'), /unknown placeholder/);
});

test('engine 2 files cap: 40, Telugu kept first, then one of every language', async () => {
    const names = ['Arabic', 'Bengali', 'English', 'French', 'Hindi', 'Tamil'];
    const files = [...names.flatMap((n) => Array.from({ length: 9 }, (_, i) => ({ url: `https://c.t.example/${n}${i}.mp4`, lang: n }))),
        { url: 'https://c.t.example/te1.mp4', lang: 'Telugu' }, { url: 'https://c.t.example/te2.mp4', lang: 'Telugu' }];
    const r = await run(base(), (req) => (req.path === '/f/900001' ? json({ id: '900001', files }) : undefined));
    assert.equal(r.rows.length, 40);
    const langs = r.rows.map((x) => x.languages[0]);
    assert.equal(langs.filter((l) => l === 'Telugu').length, 2);
    for (const n of names) assert.ok(langs.includes(n), n);
    assert.ok(r.lines.some((l) => /56 files, kept 40/.test(l)));
});
