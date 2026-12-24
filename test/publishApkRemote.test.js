'use strict';
// lib/appRelease/publish-remote.sh, the VM side of scripts/publish-apk.sh, run
// locally against a stand-in for the live API and for GitHub (a 302 to an
// asset host, as github.com does). The manifest is written only when the API
// redirects to the asset, the asset downloads, and size + sha256 match.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SCRIPT = path.resolve(__dirname, '..', 'lib', 'appRelease', 'publish-remote.sh');
const apk = crypto.randomBytes(200000);
const sha = crypto.createHash('sha256').update(apk).digest('hex');

// What the stand-in serves; each test sets it.
let state;
let base;
const server = http.createServer((req, res) => {
    state.hits.push(req.url);
    if (req.url.startsWith('/api/app/apk/')) {
        if (state.route === 'old') { res.writeHead(404); return res.end(); }
        res.writeHead(302, { Location: `${base}/gh/Chitram-1.2.98.apk` });
        return res.end();
    }
    if (req.url === '/gh/Chitram-1.2.98.apk') {
        state.ghTries += 1;
        if (state.ghTries <= state.missingFor) { res.writeHead(404); return res.end('Not Found'); }
        res.writeHead(302, { Location: `${base}/asset/blob?sig=x` });
        return res.end();
    }
    if (req.url === '/asset/blob?sig=x') {
        const body = state.body;
        res.writeHead(200, { 'Content-Length': body.length, 'Content-Type': 'application/octet-stream' });
        return res.end(body);
    }
    res.writeHead(404); res.end();
});

function setup({ route = 'new', missingFor = 0, body = apk, published = null } = {}) {
    state = { route, missingFor, body, hits: [], ghTries: 0 };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chitram-pub-'));
    fs.writeFileSync(path.join(dir, '.manifest.json.part'), JSON.stringify({ versionCode: 111, versionName: '1.2.98', sha256: sha }));
    if (published) fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(published));
    return dir;
}

function run(dir, { force = '0', code = '111', wait = '3', interval = '1' } = {}) {
    const args = [SCRIPT, dir, '1.2.98', code, sha, String(apk.length), force,
        `${base}/gh/Chitram-1.2.98.apk`, `${base}/api/app/apk/1.2.98.apk`, wait, interval];
    return new Promise((resolve) => {
        // killed after 45 s: a wait that ignores WAIT fails here instead of hanging the run
        const p = spawn('bash', args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 45000, killSignal: 'SIGKILL' });
        let out = '';
        p.stdout.on('data', (d) => { out += d; });
        p.stderr.on('data', (d) => { out += d; });
        p.on('close', (status) => resolve({ status, out }));
    });
}

const manifestOf = (dir) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
};

test.before(async () => {
    server.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('publishes after the asset appears: waits, follows the asset redirect, checks size and sha256', async () => {
    const dir = setup({ missingFor: 2 });
    const r = await run(dir);
    assert.strictEqual(r.status, 0, r.out);
    assert.strictEqual(state.ghTries, 3);
    assert.match(r.out, /waiting for the GitHub asset: HTTP 404/);
    assert.match(r.out, new RegExp(`published 1\\.2\\.98 \\(111\\).*sha256 ${sha} verified`));
    assert.strictEqual(manifestOf(dir).versionCode, 111);
    assert.ok(!fs.existsSync(path.join(dir, '.manifest.json.part')));
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.apk')), 'no APK is kept on the VM');
});

// Bounded by the script's own clock, not the test machine's: under a full
// `npm test` the run took 18.5 s against a 10 s wall-clock limit (2026-12-24).
// Load can only slow each try, so the tries stay at most WAIT/INTERVAL + 1;
// an unbounded loop hits the test timeout instead of passing.
test('asset never appears: bounded wait, exit 6, nothing published', { timeout: 60000 }, async () => {
    const dir = setup({ missingFor: 1e9, published: { versionCode: 110, versionName: '1.2.97' } });
    const r = await run(dir, { wait: '2', interval: '1' });
    assert.strictEqual(r.status, 6, r.out);
    assert.ok(state.ghTries >= 1 && state.ghTries <= 3, `tries ${state.ghTries}: ${r.out}`);
    const waited = Number((/not downloadable after (\d+)s/.exec(r.out) || [])[1]);
    assert.ok(waited >= 2, `gave up after ${waited}s, before WAIT`);
    assert.match(r.out, /not downloadable after \d+s \(last HTTP 404/);
    assert.match(r.out, /nothing published/);
    assert.strictEqual(manifestOf(dir).versionCode, 110);
    assert.ok(!fs.existsSync(path.join(dir, '.manifest.json.part')));
});

test('different bytes on GitHub: exit 4, nothing published', async () => {
    for (const body of [apk.subarray(0, apk.length - 1), Buffer.concat([apk.subarray(0, 10), Buffer.from('x'), apk.subarray(11)])]) {
        const dir = setup({ body });
        const r = await run(dir);
        assert.strictEqual(r.status, 4, r.out);
        assert.match(r.out, /(bytes, local file is|sha256 .* != local).*nothing published/);
        assert.strictEqual(manifestOf(dir), null);
        assert.ok(!fs.existsSync(path.join(dir, '.manifest.json.part')));
    }
});

test('live API still on the old code (no 302 to GitHub): exit 7 before any download', async () => {
    const dir = setup({ route: 'old' });
    const r = await run(dir);
    assert.strictEqual(r.status, 7, r.out);
    assert.match(r.out, /answers '404 ', not '302 http/);
    assert.strictEqual(state.ghTries, 0);
    assert.strictEqual(manifestOf(dir), null);
});

test('downgrade refused without --force; --force republishes', async () => {
    const dir = setup({ published: { versionCode: 111, versionName: '1.2.98' } });
    const r = await run(dir);
    assert.strictEqual(r.status, 5, r.out);
    assert.match(r.out, /published versionCode 111 >= 111/);
    fs.writeFileSync(path.join(dir, '.manifest.json.part'), JSON.stringify({ versionCode: 111, versionName: '1.2.98', sha256: sha, forced: true }));
    const f = await run(dir, { force: '1' });
    assert.strictEqual(f.status, 0, f.out);
    assert.strictEqual(manifestOf(dir).forced, true);
});
