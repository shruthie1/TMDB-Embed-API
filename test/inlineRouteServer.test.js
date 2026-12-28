'use strict';
// P0B-REQUESTS B5: the general inline playlist route on the real Express app (apiServer.js), with the
// refetch from the engine (providers/types/jsonSourceInline.js). The old route stays registered.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
    return Promise.reject(new Error(`outbound fetch blocked in test: ${u}`));
};
const app = require('../apiServer');
const inlineRoute = require('../lib/media/routes/inlineRoute');
const inline = require('../providers/types/jsonSourceInline');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');

const list = (host) => `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nhttps://${host}/0.ts\n#EXT-X-ENDLIST\n`;

// A stand-in for the rows part: the answer item's playlist text goes to the route under the title's name.
const INLINE_PART = { name: 'inlineStub', owns: ['playback', 'media.route'], checkKeys() {}, settingsOf: (src) => (src.playback ? {} : null),
    steps: { onAnswer: async (s, ctx, found) => {
        const t = s.title;
        inlineRoute.urlFor({ scope: s.rec.id, tmdbId: t.tmdbId, mediaType: t.type, season: t.season, episode: t.episode, variant: ctx.value == null ? 'default' : ctx.value },
            found.item.playlist, 'https://api.test', { names: s.source.media.route.inlinePlaylist.names });
        return found;
    } } };

const recordOf = (id, extra = {}) => ({ id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
    source: { engine: 3, accepts: { movie: true, tv: true, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', playback: {},
        requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}', tv: '{base}/t/{tmdb}/{season}/{episode}/{v.src}' } }],
        pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
        sources: { mode: 'all', askEach: { as: 'src', list: ['s1', 's2'], fromStep: 'answer' } },
        media: { route: { inlinePlaylist: { path: 'playlist', names: 's[0-9]' } } }, ...extra } });

test('B5: the inline route on the real app: kept text, refetch after expiry (one at a time), 404 for unknown, disabled and unasked names', async () => {
    const asked = [];
    const src = http.createServer((req, res) => {
        asked.push(req.url);
        const [, kind, tmdb] = req.url.split('/');
        const name = req.url.split('/').pop();
        setTimeout(() => res.end(JSON.stringify({ data: { id: tmdb, playlist: list(`${name}.fresh.example`), masters: [{ url: `https://media.example/${kind}/${name}.m3u8` }] } })), 100);
    });
    await new Promise((ok) => src.listen(0, '127.0.0.1', ok));
    const port = src.address().port;
    const read = async (url, o = {}) => {
        const u = new URL(url);
        if (u.hostname === 'media.example') return { status: 200, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nv.m3u8\n', url };
        const r = await realFetch(`http://127.0.0.1:${port}${u.pathname}`, { signal: o.signal });
        return { status: r.status, text: await r.text(), url };
    };
    const records = { 'fx5-inline': recordOf('fx5-inline'), 'fx5-off': { ...recordOf('fx5-off'), state: 'off' }, 'fx5-plain': recordOf('fx5-plain', { media: undefined }) };
    const saved = { ...inline._deps };
    Object.assign(inline._deps, { recordOf: (id) => records[id] || null, enabled: (id) => records[id].state === 'on',
        resolverOf: (rec) => jsonSource.create(rec, { trial: true, deps: { read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {} } }) });
    const undo = STEPS._use([INLINE_PART]);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (p) => realFetch(`${base}${p}`).then(async (r) => ({ status: r.status, text: await r.text(), type: r.headers.get('content-type') }));
    const clock = inlineRoute._deps.now;
    let shift = 0;
    inlineRoute._deps.now = () => Date.now() + shift;
    try {
        inlineRoute._clear();
        // A stored playlist: served as kept, no upstream ask.
        const url = inlineRoute.urlFor({ scope: 'fx5-inline', tmdbId: '9041', mediaType: 'movie', variant: 's1' }, list('kept.example'), 'https://api.test', { names: 's[0-9]' });
        const path = new URL(url).pathname;
        assert.equal(path, '/media/inline/fx5-inline~movie-9041-s1.m3u8');
        let r = await get(path);
        assert.equal(r.status, 200);
        assert.equal(r.text, list('kept.example'));
        assert.match(r.type, /mpegurl/);
        assert.equal(asked.length, 0);
        // Expired: asked again from the record, two requests at once share one refetch.
        shift = 31 * 60 * 1000;
        const [a, b] = await Promise.all([get(path), get(path)]);
        assert.equal(a.status, 200);
        assert.equal(a.text, list('s1.fresh.example'), 'the fresh text of the same ask name');
        assert.equal(b.text, a.text);
        assert.deepEqual(asked, ['/m/9041/s1'], 'one ask of that name only, shared by both requests');
        // A series name works the same.
        r = await get('/media/inline/fx5-inline~tv-77-2-3-s2.m3u8');
        assert.equal(r.status, 200);
        assert.equal(r.text, list('s2.fresh.example'));
        // 404: unknown record, disabled record, a record without inline rows, a name the record does not ask.
        asked.length = 0;
        for (const p of ['fx5-none~movie-9041-s1', 'fx5-off~movie-9041-s1', 'fx5-plain~movie-9041-s1', 'fx5-inline~movie-9041-s7', 'fx5-inline~movie-9041-default', 'fx5-inline~movie-9041-x1']) {
            r = await get(`/media/inline/${p}.m3u8`);
            assert.equal(r.status, 404, p);
        }
        assert.equal(asked.length, 0, 'no upstream ask for a refused name');
        // A name the route cannot parse: refused before any lookup.
        assert.equal((await get('/media/inline/..%2Fx.m3u8')).status, 400);
        // The old route is still registered.
        const old = await get('/showsst/m/1-s1.m3u8');
        assert.ok(!/Cannot GET/.test(old.text), `the old route answers (${old.status} ${old.text.slice(0, 80)})`);
    } finally {
        inlineRoute._deps.now = clock;
        Object.assign(inline._deps, saved);
        undo();
        server.closeAllConnections?.(); server.close(); src.close();
    }
});

// The reload asks what the old reload asked (showsst.js fetchManifest at dae6da1, measured with
// scratchpad w4-gaps/old-reload.js, hosts renamed h1 h2): only that name, host by host until a 2xx answer.
const HOSTS = ['h1.example', 'h2.example'];
const walkRecOf = (id) => ({ id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
    source: { engine: 3, accepts: { movie: true, tv: true, id: 'tmdb' }, playbackHeaders: {}, base: `https://${HOSTS[0]}`, statuses: { throttled: [] },
        hosts: { walk: { list: [`https://${HOSTS[1]}`], failStatus: 'rank' },
            pairs: { list: HOSTS.map((h, i) => ({ host: `https://${h}`, front: `https://f${i + 1}.example` })) } },
        requests: [{ name: 'answer', url: { movie: '{base}/movie?id={tmdb}&mode=json{v.query?}', tv: '{base}/tv?id={tmdb}&season={season}&episode={episode}&mode=json{v.query?}' }, headers: { Origin: '{v.front}' } }],
        pick: { item: 'data', titleId: 'id', notHereWhen: { path: 'data', is: 'null' } }, output: 'master', fields: { list: 'masters', url: 'url' },
        sources: { mode: 'hedge', afterMs: 150, firstErrorStops: true,
            askEach: { as: 'src', list: ['s4', 's1'], fromStep: 'answer', plain: { at: 'last', label: 'default' }, query: { each: '&sources={v.src}' } } },
        media: { route: { inlinePlaylist: { path: 'manifest', names: 's[0-9]|default' } } } } });

test('B5 reload: the requests equal the old reload (hit, mirror failure, 429, every host 429, not here, plain name) on the real app', async () => {
    const hit = (h) => ({ status: 200, body: { data: { id: '9041', manifest: list(`${h}.fresh.example`), masters: [{ url: 'https://media.example/a.m3u8' }] } } });
    const scen = {
        hit: { fn: hit, name: 's1', want: ['h1.example/movie?id=9041&mode=json&sources=s1'], status: 200, text: list('h1.example.fresh.example') },
        mirrorFail: { fn: (h) => (h === HOSTS[0] ? { status: 503 } : hit(h)), name: 's1', want: ['h1.example/movie?id=9041&mode=json&sources=s1', 'h2.example/movie?id=9041&mode=json&sources=s1'], status: 200, text: list('h2.example.fresh.example') },
        throttle: { fn: (h) => (h === HOSTS[0] ? { status: 429 } : hit(h)), name: 's1', want: ['h1.example/movie?id=9041&mode=json&sources=s1', 'h2.example/movie?id=9041&mode=json&sources=s1'], status: 200, text: list('h2.example.fresh.example') },
        bothThrottle: { fn: () => ({ status: 429 }), name: 's1', want: ['h1.example/movie?id=9041&mode=json&sources=s1', 'h2.example/movie?id=9041&mode=json&sources=s1'], status: 502 },
        notHere: { fn: () => ({ status: 200, body: { data: null } }), name: 's1', want: ['h1.example/movie?id=9041&mode=json&sources=s1'], status: 404 },
        plain: { fn: hit, name: 'default', want: ['h1.example/movie?id=9041&mode=json'], status: 200, text: list('h1.example.fresh.example') },
    };
    let current = null;
    const got = [];
    const read = async (url, o = {}) => {
        const u = new URL(url);
        got.push({ at: `${u.hostname}${u.pathname}${u.search}`, origin: (o.headers || {}).Origin });
        const r = current(u.hostname);
        return { status: r.status, text: r.body === undefined ? '' : JSON.stringify(r.body), url };
    };
    const rec = walkRecOf('fx5-walk');
    assert.equal((() => { try { jsonSource.assertRunnable(rec); return null; } catch (e) { return e.message; } })(), null);
    const saved = { ...inline._deps };
    Object.assign(inline._deps, { recordOf: (id) => (id === rec.id ? rec : null), enabled: () => true,
        resolverOf: (r) => jsonSource.create(r, { trial: true, deps: { read, baseOf: (id, b) => b, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {} } }) });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const log = console.log; const warn = console.warn;
    try {
        for (const [n, c] of Object.entries(scen)) {
            inlineRoute._clear();
            got.length = 0;
            current = c.fn;
            console.log = () => {}; console.warn = () => {};
            const r = await realFetch(`${base}/media/inline/fx5-walk~movie-9041-${c.name}.m3u8`).then(async (x) => ({ status: x.status, text: await x.text() }));
            console.log = log; console.warn = warn;
            assert.deepEqual(got.map((g) => g.at), c.want, `${n}: same requests, order and hosts`);
            assert.deepEqual(got.map((g) => g.origin), got.map((g) => `https://f${HOSTS.indexOf(g.at.split('/')[0]) + 1}.example`), `${n}: each host with its own front`);
            assert.equal(r.status, c.status, n);
            if (c.text) assert.equal(r.text, c.text, n);
        }
    } finally {
        console.log = log; console.warn = warn;
        Object.assign(inline._deps, saved);
        server.closeAllConnections?.(); server.close();
    }
});
