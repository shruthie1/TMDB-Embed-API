#!/usr/bin/env node
'use strict';
// Run ONE provider for ONE title through the real /api/streams/<provider>
// route, in-process, under the record/replay layer (intercept.js).
//
//   node tools/provider-fixtures/run-case.js --mode record|replay|synthetic \
//        --case castletv:movie:579974 [--case-name castletv-579974] \
//        --dir ~/.chitram-fixtures/<run>/castletv-579974 \
//        [--state ~/.chitram-fixtures/<run>/state] [--code <repo root>] \
//        [--expect rows|notListed] [--out <clean.json>] [--synthetic <handler.js>]
//
// record:    real network. Writes <dir>/cassette.json.gz, <dir>/raw.json, <dir>/clean.json.
// replay:    reads <dir>/cassette.json.gz, no network. Writes <dir>/replay-<n>.raw.json
//            and the cleaned result to --out (default <dir>/replay.clean.json).
// synthetic: answers from a handler module (NetMirror test data), stored as a
//            cassette so it can be replayed like a recording.
//
// --state holds a snapshot of the server's data (learning.sqlite,
// provider-heals.json, resolve-config.remote.json). Every run copies it to a
// temp dir first, so a run never changes the snapshot or the repo's data/.
// --code is the code under test: old engine for the baseline, new engine to
// prove nothing was lost.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const FN = {
    castletv: 'getCastletvStreams', hubcloud: 'getHubcloudStreams', vidrift: 'getVidriftStreams',
    multimovies: 'getMultimoviesStreams', vidout: 'getVidoutStreams', netmirror: 'getNetmirrorStreams',
    vidrock: 'getVidrockStreams', gdmirror: 'getGdMirrorStreams', cineverse: 'getCineverseStreams',
    insertunit: 'getInsertunitStreams', mapple: 'getMappleStreams', vaplayer: 'getVaplayerStreams',
    showsst: 'getShowsstStreams', onetouchtv: 'getOnetouchtvStreams', nexus: 'getNexusStreams',
};

function argv() {
    const out = {};
    const a = process.argv.slice(2);
    for (let i = 0; i < a.length; i++) if (a[i].startsWith('--')) out[a[i].slice(2)] = a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true;
    return out;
}

function parseCase(s) {
    const [provider, type, tmdbId, season, episode] = String(s).split(':');
    if (!FN[provider] || !['movie', 'series'].includes(type) || !/^\d+$/.test(tmdbId || '')) throw new Error(`bad --case ${s}`);
    return { provider, type, tmdbId, season: season || null, episode: episode || null };
}

function isolate(tmp, stateDir, mode) {
    const copy = (name) => {
        const src = stateDir && path.join(stateDir, name);
        const dst = path.join(tmp, name);
        if (src && fs.existsSync(src)) fs.copyFileSync(src, dst);
        return dst;
    };
    process.env.TMDB_STORE_PATH = copy('learning.sqlite');
    process.env.UPSTREAM_BASES_FILE = copy('provider-heals.json');
    process.env.RESOLVE_CONFIG_FILE = copy('resolve-config.remote.json');
    process.env.NETMIRROR_STATE_FILE = path.join(tmp, 'netmirror-state.json');
    process.env.PROXY_HEADER_TOKENS_FILE = path.join(tmp, 'proxy-header-tokens.json');
    process.env.SESSION_SECRET_FILE = path.join(tmp, 'session.secret');
    process.env.CAST_STORE_PATH = path.join(tmp, 'cast-jobs.json');
    process.env.PUBLIC_BASE_URL = 'http://fixture.local';
    // Never the cloud config (Supabase), never a remote config fetch.
    for (const k of ['CHITRAM_SUPABASE_URL', 'CHITRAM_SUPABASE_SERVICE_ROLE_KEY', 'RESOLVE_CONFIG_URL']) delete process.env[k];
    if (mode !== 'record') process.env.TMDB_API_KEY = process.env.TMDB_API_KEY || 'replay';
    process.chdir(tmp); // dotenv reads ./.env: there is none here
}

function getJson(port, p) {
    const http = require('http');
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET' }, (res) => {
            const parts = [];
            res.on('data', (c) => parts.push(c));
            res.on('end', () => {
                const text = Buffer.concat(parts).toString();
                let body; try { body = JSON.parse(text); } catch { body = { nonJson: text.slice(0, 200) }; }
                resolve({ status: res.statusCode, body });
            });
        });
        req.on('error', reject);
        req.setTimeout(120000, () => req.destroy(new Error('route timeout 120 s')));
        req.end();
    });
}

function plain(v) { try { return JSON.parse(JSON.stringify(v)); } catch { return null; } }

async function main() {
    const a = argv();
    const mode = a.mode;
    const c = parseCase(a.case);
    const dir = path.resolve(String(a.dir));
    const code = path.resolve(String(a.code || path.join(__dirname, '..', '..')));
    fs.mkdirSync(dir, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chitram-fx-'));
    const { cleanRun, arrayProps } = require('./clean');
    const { createSession } = require('./intercept');

    const cassettePath = path.join(dir, 'cassette.json.gz');
    let cassette = null;
    if (mode === 'replay') cassette = JSON.parse(zlib.gunzipSync(fs.readFileSync(cassettePath)).toString());
    const handler = mode === 'synthetic' ? require(path.resolve(String(a.synthetic))).handler(c) : null;
    const startEpochMs = a.epoch ? Number(a.epoch) : undefined;
    // --env K=V,K2=V2: run settings that must match between record and replay.
    if (!a.env && cassette && cassette.meta.env) a.env = cassette.meta.env;
    if (!a.expect && cassette && cassette.meta.expect) a.expect = cassette.meta.expect;
    if (a.env) for (const kv of String(a.env).split(',')) { const i = kv.indexOf('='); if (i > 0) process.env[kv.slice(0, i)] = kv.slice(i + 1); }
    isolate(tmp, a.state ? path.resolve(String(a.state)) : null, mode);
    const session = createSession({ mode, cassette, handler, startEpochMs });
    session.install();

    // Capture the provider's own return value (array props such as notListed
    // do not survive the JSON route). A json-source record has no providers/<id>.js
    // resolver: the registry builds it from the record, and the route calls its resolve(ctx).
    const registry = require(path.join(code, 'providers', 'registry.js'));
    const contract = require(path.join(code, 'lib', 'providers', 'contract.js'));
    const records = require(path.join(code, 'lib', 'providers', 'records.js'));
    const rec = records.get(c.provider);
    const engineRun = Boolean(rec && rec.type === 'json-source');
    const mod = engineRun ? registry.loadProvider(`custom:${c.provider}`) : require(path.join(code, 'providers', `${c.provider}.js`));
    if (!mod) throw new Error(`${c.provider}: no resolver`);
    const fnName = engineRun ? 'resolve' : FN[c.provider];
    const realFn = mod[fnName];
    const providerResult = { called: 0 };
    const keep = (r) => {
        if (providerResult.called === 1) Object.assign(providerResult, { isArray: Array.isArray(r), rows: plain(Array.isArray(r) ? [...r] : r), props: arrayProps(r) || {} });
    };
    mod[fnName] = async function captured(...args) {
        providerResult.called++;
        try {
            const r = await realFn.apply(this, args);
            if (!engineRun) keep(r);
            else {
                // The legacy view of the engine's result, as the route reads it; an error result is kept as the error.
                try { keep(contract.toLegacy(r)); } catch (e) {
                    if (providerResult.called === 1) Object.assign(providerResult, { error: String(e && e.message), errorProps: plain({ ...e }) });
                }
            }
            return r;
        } catch (e) {
            if (providerResult.called === 1) Object.assign(providerResult, { error: String(e && e.message), errorProps: plain({ ...e }) });
            throw e;
        }
    };
    // The direct ask when the route refused: the engine's legacy entry for a record, the file's function else.
    const direct = engineRun
        ? async (...args) => { providerResult.called++; try { const r = await mod.resolveTitle(...args); keep(r); return r; } catch (e) { if (providerResult.called === 1) Object.assign(providerResult, { error: String(e && e.message), errorProps: plain({ ...e }) }); throw e; } }
        : (...args) => mod[fnName](...args);

    const app = require(path.join(code, 'apiServer.js'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const q = new URLSearchParams({ refresh: '1' });
    if (c.season) q.set('season', c.season);
    if (c.episode) q.set('episode', c.episode);
    const t0 = Date.now();
    const api = await getJson(server.address().port, `/api/streams/${c.provider}/${c.type}/${c.tmdbId}?${q}`);
    const routeMs = Date.now() - t0;
    if (!providerResult.called) {
        // The route refused before asking the provider (disabled, quarantined,
        // not for this surface): ask it directly so the rows are still pinned.
        try { await direct(c.tmdbId, c.type === 'movie' ? 'movie' : 'tv', c.season, c.episode); } catch { /* recorded above */ }
        providerResult.direct = true;
    }

    const titleLabel = `${c.type}:${c.tmdbId}${c.season ? `:S${c.season}E${c.episode}` : ''}`;
    const raw = { provider: c.provider, title: titleLabel, expect: a.expect || null, source: (mode === 'synthetic' || (cassette && cassette.meta.mode === 'synthetic')) ? 'test-data' : 'live', providerResult, api, routeMs };
    const cleaned = cleanRun(raw);
    cleaned.providerResult.direct = Boolean(providerResult.direct);

    if (mode === 'record' || mode === 'synthetic') {
        const cas = await session.finish();
        cas.meta.case = a.case; cas.meta.code = code; cas.meta.mode = mode; cas.meta.env = a.env || null; cas.meta.expect = a.expect || null;
        fs.writeFileSync(cassettePath, zlib.gzipSync(JSON.stringify(cas)));
        fs.writeFileSync(path.join(dir, 'raw.json'), JSON.stringify(raw, null, 1));
        fs.writeFileSync(path.join(dir, 'clean.json'), JSON.stringify(cleaned, null, 1));
        if (a.out) fs.writeFileSync(path.resolve(String(a.out)), JSON.stringify(cleaned, null, 1) + '\n');
    } else {
        const out = a.out ? path.resolve(String(a.out)) : path.join(dir, 'replay.clean.json');
        fs.writeFileSync(out, JSON.stringify(cleaned, null, 1) + '\n');
        fs.writeFileSync(out.replace(/\.json$/, '.raw.json'), JSON.stringify(raw, null, 1));
    }
    const s = session.stats;
    console.log(JSON.stringify({ case: a.case, mode, apiStatus: api.status, apiCount: api.body && api.body.count, providerError: api.body && api.body.providerError,
        providerCount: Array.isArray(providerResult.rows) ? providerResult.rows.length : null, props: providerResult.props, threw: providerResult.error || null,
        routeMs, recorded: s.recorded, served: s.served, reused: s.reused, misses: s.misses.length, missList: s.misses.slice(0, 10) }));
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(0);
}

main().catch((e) => { console.error(e && e.stack || e); process.exit(3); });
