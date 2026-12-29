'use strict';
// The three data types (docs/provider-architecture.md, sections 3, 4, 7, 9):
// a new provider needs a record only, templates know five placeholders, a
// linked provider names the child that failed, and the MultiMovies page is
// read only to learn a key or after a failure. No test here leaves the process.
const test = require('node:test');
const assert = require('node:assert/strict');
const template = require('../providers/types/template');
const embedHls = require('../providers/types/embed-hls');
const catalogueHls = require('../providers/types/catalogue-hls');
const linked = require('../providers/types/linked');
const contract = require('../lib/providers/contract');

const UA = 'Mozilla/5.0 test';
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",URI="te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO="a"\nv.m3u8\n';
const ctxFor = (record, title) => contract.createContext({ title: { season: null, episode: null, ...title }, record,
    lookups: { imdbId: async () => 'tt0000001', about: async () => ({}) } });

test('templates take only the five placeholders; an unknown one is an error', () => {
    assert.equal(template.fill('{base}/e/{imdb}?k={key}&s={season}&e={episode}&t={tmdb}', { base: 'https://a.example/', imdb: 'tt1', key: 'a b', season: 1, episode: 2, tmdb: 9 }),
        'https://a.example/e/tt1?k=a%20b&s=1&e=2&t=9');
    assert.throws(() => template.fill('{base}/{year}', { base: 'https://a.example' }), /unknown placeholder \{year\}/);
    assert.throws(() => template.fill('{base}/{imdb}', { base: 'https://a.example' }), (e) => e.code === 'TEMPLATE_VALUE');
    assert.equal(template.fillPattern('x="{tmdb}"', { tmdb: '1.5' }), 'x="1\\.5"');
    const bad = { id: 'demobad', label: 'Bad', config: {}, source: { pageUrls: { movie: '{base}/{title}' } } };
    assert.throws(() => embedHls.create(bad), /unknown placeholder \{title\}/);
    assert.throws(() => catalogueHls.create({ ...bad, source: { entryUrls: { movie: '{host}/x' } } }), /unknown placeholder \{host\}/);
    assert.throws(() => linked.create({ ...bad, source: { directUrls: { movie: '{base}/{slug}' }, linkFinderServer: '^x$' } }), /unknown placeholder \{slug\}/);
});

test('embed-hls: a provider made from a record alone finds its master, subtitles and languages', async () => {
    const record = { id: 'demohls', label: 'Demo HLS', checks: { runtime: false }, config: { enabled: true, base: 'https://embed.demo.example', userAgent: UA },
        source: { pageUrls: { movie: '{base}/v/{imdb}', tv: '{base}/v/{imdb}' }, hlsPatterns: ['src:\\s*"(https:[^"]+)"'], seasonsPatterns: ['eps\\s*=\\s*\\['],
            seasons: { season: 's', episodes: 'list', episode: 'n', url: 'm', subtitles: 'subs' }, notListedStatus: [410],
            subtitles: { pattern: 'tracks\\s*=\\s*\\[', idPrefix: 'demo-', languages: { tel: 'Telugu' } } } };
    const asked = [];
    const deps = { fetchText: async (url, headers) => { asked.push({ url, headers });
        if (url === 'https://embed.demo.example/v/tt0000001') return { status: 200, text: 'src: "https://cdn.demo.example/m.m3u8" tracks = [{"url":"https://cdn.demo.example/t.vtt","name":"Tel full"}]' };
        if (url === 'https://cdn.demo.example/m.m3u8') return { status: 200, text: MASTER };
        return { status: 410, text: '' }; }, imdbOf: async () => 'tt0000001', runtimeMinutes: async () => null };
    const p = embedHls.create(record, { deps });
    const r = await p.resolve(ctxFor(record, { type: 'movie', tmdbId: '1' }));
    assert.equal(r.status, 'ok');
    assert.equal(r.rows[0].provider, 'demohls');
    assert.deepEqual(r.rows[0].languages, ['Telugu']);
    assert.equal(r.rows[0].headers['User-Agent'], UA);
    assert.deepEqual(r.rows[0].subtitles.map((s) => [s.lang, s.id]), [['Telugu', 'demo-0']]);
    deps.imdbOf = async () => 'tt0000002';
    const gone = await p.resolve({ ...ctxFor(record, { type: 'movie', tmdbId: '2' }), imdbId: async () => 'tt0000002' });
    assert.equal(gone.status, 'not_listed', 'a configured not-found status is not a failure');
});

test('catalogue-hls: a provider made from a record alone reads its catalogue and episode map', async () => {
    const record = { id: 'democat', label: 'Demo Catalogue', checks: { runtime: false },
        config: { enabled: true, base: 'https://player.demo.example', catalogue: 'https://raw.demo.example/api/main', userAgent: UA },
        source: { entryUrls: { movie: '{base}/films/{tmdb}.txt', tv: '{base}/shows/{tmdb}/{season}.json' }, tvEntry: 'episode-map',
            masterHeaders: { Referer: '{base}/', Origin: '{base}' }, rejectLinkPatterns: ['#'], primaryFolder: 'main', extraFolders: ['spare'] } };
    const asked = [];
    const deps = { fetchText: async (url, headers) => { asked.push({ url, headers });
        if (url === 'https://raw.demo.example/api/main/shows/7/2.json') return { status: 200, text: '{"3":"https://cdn.demo.example/e3.m3u8"}' };
        if (url === 'https://cdn.demo.example/e3.m3u8') return { status: 200, text: MASTER };
        return { status: 404, text: '' }; }, runtimeMinutes: async () => null };
    const p = catalogueHls.create(record, { deps });
    const r = await p.resolve(ctxFor(record, { type: 'tv', tmdbId: '7', season: 2, episode: 3 }));
    assert.equal(r.status, 'ok');
    assert.equal(r.rows[0].provider, 'democat');
    assert.equal(r.rows[0].headers.Referer, 'https://player.demo.example/');
    assert.equal(r.rows[0].headers.Origin, 'https://player.demo.example');
    const miss = await p.resolve(ctxFor(record, { type: 'movie', tmdbId: '8' }));
    assert.equal(miss.status, 'not_listed');
    assert.ok(asked.some((a) => a.url === 'https://raw.demo.example/api/spare/films/8.txt'), 'the extra folder was asked');
});

function linkedRecord(extra = {}) {
    return { id: 'demolink', label: 'Demo Link', config: { enabled: true },
        source: { base: 'https://embed.link.example', directUrls: { movie: '{base}/m/{imdb}?key={key}', tv: '{base}/t/{tmdb}/{season}/{episode}?key={key}' },
            linkFinderServer: '^demo link$', keyParam: 'key', cataloguePage: 'multimovies', ...extra } };
}
const listedPage = (url) => async () => ({ site: 'https://mm.example', path: '/movie/x', servers: [{ name: 'Demo Link', url }] });

test('linked: the key is learned once, kept in memory, and learned again only after the direct link fails', async () => {
    linked._reset();
    let pageReads = 0;
    let page = 'https://embed.link.example/m/tt0000001?key=k1';
    const starts = [];
    const deps = { read: async (...a) => { pageReads++; return listedPage(page)(...a); }, imdbOf: async () => 'tt0000001',
        resolveLinked: async (url) => { starts.push(url); if (url.includes('key=k1') && page.includes('key=k2')) throw new Error('Demo Link: no supported playable sources in published embed (linked-http-403)');
            return [{ url: 'https://cdn.link.example/a.m3u8', provider: 'demolink' }]; } };
    const p = linked.create(linkedRecord(), { deps });
    const title = { type: 'movie', tmdbId: '1' };
    assert.equal((await p.resolve(ctxFor(null, title))).status, 'ok');
    assert.equal((await p.resolve(ctxFor(null, title))).status, 'ok');
    assert.equal(pageReads, 1, 'the second play uses the key in memory');
    page = 'https://embed.link.example/m/tt0000001?key=k2';
    assert.equal((await p.resolve(ctxFor(null, title))).status, 'ok');
    assert.equal(pageReads, 2, 'a refused link sends it back to the page once');
    assert.deepEqual(starts.map((u) => new URL(u).searchParams.get('key')), ['k1', 'k1', 'k1', 'k2']);
    linked._reset();
});

test('linked: with no key in its links, the page is read only after a failure', async () => {
    linked._reset();
    let pageReads = 0;
    const starts = [];
    const deps = { failNow: false, read: async (...a) => { pageReads++; return listedPage('https://moved.link.example/m?id=1')(...a); },
        resolveLinked: async (url) => { starts.push(url);
            if (deps.failNow && url.startsWith('https://embed.link.example')) throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' });
            return [{ url: 'https://cdn.link.example/b.m3u8' }]; } };
    const p = linked.create(linkedRecord({ directUrls: { movie: '{base}/m?id={tmdb}', tv: '{base}/t?id={tmdb}&s={season}&e={episode}' }, keyParam: undefined }), { deps });
    assert.equal((await p.resolve(ctxFor(null, { type: 'movie', tmdbId: '1' }))).status, 'ok');
    assert.equal(pageReads, 0, 'a working direct link never reads the page');
    deps.failNow = true;
    const r = await p.resolve(ctxFor(null, { type: 'movie', tmdbId: '1' }));
    assert.equal(r.status, 'ok');
    assert.equal(pageReads, 1);
    assert.equal(starts.at(-1), 'https://moved.link.example/m?id=1', 'the moved address is asked');
    assert.equal((await p.resolve(ctxFor(null, { type: 'movie', tmdbId: '2' }))).status, 'ok');
    assert.equal(starts.at(-1), 'https://moved.link.example/m?id=2', 'and kept for the next play');
    assert.equal(pageReads, 1);
    linked._reset();
});

test('linked: a page that lists no title-specific server is "not in its catalogue", not a failure', async () => {
    linked._reset();
    let pageReads = 0;
    const record = linkedRecord({ directUrls: { movie: '{base}/m?id={tmdb}', tv: '{base}/t?id={tmdb}' }, keyParam: undefined, listedPattern: 'data-code="(?!{tmdb}:)[^"]+"' });
    const deps = { read: async () => { pageReads++; return null; },
        fetchPage: async (url) => ({ status: 200, text: url.endsWith('id=1003598') ? '<a data-code="1003598:movie:0:0">' : '<a data-code="tt8178634:movie:0:0">' }),
        resolveLinked: async () => { throw new Error('Demo Link: no supported playable sources in published embed'); } };
    const p = linked.create(record, { deps });
    const miss = await p.resolve(ctxFor(record, { type: 'movie', tmdbId: '1003598' }));
    assert.equal(miss.status, 'not_listed');
    assert.equal(pageReads, 0, 'recognised from the embed page alone');
    assert.equal(contract.toLegacy(miss).notListed, true);
    const listed = await p.resolve(ctxFor(record, { type: 'movie', tmdbId: '579974' }));
    assert.equal(listed.status, 'broken', 'a listed title that gives nothing is still a failure');
    linked._reset();
});

test('linked: failedProvider names the child service that failed', async () => {
    linked._reset();
    const deps = { read: listedPage('https://embed.link.example/m/tt0000001?key=k'), imdbOf: async () => 'tt0000001',
        resolveLinked: async () => Object.assign([{ url: 'https://cdn.link.example/a.m3u8' }], { upstreamError: 'Some linked services failed: vidout: vidout: master HTTP 404 for tt1' }) };
    const p = linked.create(linkedRecord(), { deps });
    const r = await p.resolve(ctxFor(null, { type: 'movie', tmdbId: '1' }));
    assert.equal(r.status, 'partial');
    assert.equal(r.failedProvider, 'vidout');
    assert.equal(linked.childFailure('Demo Link: no supported playable sources in published embed (vidrift-partial, linked-page)'), 'vidrift');
    assert.equal(linked.childFailure('linked-http-403, linked-page'), null);
    linked._reset();
});

test('the server-only `source` never reaches the client documents', () => {
    const { providerList, configDoc } = require('../lib/providers/clientDoc');
    const records = require('../lib/providers/records');
    assert.ok(records.all().some((r) => r.source), 'some record has a source');
    const doc = configDoc();
    const list = providerList();
    // Wave 1: a json-source record the app may run (resolveOn device or both, no secrets) sends its
    // source in the provider list only (clientDoc.publicRecord), never in /api/resolve-config.
    const appRuns = (r) => r.type === 'json-source' && ['device', 'both'].includes(r.resolveOn) && require('../lib/providers/clientDoc').secretsPublic(r.source);
    for (const r of records.all()) {
        const section = doc[r.id] || {};
        for (const k of Object.keys(r.source || {})) {
            if (k in (r.config || {})) continue;
            assert.ok(!(k in section), `${r.id}.source.${k} is in /api/resolve-config`);
        }
        // heal.startHost is where the server starts a title: never sent (installed apps refuse an unknown key).
        const sent = JSON.parse(JSON.stringify(r.source || {}));
        // A catalogue source (session + catalogue search) keeps it: the app engine reads its seed hosts there (GAPS step 11).
        const catalogue = sent.session && sent.find && sent.find.titleSearch && sent.find.titleSearch.catalogue;
        if (sent.heal && !catalogue) { delete sent.heal.startHost; if (!Object.keys(sent.heal).length) delete sent.heal; }
        // A secret's env name stays on the server (rev-app recheck 1).
        for (const e of Object.values(sent.secrets || {})) if (e && typeof e === 'object') delete e.env;
        if (appRuns(r)) assert.deepEqual(list.find((x) => x.id === r.id).source, sent);
        else assert.equal(list.find((x) => x.id === r.id).source, undefined);
    }
    const seen = JSON.stringify([list.filter((x) => !appRuns(records.get(x.id))), doc]);
    assert.ok(!/"source"/.test(seen));
});

test('parity: vidout gives the same rows and marks on the new and the old engine', async () => {
    const tagged = require('../lib/media/masterRow');
    const tmdb = require('../utils/tmdb');
    const proof = require('../lib/selfheal/proof');
    const keep = { fetchText: tagged.fetchText, imdb: tmdb.resolveImdbId, rt: proof.runtimeMinutes, env: process.env.PROVIDER_ENGINE_LEGACY };
    const pages = {
        'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/hls/movie/857598': { status: 200, text: 'https://cdn.vo.example/master.txt' },
        'https://cdn.vo.example/master.txt': { status: 200, text: MASTER },
    };
    tagged.fetchText = async (url) => pages[url] || { status: 404, text: '' };
    tmdb.resolveImdbId = async () => 'tt8178634';
    proof.runtimeMinutes = async () => null;
    const registry = require('../providers/registry');
    try {
        for (const [name, fn, id] of [['vidout', 'getVidoutStreams', '857598'], ['vidout', 'getVidoutStreams', '1003598']]) {
            const info = { name, functionName: fn, file: `${name}.js` };
            const mod = require(`../providers/${name}`);
            const title = { type: 'movie', tmdbId: id, season: null, episode: null };
            delete process.env.PROVIDER_ENGINE_LEGACY;
            const now = await registry.runEngine(info, mod, title);
            process.env.PROVIDER_ENGINE_LEGACY = name;
            const old = await registry.runEngine(info, mod, title);
            assert.deepEqual([...now], [...old], `${name} ${id} rows`);
            assert.deepEqual({ ...now }, { ...old }, `${name} ${id} marks`);
        }
    } finally {
        tagged.fetchText = keep.fetchText; tmdb.resolveImdbId = keep.imdb; proof.runtimeMinutes = keep.rt;
        if (keep.env === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = keep.env;
    }
});
