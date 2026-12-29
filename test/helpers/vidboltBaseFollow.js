'use strict';
// Review F2/F3 repro (rev-vidbolt scripts/base-follow.js): node test/helpers/vidboltBaseFollow.js <tree> [pin|config]
// pin:    run inside upstreamBase.withBase('multimovies', 'https://vidbolt.pro') (a heal verify run).
// config: the remote config's bases list starts with https://vidbolt.pro (admin edit / heal of `bases`).
// Every outbound request is recorded and refused; prints the hosts asked.
const path = require('path');
const os = require('os');
const fs = require('fs');
const tree = path.resolve(process.argv[2]);
const mode = process.argv[3] || 'pin';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-'));
process.env.UPSTREAM_BASES_FILE = path.join(tmp, 'heals.json');
process.env.TMDB_STORE_PATH = path.join(tmp, 'l.sqlite');
process.env.RESOLVE_CONFIG_FILE = path.join(tmp, 'rc.json');
for (const k of ['CHITRAM_SUPABASE_URL', 'CHITRAM_SUPABASE_SERVICE_ROLE_KEY', 'RESOLVE_CONFIG_URL']) delete process.env[k];
const asked = [];
const refuse = (u) => { asked.push(String(u)); return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })); };
globalThis.fetch = (u) => refuse(typeof u === 'string' ? u : u.url || u.href);
const guard = require(path.join(tree, 'lib/net/addressGuard'));
guard.guardedFetch = (u) => refuse(u);
const http = require('http'); const https = require('https');
for (const m of [http, https]) { const orig = m.request; m.request = function (a, b, c) { const u = typeof a === 'string' || a instanceof URL ? String(a) : `${a.protocol || 'https:'}//${a.hostname || a.host}${a.path || ''}`; asked.push(u); const r = orig.call(this, 'http://127.0.0.1:1/'); return r; }; m.get = function (...a) { const r = m.request(...a); r.end(); return r; }; }
const log = console.log; const warn = console.warn; console.log = () => {}; console.warn = () => {};
(async () => {
    const up = require(path.join(tree, 'utils/upstreamBase'));
    const selfheal = require(path.join(tree, 'lib/selfheal/config'));
    if (mode === 'path') {
        const real = selfheal.cfg;
        selfheal.cfg = (id, field, fb) => (id === 'multimovies' && field === 'playerPath' ? '/embed/movie/{id}' : id === 'multimovies' && field === 'resolvePath' ? '/api/v2/resolve' : real(id, field, fb));
    }
    if (mode === 'config') {
        const real = selfheal.cfg;
        selfheal.cfg = (id, field, fb) => (id === 'multimovies' && field === 'bases' ? ['https://vidbolt.pro', 'https://vidbolt.xyz'] : real(id, field, fb));
    }
    if (process.env.FIX_STARTHOST === '1') {
        const records = require(path.join(tree, 'lib/providers/records'));
        const realGet = records.get; const memo = new Map();
        records.get = (id) => { const r = realGet.call(records, id); if (!r || r.id !== 'multimovies') return r; if (!memo.has(r)) memo.set(r, { ...r, source: { ...r.source, heal: { startHost: { seedField: 'bases' } } } }); return memo.get(r); };
    }
    const registry = require(path.join(tree, 'providers/registry'));
    const info = registry.providerInfo('multimovies');
    const mod = registry.loadProvider(info.file);
    const run = () => registry.runEngine(info, mod, { type: 'movie', tmdbId: '579974', season: null, episode: null }).catch((e) => e);
    if (mode === 'pin') await up.withBase('multimovies', 'https://vidbolt.pro', run); else await run();
    const hosts = {};
    for (const u of asked) { let h = '?'; try { h = new URL(u).host; } catch { /* */ } hosts[h] = (hosts[h] || 0) + 1; }
    console.log = log; console.warn = warn;
    const paths = [...new Set(asked.map((u) => { try { return new URL(u).pathname; } catch { return '?'; } }))];
    const firstHost = (() => { try { return new URL(asked[0]).host; } catch { return null; } })();
    log(JSON.stringify({ tree: path.basename(tree), mode, type: info.custom ? 'engine' : 'code', hosts, firstHost, ...(mode === 'path' ? { paths } : {}) }));
    process.exit(0);
})();
