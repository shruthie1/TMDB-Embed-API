#!/usr/bin/env node
'use strict';
// One replay run for the web-own parity harness (tools/webOwnParity.js starts it; it is not run by hand).
//
//   node --require test/helpers/noNetwork.js tools/webOwnParityRun.js \
//        --mode own|vm --cases <dir>[,<dir>...] --servers <id>[,<id>...] [--own rule|listed] --out <file>
//
// Upstream answers come from the recorded cassettes (the existing replay layer,
// ~/.chitram-fixtures/work/replay/tool/intercept.js, "fake" way). Nothing reaches the network.
//
// vm   the VM's way: this process has full capabilities (no VERCEL), the Express route
//      GET /api/streams/<type>/<id>?refresh=1 over HTTP, then after the late work settles the
//      viewer's next ask (no refresh). Recorded ffprobe answers are served.
// own  the web host's way: started with VERCEL=1 (lib/runtime/environment.js: childProcesses,
//      persistentMemory, backgroundTimers false). ffprobe is absent (execFile fails ENOENT, as on
//      Vercel's Node runtime). One request, through lib/web/ownStreams.js createOwnStreams with the
//      VM origin unreachable. --own listed: every listed server is run own (parity: what the web host
//      would find for that server). --own rule: the record rule ownServerIds() picks (run (a)).

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const http = require('http');
const childProcess = require('child_process');
const util = require('util');

const hardExit = process.exit.bind(process);
const a = {}; { const v = process.argv.slice(2); for (let i = 0; i < v.length; i++) if (v[i].startsWith('--')) a[v[i].slice(2)] = v[i + 1] && !v[i + 1].startsWith('--') ? v[++i] : true; }
const fail = (m) => { process.stderr.write(`${m}\n`); hardExit(2); };
const mode = String(a.mode || fail('--mode own|vm'));
const caseDirs = String(a.cases || fail('--cases')).split(',').filter(Boolean).map((d) => path.resolve(d));
const servers = String(a.servers || fail('--servers')).split(',').filter(Boolean);
const out = path.resolve(String(a.out || fail('--out')));
const ownPick = String(a.own || 'listed');
const code = path.resolve(String(a.code || path.join(__dirname, '..')));
const replayTool = path.resolve(String(a.replay || process.env.WEB_OWN_PARITY_REPLAY || path.join(os.homedir(), '.chitram-fixtures', 'work', 'replay', 'tool')));
const VM_DOWN = 'http://127.0.0.1:9'; // discard port: refused at once, loopback (allowed by noNetwork)
const SELF = 'fixture.local';

if (mode === 'own' && process.env.VERCEL !== '1') fail('own mode needs VERCEL=1 in the environment');
if (mode === 'vm' && (process.env.VERCEL || process.env.NOW_REGION)) fail('vm mode must run without VERCEL');

function isolate() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chitram-parity-'));
    const env = { TMDB_STORE_PATH: 'learning.sqlite', UPSTREAM_BASES_FILE: 'provider-heals.json', RESOLVE_CONFIG_FILE: 'resolve-config.remote.json', NETMIRROR_STATE_FILE: 'netmirror-state.json',
        PROXY_HEADER_TOKENS_FILE: 'proxy-header-tokens.json', SESSION_SECRET_FILE: 'session.secret', CAST_STORE_PATH: 'cast-jobs.json' };
    for (const [k, f] of Object.entries(env)) process.env[k] = path.join(tmp, f);
    fs.writeFileSync(process.env.SESSION_SECRET_FILE, 'f'.repeat(64));
    process.env.PUBLIC_BASE_URL = `http://${SELF}`;
    process.env.TMDB_API_KEY = 'replay';
    process.env.DEFAULT_PROVIDERS = servers.join(',');
    process.env.API_ORIGIN = VM_DOWN;
    for (const k of ['CHITRAM_SUPABASE_URL', 'CHITRAM_SUPABASE_SERVICE_ROLE_KEY', 'RESOLVE_CONFIG_URL', 'TMDB_SPARE_KEYS', 'NETMIRROR_OTP', 'FEBBOX_CLIENT_ID', 'FEBBOX_CLIENT_SECRET', 'ENGINE_SHARED_WRITE', 'PROVIDER_ENGINE_LEGACY', 'FFMPEG_PATH', 'FFPROBE_PATH']) delete process.env[k];
    process.chdir(tmp);
    return tmp;
}

// One cassette from several recordings (run (a): one aggregate over every server's recording).
function loadCassette() {
    const list = caseDirs.map((d) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(d, 'cassette.json.gz'))).toString()));
    const first = list[0];
    let seq = 0;
    const entries = [];
    for (const c of list) for (const e of c.entries) entries.push({ ...e, seq: seq++ });
    return { ...first, meta: { ...(first.meta || {}) }, entries };
}

function get(port, p) {
    return new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { host: SELF } }, (res) => {
            const parts = []; res.on('data', (c) => parts.push(c));
            res.on('end', () => { const t = Buffer.concat(parts).toString(); let body; try { body = JSON.parse(t); } catch { body = { nonJson: t.slice(0, 300) }; } resolve({ status: res.statusCode, headers: res.headers, body }); });
        });
        req.on('error', (e) => resolve({ status: 0, body: { transportError: String(e.message) } }));
        req.setTimeout(150000, () => req.destroy(new Error('route timeout 150 s'))); req.end();
    });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settleLate(cap = 15000) {
    // The VM's late tag work (lib/media/languagesLater) lands in this process after the answer.
    try {
        const late = require(path.join(code, 'lib', 'media', 'languagesLater'));
        const fn = late.settle || late.whenSettled || late.idle;
        if (typeof fn === 'function') { await Promise.race([Promise.resolve(fn.call(late)), sleep(cap)]); return; }
    } catch { /* no such module in this code */ }
    await sleep(3000);
}

async function main() {
    const tmp = isolate();
    const cassette = loadCassette();
    const meta = cassette.meta || {};
    const [, type, tmdbId, season, episode] = String(meta.case || '').split(':');
    if (!type || !tmdbId) fail(`no case in ${caseDirs[0]}/cassette.json.gz meta`);
    const { createSession } = require(path.join(replayTool, 'intercept.js'));
    const session = createSession({ cassette, served: false, codeRoot: code });
    await session.install();
    if (mode === 'own') {
        // Vercel's Node runtime ships no ffprobe/ffmpeg: a spawn of either fails with ENOENT.
        const noBinary = function execFileAbsent(file, args, options, callback) {
            const cb = [args, options, callback].find((x) => typeof x === 'function') || (() => {});
            session.stats.requests.push({ phase: session.stats.phase, kind: 'exec', method: 'EXEC', url: `${String(file).split('/').pop()} absent`, answer: null });
            const err = Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT', errno: -2, syscall: `spawn ${file}`, path: file });
            setImmediate(() => cb(err, '', ''));
            const { EventEmitter } = require('events');
            const child = new EventEmitter(); child.kill = () => true; child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
            return child;
        };
        noBinary[util.promisify.custom] = (f) => Promise.reject(Object.assign(new Error(`spawn ${f} ENOENT`), { code: 'ENOENT', stdout: '', stderr: '' }));
        childProcess.execFile = noBinary;
    }
    const env = require(path.join(code, 'lib', 'runtime', 'environment'));
    const app = require(path.join(code, 'apiServer.js'));
    require(path.join(code, 'lib', 'net', 'addressGuard'))._setAllowForTests((ip) => ip === '127.0.0.1');
    require(path.join(code, 'utils', 'config')).config.defaultProviders = servers.slice();
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    session.setSelf(port);

    const q = {}; if (season) q.season = season; if (episode) q.episode = episode;
    const withRefresh = new URLSearchParams({ refresh: '1', ...q });
    const result = { mode, case: meta.case, servers, cases: caseDirs.map((d) => path.relative(path.join(os.homedir(), '.chitram-fixtures'), d)), capabilities: env.capabilities, platform: env.platform };

    if (mode === 'vm') {
        session.stats.phase = 'first';
        result.first = await get(port, `/api/streams/${type}/${tmdbId}?${withRefresh}`);
        session.stats.phase = 'late';
        await sleep(1500); await settleLate();
        session.stats.phase = 'next';
        const plain = new URLSearchParams(q).toString();
        result.next = await get(port, `/api/streams/${type}/${tmdbId}${plain ? `?${plain}` : ''}`);
    } else {
        const own = require(path.join(code, 'lib', 'web', 'ownStreams.js'));
        const { callRoute } = require(path.join(code, 'lib', 'pipeline', 'callRoute'));
        const routes = app.locals.streamsRoutes;
        const listed = new Set(servers.map((s) => s.toLowerCase()));
        const ruleIds = own.ownServerIds();
        const logs = [];
        const backend = own.createOwnStreams({
            runOwnAggregate: ({ params, query, host, protocol, only }) => callRoute(routes.aggregate, { params, query, host, protocol }, { only }),
            runOwnProvider: ({ params, query, host, protocol }) => callRoute(routes.provider, { params, query, host, protocol }),
            fetchVm: own.createVmFetch({ origin: VM_DOWN, timeoutMs: 5000 }),
            ownIds: () => (ownPick === 'rule' ? new Set([...ruleIds].filter((id) => listed.has(id))) : listed),
            gapIds: () => own.vmGapIds(),
            sort: routes.sortStreamsCanonically,
            ownTimeoutMs: 120000,
            log: (m) => logs.push(String(m)),
        });
        session.stats.phase = 'first';
        result.first = await backend.handle({ segments: [type, tmdbId], query: { refresh: '1', ...q }, search: `?${withRefresh}`, host: SELF, protocol: 'http', headers: {} });
        delete result.first.text;
        // The viewer's full=1 follow-up when the first answer is partial
        // (web/lib/backend.js): it echoes ownSettled, and the client keeps the
        // first answer's rows for the servers the follow-up names in ownSettledKept.
        const fb = result.first && result.first.body;
        if (fb && fb.partial) {
            session.stats.phase = 'next';
            const settled = Array.isArray(fb.ownSettled) ? fb.ownSettled.join(',') : '';
            const fq = { full: '1', ...q, ...(settled ? { settled } : {}) };
            const follow = await backend.handle({ segments: [type, tmdbId], query: fq, search: `?${new URLSearchParams(fq)}`, host: SELF, protocol: 'http', headers: {} });
            const kept = new Set((follow.body && follow.body.ownSettledKept) || []);
            const prov = (r) => String((r && r.provider) || '').toLowerCase();
            const streams = [...(fb.streams || []).filter((r) => kept.has(prov(r))), ...((follow.body && follow.body.streams) || []).filter((r) => !kept.has(prov(r)))];
            result.next = { status: follow.status, body: { ...follow.body, streams } };
        }
        result.logs = logs;
        result.rule = { own: [...ruleIds], gaps: [...own.vmGapIds()] };
        if (typeof own.notOwnBecause === 'function') {
            const records = require(path.join(code, 'lib', 'providers', 'records')).all();
            result.rule.reasons = Object.fromEntries(servers.map((s) => { const r = records.find((x) => String(x.id).toLowerCase() === s.toLowerCase()); return [s, r ? own.notOwnBecause(r) : 'not an engine record']; }));
        }
    }
    const s = session.stats;
    result.net = { misses: s.misses.length, missList: s.misses.slice(0, 20), netAttempts: s.netAttempts.length, blocked: s.blocked.length, spawns: s.spawns.length, self: s.self,
        exec: s.requests.filter((r) => r.kind === 'exec').map((r) => `${r.phase} ${r.url}`) };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(result)}\n`);
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    hardExit(0);
}

main().catch((e) => { process.stderr.write(`${e && e.stack || e}\n`); hardExit(3); });
