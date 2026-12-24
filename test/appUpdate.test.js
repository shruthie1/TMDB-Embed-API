'use strict';
// In-app update routes (routes/appUpdate.js): the manifest, the 302 to the
// GitHub release asset (default), and in CHITRAM_APK_SOURCE=vm mode the local
// APK with Range, a missing manifest or file, and path traversal.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { registerAppUpdateRoutes } = require('../routes/appUpdate');
const rel = require('../lib/appRelease/releases');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chitram-rel-'));
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'chitram-rel-empty-'));
// A deterministic 300 KB body stands in for the APK.
const body = crypto.createHash('sha256').update('seed').digest();
const apk = Buffer.concat(Array.from({ length: 10000 }, () => body)).subarray(0, 300000);
const sha = crypto.createHash('sha256').update(apk).digest('hex');
const CERT = '54d3b3574eea76f19ad32a7b8214c2a5a2bf054d4ed58223ecfe7b00e6ed0ee3';
fs.writeFileSync(path.join(dir, 'Chitram-1.2.93.apk'), apk);
fs.writeFileSync(path.join(dir, 'secret.txt'), 'no');
fs.writeFileSync(path.join(path.dirname(dir), 'outside.apk'), 'no');
const GH = 'https://github.com/shruthie1/TMDB-Embed-API/releases/download/chitram-apk';
const manifest = { versionCode: 106, versionName: '1.2.93', sha256: sha, size: apk.length, minSupported: 100, notes: 'Faster start', certSha256: CERT };
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));

let current = dir;
/** Runs [fn] with the given env, restored after. */
async function withEnv(vars, fn) {
    const old = {};
    for (const k of Object.keys(vars)) { old[k] = process.env[k]; process.env[k] = vars[k]; }
    try { return await fn(); } finally {
        for (const k of Object.keys(vars)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; }
    }
}
const vm = (fn) => () => withEnv({ CHITRAM_APK_SOURCE: 'vm' }, fn);
delete process.env.CHITRAM_APK_SOURCE;
delete process.env.CHITRAM_APK_BASE_URL;
const app = express();
registerAppUpdateRoutes(app, { dir: () => current });
let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(empty, { recursive: true, force: true }); fs.rmSync(path.join(path.dirname(dir), 'outside.apk'), { force: true }); });

test('GET /api/app/latest returns the manifest with the GitHub release asset url', async () => {
    current = dir;
    const r = await fetch(`${base}/api/app/latest`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('cache-control'), 'no-cache');
    const j = await r.json();
    assert.deepStrictEqual(Object.keys(j).sort(), ['certSha256', 'minSupported', 'notes', 'sha256', 'size', 'url', 'versionCode', 'versionName']);
    assert.strictEqual(j.versionCode, 106);
    assert.strictEqual(j.sha256, sha);
    assert.strictEqual(j.url, `${GH}/Chitram-1.2.93.apk`);
    assert.strictEqual(rel.DEFAULT_APK_BASE, GH);
});

test('/api/app/apk/<v>.apk and latest answer 302 to GitHub and send no APK bytes', async () => {
    for (const [p, to, cache] of [
        ['1.2.93.apk', '1.2.93', 'public, max-age=300'],
        ['1.2.80.apk', '1.2.80', 'public, max-age=300'], // an old link: no local file needed
        ['1.2.93', '1.2.93', 'public, max-age=300'],
        ['latest', '1.2.93', 'no-cache'],
        ['latest.apk', '1.2.93', 'no-cache'],
    ]) {
        for (const method of ['GET', 'HEAD']) {
            const r = await fetch(`${base}/api/app/apk/${p}`, { method, redirect: 'manual' });
            assert.strictEqual(r.status, 302, `${method} ${p}`);
            assert.strictEqual(r.headers.get('location'), `${GH}/Chitram-${to}.apk`, p);
            assert.strictEqual(r.headers.get('cache-control'), cache, p);
            assert.notStrictEqual(r.headers.get('content-type'), 'application/vnd.android.package-archive');
            const got = Buffer.from(await r.arrayBuffer());
            assert.ok(got.length < 1000, `${p}: ${got.length} bytes is not a redirect body`);
        }
    }
});

test('github mode: no manifest means latest is 404; bad names are 404 and never redirect', async () => {
    current = empty;
    try {
        const l = await fetch(`${base}/api/app/apk/latest`, { redirect: 'manual' });
        assert.strictEqual(l.status, 404);
        assert.deepStrictEqual(await l.json(), { error: 'NO_SUCH_APK' });
    } finally { current = dir; }
    for (const p of ['..%2Foutside.apk', 'secret.txt', 'manifest.json', 'Chitram-1.2.93.apk', '1.2.93.apk%00.txt', '1.2.93.apk.exe', 'https%3A%2F%2Fevil.test%2Fx']) {
        const r = await fetch(`${base}/api/app/apk/${p}`, { redirect: 'manual' });
        assert.strictEqual(r.status, 404, p);
        assert.strictEqual(r.headers.get('location'), null, p);
        await r.arrayBuffer();
    }
});

test('CHITRAM_APK_BASE_URL overrides the GitHub base for the url and the 302', () => withEnv({ CHITRAM_APK_BASE_URL: 'https://cdn.example.test/apk/' }, async () => {
    const j = await (await fetch(`${base}/api/app/latest`)).json();
    assert.strictEqual(j.url, 'https://cdn.example.test/apk/Chitram-1.2.93.apk');
    const r = await fetch(`${base}/api/app/apk/latest`, { redirect: 'manual' });
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.headers.get('location'), 'https://cdn.example.test/apk/Chitram-1.2.93.apk');
}));

test('an unknown CHITRAM_APK_SOURCE stays on github, never the local file', () => withEnv({ CHITRAM_APK_SOURCE: 'local-files' }, async () => {
    assert.strictEqual(rel.apkSource(), 'github');
    const r = await fetch(`${base}/api/app/apk/1.2.93.apk`, { redirect: 'manual' });
    assert.strictEqual(r.status, 302);
    await r.arrayBuffer();
}));

test('vm mode: the url is this API, whatever CHITRAM_APK_BASE_URL says', () => withEnv({ CHITRAM_APK_SOURCE: 'vm', CHITRAM_APK_BASE_URL: 'https://cdn.example.test/apk' }, async () => {
    const j = await (await fetch(`${base}/api/app/latest`)).json();
    assert.strictEqual(j.url, `${base}/api/app/apk/1.2.93.apk`);
}));

test('vm mode: full download: Content-Length, APK type, sha256 matches', vm(async () => {
    const r = await fetch(`${base}/api/app/apk/1.2.93.apk`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('content-length'), String(apk.length));
    assert.strictEqual(r.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.strictEqual(r.headers.get('accept-ranges'), 'bytes');
    assert.match(r.headers.get('content-disposition'), /Chitram-1\.2\.93\.apk/);
    const got = Buffer.from(await r.arrayBuffer());
    assert.strictEqual(crypto.createHash('sha256').update(got).digest('hex'), sha);
}));

test('vm mode: latest resolves to the manifest version', vm(async () => {
    for (const p of ['latest', 'latest.apk']) {
        const r = await fetch(`${base}/api/app/apk/${p}`);
        assert.strictEqual(r.status, 200, p);
        assert.match(r.headers.get('content-disposition'), /Chitram-1\.2\.93\.apk/);
        assert.strictEqual(r.headers.get('content-length'), String(apk.length));
        await r.arrayBuffer();
    }
}));

test('vm mode: Range resumes: 206 with the exact slice; past the end is 416', vm(async () => {
    const r = await fetch(`${base}/api/app/apk/1.2.93.apk`, { headers: { range: 'bytes=100000-' } });
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.headers.get('content-range'), `bytes 100000-${apk.length - 1}/${apk.length}`);
    assert.strictEqual(r.headers.get('content-length'), String(apk.length - 100000));
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(apk.subarray(100000)));
    const bad = await fetch(`${base}/api/app/apk/1.2.93.apk`, { headers: { range: `bytes=${apk.length + 5}-` } });
    assert.strictEqual(bad.status, 416);
    await bad.arrayBuffer();
}));

test('vm mode: missing file and missing manifest answer 404 JSON', vm(async () => {
    const r = await fetch(`${base}/api/app/apk/9.9.9.apk`);
    assert.strictEqual(r.status, 404);
    assert.deepStrictEqual(await r.json(), { error: 'NO_SUCH_APK' });
    current = empty;
    try {
        const m = await fetch(`${base}/api/app/latest`);
        assert.strictEqual(m.status, 404);
        assert.deepStrictEqual(await m.json(), { error: 'NO_RELEASE' });
        const l = await fetch(`${base}/api/app/apk/latest`);
        assert.strictEqual(l.status, 404);
        await l.arrayBuffer();
    } finally { current = dir; }
}));

test('a malformed manifest is not served', async () => {
    const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'chitram-rel-bad-'));
    fs.writeFileSync(path.join(bad, 'manifest.json'), JSON.stringify({ ...manifest, sha256: 'xyz' }));
    current = bad;
    try {
        assert.strictEqual((await fetch(`${base}/api/app/latest`)).status, 404);
    } finally { current = dir; fs.rmSync(bad, { recursive: true, force: true }); }
});

test('vm mode: path traversal never leaves the releases dir', vm(async () => {
    for (const p of ['..%2Foutside.apk', '..%2F..%2Fetc%2Fpasswd', 'secret.txt', 'manifest.json', '%2e%2e%2foutside.apk', 'Chitram-1.2.93.apk', '1.2.93.apk%00.txt', '1.2.93']) {
        const r = await fetch(`${base}/api/app/apk/${p}`);
        // `1.2.93` without .apk is allowed and is the same file.
        if (p === '1.2.93') { assert.strictEqual(r.status, 200); await r.arrayBuffer(); continue; }
        assert.strictEqual(r.status, 404, p);
        await r.arrayBuffer();
    }
    assert.strictEqual(rel.resolveApk(dir, '../outside', null), null);
    assert.strictEqual(rel.resolveApk(dir, 'latest', null), null);
}));

test('releases dir defaults outside the code dir and honours the env', () => {
    const root = path.resolve(__dirname, '..');
    assert.strictEqual(rel.releasesDir({}), path.resolve(root, '..', 'chitram-releases'));
    assert.strictEqual(rel.releasesDir({ CHITRAM_RELEASES_DIR: '/srv/x' }), '/srv/x');
});
