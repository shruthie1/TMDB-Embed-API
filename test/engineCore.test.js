'use strict';
// Review F5 (2026-12-29): the web host loads the streams engine without
// apiServer's side effects. lib/pipeline/engineCore.js holds the engine state
// (caches, provider runs, ranking, the streams routes); apiServer.js and the
// web host (lib/web/ownHost.js) both use it, so there is one engine.
// Loading it must leave process.exit and console alone, build no Express app
// and start no timer. Each probe runs in a fresh child process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');

function probe(body) {
    const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-core-')), 'store.sqlite');
    const script = `
const realExit = process.exit;
const realLog = console.log, realWarn = console.warn, realError = console.error;
const intervals = []; const timeouts = [];
const si = global.setInterval, st = global.setTimeout;
global.setInterval = function (...a) { const h = si.apply(this, a); intervals.push({ h, where: new Error().stack.split('\\n')[2] }); return h; };
global.setTimeout = function (...a) { const h = st.apply(this, a); timeouts.push({ h, where: new Error().stack.split('\\n')[2] }); return h; };
const out = {};
${body}
global.setInterval = si; global.setTimeout = st;
st(() => {
  out.exitReplaced = process.exit !== realExit;
  out.consolePatched = console.log !== realLog || console.warn !== realWarn || console.error !== realError;
  // Where each load-time interval was started, and the ones that would hold the process open.
  out.intervals = intervals.map((t) => t.where.trim().replace(/^at (Object\\.<anonymous> )?\\(?/, '').replace(process.cwd() + '/', '').replace(/:\\d+\\)?$/, ''));
  out.refIntervals = intervals.filter((t) => t.h.hasRef()).map((t) => t.where);
  out.pendingTimeouts = timeouts.filter((t) => !t.h._destroyed && t.h.hasRef()).map((t) => t.where);
  out.apiServerLoaded = Object.keys(require.cache).some((k) => k.endsWith('/apiServer.js'));
  out.expressLoaded = Object.keys(require.cache).some((k) => /node_modules\\/express\\//.test(k));
  process.stdout.write('PROBE' + JSON.stringify(out) + '\\n');
  realExit(0);
}, 100);
`;
    const r = spawnSync(process.execPath, ['--require', path.join(ROOT, 'test/helpers/noNetwork.js'), '-e', script], {
        cwd: ROOT, encoding: 'utf8', timeout: 60000,
        env: { ...process.env, TMDB_STORE_PATH: store, NODE_TEST_CONTEXT: '' },
    });
    const line = String(r.stdout).split('\n').find((l) => l.startsWith('PROBE'));
    assert.ok(line, `probe gave no result: status=${r.status}\n${String(r.stderr).slice(-2000)}`);
    return JSON.parse(line.slice(5));
}

// Shared modules the engine needs (proxy/proxyServer.js, lib/media/*,
// utils/castleDemux.js) start unref'd cache-prune and log intervals at module
// level, on any host, since before this split. They never hold the process
// open. The engine and the web host binding start none of their own, and no
// load-time timer may hold the process open.
const OWN_FILES = /lib\/pipeline\/engineCore\.js|lib\/web\/ownHost\.js|lib\/web\/hostConfig\.js|apiServer\.js/;
function assertTimers(p) {
    assert.deepEqual(p.intervals.filter((w) => OWN_FILES.test(w)), [], 'the engine or the web host started an interval on load');
    assert.deepEqual(p.refIntervals, [], 'an interval started on load holds the process open');
    assert.deepEqual(p.pendingTimeouts, [], 'a timeout started on load holds the process open');
}

test('loading the engine leaves process.exit and console alone, builds no Express app, starts no timer', () => {
    const p = probe(`
const engine = require('./lib/pipeline/engineCore');
out.hasRoutes = typeof engine.streamsRoutes.aggregate === 'function' && typeof engine.streamsRoutes.provider === 'function';
out.hasSort = typeof engine.streamsRoutes.sortStreamsCanonically === 'function';
`);
    assert.equal(p.hasRoutes, true);
    assert.equal(p.hasSort, true);
    assert.equal(p.exitReplaced, false, 'process.exit replaced');
    assert.equal(p.consolePatched, false, 'console patched');
    assert.equal(p.expressLoaded, false, 'express loaded');
    assert.equal(p.apiServerLoaded, false, 'apiServer loaded');
    assertTimers(p);
});

test('the web host binding (forWebHost) never loads apiServer', () => {
    const p = probe(`
const b = require('./lib/web/ownHost').forWebHost({ apiOrigin: 'http://127.0.0.1:9' });
out.hasHandle = typeof b.handle === 'function';
`);
    assert.equal(p.hasHandle, true);
    assert.equal(p.apiServerLoaded, false, 'apiServer loaded by the web host');
    assert.equal(p.exitReplaced, false, 'process.exit replaced');
    assert.equal(p.consolePatched, false, 'console patched');
    assert.equal(p.expressLoaded, false, 'express loaded');
    assertTimers(p);
});

test('apiServer serves the same engine instance (one engine, nothing copied)', () => {
    const p = probe(`
const app = require('./apiServer');
const engine = require('./lib/pipeline/engineCore');
out.same = app.locals.streamsRoutes === engine.streamsRoutes;
`);
    assert.equal(p.same, true);
});

test('the prune timer starts only when asked, once, and never holds the process', () => {
    const engine = require('../lib/pipeline/engineCore');
    const a = engine.startPrune();
    const b = engine.startPrune();
    assert.equal(a, b);
    assert.equal(typeof a.hasRef === 'function' ? a.hasRef() : false, false);
});
