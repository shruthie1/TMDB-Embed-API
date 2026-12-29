'use strict';
// Engine gaps found while moving three servers (moves/w4-design CASTLETV-NEEDS N1 to N5, SHOWSST-NEEDS N1, N2)
// and private config fields. Real flow, a real local server, made-up answers and a made-up private value.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const http = require('node:http');
const hook = require('../providers/types/hooks/aesCbcSessionKey');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const CATALOGUE = require('../providers/types/steps/2catalogue');
const ASKS = require('../providers/types/steps/1asks');
const PROOF = require('../providers/types/steps/3proof');
const ROWS = require('../providers/types/steps/4rows');
const PC = require('../lib/providers/privateConfig');
const records = require('../lib/providers/records');
const clientDoc = require('../lib/providers/clientDoc');
const schema = require('../lib/providers/schema');

const seal = (text, key) => { const c = crypto.createCipheriv(`aes-${key.length * 8}-cbc`, key, key); return Buffer.concat([c.update(text, 'utf8'), c.final()]).toString('base64'); };
const SESSION = crypto.randomBytes(12).toString('base64');
const PART = 'abcdef';
const KEY = hook.keyBytes(SESSION, PART);
const PRIVATE = `made-up-${crypto.randomBytes(9).toString('hex')}`;
const sealed = (obj) => ({ code: 200, data: seal(JSON.stringify(obj), KEY) });
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg0.ts\n#EXT-X-ENDLIST\n';
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };

async function localSource(routes) {
    const open = new Set();
    const bodies = [];
    const srv = http.createServer((req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
            const u = new URL(req.url, 'http://x');
            bodies.push({ path: u.pathname, body });
            const r = routes(req.headers['x-host'], u.pathname, u.searchParams, body);
            res.writeHead(r.status || 200);
            res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
        });
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const seen = [];
    const read = async (url, o = {}) => {
        seen.push(url);
        const u = new URL(url);
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { method: o.method || 'GET', body: o.body, headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.timeout(2500) });
        return { status: r.status, text: await r.text(), retryAfter: null, url };
    };
    // deps.fetch for the proof part's own reads (a web Response).
    const fetchDep = async (url, o = {}) => { seen.push(url); const u = new URL(url); return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: o.signal }); };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, fetchDep, seen, bodies, close };
}

const SESSION_STUB = { name: 'sessionStub', owns: ['session'], checkKeys() {}, valuesBefore: (src) => (src.session ? ['session'] : []),
    settingsOf: (src) => (src.session ? {} : null), steps: { session: async () => ({ values: { session: SESSION } }) } };
const captured = async (fn) => {
    const lines = []; const keep = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = (...a) => lines.push(a.join(' '));
    try { return { out: await fn().then((v) => ({ v }), (e) => ({ e })), lines }; } finally { [console.log, console.warn, console.error] = keep; }
};

/** A catalogue record with no id proof: the series proof can only come from the catalogue match. */
function seriesRecord(id, find = {}, extra = {}) {
    return { id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [], config: { keySuffix: 'unused' },
        source: { engine: 3, accepts: { movie: false, tv: true, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', session: {}, pageProof: { sameTitle: {} },
            requests: [
                { name: 'search', url: '{base}/search?c=1{v.keyword?}', take: { rowTitle: 'title' } },
                { name: 'details', url: '{base}/details?id={v.item}', take: { answerCode: 'code' } },
                { name: 'video', url: '{base}/video?id={v.item}&ep={v.episode}' },
            ],
            find: { titleSearch: { step: 'search', list: 'rows', title: 'title',
                catalogue: { keyword: 'keyword', details: 'details', yearPath: 'publishTime', yearSlack: 1, unwrap: 'data', idPaths: ['id'], ...find.catalogue },
                otherNames: { movieOnly: true, ...find.otherNames } },
            seasonAsItem: { list: 'seasons', number: 'number', itemField: 'movieId', episodes: { list: 'episodes', number: 'number', id: 'id' } }, ...find.more },
            decode: { hook: 'decrypt.aesCbcSessionKey', body: { dataField: 'data', bigIds: true }, keyPart: { field: 'keySuffix', bytes: 16 } },
            pick: { item: 'data' }, output: 'master', fields: { list: 'videos', url: 'url' }, ...extra } };
}
const depsFor = (src, details, more = {}) => ({ read: src.read, fetch: src.fetchDep, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {},
    titleInfo: async () => ({ title: details.title || details.name || null, year: String(details.release_date || details.first_air_date || '').slice(0, 4) || null }),
    titleDetails: async () => details, healValue: (id, field, fb) => (field === 'keySuffix' ? PART : fb), ...more });
const seriesRoutes = (host, p, q) => {
    if (host === 'media.example') return { body: MASTER };
    if (p === '/search') return { body: sealed({ code: 200, data: { rows: [{ id: '70', title: 'Dhootha', publishTime: Date.UTC(2023, 11, 1) }] } }) };
    if (p === '/details' && q.get('id') === '70') return { body: sealed({ code: 200, data: { seasons: [{ number: 1, movieId: '70' }], episodes: [{ id: 'e1', number: 1 }, { id: 'e2', number: 2 }] } }) };
    if (p === '/video') return { body: sealed({ data: { videos: [{ url: `https://media.example/${q.get('id')}/${q.get('ep')}.m3u8` }] } }) };
    return { status: 404, body: '' };
};

test('N1: a strict catalogue match is series proof in the check and at run time; a loose one still fails the check', async () => {
    const undo = STEPS._use([SESSION_STUB, CATALOGUE]);
    const src = await localSource(seriesRoutes);
    try {
        assert.equal(errorOf(seriesRecord('gx-n1')), null);
        const loose = [
            seriesRecord('gx-n1a', { catalogue: { yearSlack: 2 } }),
            seriesRecord('gx-n1b', { catalogue: { yearPath: undefined } }),
            seriesRecord('gx-n1c', { otherNames: { movieOnly: false } }),
        ];
        const noSeason = seriesRecord('gx-n1d'); delete noSeason.source.find.seasonAsItem;
        for (const r of [...loose, noSeason]) assert.match(errorOf(r), /a series needs proof/, r.id);
        const deps = depsFor(src, { name: 'Dhootha', first_air_date: '2023-12-01' });
        for (const ep of [1, 2]) {
            const { out } = await captured(() => jsonSource.create(seriesRecord(`gx-n1-e${ep}`), { deps }).resolveTitle('1', 'tv', 1, ep));
            assert.ok(out.v, out.e && out.e.message);
            assert.deepEqual(out.v.map((r) => r.url), [`https://media.example/70/e${ep}.m3u8`]);
            assert.equal(out.v.proof, 'title');
        }
        // A part with no provesTitle gives no proof: the same record fails the check.
        STEPS._use([SESSION_STUB, { ...CATALOGUE, provesTitle: undefined }]);
        assert.match(errorOf(seriesRecord('gx-n1-bare')), /a series needs proof/);
    } finally { await src.close(); undo(); }
});

test('N5: the details answer is read once per title with no find cache, and again on the next call', async () => {
    const undo = STEPS._use([SESSION_STUB, CATALOGUE]);
    const src = await localSource(seriesRoutes);
    try {
        const rec = seriesRecord('gx-n5');
        assert.equal(rec.source.find.cacheMs, undefined);
        const prov = jsonSource.create(rec, { deps: depsFor(src, { name: 'Dhootha', first_air_date: '2023-12-01' }) });
        for (let i = 1; i <= 2; i++) {
            const { out } = await captured(() => prov.resolveTitle('1', 'tv', 1, 1));
            assert.ok(out.v && out.v.length, out.e && out.e.message);
            assert.equal(src.seen.filter((u) => u.includes('/details')).length, i, 'one details read per call, none kept across calls');
        }
    } finally { await src.close(); undo(); }
});

/** A record with an ask list from the details answer, a fallback ask and a POST body (N2, N3). */
function askRecord(id, extra = {}) {
    const r = seriesRecord(id, {}, {
        requests: [
            { name: 'search', url: '{base}/search?c=1{v.keyword?}', take: { rowTitle: 'title' } },
            { name: 'details', url: '{base}/details?id={v.item}', take: { answerCode: 'code' } },
            { name: 'video', method: 'POST', url: '{base}/video', body: { type: 'json', fields: { movieId: '{v.item}', episodeId: '{v.episode}', languageId: '{v.track}', resolution: '{v.res}' } } },
        ],
        sources: { mode: 'all', askEach: { as: 'track', fromStep: 'video',
            listPath: { from: 'step', path: 'data.episodes[id={v.episode}].tracks', idPath: ['languageId'], label: ['languageName'] },
            times: { as: 'res', list: ['3'] },
            fallbackWithout: { field: 'languageId', when: 'noRows', label: 'shared' } } },
        ...extra,
    });
    delete r.source.decode; delete r.source.session;
    return r;
}
const plain = (obj) => obj;
const askRoutes = (state) => (host, p, q, body) => {
    if (host === 'media.example') return { body: MASTER };
    if (p === '/search') return { body: plain({ code: 200, data: { rows: [{ id: '70', title: 'Dhootha', publishTime: Date.UTC(2023, 11, 1) }] } }) };
    if (p === '/details') return { body: plain({ code: 200, data: { seasons: [], episodes: [
        { id: 'e1', number: 1, tracks: [{ languageId: 'L1', languageName: 'Tamil' }] },
        { id: 'e2', number: 2, tracks: [{ languageId: 'L7', languageName: 'Telugu' }, { languageId: 'L8', languageName: 'Hindi' }] }] } }) };
    if (p === '/video') {
        const b = JSON.parse(body);
        if (state.empty && b.languageId) return { body: plain({ data: { videos: [] } }) };
        return { body: plain({ data: { videos: [{ url: `https://media.example/${b.episodeId}/${b.languageId || 'shared'}.m3u8` }] } }) };
    }
    return { status: 404, body: '' };
};

test('N3: the ask list follows the episode the catalogue picked (a later episode, not the first entry)', async () => {
    const undo = STEPS._use([CATALOGUE, ASKS]);
    const src = await localSource(askRoutes({}));
    try {
        const rec = askRecord('gx-n3');
        assert.equal(errorOf(rec), null);
        const { out } = await captured(() => jsonSource.create(rec, { deps: depsFor(src, { name: 'Dhootha', first_air_date: '2023-12-01' }) }).resolveTitle('1', 'tv', 1, 2));
        assert.ok(out.v, out.e && out.e.message);
        assert.deepEqual(out.v.map((r) => r.url).sort(), ['https://media.example/e2/L7.m3u8', 'https://media.example/e2/L8.m3u8']);
        const bad = askRecord('gx-n3b'); bad.source.sources.askEach.listPath.path = 'data.episodes[id=episode].tracks';
        assert.match(errorOf(bad), /listPath\.path/);
    } finally { await src.close(); undo(); }
});

test('N2: the fallback ask leaves out fallbackWithout.field; a field that is not {v.<as>} fails the check', async () => {
    const undo = STEPS._use([CATALOGUE, ASKS]);
    const src = await localSource(askRoutes({ empty: true }));
    try {
        const { out } = await captured(() => jsonSource.create(askRecord('gx-n2'), { deps: depsFor(src, { name: 'Dhootha', first_air_date: '2023-12-01' }) }).resolveTitle('1', 'tv', 1, 1));
        assert.ok(out.v, out.e && out.e.message);
        assert.deepEqual(out.v.map((r) => r.url), ['https://media.example/e1/shared.m3u8']);
        const posts = src.bodies.filter((b) => b.path === '/video').map((b) => JSON.parse(b.body));
        assert.deepEqual(posts.map((b) => Object.keys(b).includes('languageId')), [true, false], 'the fallback body has no languageId');
        assert.equal(posts[1].resolution, '3');
        const bad = askRecord('gx-n2b'); bad.source.sources.askEach.fallbackWithout.field = 'resolution';
        assert.match(errorOf(bad), /fallbackWithout\.field/);
    } finally { await src.close(); undo(); }
});

test('N4: a file row of a media playlist joins the TS default-tag rule; its playlist is read later, the answer never waits', async () => {
    const undo = STEPS._use([SESSION_STUB, CATALOGUE, PROOF, ROWS]);
    const later = [];
    const src = await localSource((host, p, q) => (host === 'media.example' ? { body: MEDIA } : seriesRoutes(host, p, q)));
    try {
        const rec = seriesRecord('gx-n4', {}, { output: 'master', fields: { url: 'videos.0.url', files: { path: 'videos', url: 'url' } },
            finish: { fileLanguages: { probe: 'ts', when: 'cachedNowElseLater', defaultTagRule: true } } });
        assert.equal(errorOf(rec), null);
        const deps = depsFor(src, { name: 'Dhootha', first_air_date: '2023-12-01' }, { later: (id, tmdb, work) => later.push(work) });
        const { out } = await captured(() => jsonSource.create(rec, { deps }).resolveTitle('1', 'tv', 1, 1));
        assert.ok(out.v && out.v.length, out.e && out.e.message);
        assert.equal(src.seen.filter((u) => u.includes('media.example')).length, 0, 'nothing read before the answer');
        assert.equal(later.length, 1, 'one background read of the cold file rows');
        await captured(() => later[0]());
        assert.ok(src.seen.some((u) => u === 'https://media.example/70/e1.m3u8'), 'the playlist is read in the background');
        assert.ok(src.seen.some((u) => u.endsWith('/70/seg0.ts')), 'then its first segment');
    } finally { await src.close(); undo(); }
});

test('showsst N1, N2: an HLS row built without a master read gets the dead first segment check; the mp4 probe skips HLS rows', async () => {
    const st = {};
    const verify = [];
    const ctx = { title: st, value: null, phase: null, trial: true, leftMs: () => 5000, fillHeaders: (h) => h, books: { book: () => new Map() },
        settings: PROOF.settingsOf({ verify: { firstSegment: { on: ['master'], short: 'nextSource' } }, finish: { fileLanguages: { probe: 'mp4', from: 'file' } } }) };
    const s = { tag: '[t]', label: 'T', rec: { id: 't' }, title: { tmdbId: '1' }, d: { verifyBytes: async (o) => { verify.push(o.url); return { ok: false, reason: 'segment short (72 B)' }; }, later: () => {}, probeTags: async () => null, cachedTags: () => undefined } };
    const hlsRow = { url: 'https://cdn.example/a/index.m3u8', container: 'hls', languages: [], headers: {} };
    await assert.rejects(PROOF.steps.checkRow(s, ctx, hlsRow), /dead segments/);
    assert.deepEqual(verify, [hlsRow.url]);
    const probed = [];
    s.d.cachedTags = (u) => { probed.push(u); return undefined; };
    await PROOF.steps.finishRows(s, ctx, [{ ...hlsRow }, { url: 'https://cdn.example/a/film.mp4', container: 'mp4', languages: [], headers: {} }]);
    assert.deepEqual(probed, ['https://cdn.example/a/film.mp4'], 'only the mp4 row is probed');
});

/** A record with a private field in a POST body. */
function privateRecord(id, extra = {}) {
    return { id, label: id, type: 'json-source', state: 'on', resolveOn: 'both', checks: { runtime: false }, hostRoutes: [], config: { bases: ['https://api.example'] },
        source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', privateFields: ['signKey'],
            requests: [{ name: 'video', method: 'POST', url: '{base}/video?id={tmdb}', body: { type: 'json', fields: { movieId: '{tmdb}', signKey: '{private.signKey}' } } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'videos', url: 'url' }, ...extra } };
}

test('private config field: the check refuses it inline or unused, the run fills it, logs and errors never hold it', async () => {
    PC._use({ 'gx-pv': { signKey: PRIVATE }, 'gx-pv-miss': {} });
    const src = await localSource((host, p, q, body) => {
        if (host === 'media.example') return { body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nv.m3u8\n' };
        const b = JSON.parse(body || '{}');
        if (b.signKey !== PRIVATE) return { status: 403, body: `bad key ${b.signKey}` };
        return { body: { data: { id: '5', videos: [{ url: 'https://media.example/5.m3u8' }] } } };
    });
    try {
        const rec = privateRecord('gx-pv');
        assert.equal(errorOf(rec), null);
        const inlineConfig = { ...rec, config: { ...rec.config, signKey: 'x' } };
        assert.match(errorOf(inlineConfig), /config\.signKey: a private field/);
        const inlineBody = privateRecord('gx-pv'); inlineBody.source.requests[0].body.fields.other = PRIVATE;
        const e1 = errorOf(inlineBody);
        assert.match(e1, /holds the value of this private field/);
        assert.ok(!e1.includes(PRIVATE), 'the check never names the value');
        const unused = privateRecord('gx-pv'); unused.source.requests[0].body.fields.signKey = 'fixed';
        assert.match(errorOf(unused), /privateFields\.signKey: not used/);
        const inUrl = privateRecord('gx-pv'); inUrl.source.requests[0].url = '{base}/video?id={tmdb}&k={private.signKey}';
        assert.match(errorOf(inUrl), /not named in source\.privateFields \(request body fields and headers only\)/);
        assert.throws(() => schema.checkStoredRecord(inlineBody), (e) => e.code === 'RECORD_INVALID' && !e.message.includes(PRIVATE));
        const ok = await captured(() => jsonSource.create(rec, { deps: depsFor(src, { title: 'X', release_date: '2020-01-01' }) }).resolveTitle('5', 'movie'));
        assert.ok(ok.out.v && ok.out.v.length, ok.out.e && ok.out.e.message);
        assert.ok(!ok.lines.join('\n').includes(PRIVATE), 'never logged');
        assert.ok(!JSON.stringify(ok.out.v).includes(PRIVATE), 'never in a row');
        const miss = await captured(() => jsonSource.create(privateRecord('gx-pv-miss'), { deps: depsFor(src, { title: 'X' }) }).resolveTitle('5', 'movie'));
        const missText = `${miss.out.e ? miss.out.e.message : JSON.stringify(miss.out.v)} ${miss.lines.join('\n')}`;
        assert.match(missText, /private field signKey has no value on this server/);
        // A reply that echoes the value: scrubbed from the error and the log.
        PC._use({ 'gx-pv': { signKey: PRIVATE } });
        const echo = privateRecord('gx-pv'); echo.source.requests[0].url = '{base}/echo?id={tmdb}';
        const bad = await captured(() => jsonSource.create(echo, { deps: depsFor({ ...src, read: async (u, o) => ({ status: 500, text: `upstream saw ${JSON.parse(o.body).signKey}`, url: u }) }, { title: 'X' }) }).resolveTitle('5', 'movie'));
        assert.ok(!`${bad.out.e && bad.out.e.message} ${bad.lines.join('\n')}`.includes(PRIVATE));
    } finally { await src.close(); PC._use(null); }
});

test('private config field: every public builder leaves it out (resolve-config files, served document, providers list)', () => {
    PC._use({ 'gx-pub': { signKey: PRIVATE } });
    const rec = { ...privateRecord('gx-pub'), group: 'g', order: 1, surfaces: { web: true, apk: true }, needsProxy: false, client: {}, config: { bases: ['https://api.example'] } };
    const keep = { all: records.all, get: records.get, isCustom: records.isCustom };
    const shipped = records.all();
    records.all = () => [...shipped, rec];
    records.get = (id) => (id === rec.id ? rec : keep.get(id));
    try {
        const pub = clientDoc.publicRecord(rec);
        // GAPS step 11: the source is sent with the private field as a placeholder; the value never.
        assert.ok(pub.source, 'a record with private fields sends its source for the app engine');
        assert.ok(!JSON.stringify(pub).includes(PRIVATE), 'the public record holds the private value');
        const sectionDoc = clientDoc.configDoc();
        assert.deepEqual(Object.keys(sectionDoc['gx-pub']), ['bases']);
        // A remote layer that holds the field (an admin typo, a stale cloud copy) is cut from the served document.
        const served = clientDoc.withProviders({ ...sectionDoc, 'gx-pub': { bases: ['https://api.example'], signKey: PRIVATE } });
        assert.equal(served['gx-pub'].signKey, undefined);
        delete require.cache[require.resolve('../tools/build-provider-files')];
        const files = require('../tools/build-provider-files').outputs();
        for (const [f, text] of Object.entries(files)) assert.ok(!text.includes(PRIVATE), f);
        assert.ok(files['routes/resolve-config.json'].includes('gx-pub'), 'the record is in the built files');
        const route = require('../routes/resolveConfig')._servedDoc({ snapshot: () => ({ ...sectionDoc, 'gx-pub': { signKey: PRIVATE } }) });
        assert.ok(!JSON.stringify(route).includes(PRIVATE), '/api/resolve-config');
    } finally { Object.assign(records, keep); PC._use(null); }
});
