'use strict';
// Every admin provider test (a draft or the saved record) runs in a short-lived
// child process of its own (review 2026-12-26, findings 1, 2, 4 and 8).
//
// WHY: provider modules keep state in module memory and write heals as they
// run: hubcloud stores a proven redirect as a live heal, upstreamBase.getBase
// records the seed it was asked for, multimovies clears its server state when
// its addresses change, nexus keeps a learned root. A draft run in the server
// process changed the live provider through all of them. A context flag
// (AsyncLocalStorage) cannot reach module memory, so the run gets a process.
//
// The child gets, as one IPC message (never in its arguments):
//   the effective record, the test title, the admin rows with the draft row
//   in place of the live one, the live heals and the remote and cloud config.
// It runs with a throwaway store, heal file and token file in a temp folder,
// no Supabase credentials and no remote config URL, so nothing it does can
// reach the live server state. It sends back only the test result. Its output
// is discarded (no secrets in logs). One test at a time; a hard time limit
// kills it (SIGKILL) and a heap cap bounds its memory.

const fs = require('fs');
const os = require('os');
const path = require('path');

const TIME_LIMIT_MS = 150000; // adminTest: resolve 30 s + up to five 10 s steps, plus start-up
const HEAP_MB = 256;
const DROP_ENV = /SUPABASE|^RESOLVE_CONFIG_URL$/;

let forTests = { preload: null, env: {}, output: 'ignore' };
/** Test seam (code only, never config or env): a preload module, extra env, output. */
function _setForTests(o) { forTests = { preload: null, env: {}, output: 'ignore', ...(o || {}) }; }

// ---- parent ------------------------------------------------------------------
let chain = Promise.resolve();
let last = null;

/** The admin test of `record`, run in a child process. Same result shape as adminTest.runTest. */
function runInChild(record, title, row) {
    const job = chain.then(() => spawnOne(record, title, row));
    chain = job.catch(() => {});
    return job;
}

function input(record, title, row) {
    const records = require('./records');
    const config = require('../selfheal/config');
    const rows = records.overlayRows().filter((r) => r.id !== record.id);
    if (row) rows.push(row);
    let heals = {};
    try { heals = require('../../utils/upstreamBase').document(); } catch { heals = {}; }
    return { record, title: title || {}, rows, heals, layers: config.shared.layers() };
}

function failed(record, title, why) {
    return require('./adminTest').runTest(record, title, { run: () => { throw new Error(why); } });
}

async function spawnOne(record, title, row) {
    const { fork } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-test-'));
    const msg = input(record, title, row);
    fs.writeFileSync(path.join(dir, 'heals.json'), JSON.stringify(msg.heals));
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!DROP_ENV.test(k)) env[k] = v;
    Object.assign(env, {
        TMDB_STORE_PATH: path.join(dir, 'store.sqlite'),
        UPSTREAM_BASES_FILE: path.join(dir, 'heals.json'),
        RESOLVE_CONFIG_FILE: path.join(dir, 'resolve-config.remote.json'),
        PROXY_HEADER_TOKENS_FILE: path.join(dir, 'header-tokens.json'),
        NETMIRROR_STATE_FILE: path.join(dir, 'netmirror.json'),
        CAST_STORE_PATH: path.join(dir, 'cast.json'),
        ...forTests.env,
    });
    const execArgv = [`--max-old-space-size=${HEAP_MB}`, ...(forTests.preload ? ['--require', forTests.preload] : [])];
    const t0 = Date.now();
    const child = fork(__filename, [], { env, execArgv, stdio: ['ignore', forTests.output, forTests.output, 'ipc'], serialization: 'json' });
    let timer;
    const outcome = await new Promise((resolve) => {
        let done = false;
        const end = (v) => { if (!done) { done = true; resolve(v); } };
        timer = setTimeout(() => { child.kill('SIGKILL'); end({ error: `the test process passed its ${TIME_LIMIT_MS / 1000} s limit and was stopped` }); }, TIME_LIMIT_MS);
        child.on('message', (m) => end(m && typeof m === 'object' ? m : { error: 'the test process answered nothing usable' }));
        child.on('error', (e) => end({ error: `the test process could not start: ${e.code || 'error'}` }));
        child.on('exit', (code, signal) => end({ error: `the test process ended early (${signal || `exit ${code}`})` }));
        child.send(msg);
    });
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
    const hash = require('./adminTest').contentHash(record);
    last = { id: record.id, ms: Date.now() - t0, maxRssMb: outcome.cost ? Math.round(outcome.cost.maxRssKb / 1024) : null, error: outcome.error || null };
    console.log(`[admin] provider test ${record.id}: child ${last.ms} ms, peak ${last.maxRssMb === null ? '?' : last.maxRssMb} MB${last.error ? ', failed to run' : ''}`);
    const r = outcome.result;
    if (!outcome.error && r && typeof r === 'object' && r.contentHash === hash && typeof r.passed === 'boolean' && Array.isArray(r.steps)) return r;
    return failed(record, title, outcome.error || 'the test process sent a result for other content');
}

/** The cost of the last child run: { id, ms, maxRssMb, error }. */
function lastRun() { return last; }

// ---- child -------------------------------------------------------------------
/** The test itself: the record's own code or type, guarded fetches, the shared TMDB lookups. */
function runHere(record, title) {
    const registry = require('../../providers/registry');
    const records = require('./records');
    const safe = require('./safeFetch');
    const tagged = require('../media/taggedHlsRow');
    const custom = !records.isShipped(record.id);
    const httpsOnly = custom;
    const run = async (t) => {
        if (custom) return registry.customResolver(record, { trial: true }).legacy(t.tmdbId, t.type, t.season || null, t.episode || null);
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
    process.once('message', async (m) => {
        let reply;
        try {
            require('./records').setOverlay(m.rows || []);
            const config = require('../selfheal/config');
            config.shared._setRemote((m.layers && m.layers.remote) || null);
            if (m.layers && m.layers.cloud) config.shared.setCloud(m.layers.cloud);
            const result = await runHere(m.record, m.title);
            reply = { result };
        } catch (e) {
            reply = { error: `the test process failed: ${require('./adminTest').scrub(e && e.message)}` };
        }
        reply.cost = { maxRssKb: process.resourceUsage().maxRSS };
        process.send(reply, () => process.exit(0));
    });
}

if (require.main === module && typeof process.send === 'function') childMain();

module.exports = { runInChild, lastRun, TIME_LIMIT_MS, HEAP_MB, _setForTests, _runHere: runHere };
