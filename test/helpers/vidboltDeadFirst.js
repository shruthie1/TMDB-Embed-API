'use strict';
// node test/helpers/vidboltDeadFirst.js <tree>
// VidBolt with its first address (vidbolt.xyz) refused and the second (vidbolt.pro) up: a fake page with a
// token and a resolve answer with one HLS source. Prints the hosts asked, whether each resolve ask carried
// the token and a Referer of its own host, and the rows. The token is a test value; it is never printed.
const path = require('path');
const os = require('os');
const fs = require('fs');
const tree = path.resolve(process.argv[2]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vdf-'));
process.env.UPSTREAM_BASES_FILE = path.join(tmp, 'heals.json');
process.env.TMDB_STORE_PATH = path.join(tmp, 'l.sqlite');
process.env.RESOLVE_CONFIG_FILE = path.join(tmp, 'rc.json');
process.env.FIX_STARTHOST = '';
for (const k of ['CHITRAM_SUPABASE_URL', 'CHITRAM_SUPABASE_SERVICE_ROLE_KEY', 'RESOLVE_CONFIG_URL', 'MULTIMOVIES_BASE', 'VIDBOLT_BASE']) delete process.env[k];
const TOKEN = 'tok-TEST-vdf';
const FOREIGN = process.env.VDF_FOREIGN === '1';
const asked = [];
const resolves = [];
const refuse = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nv.m3u8\n';
const media = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n';
function answer(u, init) {
    const url = new URL(String(u));
    asked.push(url.href);
    const h = Object.fromEntries(Object.entries((init && init.headers) || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    if (url.host === 'vidbolt.xyz' && !FOREIGN) return refuse();
    const res = (status, body, type) => Promise.resolve(new Response(body, { status, headers: { 'content-type': type || 'text/plain' } }));
    // VDF_FOREIGN: xyz's page gives a token, its asks answer 503, and pro's page is a 404 with no token.
    if (FOREIGN && url.host === 'vidbolt.xyz') return url.pathname.startsWith('/movie/') ? res(200, `<script>window.__vbTok=${JSON.stringify(TOKEN)};cfg={"servers":[]}</script>`, 'text/html') : res(503, '');
    if (FOREIGN && url.host === 'vidbolt.pro' && url.pathname.startsWith('/movie/')) return res(404, '');
    if (url.host === 'vidbolt.pro' && url.pathname.startsWith('/movie/')) return res(200, `<script>window.__vbTok=${JSON.stringify(TOKEN)};cfg={"servers":[]}</script>`, 'text/html');
    if (url.host === 'vidbolt.pro' && url.pathname === '/api/resolve') {
        resolves.push({ only: url.searchParams.get('only'), token: h['x-vb-token'] === TOKEN, refererHost: h.referer ? new URL(h.referer).host : null });
        if (url.searchParams.get('only')) return res(200, '{"stream":{"sources":[]}}', 'application/json');
        return res(200, JSON.stringify({ stream: { server: 'atlas', sources: [{ url: 'https://h.example/m/teC.m3u8', kind: 'hls', quality: '1080p', language: 'Telugu' }] } }), 'application/json');
    }
    if (url.host === 'h.example' && url.pathname.endsWith('/teC.m3u8')) return res(200, master, 'application/vnd.apple.mpegurl');
    if (url.host === 'h.example' && url.pathname.endsWith('.m3u8')) return res(200, media, 'application/vnd.apple.mpegurl');
    if (url.host === 'h.example' && url.pathname.endsWith('.ts')) return res(200, Buffer.alloc(188 * 4, 0x47), 'video/mp2t');
    return res(404, '');
}
globalThis.fetch = (u, init) => answer(typeof u === 'string' ? u : u.url || u.href, init);
const guard = require(path.join(tree, 'lib/net/addressGuard'));
guard.guardedFetch = (u, init) => answer(u, init);
guard.refusesUrl = async () => false;
const http = require('http'); const https = require('https');
for (const m of [http, https]) { const orig = m.request; m.request = function (a) { const u = typeof a === 'string' || a instanceof URL ? String(a) : `${a.protocol || 'https:'}//${a.hostname || a.host}${a.path || ''}`; asked.push(u); return orig.call(this, 'http://127.0.0.1:1/'); }; m.get = function (...a) { const r = m.request(...a); r.end(); return r; }; }
const log = console.log; const warn = console.warn; console.log = () => {}; console.warn = () => {};
(async () => {
    const registry = require(path.join(tree, 'providers/registry'));
    const info = registry.providerInfo('multimovies');
    const mod = registry.loadProvider(info.file);
    const out = await registry.runEngine(info, mod, { type: 'movie', tmdbId: '990601', season: null, episode: null }).catch((e) => e);
    const hosts = {};
    for (const u of asked) { let h = '?'; try { h = new URL(u).host; } catch { /* */ } hosts[h] = (hosts[h] || 0) + 1; }
    const rows = Array.isArray(out) ? out : [];
    console.log = log; console.warn = warn;
    const leak = JSON.stringify(rows).includes(TOKEN);
    if (process.env.VDF_URLS) log(asked.filter((u) => u.includes("vidbolt.xyz")).join("\n"));
    log(JSON.stringify({ hosts, resolves, rows: rows.length, error: out instanceof Error ? out.message.slice(0, 200) : null,
        rowHosts: rows.map((r) => { try { return new URL(r.url).host; } catch { return '?'; } }),
        rowHeaders: rows.map((r) => Object.keys(r.headers || (r.behaviorHints && r.behaviorHints.proxyHeaders && r.behaviorHints.proxyHeaders.request) || {})),
        rowRefererHosts: rows.map((r) => { const h = r.headers || (r.behaviorHints && r.behaviorHints.proxyHeaders && r.behaviorHints.proxyHeaders.request) || {}; const v = h.Referer || h.referer; try { return v ? new URL(v).host : null; } catch { return '?'; } }),
        tokenInRows: leak }));
    process.exit(0);
})();
