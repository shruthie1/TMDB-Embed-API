#!/usr/bin/env node
'use strict';
// One recorded title through the real /api/streams/<server> route, under the
// record/replay layer (tools/provider-fixtures/intercept.js), no network.
//
//   node test/fixtures/tags/replayTags.js <case.json> on|off
//
// on:  the VM profile (child processes, background work). The answer, then the
//      background tag reads settle, then the same call again (no refresh): the
//      provider cache with the late tags applied, which is what a VM viewer gets
//      on the follow-up call.
// off: the serverless profile (lib/media/tagHost.useCapabilities). One call:
//      what the web host's viewer gets.
//
// case.json: { cassette, provider, type, tmdbId, season, episode,
//   files: { "<url substring>": "<repo path of an mp4 fixture>" } }
// `files`: a recording that has no file bytes (the tag probe was ffprobe, out of
// band) gets them from a fixture: the JS reader's ranged reads of that url are
// answered from the fixture, and in 'on' mode ffprobe's answer for that url is
// the answer ffprobe gave for the same fixture (<fixture>.probe.json).
// Prints one JSON line: { routeMs, rows: [{ url, languages, audio }] }.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..', '..');
const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const mode = process.argv[3];

function getJson(port, p) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: p, headers: { 'Accept-Encoding': 'identity' } }, (res) => {
            const parts = [];
            res.on('data', (c) => parts.push(c));
            res.on('end', () => { const t = Buffer.concat(parts).toString(); try { resolve(JSON.parse(t)); } catch (e) { reject(new Error(`HTTP ${res.statusCode} not JSON: ${t.slice(0, 200)}`)); } });
        }).on('error', reject);
    });
}

async function main() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chitram-tags-'));
    process.env.TMDB_STORE_PATH = path.join(tmp, 'learning.sqlite');
    process.env.UPSTREAM_BASES_FILE = path.join(tmp, 'provider-heals.json');
    process.env.RESOLVE_CONFIG_FILE = path.join(tmp, 'resolve-config.remote.json');
    process.env.NETMIRROR_STATE_FILE = path.join(tmp, 'netmirror-state.json');
    process.env.PROXY_HEADER_TOKENS_FILE = path.join(tmp, 'proxy-header-tokens.json');
    process.env.SESSION_SECRET_FILE = path.join(tmp, 'session.secret');
    process.env.CAST_STORE_PATH = path.join(tmp, 'cast-jobs.json');
    process.env.PUBLIC_BASE_URL = 'http://fixture.local';
    for (const k of ['CHITRAM_SUPABASE_URL', 'CHITRAM_SUPABASE_SERVICE_ROLE_KEY', 'RESOLVE_CONFIG_URL']) delete process.env[k];
    process.env.TMDB_API_KEY = process.env.TMDB_API_KEY || 'replay';
    process.chdir(tmp);

    const cassette = JSON.parse(zlib.gunzipSync(fs.readFileSync(spec.cassette)).toString());
    if (cassette.meta && cassette.meta.env) for (const kv of String(cassette.meta.env).split(',')) { const i = kv.indexOf('='); if (i > 0) process.env[kv.slice(0, i)] = kv.slice(i + 1); }
    const files = Object.entries(spec.files || {});
    const fixtureOf = (url) => { const hit = files.find(([k]) => String(url).includes(k)); return hit ? path.join(ROOT, hit[1]) : null; };
    // ffprobe of a mapped file answers what ffprobe said for its fixture.
    for (const e of cassette.entries) {
        if (e.kind !== 'exec' || e.prog !== 'ffprobe') continue;
        const f = fixtureOf(e.key);
        if (!f) continue;
        const probe = f.replace(/\.mp4$/, '.probe.json');
        delete e.hang;
        Object.assign(e, { stdout: Buffer.from(fs.readFileSync(probe)).toString('base64'), stderr: '' });
    }
    const { createSession } = require(path.join(ROOT, 'tools/provider-fixtures/intercept'));
    const session = createSession({ mode: 'replay', cassette });
    session.install();
    // The JS reader's ranged reads of a mapped file come from the fixture (other reads stay recorded).
    const recorded = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
        const f = fixtureOf(url);
        if (f && /mp4Tracks\.js/.test(new Error().stack)) {
            const buf = fs.readFileSync(f);
            const h = init.headers || {};
            const m = /bytes=(\d+)-(\d*)/.exec(h.Range || h.range || '');
            const s = m ? Number(m[1]) : 0;
            const e = Math.min(m && m[2] ? Number(m[2]) : buf.length - 1, buf.length - 1);
            if (s >= buf.length) return new Response(null, { status: 416 });
            return new Response(buf.subarray(s, e + 1), { status: 206, headers: { 'Content-Range': `bytes ${s}-${e}/${buf.length}` } });
        }
        return recorded(url, init);
    };

    const tagHost = require(path.join(ROOT, 'lib/media/tagHost'));
    if (mode === 'off') tagHost.useCapabilities({ persistentMemory: false, backgroundTimers: false, persistentFilesystem: false, childProcesses: false, longRunningRequests: false });
    else tagHost.useCapabilities({ persistentMemory: true, backgroundTimers: true, persistentFilesystem: true, childProcesses: true, longRunningRequests: true });

    const app = require(path.join(ROOT, 'apiServer.js'));
    const later = require(path.join(ROOT, 'lib/media/languagesLater'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const q = new URLSearchParams();
    if (spec.season) q.set('season', spec.season);
    if (spec.episode) q.set('episode', spec.episode);
    const route = `/api/streams/${spec.provider}/${spec.type}/${spec.tmdbId}`;
    const t0 = Date.now();
    let body = await getJson(port, `${route}?${new URLSearchParams([...q, ['refresh', '1']])}`);
    const routeMs = Date.now() - t0;
    if (mode === 'on') {
        await later.settle();
        body = await getJson(port, `${route}?${q}`);
    }
    const list = Array.isArray(body) ? body : (body.streams || []);
    const rows = list.map((r) => ({ url: String(r.url || '').replace(/[?#].*$/, ''), languages: r.languages || [],
        audio: (r.audio || []).map((a) => ({ language: a.language || null, codec: a.codec || null, channels: a.channels || null })) }))
        .sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : JSON.stringify(a).localeCompare(JSON.stringify(b))));
    process.stdout.write(`${JSON.stringify({ routeMs, misses: session.stats.misses.length, rows })}\n`);
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    process.reallyExit(0); // apiServer.js swallows process.exit
}

main().catch((e) => { console.error(e && e.stack || e); process.reallyExit(3); });
