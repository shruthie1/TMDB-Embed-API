'use strict';
// Review F9 and L7: what a WEB_OWN_STREAMS=1 build packs into the /api/streams function.
// Private files are never packed, by build config (web/next.config.mjs streamsTracing,
// outputFileTracingExcludes), not by a manual step. There is no root .vercelignore: the Vercel CLI
// reads only the upload folder's file, which is the repo root for both the root project
// (tmdb-embed-api, the rollback) and the web project, so it could never be web-only (recheck N2).
// Private: .env*, utils/user-config.json, user-config.json, utils/auth-users.json,
// lib/providers/private-config.json, data/, session.secret, ADMIN_PASSWORD, and the code
// files of every record with source.privateFields (providers/<id>.js, providers/legacy/<id>.js:
// they hold the "this server only" value). Root devDependencies are never packed (L7).
//
// Fast part (always): the config's includes and excludes applied the way Next 14 applies them
// (collect-build-traces.js: node-glob from web/, picomatch on absolute paths), on a fake tree.
// Build part (WEB_TRACE_BUILD=1, about 2 min, one web build at a time): a real switch-on build
// with fake private files planted in the repo, then the route's .nft.json is read. The fakes
// are removed afterwards; an existing file is never touched.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const MARK = 'W3-TRACE-PLANT-7f3c';

async function configModule() {
    return import(pathToFileURL(path.join(WEB, 'next.config.mjs')).href + `?t=${Date.now()}`);
}

// Next 14.2's own include/exclude step, run on any web dir.
function applyTracing(webDir, { includes, excludes }) {
    const glob = require(path.join(WEB, 'node_modules/next/dist/compiled/glob'));
    const picomatch = require(path.join(WEB, 'node_modules/next/dist/compiled/picomatch'));
    const files = new Set();
    for (const g of includes) for (const f of glob.sync(g, { cwd: webDir, nodir: true, dot: true })) files.add(path.join(webDir, f));
    const isMatch = picomatch(excludes.map((e) => path.join(webDir, e)), { dot: true, contains: true });
    return [...files].filter((f) => !isMatch(f)).map((f) => path.relative(path.dirname(webDir), f));
}

// Ids of records with source.privateFields in a records.json ({ providers: [...] }).
function keyedIds(root) {
    const recs = JSON.parse(fs.readFileSync(path.join(root, 'lib/providers/records.json'), 'utf8'));
    return (recs.providers || []).filter((r) => r && r.source && Array.isArray(r.source.privateFields) && r.source.privateFields.length).map((r) => r.id);
}

const PRIVATE_RE = /(^|\/)\.env[^/]*$|^utils\/user-config\.json$|^user-config\.json$|^utils\/auth-users\.json$|^lib\/providers\/private-config\.json$|^data\/|(^|\/)session\.secret$|^ADMIN_PASSWORD$/;

function fakeTree() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-trace-'));
    const put = (rel, body = `// ${MARK}\n`) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
    put('package.json', JSON.stringify({ dependencies: { alpha: '1' }, devDependencies: { linty: '1' } }));
    put('node_modules/alpha/package.json', JSON.stringify({ name: 'alpha', dependencies: { beta: '1' }, optionalDependencies: { gone: '1' } }));
    put('node_modules/alpha/index.js');
    put('node_modules/alpha/node_modules/beta/package.json', JSON.stringify({ name: 'beta', dependencies: { gamma: '1' } }));
    put('node_modules/alpha/node_modules/beta/index.js');
    put('node_modules/gamma/package.json', JSON.stringify({ name: 'gamma' }));
    put('node_modules/gamma/build/Release/x.node');
    put('node_modules/linty/package.json', JSON.stringify({ name: 'linty' }));
    put('node_modules/linty/index.js');
    put('apiServer.js');
    put('lib/web/ownHost.js');
    put('lib/pipeline/engineCore.js');
    put('lib/providers/records.json', JSON.stringify({ providers: [{ id: 'keyed', type: 'json-source', source: { privateFields: ['signKey'] } }, { id: 'plain', type: 'json-source', source: {} }] }));
    put('lib/providers/private-config.json', `{"keyed":{"signKey":"${MARK}"}}`);
    put('providers/plain.js');
    put('providers/keyed.js');
    put('providers/legacy/keyed.js');
    put('providers/legacy/plain.js');
    put('proxy/proxyServer.js');
    put('routes/resolve-config.json', '{}');
    put('utils/config.js');
    put('utils/user-config.json', `{"k":"${MARK}"}`);
    put('utils/user-config.example.json', '{}');
    put('utils/auth-users.json', `{"k":"${MARK}"}`);
    put('user-config.json', `{"k":"${MARK}"}`);
    put('.env', `X=${MARK}`);
    put('.env.production.local', `X=${MARK}`);
    put('lib/.env', `X=${MARK}`);
    put('data/learning.sqlite', MARK);
    put('data/session.secret', MARK);
    put('session.secret', MARK);
    put('ADMIN_PASSWORD', MARK);
    put('web/package.json', '{}');
    return root;
}

test('switch on: the streams route packs the engine and production deps, no private file, no devDependency', async () => {
    const { streamsTracing } = await configModule();
    assert.equal(typeof streamsTracing, 'function', 'next.config.mjs exports streamsTracing(root)');
    const root = fakeTree();
    try {
        const files = applyTracing(path.join(root, 'web'), streamsTracing(root));
        for (const want of ['lib/web/ownHost.js', 'lib/pipeline/engineCore.js', 'providers/plain.js', 'providers/legacy/plain.js',
            'lib/providers/records.json', 'routes/resolve-config.json', 'proxy/proxyServer.js', 'utils/config.js', 'package.json',
            'node_modules/alpha/index.js', 'node_modules/alpha/node_modules/beta/index.js', 'node_modules/gamma/build/Release/x.node']) {
            assert.ok(files.includes(want), `${want} packed`);
        }
        const bad = files.filter((f) => PRIVATE_RE.test(f) || /^providers\/(legacy\/)?keyed\.js$/.test(f) || f.startsWith('node_modules/linty/'));
        assert.deepEqual(bad, [], 'private files or devDependencies packed');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the real config names every record with a private field, and the switch-off config packs nothing extra', async () => {
    const { streamsTracing } = await configModule();
    const ids = keyedIds(ROOT);
    assert.ok(ids.length >= 1, 'at least one record has a private field');
    const { excludes } = streamsTracing(ROOT);
    for (const id of ids) {
        assert.ok(excludes.includes(`../providers/${id}.js`), `${id} code file excluded`);
        assert.ok(excludes.includes(`../providers/legacy/${id}.js`), `${id} kept file excluded`);
    }
    const prev = process.env.WEB_OWN_STREAMS;
    delete process.env.WEB_OWN_STREAMS;
    try {
        const off = (await configModule()).default;
        assert.equal(off.experimental, undefined, 'switch off: no tracing settings');
    } finally { if (prev !== undefined) process.env.WEB_OWN_STREAMS = prev; }
});

test('no root .vercelignore: the root project uploads what it did at 7647b6b (recheck N2)', () => {
    assert.equal(fs.existsSync(path.join(ROOT, '.vercelignore')), false, 'root .vercelignore would also drop files from tmdb-embed-api');
});

// Real build. Plants fakes in the repo only where no file exists, removes them in finally.
test('real switch-on build: the route .nft.json holds no private file and no planted value', { skip: process.env.WEB_TRACE_BUILD !== '1' && 'set WEB_TRACE_BUILD=1 (one Next build, about 2 min)', timeout: 600000 }, () => {
    const plant = ['utils/user-config.json', 'user-config.json', 'utils/auth-users.json', 'lib/providers/private-config.json', 'data/session.secret',
        'session.secret', 'ADMIN_PASSWORD', '.env.production.local', 'lib/.env', 'providers/.env'];
    const planted = [];
    const dist = '.next-trace-test';
    try {
        for (const rel of plant) {
            const p = path.join(ROOT, rel);
            if (fs.existsSync(p)) continue;
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, rel.endsWith('.json') ? `{"__trace":"${MARK}"}` : `${MARK}-${'x'.repeat(48)}\n`);
            planted.push(p);
        }
        const env = { ...process.env, WEB_OWN_STREAMS: '1', NEXT_DIST_DIR: dist, NEXT_TELEMETRY_DISABLED: '1' };
        delete env.NODE_TEST_CONTEXT;
        try {
            execFileSync(process.execPath, [path.join(WEB, 'node_modules/next/dist/bin/next'), 'build'], { cwd: WEB, stdio: 'pipe', timeout: 590000, env });
        } catch (e) { assert.fail(`next build failed: ${String(e.stdout || '').slice(-800)}${String(e.stderr || '').slice(-800)}`); }
        const nft = path.join(WEB, dist, 'server/app/api/streams/[...path]/route.js.nft.json');
        const pageDir = path.dirname(nft);
        const files = JSON.parse(fs.readFileSync(nft, 'utf8')).files.map((f) => path.relative(ROOT, path.join(pageDir, f)));
        assert.ok(files.includes('lib/web/ownHost.js'), 'engine entry packed');
        const keyed = keyedIds(ROOT);
        const bad = files.filter((f) => PRIVATE_RE.test(f) || keyed.some((id) => f === `providers/${id}.js` || f === `providers/legacy/${id}.js`)
            || /^node_modules\/(eslint|nodemon)\//.test(f));
        const holding = files.filter((f) => { try { return fs.statSync(path.join(ROOT, f)).size < 4e6 && fs.readFileSync(path.join(ROOT, f)).includes(MARK); } catch { return false; } });
        fs.writeFileSync(path.join(os.tmpdir(), 'pack-trace-last.json'), JSON.stringify({ count: files.length, bad, holding }, null, 1));
        assert.deepEqual(bad, [], 'private files or devDependencies packed');
        assert.deepEqual(holding, [], 'a packed file holds a planted value');
    } finally {
        for (const p of planted) fs.rmSync(p, { force: true });
        fs.rmSync(path.join(WEB, dist), { recursive: true, force: true });
    }
});
