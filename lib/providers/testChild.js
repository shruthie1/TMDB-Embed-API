'use strict';
// Every admin provider test (a draft or the saved record) runs in a short-lived
// child process of its own (review 2026-12-26, findings 1, 2, 4 and 8).
//
// WHY: provider modules keep state in module memory and write heals as they
// run: hubcloud stores a proven redirect as a live heal, upstreamBase.getBase
// records the seed it was asked for, multimovies clears its server state when
// its addresses change. A draft run in the server
// process changed the live provider through all of them. A context flag
// (AsyncLocalStorage) cannot reach module memory, so the run gets a process.
//
// The child gets, as one IPC message (never in its arguments):
//   the effective record, the test title, the admin rows with the draft row
//   in place of the live one, the live heals and the remote and cloud config.
// It runs with a throwaway store, heal file, token file and sample folder in
// a temp folder, and only the environment variables the providers read (no
// admin, Supabase, session or token values), so nothing it does can reach the
// live server state. It sends back only the test result and the rate limits it
// ends with (lib/providers/throttles.js). Its output is discarded (no secrets
// in logs). One test at a time, at most MAX_WAITING more in line; a client
// that hangs up cancels its test; a hard time limit kills it (SIGKILL) and a
// heap cap bounds its memory. A folder left by a killed server is removed at
// the next start.

const fs = require('fs');
const os = require('os');
const path = require('path');

const TIME_LIMIT_MS = 150000; // adminTest: resolve 30 s + up to five 10 s steps, plus start-up
const HEAP_MB = 256;
const MAX_WAITING = 3;
const PREFIX = 'provider-test-';
// The environment names provider code reads (test/providerAdminIsolation.test.js
// fails when code reads a name that is in neither this list nor its deny list).
const KEEP_ENV = new RegExp('^(PATH|HOME|TMPDIR|TEMP|TMP|TZ|LANG|LC_ALL|NODE_ENV|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR'
    + '|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|TMDB_API_KEYS?|TMDB_V3_KEY|PREFERRED_AUDIO_LANGUAGE|PORT|API_PORT|PUBLIC_BASE_URL'
    + '|FFPROBE_PATH|FFMPEG_PATH|MIN_QUALITIES|EXCLUDE_CODECS|DEFAULT_REGION|NOW_REGION|DEFAULT_PROVIDERS|ENABLE_PROXY'
    + '|DISABLE_CACHE|VERCEL|KUBERNETES_SERVICE_HOST|DOCKER_CONTAINER|AWS_LAMBDA_FUNCTION_NAME'
    + '|ENABLE_[A-Z0-9]+_PROVIDER|PROVIDER_(DEADLINE_MS|PROBATION_MS|ENGINE_LEGACY|BREAKER_THRESHOLD|BREAKER_COOLDOWN_MS|CHECK_TMDB_ID)'
    + '|(NETMIRROR|NEWTV|VIDRIFT|SHOWSST|VIDOUT|VAPLAYER|VIDROCK|MAPPLE|UPSTREAM|STREAM_HEADERS|SEGMENT_VERIFY'
    + '|PROBE|MP4_PROBE|DOH|DEAD_HOST|CASTLE_DEMUX|AUDIO_MERGE|HYBRID|LANG_LATER)_[A-Z0-9_]+)$');

let forTests = { preload: null, env: {}, output: 'ignore' };
/** Test seam (code only, never config or env): a preload module, extra env, output. */
function _setForTests(o) { forTests = { preload: null, env: {}, output: 'ignore', ...(o || {}) }; }

// ---- parent ------------------------------------------------------------------
const refuse = (status, error, message) => Object.assign(new Error(error), { status, error, message });
const cancelled = () => refuse(499, 'TEST_CANCELLED', 'the client hung up: the test was stopped');
let running = false;
const waiting = [];
let last = null;

/**
 * The admin test of `record`, run in a child process. Same result shape as
 * adminTest.runTest. `signal` aborts when the client hangs up: a waiting test
 * leaves the line, a running one is killed. Throws { status, error, message }
 * when the line is full, the provider is held off, or the test was cancelled.
 */
function runInChild(record, title, row, { signal, deadline } = {}) {
    if (signal && signal.aborted) return Promise.reject(cancelled());
    if (running && waiting.length >= MAX_WAITING) {
        return Promise.reject(refuse(503, 'TEST_QUEUE_FULL', `${MAX_WAITING} tests are already waiting for the one running; try again when it ends`));
    }
    return new Promise((resolve, reject) => {
        const job = () => spawnOne(record, title, row, signal, deadline).then(resolve, reject).finally(next);
        if (signal) {
            signal.addEventListener('abort', () => {
                const i = waiting.indexOf(job);
                if (i >= 0) { waiting.splice(i, 1); reject(cancelled()); }
            }, { once: true });
        }
        waiting.push(job);
        if (!running) next();
    });
}
function next() {
    running = waiting.length > 0;
    if (running) waiting.shift()();
}

function input(record, title, row) {
    const records = require('./records');
    const config = require('../selfheal/config');
    const rows = records.overlayRows().filter((r) => r.id !== record.id);
    if (row) rows.push(row);
    let heals = {};
    try { heals = require('../../utils/upstreamBase').document(); } catch { heals = {}; }
    return { record, title: title || {}, rows, heals, layers: config.shared.layers(), throttles: require('./throttles').snapshot() };
}

/** env PROVIDER_SECRET_<REF> for each ref in the record's source.secrets that the record owns (fix brief R5). */
function secretEnvNames(record) {
    const secrets = record && record.source && record.source.secrets;
    if (!secrets || typeof secrets !== 'object') return [];
    const { ownsSecretRef, secretRefOf } = require('../../providers/types/jsonSourceRequestsCheck');
    return Object.values(secrets).map(secretRefOf).filter((ref) => typeof ref === 'string' && /^[A-Z][A-Z0-9_]{2,39}$/.test(ref) && ownsSecretRef(record.id, ref))
        .map((ref) => `PROVIDER_SECRET_${ref}`);
}

function failed(record, title, why) {
    return require('./adminTest').runTest(record, title, { run: () => { throw new Error(why); } });
}

async function spawnOne(record, title, row, signal, deadline) {
    if (signal && signal.aborted) throw cancelled();
    // The call's deadline (admin runAndKeep, fix brief M2): never more than TIME_LIMIT_MS from now.
    const limitMs = Math.max(0, Math.min(TIME_LIMIT_MS, Number.isFinite(deadline) ? deadline - Date.now() : TIME_LIMIT_MS));
    if (limitMs === 0) return failed(record, title, `the admin call passed its ${TIME_LIMIT_MS / 1000} s limit before this test started`);
    const until = require('./throttles').blockedUntil(record.id);
    if (until) {
        throw refuse(429, 'PROVIDER_HELD_OFF', `the live server holds ${record.id} off after its site's rate limit until ${new Date(until).toISOString()}; `
            + 'a test now would ask the site again, so it was not run');
    }
    const { fork } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
    fs.writeFileSync(path.join(dir, OWNER), String(process.pid));
    const msg = { ...input(record, title, row), dir, envNames: null };
    fs.writeFileSync(path.join(dir, 'heals.json'), JSON.stringify(msg.heals));
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (KEEP_ENV.test(k)) env[k] = v;
    // The secrets this record names, and no other (docs/provider-engine-spec.md 2.7, review B2).
    for (const k of secretEnvNames(record)) if (typeof process.env[k] === 'string') env[k] = process.env[k];
    Object.assign(env, {
        TMDB_STORE_PATH: path.join(dir, 'store.sqlite'),
        UPSTREAM_BASES_FILE: path.join(dir, 'heals.json'),
        RESOLVE_CONFIG_FILE: path.join(dir, 'resolve-config.remote.json'),
        PROXY_HEADER_TOKENS_FILE: path.join(dir, 'header-tokens.json'),
        NETMIRROR_STATE_FILE: path.join(dir, 'netmirror.json'),
        CAST_STORE_PATH: path.join(dir, 'cast.json'),
        ...forTests.env,
    });
    msg.envNames = Object.keys(env);
    const execArgv = [`--max-old-space-size=${HEAP_MB}`, ...(forTests.preload ? ['--require', forTests.preload] : [])];
    const t0 = Date.now();
    const child = fork(__filename, [], { env, execArgv, stdio: ['ignore', forTests.output, forTests.output, 'ipc'], serialization: 'json' });
    let timer;
    const outcome = await new Promise((resolve) => {
        let done = false;
        const end = (v) => { if (!done) { done = true; resolve(v); } };
        timer = setTimeout(() => { child.kill('SIGKILL'); end({ error: `the test process passed its ${Math.round(limitMs / 1000)} s limit and was stopped` }); }, limitMs);
        child.on('message', (m) => end(m && typeof m === 'object' ? m : { error: 'the test process answered nothing usable' }));
        child.on('error', (e) => end({ error: `the test process could not start: ${e.code || 'error'}` }));
        child.on('exit', (code, sig) => end({ error: `the test process ended early (${sig || `exit ${code}`})` }));
        if (signal) signal.addEventListener('abort', () => { child.kill('SIGKILL'); end({ cancelled: true }); }, { once: true });
        child.send(msg);
    });
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
    if (outcome.throttles) require('./throttles').absorb(outcome.throttles);
    if (outcome.cancelled) throw cancelled();
    const hash = require('./adminTest').contentHash(record);
    last = { id: record.id, ms: Date.now() - t0, maxRssMb: outcome.cost ? Math.round(outcome.cost.maxRssKb / 1024) : null, error: outcome.error || null };
    console.log(`[admin] provider test ${record.id}: child ${last.ms} ms, peak ${last.maxRssMb === null ? '?' : last.maxRssMb} MB${last.error ? ', failed to run' : ''}`);
    const r = outcome.result;
    if (!outcome.error && r && typeof r === 'object' && r.contentHash === hash && typeof r.passed === 'boolean' && Array.isArray(r.steps)) return r;
    return failed(record, title, outcome.error || 'the test process sent a result for other content');
}

// A server killed mid-test leaves its folder: removed at the next start. Only
// folders with this prefix and an owner file naming a process that is gone.
const OWNER = '.owner';
function sweep() {
    let names = [];
    try { names = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(PREFIX)); } catch { return; }
    for (const n of names) {
        const dir = path.join(os.tmpdir(), n);
        let pid;
        try { pid = Number(fs.readFileSync(path.join(dir, OWNER), 'utf8')); } catch { continue; }
        if (!Number.isInteger(pid) || pid <= 0 || alive(pid)) continue;
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
function alive(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** The cost of the last child run: { id, ms, maxRssMb, error }. */
function lastRun() { return last; }

// ---- child -------------------------------------------------------------------
/** The test itself: the record's own code or type, guarded fetches, the shared TMDB lookups. */
function runHere(record, title) {
    const registry = require('../../providers/registry');
    const records = require('./records');
    const safe = require('./safeFetch');
    const tagged = require('../media/masterRow');
    const custom = !records.isShipped(record.id);
    const httpsOnly = custom;
    const run = async (t) => {
        if (custom) return registry.customResolver(record, { trial: true }).resolveTitle(t.tmdbId, t.type, t.season || null, t.episode || null);
        const info = registry.providerInfo(record.id);
        const module = info && registry.loadProvider(info.file);
        if (!module) throw new Error(`${record.id}: no code loaded`);
        return registry.runEngine(info, module, { type: t.type, tmdbId: t.tmdbId, season: t.season || null, episode: t.episode || null });
    };
    return require('./adminTest').runTest(record, title, {
        run,
        fetchText: (url, headers, ms) => safe.fetchText(url, headers, ms, { httpsOnly }),
        fetchBytes: (url, headers, ms, max) => safe.fetchBytes(url, headers, ms, max, { httpsOnly }),
        runtimeMinutes: (tmdbId) => require('../selfheal/proof').runtimeMinutes(tmdbId),
        runtimeCheck: tagged.runtimeCheck,
    });
}

function childMain() {
    // utils/config.js loads the repo .env (dotenv). The parent passed every
    // value the providers need; the .env would add the admin, Supabase and
    // session values back, so in the child it loads nothing.
    const dotenv = require.resolve('dotenv');
    require.cache[dotenv] = { id: dotenv, filename: dotenv, loaded: true, exports: { config: () => ({ parsed: {} }) } };
    process.once('message', async (m) => {
        let reply;
        try {
            const keep = new Set(m.envNames || []);
            for (const k of Object.keys(process.env)) if (!keep.has(k)) delete process.env[k];
            require('./records').setOverlay(m.rows || []);
            require('../mmhub/page').setSampleHome(path.join(m.dir, 'mm-samples'));
            require('./throttles').absorb(m.throttles);
            const config = require('../selfheal/config');
            config.shared._setRemote((m.layers && m.layers.remote) || null);
            if (m.layers && m.layers.cloud) config.shared.setCloud(m.layers.cloud);
            const result = await runHere(m.record, m.title);
            reply = { result };
        } catch (e) {
            reply = { error: `the test process failed: ${require('./adminTest').scrub(e && e.message)}` };
        }
        try { reply.throttles = require('./throttles').snapshot(); } catch { /* none */ }
        reply.cost = { maxRssKb: process.resourceUsage().maxRSS };
        process.send(reply, () => process.exit(0));
    });
}

if (require.main === module && typeof process.send === 'function') childMain();
else sweep();

module.exports = { runInChild, lastRun, TIME_LIMIT_MS, HEAP_MB, MAX_WAITING, KEEP_ENV, _setForTests, _sweep: sweep, _secretEnvNames: secretEnvNames };
