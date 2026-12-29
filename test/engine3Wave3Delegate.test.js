'use strict';
// Wave 3: GD mirror and Cineverse run on the json-source engine as records with the delegate
// steps (providers/types/jsonSourceDelegate.js). Readers are test stubs given through the
// engine's deps.delegate; no network. Replays of recorded titles: S/moves/w3linked.
const test = require('node:test');
const assert = require('node:assert');
const jsonSource = require('../providers/types/json-source');
const linked = require('../providers/types/linked');
const D = require('../providers/types/jsonSourceDelegate');
const records = require('../lib/providers/records');
const contract = require('../lib/providers/contract');

const ctxFor = (record, title) => contract.createContext({ title: { season: null, episode: null, ...title }, record, lookups: {} });
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };

function delegateRecord(extra = {}, sourceExtra = {}) {
    return { id: 'demolink', label: 'Demo Link', type: 'json-source', resolveOn: 'server', config: { enabled: true },
        checks: { canary: true, runtime: false }, ...extra,
        source: { engine: 3, accepts: { movie: true, tv: true, id: 'tmdb' }, base: 'https://embed.link.example',
            find: { catalogueLink: { page: 'multimovies', server: '^demo link$', keyParam: 'key' } },
            delegate: { url: { movie: '{base}/m/{imdb}?key={key}', tv: '{base}/t/{tmdb}/{season}/{episode}?key={key}' } }, ...sourceExtra } };
}
// The linked source each ran on before the move (its frozen linked record, deleted 2026-12-29).
const OLD_LINKED = {
    gdmirror: { base: 'https://streams.theneozen.com', directUrls: { movie: '{base}/embed/movie/{imdb}?key={key}', tv: '{base}/embed/tv/{tmdb}/{season}/{episode}?key={key}' },
        linkFinderServer: '^gd mirror$', keyParam: 'key', cataloguePage: 'multimovies' },
    cineverse: { base: 'https://rozgarlelo.modiplay.xyz', directUrls: { movie: '{base}/embed/tmdb/movie?id={tmdb}', tv: '{base}/embed/tmdb/tv?id={tmdb}&s={season}&e={episode}' },
        linkFinderServer: '^cineverse$', cataloguePage: 'multimovies', listedPattern: 'data-code="(?!{tmdb}:)[^"]+"' },
};
const listedPage = (url) => async () => ({ site: 'https://mm.example', path: '/movie/x', servers: [{ name: 'Demo Link', url }] });

test('wave 3: the shipped GD mirror and Cineverse records pass the engine check and keep every old setting', () => {
    for (const id of ['gdmirror', 'cineverse']) {
        const rec = records.get(id);
        assert.equal(rec.type, 'json-source');
        assert.equal(errorOf(rec), null, id);
        const old = OLD_LINKED[id];
        // handTo and directoryOf name what the old linked source took as fixed: the three child
        // extractors and the GD mirror table entry (lib/mmhub/linkedResolver.js defaults).
        const { handTo, directoryOf, directoryPlayer, ...view } = D.viewOf(rec).source;
        assert.deepEqual(handTo, ['multimovies', 'vidrift', 'vidout'], `${id}: handTo is the old child list`);
        assert.equal(directoryOf, 'gdmirror', `${id}: directoryOf is the old directory entry`);
        // directoryPlayer: the GD directory player origin the code once held fixed (gdDirectory.js), now in the record.
        assert.equal(directoryPlayer, id === 'gdmirror' ? 'https://pro.iqsmartgames.com' : undefined, `${id}: directoryPlayer`);
        assert.deepEqual(view, old, `${id}: the view equals the old linked source`);
    }
});

test('wave 3: delegate keys are checked; no request keys are needed', () => {
    assert.equal(errorOf(delegateRecord()), null);
    assert.match(errorOf(delegateRecord({}, { find: undefined })), /source\.delegate: needs find\.catalogueLink/);
    assert.match(errorOf(delegateRecord({}, { find: { catalogueLink: { page: 'multimovies', server: '^x$' } } })), /source\.find\.catalogueLink\.keyParam: required: delegate\.url uses \{key\}/);
    assert.match(errorOf(delegateRecord({}, { find: { catalogueLink: { page: 'nope', server: '^x$', keyParam: 'key' } } })), /source\.find\.catalogueLink\.page: one of multimovies/);
    assert.match(errorOf(delegateRecord({}, { delegate: { url: { movie: '{base}/m/{slug}' } } })), /unknown placeholder \{slug\}/);
    assert.match(errorOf(delegateRecord({}, { delegate: { url: { movie: '{base}/m/{tmdb}' }, on: 'device' } })), /source\.delegate\.on: 'server' or absent/);
    assert.match(errorOf(delegateRecord({}, { pageProof: { listedMarker: { pattern: '(' } } })), /source\.pageProof\.listedMarker\.pattern/);
    const noDelegate = { ...delegateRecord(), source: { ...delegateRecord().source, delegate: undefined } };
    assert.match(errorOf(noDelegate), /source\.find\.catalogueLink: only with delegate/);
});

test('wave 3: the engine runs the walk with the page key in memory; a refused link learns it again', async () => {
    linked._reset();
    let pageReads = 0;
    let page = 'https://embed.link.example/m/tt0000001?key=k1';
    const starts = [];
    const delegate = { read: async (...a) => { pageReads++; return listedPage(page)(...a); }, imdbOf: async () => 'tt0000001',
        resolveLinked: async (url) => { starts.push(url); if (url.includes('key=k1') && page.includes('key=k2')) throw new Error('Demo Link: no supported playable sources in published embed (linked-http-403)');
            return [{ url: 'https://cdn.link.example/a.m3u8', provider: 'demolink' }]; } };
    const p = jsonSource.create(delegateRecord(), { deps: { delegate } });
    const title = { type: 'movie', tmdbId: '1' };
    assert.equal((await p.resolve(ctxFor(null, title))).status, 'ok');
    assert.equal((await p.resolve(ctxFor(null, title))).status, 'ok');
    assert.equal(pageReads, 1);
    page = 'https://embed.link.example/m/tt0000001?key=k2';
    assert.equal((await p.resolve(ctxFor(null, title))).status, 'ok');
    assert.equal(pageReads, 2);
    assert.deepEqual(starts.map((u) => new URL(u).searchParams.get('key')), ['k1', 'k1', 'k1', 'k2']);
    // An admin test builds its own resolver: it starts with nothing learned.
    const trial = jsonSource.create(delegateRecord(), { deps: { delegate }, trial: true });
    await trial.resolve(ctxFor(null, title));
    assert.equal(pageReads, 3);
    linked._reset();
});

test('wave 3: listedMarker makes an unlisted title "not in its catalogue"; a failing child is named', async () => {
    linked._reset();
    const rec = delegateRecord({}, { find: { catalogueLink: { page: 'multimovies', server: '^demo link$' } },
        delegate: { url: { movie: '{base}/m?id={tmdb}', tv: '{base}/t?id={tmdb}&s={season}&e={episode}' } },
        pageProof: { listedMarker: { pattern: 'data-code="(?!{tmdb}:)[^"]+"' } } });
    assert.equal(errorOf(rec), null);
    let pageReads = 0;
    const delegate = { read: async () => { pageReads++; return null; },
        fetchPage: async (url) => ({ status: 200, text: url.endsWith('id=1003598') ? '<a data-code="1003598:movie:0:0">' : '<a data-code="tt8178634:movie:0:0">' }),
        resolveLinked: async () => { throw new Error('Demo Link: no supported playable sources in published embed (vidrift: HTTP 503)'); } };
    const p = jsonSource.create(rec, { deps: { delegate } });
    const miss = await p.resolve(ctxFor(rec, { type: 'movie', tmdbId: '1003598' }));
    assert.equal(miss.status, 'not_listed');
    assert.equal(pageReads, 0);
    const listed = await p.resolve(ctxFor(rec, { type: 'movie', tmdbId: '579974' }));
    assert.equal(listed.status, 'broken');
    assert.equal(listed.failedProvider, 'vidrift', 'the child, not the parent, is charged');
    // A series with no episode: no request, not listed (as the linked type).
    const none = await p.resolve(ctxFor(rec, { type: 'tv', tmdbId: '1' }));
    assert.equal(contract.toLegacy(none).notListed, true);
    linked._reset();
});

test('wave 3: both run from their record on the engine', () => {
    const registry = require('../providers/registry');
    for (const id of ['gdmirror', 'cineverse']) assert.equal(registry.providerInfo(id).file, `custom:${id}`, id);
});

// The GD directory player address is a record field (R6, R7): the engine reads it from the record,
// a changed record address is used, and a record without it skips that helper step without a throw.
const gd = require('../lib/mmhub/gdDirectory');
const gdPage = 'https://dir.example/embed/movie/tt0000001';
const gdCtx = { tmdbId: '1', type: 'movie', imdbId: 'tt0000001' };
const gdHtml = 'let FinalID="tt0000001";let idType="imdbid";let myKey="k";let api_url="dir.example";';
const gdRead = (calls) => async (url, opts = {}) => { calls.push(url); return url.includes('/mymovieapi')
    ? { status: 200, text: '[{"fileslug":"f1"}]' }
    : { status: 200, text: JSON.stringify({ sources: { a: 'https://vidout.example/embed/' }, mresult: { a: 'tt0000001' } }) }; };

test('directoryPlayer: the record address is handed to the walk; a changed address is used', async () => {
    linked._reset();
    const seen = [];
    const delegate = { read: listedPage('https://embed.link.example/m/tt0000001?key=k1'), imdbOf: async () => 'tt0000001',
        resolveLinked: async (url, ctx, opts) => { seen.push(opts.directoryPlayer); return [{ url: 'https://cdn.link.example/a.m3u8', provider: 'demolink' }]; } };
    const rec = delegateRecord({}, { delegate: { ...delegateRecord().source.delegate, directoryPlayer: 'https://player.changed.example' } });
    assert.equal(errorOf(rec), null);
    await jsonSource.create(rec, { deps: { delegate } }).resolve(ctxFor(null, { type: 'movie', tmdbId: '1' }));
    assert.deepEqual(seen, ['https://player.changed.example']);
    linked._reset();
    const calls = [];
    const links = await gd.links(gdHtml, gdPage, gdCtx, { read: gdRead(calls), player: 'https://player.changed.example' });
    assert.equal(calls[1], 'https://player.changed.example/embedhelper2.php');
    assert.equal(links[0].url, 'https://vidout.example/embed/tt0000001');
    assert.match(errorOf(delegateRecord({}, { delegate: { ...delegateRecord().source.delegate, directoryPlayer: 'http://x.example/p' } })), /source\.delegate\.directoryPlayer: an https origin/);
});

test('directoryPlayer: absent in the record and on the page, the helper step is skipped, no throw', async () => {
    const calls = [];
    const links = await gd.links(gdHtml, gdPage, gdCtx, { read: gdRead(calls) });
    assert.deepEqual(calls.map((u) => new URL(u).pathname), ['/mymovieapi']);
    assert.equal(links.length, 0);
    assert.equal(links.upstreamError, 'GD directory discovery incomplete');
});
