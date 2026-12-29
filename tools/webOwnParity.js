#!/usr/bin/env node
'use strict';
// Web-own parity harness: does the web host find, per server, what the VM finds?
// Offline: every upstream answer is replayed from ~/.chitram-fixtures recordings.
//
//   node tools/webOwnParity.js [--code <repo root>] [--only a,b] [--jobs 3] [--save <dir>] [--no-run-a]
//
// Per server (the 12 web servers) two runs of tools/webOwnParityRun.js on that server's recording:
//   own  VERCEL=1 capabilities, ffprobe absent, one request through lib/web/ownStreams.js, VM unreachable
//   vm   full capabilities, the Express route: first answer, then the settled next answer
//   own  first answer, then the client's full=1 follow-up when the first is partial
// and one line: `same`, the exact diff, or `no recording`. Fields compared per row, in order:
// target url, languages (row + audio), subtitles, quality, headers (row and proxy url), order, count.
// Then run (a): one Telugu aggregate (RRR 579974) over all recordings, own servers by the record rule,
// VM unreachable: the rows the web host lists alone.
// Every run is a child process under test/helpers/noNetwork.js; nothing reaches the network.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SERVERS = ['silverline', 'gdmirror', 'showsst', 'atlantic', 'castletv', 'vidrock', 'onetouchtv', 'vidout', 'cineverse', 'hubcloud', 'vidrift', 'multimovies'];
const FIXTURES = path.join(os.homedir(), '.chitram-fixtures');
// Recordings per server, in the order tried: RRR (579974, a Telugu film) first, from the newest base set
// that holds it; then a Telugu series and an English series. The parity line uses the first recording on
// which the VM lists rows for that server (a 0-row compare proves nothing); run (a) uses the RRR ones.
const CASE_DIRS = ['engine-20261226', 'wave1', 'wave2', 'wave3-linked/base', 'wave4-castletv/cases', 'w4-showsst/cases', 'w4-multimovies/cases'];
const CASE_TITLES = ['rrr', 'dhootha-s1e1', 'breakingbad-s1e1'];
const CASE_NAMES = (s, t) => [`${s}-${t}`, `engine-20261226_${s}-${t}`, `base-${t}`, `${s}-${t}1`];

function caseServer(dir) {
    try {
        const zlib = require('zlib');
        const c = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'cassette.json.gz'))).toString());
        return String((c.meta && c.meta.case) || '').split(':')[0];
    } catch { return null; }
}

/** Every usable recording for a server, RRR first. */
function findCases(server, root = FIXTURES) {
    const out = [];
    for (const t of CASE_TITLES) {
        let hit = null;
        for (const d of CASE_DIRS) {
            for (const n of CASE_NAMES(server, t)) {
                const dir = path.join(root, d, n);
                if (fs.existsSync(path.join(dir, 'cassette.json.gz')) && caseServer(dir) === server) { hit = dir; break; }
            }
            if (hit) break;
        }
        if (hit) out.push(hit);
    }
    return out;
}
const findCase = (server, root) => findCases(server, root)[0] || null;

// ---- row facts and the diff (pure) ------------------------------------------

const sortObj = (o) => Object.fromEntries(Object.entries(o || {}).sort(([x], [y]) => x.localeCompare(y)));
function splitProxy(u) {
    try {
        const x = new URL(String(u));
        if (!x.searchParams.has('url')) return { target: String(u), headers: {} };
        let h = {}; const raw = x.searchParams.get('headers'); if (raw) { try { h = JSON.parse(raw); } catch { h = { raw }; } }
        return { target: x.searchParams.get('url'), headers: h, proxy: x.pathname };
    } catch { return { target: String(u), headers: {} }; }
}
const langsOf = (r) => [...new Set([].concat(r.languages || [], (r.audio || r.audioTracks || []).map((x) => x && (x.language || x.name)), r.language || [])
    .filter(Boolean).flatMap((x) => String(x).split('/')).map((x) => x.trim()).filter(Boolean))].sort();
const subsOf = (r) => (r.subtitles || r.captions || []).map((s) => `${s.lang || s.language || s.label || '?'}@${splitProxy(s.url || s.file || '').target}`).sort();

/** The facts a viewer relies on, per row, in served order. */
function factsOf(rows, server) {
    return (rows || []).filter((r) => String(r && r.provider || '').toLowerCase() === server).map((r) => {
        const p = splitProxy(r.directUrl || r.url);
        const headers = { ...(r.headers && typeof r.headers === 'object' ? r.headers : {}), ...p.headers };
        if (r.route && r.route.webReferrer) headers['route.webReferrer'] = r.route.webReferrer;
        const rest = {}; for (const k of Object.keys(r).sort()) if (!VOLATILE.has(k) && !FACT_KEYS.has(k)) rest[k] = r[k];
        const play = r.playRoute ? `${r.playRoute}/${r.vmProxy || '-'}` : null;
        return { play, url: p.target, langs: langsOf(r), subs: subsOf(r), quality: String(r.quality || r.resolution || ''), headers: sortObj(headers), web: (r.route && r.route.web) || (p.proxy ? `proxy ${p.proxy}` : 'direct'), rest };
    });
}
// Values that change between two runs of the same code (timings), and keys already compared as facts.
const VOLATILE = new Set(['providerTimings', 'routeMs', 'ms', 'elapsedMs', 'tookMs', 'durationMs', 'startedAt', 'at', 'generatedAt', 'fetchedAt', 'cachedAt', 'expiresAt', 'rankFacts']);
// Own-host play markers (lib/web/ownStreams.js playRouteOf): only the own path sets them; shown, not diffed.
const MARKERS = new Set(['playRoute', 'vmProxy']);
const FACT_KEYS = new Set([...MARKERS, 'url', 'directUrl', 'languages', 'audio', 'audioTracks', 'language', 'subtitles', 'captions', 'quality', 'resolution', 'headers', 'route']);
const restDiff = (x, y) => [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]));

const short = (u) => { const s = String(u); return s.length > 60 ? `${s.slice(0, 40)}...${s.slice(-16)}` : s; };
const j = (v) => JSON.stringify(v);

/** Exact differences between two fact lists (a: own, b: VM), or [] when the same. */
function diffFacts(a, b) {
    const d = [];
    if (a.length !== b.length) d.push(`rows ${a.length} vs ${b.length}`);
    const bUrls = b.map((x) => x.url); const aUrls = a.map((x) => x.url);
    const missing = b.filter((x) => !aUrls.includes(x.url)).map((x) => short(x.url));
    const extra = a.filter((x) => !bUrls.includes(x.url)).map((x) => short(x.url));
    if (missing.length) d.push(`own lacks ${missing.join(' ')}`);
    if (extra.length) d.push(`own adds ${extra.join(' ')}`);
    const common = a.filter((x) => bUrls.includes(x.url));
    const orderA = common.map((x) => x.url); const orderB = b.filter((x) => aUrls.includes(x.url)).map((x) => x.url);
    if (j(orderA) !== j(orderB)) d.push(`order differs (own ${orderA.map((u) => bUrls.indexOf(u) + 1).join(',')})`);
    for (const x of common) {
        const y = b.find((z) => z.url === x.url); const n = bUrls.indexOf(x.url) + 1;
        for (const k of ['langs', 'subs', 'quality', 'headers', 'web']) if (j(x[k]) !== j(y[k])) d.push(`row${n} ${k} ${j(x[k])} vs ${j(y[k])}`);
        const other = restDiff(x.rest || {}, y.rest || {});
        const val = (v) => { const t = v === undefined ? 'absent' : j(v); return t.length > 50 ? `${t.slice(0, 47)}...` : t; };
        for (const k of other) d.push(`row${n} ${k} ${val((x.rest || {})[k])} vs ${val((y.rest || {})[k])}`);
    }
    return groupRows(d);
}

// "row1 X; row4 X; row5 X" -> "rows 1,4,5 X": one message per distinct difference.
function groupRows(d) {
    const out = []; const at = new Map();
    for (const m of d) {
        const g = /^row(\d+) (.*)$/.exec(m);
        if (!g) { out.push(m); continue; }
        if (!at.has(g[2])) { at.set(g[2], []); out.push(at.get(g[2])); at.get(g[2]).text = g[2]; }
        at.get(g[2]).push(g[1]);
    }
    return out.map((x) => (typeof x === 'string' ? x : `${x.length > 1 ? 'rows' : 'row'} ${x.join(',')} ${x.text}`));
}

/** One table line for a server from the own and VM run results. */
function lineFor(server, own, vm) {
    const reason = own && own.rule && own.rule.reasons ? own.rule.reasons[server] : undefined;
    const tag = reason === undefined ? '' : reason ? `[gap: ${reason}] ` : '[own] ';
    if (!own || !vm) return `${server.padEnd(12)} ${tag}run failed: ${!own ? 'own' : 'vm'}`;
    const o = factsOf(own.first && own.first.body && own.first.body.streams, server);
    const f = factsOf(vm.first && vm.first.body && vm.first.body.streams, server);
    const n = factsOf(vm.next && vm.next.body && vm.next.body.streams, server);
    const oN = own.next ? factsOf(own.next.body && own.next.body.streams, server) : o;
    const dF = diffFacts(o, f); const dN = diffFacts(oN, n);
    const misses = (own.net.misses || vm.net.misses) ? ` (replay misses own ${own.net.misses}, vm ${vm.net.misses})` : '';
    const plays = [...new Set(o.map((x) => x.play).filter(Boolean))];
    const play = plays.length ? ` play ${plays.join(',')}` : '';
    if (!dF.length && !dN.length) return `${server.padEnd(12)} ${tag}same (${o.length} rows${play})${misses}`;
    const parts = [];
    if (dF.length) parts.push(`vs VM first: ${dF.join('; ')}`);
    if (dN.length && j(dN) !== j(dF)) parts.push(`vs VM settled: ${dN.join('; ')}`);
    else if (dN.length) parts[0] = `vs VM first and settled: ${dF.join('; ')}`;
    else parts.push('settled: same');
    return `${server.padEnd(12)} ${tag}${parts.join(' | ')}${play ? ` |${play}` : ''}${misses}`;
}

// ---- running ------------------------------------------------------------------

function runChild({ code, mode, cases, servers, own = 'listed', outFile, timeoutMs = 240000 }) {
    const env = { ...process.env };
    delete env.VERCEL; delete env.NOW_REGION; delete env.AWS_LAMBDA_FUNCTION_NAME;
    if (mode === 'own') env.VERCEL = '1';
    env.NET_BLOCK_LOG = `${outFile}.netblock`;
    const args = ['--require', path.join(code, 'test', 'helpers', 'noNetwork.js'), path.join(__dirname, 'webOwnParityRun.js'),
        '--mode', mode, '--cases', cases.join(','), '--servers', servers.join(','), '--own', own, '--out', outFile, '--code', code];
    return new Promise((resolve) => {
        const ch = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let err = ''; let log = '';
        ch.stdout.on('data', (b) => { log += b; }); ch.stderr.on('data', (b) => { err += b; });
        const t = setTimeout(() => ch.kill('SIGKILL'), timeoutMs);
        ch.on('close', (codeN) => {
            clearTimeout(t);
            fs.writeFileSync(`${outFile}.log`, `${log}\n--- stderr ---\n${err}`);
            let r = null; try { r = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { r = null; }
            resolve(codeN === 0 && r ? r : null);
        });
    });
}

async function pool(items, jobs, fn) {
    const res = new Array(items.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k]); } }));
    return res;
}

function runALines(r) {
    if (!r) return ['run (a): run failed'];
    const rows = (r.first && r.first.body && r.first.body.streams) || [];
    const lines = [`run (a) ${r.case}: status ${r.first.status}, x-own-streams ${r.first.headers && r.first.headers['x-own-streams']}, partial ${Boolean(r.first.body && r.first.body.partial)}, rows ${rows.length}, own by rule [${r.rule.own.join(',')}], VM ${r.logs.some((l) => /VM unusable/.test(l)) ? 'unreachable (refused)' : 'see logs'}`];
    const noVm = rows.filter((x) => /^direct/.test(String(x.playRoute || ''))).length;
    const tel = rows.filter((x) => langsOf(x).some((l) => /^(te|tel|telugu)$/i.test(l))).length;
    lines.push(`  Telugu rows ${tel}; rows that play with the VM down (playRoute direct*) ${noVm}; the rest need the VM proxy`);
    rows.forEach((x, i) => {
        const p = splitProxy(x.directUrl || x.url);
        lines.push(`  ${String(i + 1).padStart(2)}. ${String(x.provider).padEnd(11)} ${String(x.quality || '').padEnd(6)} [${langsOf(x).join('/')}] subs ${subsOf(x).length} play ${x.playRoute || (x.route && x.route.web) || 'direct'} ${short(p.target)}`);
    });
    return lines;
}

async function main() {
    const a = {}; { const v = process.argv.slice(2); for (let i = 0; i < v.length; i++) if (v[i].startsWith('--')) a[v[i].slice(2)] = v[i + 1] && !v[i + 1].startsWith('--') ? v[++i] : true; }
    const code = path.resolve(String(a.code || path.join(__dirname, '..')));
    const only = a.only ? String(a.only).split(',') : SERVERS;
    const jobs = Number(a.jobs) || 3;
    const save = path.resolve(String(a.save || fs.mkdtempSync(path.join(os.tmpdir(), 'web-own-parity-'))));
    fs.mkdirSync(save, { recursive: true });
    const t0 = Date.now();
    const plan = only.map((s) => ({ server: s, dirs: findCases(s) }));
    const vmRows = (r, s) => (r ? ['first', 'next'].reduce((n, k) => n + factsOf(r[k] && r[k].body && r[k].body.streams, s).length, 0) : 0);
    const by = {};
    // Round k: each server still without VM rows tries its k-th recording.
    for (let k = 0; k < CASE_TITLES.length; k++) {
        const todo = plan.filter((p) => p.dirs[k] && (k === 0 || (by[p.server] && !vmRows(by[p.server].vm, p.server))));
        if (!todo.length) break;
        const tasks = []; for (const p of todo) for (const mode of ['own', 'vm']) tasks.push({ server: p.server, dir: p.dirs[k], mode });
        const results = await pool(tasks, jobs, (t) => runChild({ code, mode: t.mode, cases: [t.dir], servers: [t.server], outFile: path.join(save, `${t.server}.${k}.${t.mode}.json`) }));
        tasks.forEach((t, i) => { const b = by[t.server] && by[t.server].k === k ? by[t.server] : (by[t.server] = { k, dir: t.dir, tried: [...((by[t.server] && by[t.server].tried) || []), path.basename(t.dir)] }); b[t.mode] = results[i]; });
    }
    console.log(`web-own parity, code ${code}, recordings ${FIXTURES}`);
    for (const p of plan) {
        if (!p.dirs.length) { console.log(`${p.server.padEnd(12)} no recording`); continue; }
        const b = by[p.server];
        const earlier = b.tried.length > 1 ? ` (0 VM rows on ${b.tried.slice(0, -1).join(', ')})` : '';
        console.log(`${lineFor(p.server, b.own, b.vm)}   <- ${path.relative(FIXTURES, b.dir)}${earlier}`);
    }
    if (!a['no-run-a']) {
        const withRec = plan.filter((p) => p.dirs[0] && path.basename(p.dirs[0]).includes('rrr'));
        const r = await runChild({ code, mode: 'own', own: 'rule', cases: withRec.map((p) => p.dirs[0]), servers: withRec.map((p) => p.server), outFile: path.join(save, 'run-a.own.json') });
        for (const l of runALines(r)) console.log(l);
    }
    const netblock = fs.readdirSync(save).filter((f) => f.endsWith('.netblock')).map((f) => fs.readFileSync(path.join(save, f), 'utf8')).join('');
    console.log(`network refused by noNetwork: ${netblock.trim() ? netblock.trim().split('\n').length : 0} attempts; outputs ${save}; ${Math.round((Date.now() - t0) / 1000)} s`);
}

if (require.main === module) main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

module.exports = { SERVERS, findCase, findCases, factsOf, diffFacts, groupRows, lineFor, splitProxy, langsOf };
