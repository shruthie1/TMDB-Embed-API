'use strict';
// The 12 site shapes of the record review, as engine 2 records with made-up mock servers. Every host,
// answer, id and key here is made up (the repo is public): hosts end in
// .example and the mock refuses any other host, like the address guard would.
//
// Each shape: { n, name, cls, title: [tmdbId, type, season, episode], record,
// routes(req) -> answer | undefined, hooks: [[point, name, fn]], expect, why }.
// cls: 'no hook' | 'hook' | 'cannot'. A 'cannot' shape has no record.
const crypto = require('node:crypto');
const { mp4Head } = require('../scenarios');

const RUNTIME_MIN = 150;
const SECONDS = RUNTIME_MIN * 60;
const TMDB = '900001';
const SERIES = '900002';
const IMDB = 'tt9000001';
const KEY = Buffer.alloc(32, 7);        // made-up AES key, served as the env secret in tests
const KEY_REF = 'SHAPES_TEST_KEY';
// Fix brief R5: a record names only its own secrets (SHAPE<n> or SHAPE<n>_<WORD>).
const keyRefOf = (n) => `SHAPE${n}_KEY`;

const media = (seconds) => ['#EXTM3U', '#EXT-X-TARGETDURATION:10',
    ...Array.from({ length: Math.ceil(seconds / 10) }, (_, i) => `#EXTINF:10.0,\nseg${i}.ts`), '#EXT-X-ENDLIST'].join('\n');
/** A master with tagged audio (codes like 'tel'); [] = untagged. */
function master(codes) {
    const audio = codes.map((c, i) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a${i}",DEFAULT=${i ? 'NO' : 'YES'},LANGUAGE="${c}",URI="a${i}/index.m3u8"`);
    const group = codes.length ? ',AUDIO="a"' : '';
    return ['#EXTM3U', '#EXT-X-VERSION:6', ...audio,
        `#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"${group}`, 'v/1080.m3u8',
        `#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.640028,mp4a.40.2"${group}`, 'v/360.m3u8', ''].join('\n');
}
const json = (o, status = 200) => ({ status, text: JSON.stringify(o) });
const rscPage = (props) => {
    const rsc = `5:["$","$Lc",null,${JSON.stringify(props)}]\n`;
    return `<html><body><script>self.__next_f.push([1,${JSON.stringify(rsc)}])</script></body></html>`;
};
function gcm(text) {
    const iv = Buffer.alloc(12, 3);
    const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64');
}
function cbc(text) {
    const iv = Buffer.alloc(16, 5);
    const c = crypto.createCipheriv('aes-256-cbc', KEY, iv);
    return Buffer.concat([iv, c.update(text, 'utf8'), c.final()]).toString('base64');
}
// Test-only hooks (registered by the tests; count as "registered hook").
const HOOKS = {
    gcmDecode: (text, ctx) => {
        const body = JSON.parse(text);
        if (typeof body.data !== 'string') return text;
        const raw = Buffer.from(body.data, 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(ctx.secret('aesKey'), 'hex'), raw.subarray(0, 12));
        d.setAuthTag(raw.subarray(raw.length - 16));
        return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
    },
    cbcDecode: (text, ctx) => {
        if (ctx.step && ctx.step.name !== 'detail') return text;
        const raw = Buffer.from(text.trim(), 'base64');
        const d = crypto.createDecipheriv('aes-256-cbc', Buffer.from(ctx.secret('aesKey'), 'hex'), raw.subarray(0, 16));
        return Buffer.concat([d.update(raw.subarray(16)), d.final()]).toString('utf8');
    },
};

/** Media answers shared by every shape: masters, variant playlists, mp4 heads. */
function mediaRoute(req) {
    const u = new URL(req.url);
    if (/\/v\/(1080|360)\.m3u8$/.test(u.pathname)) return { status: 200, text: media(SECONDS) };
    if (req.bytes && /\.mp4$/.test(u.pathname)) return { status: 206, bytes: mp4Head(SECONDS) };
    return undefined;
}

const SHAPES = [
    {
        n: 1, name: 'JSON tracks, one mp4 per language', cls: 'no hook', title: [TMDB, 'movie'],
        record: { engine: 2, accepts: { movie: true, tv: true, id: 'tmdb' }, base: 'https://api.one.example',
            requestUrls: { movie: '{base}/tracks?id={tmdb}', tv: '{base}/tracks?id={tmdb}&s={season}&e={episode}' },
            pick: { item: '', titleId: 'tmdbId' }, output: 'files',
            fields: { list: 'tracks', url: 'url', quality: 'quality', language: 'lang' }, playbackHeaders: {} },
        routes: (req) => (req.host === 'api.one.example' && req.path === '/tracks' ? json({ tmdbId: Number(req.query.get('id')), tracks: [
            { url: 'https://cdn.one.example/te.mp4', quality: '1080p', lang: 'Telugu' },
            { url: 'https://cdn.one.example/hi.mp4', quality: '720p', lang: 'Hindi' },
            { url: 'https://cdn.one.example/ta.mp4', quality: '480p', lang: 'Tamil' }] }) : undefined),
        expect: { rows: 3, languages: ['Hindi', 'Tamil', 'Telugu'] },
    },
    {
        n: 2, name: 'Next.js RSC page, one master, id echo, 410 = fresh link', cls: 'no hook', title: [TMDB, 'movie'],
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://player.two.example',
            requestUrls: { movie: '{base}/movie/{tmdb}' }, extract: { from: 'next-rsc', startKey: { movie: 'playback' } },
            pick: { item: 'playback', titleId: 'tmdbId' }, output: 'master', fields: { url: 'hls' },
            statuses: { notListed: [404], throttled: [429], expired: [410] }, playbackHeaders: {} },
        state: { pages: 0 },
        routes(req) {
            if (req.host === 'player.two.example') {
                this.state.pages++;
                return { status: 200, text: rscPage({ playback: { hls: `https://media.two.example/m/master.m3u8?e=${this.state.pages === 1 ? 'old' : 'new'}`, tmdbId: TMDB } }) };
            }
            if (req.host === 'media.two.example' && req.path === '/m/master.m3u8') return req.query.get('e') === 'old' ? { status: 410, text: 'Gone' } : { status: 200, text: master(['tel', 'hin']) };
            return undefined;
        },
        expect: { rows: 1, languages: ['Hindi', 'Telugu'] },
    },
    {
        n: 3, name: 'Catalogue keyed by TMDB, episode key S1E1, Referer {base}, fallback folders', cls: 'no hook', title: [SERIES, 'tv', 1, 2],
        record: { engine: 2, accepts: { movie: false, tv: true, id: 'tmdb' }, base: 'https://cat.three.example',
            requestUrls: { tv: '{base}/catalogue.json' }, requestHeaders: { Referer: '{base}/' },
            pick: { item: { tv: 'catalogue.{tmdb}.S{season}E{episode}' }, titleId: { tv: 'id' } }, output: 'master',
            fields: { list: 'folders', url: 'm3u8', label: 'name' }, playbackHeaders: { Referer: '{base}/' } },
        routes(req) {
            if (req.host === 'cat.three.example' && req.path === '/catalogue.json') {
                if (req.headers.Referer !== 'https://cat.three.example/') return { status: 403, text: 'no referer' };
                return json({ catalogue: { [SERIES]: { S1E2: { id: SERIES, folders: [
                    { name: 'main', m3u8: 'https://hls.three.example/main/master.m3u8' },
                    { name: 'backup', m3u8: 'https://hls.three.example/backup/master.m3u8' }] } } } });
            }
            if (req.host === 'hls.three.example') {
                if (req.headers.Referer !== 'https://cat.three.example/') return { status: 403, text: '' };
                return { status: 200, text: master(['tel']) };
            }
            return undefined;
        },
        expect: { rows: 2, languages: ['Telugu'] },
    },
    {
        n: 4, name: 'HTML page with one mp4, language not in the answer, Referer', cls: 'no hook', title: [TMDB, 'movie'],
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://four.example',
            requestUrls: { movie: '{base}/watch/{tmdb}' }, requestHeaders: { Referer: '{base}/' },
            extract: { from: 'pattern', pattern: 'var player = (\\{[^<]*?\\});' },
            pick: { item: '' }, output: 'files', fields: { list: 'sources', url: 'file', quality: 'label', languageValue: 'Telugu' },
            playbackHeaders: { Referer: '{base}/' } },
        routes: (req) => (req.host === 'four.example' && req.path === `/watch/${TMDB}`
            ? { status: 200, text: `<html><script>var player = ${JSON.stringify({ sources: [{ file: 'https://v.four.example/film.mp4', label: '1080p' }] })};</script></html>` } : undefined),
        expect: { rows: 1, languages: ['Telugu'] },
    },
    {
        n: 5, name: 'List of iframe embeds of other servers', cls: 'cannot', record: null,
        why: 'needs a hand-off from the finder to another server\'s reader (engine 3 delegate); they wrap servers we already have',
    },
    {
        n: 6, name: 'Server list, then a second request per server key', cls: 'no hook', title: [TMDB, 'movie'],
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://six.example',
            requests: [
                { name: 'servers', url: { movie: '{base}/api/servers?tmdb={tmdb}' }, choose: { list: 'servers', where: [{ path: 'name', equals: 'alpha' }] }, take: { key: 'key' } },
                { name: 'stream', url: { movie: '{base}/api/stream/{v.key}' } }],
            pick: { item: '', titleId: 'tmdb' }, output: 'master', fields: { url: 'file' }, playbackHeaders: {} },
        routes(req) {
            if (req.host === 'six.example' && req.path === '/api/servers') return json({ servers: [{ name: 'beta', key: 'b-22' }, { name: 'Alpha', key: 'a-11' }] });
            if (req.host === 'six.example' && req.path === '/api/stream/a-11') return json({ tmdb: TMDB, file: 'https://hls.six.example/a/master.m3u8' });
            if (req.host === 'hls.six.example') return { status: 200, text: master(['tel', 'eng']) };
            return undefined;
        },
        expect: { rows: 1, languages: ['English', 'Telugu'] },
    },
    {
        n: 7, name: 'AES-GCM answer, several masters, subtitles on another address, key', cls: 'hook', title: [TMDB, 'movie'],
        hooks: [['decode', 'test-shape-gcm', HOOKS.gcmDecode]],
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://seven.example',
            requests: [{ name: 'servers', url: '{base}/api/movie/{tmdb}' }], secrets: { aesKey: keyRefOf(7) },
            pick: { item: '', titleId: 'id' }, output: 'master', fields: { list: 'servers', url: 'link', language: 'lang', label: 'name' },
            subtitles: { list: 'subs', url: ['file'], language: ['lang'], request: { url: '{base}/api/subs/{tmdb}' } },
            hooks: { decode: 'test-shape-gcm' }, playbackHeaders: {} },
        routes(req) {
            if (req.host === 'seven.example' && req.path === `/api/movie/${TMDB}`) {
                return json({ data: gcm(JSON.stringify({ id: TMDB, servers: [
                    { name: 'One', link: 'https://a.seven.example/1/master.m3u8', lang: 'te' },
                    { name: 'Two', link: 'https://b.seven.example/2/master.m3u8', lang: 'hi' },
                    { name: 'Three', link: 'https://c.seven.example/3/master.m3u8', lang: 'ta' }] })) });
            }
            if (req.host === 'seven.example' && req.path === `/api/subs/${TMDB}`) return json({ subs: [{ file: 'https://subs.seven.example/te.vtt', lang: 'te' }] });
            if (req.host === 'a.seven.example' || req.host === 'b.seven.example') return { status: 200, text: master([]) };
            if (req.host === 'c.seven.example') return { status: 403, text: '' };
            return undefined;
        },
        expect: { rows: 2, languages: ['Hindi', 'Telugu'], subtitles: 1 },
    },
    {
        n: 8, name: 'Mirrors raced, playlist inside the JSON, HEVC dropped', cls: 'cannot', record: null,
        why: 'an inline playlist needs our own server route, and racing mirrors is engine 3',
    },
    {
        n: 9, name: 'Title search by name and year, AES-CBC, IMDb proof', cls: 'hook', title: [TMDB, 'movie'],
        hooks: [['decode', 'test-shape-cbc', HOOKS.cbcDecode]],
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://nine.example', secrets: { aesKey: keyRefOf(9) },
            requests: [
                { name: 'search', url: '{base}/search?q={title}&y={year}', choose: { list: 'results', where: [{ path: 'imdb', equals: '{imdb}' }] }, take: { id: 'id' } },
                { name: 'detail', url: '{base}/title/{v.id}' }],
            pick: { item: '' }, output: 'master', fields: { url: 'stream' }, hooks: { decode: 'test-shape-cbc' }, playbackHeaders: {} },
        routes(req) {
            if (req.host === 'nine.example' && req.path === '/search') {
                if (req.query.get('q') !== 'Made Up Film' || req.query.get('y') !== '2021') return json({ results: [] });
                return json({ results: [{ id: 'x1', imdb: 'tt0000002' }, { id: 'n9', imdb: IMDB }] });
            }
            if (req.host === 'nine.example' && req.path === '/title/n9') return { status: 200, text: cbc(JSON.stringify({ stream: 'https://hls.nine.example/n9/master.m3u8' })) };
            if (req.host === 'hls.nine.example') return { status: 200, text: master(['tel']) };
            return undefined;
        },
        expect: { rows: 1, languages: ['Telugu'], proof: 'id' },
    },
    {
        n: 10, name: 'Search, then a file list with relative names', cls: 'no hook', title: [TMDB, 'movie'],
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://ten.example',
            requests: [
                { name: 'search', url: '{base}/advancedsearch?q={title}&year={year}', choose: { list: 'response.docs', where: [{ path: 'year', equals: '{year}' }] }, take: { ident: 'identifier' } },
                { name: 'files', url: '{base}/metadata/{v.ident}' }],
            pick: { item: '' }, output: 'files', fileKind: 'mpeg4',
            fields: { list: 'files', url: 'name', quality: 'height', kind: 'format', urlBase: '{base}/download/{v.ident}/' }, playbackHeaders: {} },
        routes(req) {
            if (req.host === 'ten.example' && req.path === '/advancedsearch') return json({ response: { docs: [{ identifier: 'other-film', year: '1999' }, { identifier: 'made-up-film-2021', year: 2021 }] } });
            if (req.host === 'ten.example' && req.path === '/metadata/made-up-film-2021') return json({ files: [
                { name: 'Made Up Film.mp4', format: 'MPEG4', height: '720' },
                { name: 'made-up-film_512kb.mp4', format: 'MPEG4', height: 360 },
                { name: 'made-up-film.srt', format: 'SubRip' }] });
            return undefined;
        },
        expect: { rows: 2, languages: [] },
    },
    {
        n: 11, name: 'Quality list per language, languages[].qualities[]', cls: 'no hook', title: [TMDB, 'movie'],
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://eleven.example',
            requestUrls: { movie: '{base}/film/{tmdb}' }, pick: { item: 'data' }, output: 'files',
            fields: { list: 'languages', each: 'qualities', parent: { language: 'name' }, url: 'url', quality: 'resolution' }, playbackHeaders: {} },
        routes: (req) => (req.host === 'eleven.example' && req.path === `/film/${TMDB}` ? json({ data: { languages: [
            { name: 'Telugu', qualities: [{ resolution: 1080, url: 'https://f.eleven.example/te1080.mp4' }, { resolution: 480, url: 'https://f.eleven.example/te480.mp4' }] },
            { name: 'Hindi', qualities: [{ resolution: 720, url: 'https://f.eleven.example/hi720.mp4' }] }] } }) : undefined),
        expect: { rows: 3, languages: ['Hindi', 'Telugu'] },
    },
    {
        n: 12, name: 'POST body with a token, then the stream', cls: 'no hook', title: [TMDB, 'movie'],
        why: 'covered when the token needs no cookie session; a cookie session is engine 3',
        record: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://twelve.example',
            requests: [
                { name: 'prepare', method: 'POST', url: '{base}/api/prepare', body: { type: 'json', fields: { tmdb: '{tmdb}', type: 'movie', v: 2 } }, take: { token: 'token' } },
                { name: 'stream', url: '{base}/api/stream?token={v.token}' }],
            pick: { item: '', titleId: 'tmdb' }, output: 'master', fields: { url: 'hls' }, playbackHeaders: {} },
        routes(req) {
            if (req.host === 'twelve.example' && req.path === '/api/prepare') {
                if (req.method !== 'POST' || req.headers['Content-Type'] !== 'application/json') return { status: 405, text: '' };
                const b = JSON.parse(req.body);
                return b.tmdb === TMDB && b.type === 'movie' && b.v === 2 ? json({ token: 'tok/12 3' }) : { status: 400, text: '' };
            }
            if (req.host === 'twelve.example' && req.path === '/api/stream') return req.query.get('token') === 'tok/12 3' ? json({ tmdb: TMDB, hls: 'https://hls.twelve.example/m.m3u8' }) : { status: 403, text: '' };
            if (req.host === 'hls.twelve.example') return { status: 200, text: master(['tel', 'mal']) };
            return undefined;
        },
        expect: { rows: 1, languages: ['Malayalam', 'Telugu'] },
    },
];

/** Engine deps for a shape: routing by URL, made-up title data. calls lists every request. */
function shapeDeps(shape) {
    const calls = [];
    if (shape.state) for (const k of Object.keys(shape.state)) shape.state[k] = 0;
    async function read(url, opts = {}) {
        const u = new URL(url);
        if (!u.hostname.endsWith('.example') && u.hostname !== 'example') throw Object.assign(new Error(`refused address (${u.hostname})`), { code: 'EPRIVATE' });
        const req = { url, host: u.hostname, path: decodeURIComponent(u.pathname), query: u.searchParams, method: opts.method || 'GET',
            headers: opts.headers || {}, body: opts.body, bytes: Boolean(opts.bytes) };
        calls.push({ method: req.method, url, headers: { ...req.headers }, ...(opts.body !== undefined ? { body: opts.body } : {}) });
        const a = shape.routes.call(shape, req) || mediaRoute(req) || { status: 404, text: '' };
        return { url, retryAfter: null, ...a };
    }
    return {
        calls, read,
        runtimeMinutes: async () => RUNTIME_MIN,
        cachedTags: () => undefined,
        probeLater: () => {},
        imdbOf: async () => IMDB,
        titleInfo: async () => ({ title: 'Made Up Film', year: '2021' }),
        secret: (ref) => (ref === KEY_REF || ref === keyRefOf(7) || ref === keyRefOf(9) ? KEY.toString('hex') : null),
        now: () => 1798250000000,
    };
}

/** The record row around a shape's source. */
const recordOf = (shape, source = shape.record) => ({ id: `shape${shape.n}`, label: `Shape ${shape.n}`, type: 'json-source', state: 'testing',
    checks: { runtime: true }, hostRoutes: [], source: JSON.parse(JSON.stringify(source)) });

module.exports = { SHAPES, HOOKS, shapeDeps, recordOf, master, media, KEY_REF, TMDB, SERIES, IMDB, RUNTIME_MIN };
