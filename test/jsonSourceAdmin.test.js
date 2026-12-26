'use strict';
// json-source through the admin routes, on the real Express app with a local
// fake upstream (https on 127.0.0.1). No code change makes a new server:
//   1. Atlantic, created from an empty store with only its record (the shipped
//      source, pointed at the fake): create, refuse a bad record, test, turn
//      on, rows on the web and app routes, edit.
//   2. "Orbit", a made-up third site with another shape (JSON inside a page
//      script, IMDb-keyed, one HLS master): only a record, rows on both routes.
// Loopback is reached only through the address guard's test seam; every
// shipped provider is a stub, so no request leaves this machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const { setupAdminAuth } = require('./_adminAuth');
const auth = setupAdminAuth();
const stubs = require('./_providerStubs');
const { mp4Head } = require('./fixtures/json-source/scenarios');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-source-e2e-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
require('../lib/net/addressGuard')._setAllowForTests((ip) => ip === '127.0.0.1');
stubs.setup({ keep: [], allowLoopback: true, ca: path.join(dir, 'cert.pem') });

const seen = [];
let upstream; let up;
const ts = Buffer.alloc(188 * 4);
for (let i = 0; i < 4; i++) ts[i * 188] = 0x47;
// The stubbed TMDB runtime is 100 min: files and playlists are 6000 s long.
const FILE = mp4Head(6000);

test.before(async () => {
    upstream = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
        seen.push(`${req.method} ${req.url} referer=${req.headers.referer || '-'}`);
        const u = new URL(req.url, 'https://x');
        if (u.pathname === '/mbox' && u.searchParams.get('tmdbId') === '579974') {
            res.setHeader('content-type', 'application/json');
            return res.end(JSON.stringify({
                tracks: [
                    { url: `${up}/f/tel1080.mp4?t=1798271910&sign=SECRETSIGNATURE0123`, kind: 'mp4', quality: '1080p', codec: 'h264', lang: 'Telugu', mode: 'dub' },
                    { url: `${up}/f/orig1080.mp4?t=1798271910&sign=SECRETSIGNATURE0123`, kind: 'mp4', quality: '1080p', codec: 'h264', lang: 'Original', mode: 'original' },
                    { url: `${up}/f/x.m3u8`, kind: 'hls', quality: '720p', lang: 'Hindi', mode: 'dub' },
                ],
                subtitles: [{ url: `${up}/s/en.srt`, label: 'English', lang: 'en' }],
            }));
        }
        if (u.pathname === '/mbox') { res.statusCode = 404; return res.end('{}'); }
        if (/^\/f\/[a-z0-9]+\.mp4$/.test(u.pathname)) {
            if (req.headers.referer) { res.statusCode = 429; return res.end('no'); }
            res.statusCode = req.headers.range ? 206 : 200;
            res.setHeader('content-type', 'video/mp4');
            return res.end(FILE);
        }
        if (u.pathname === '/orbit/watch/tt0000001') {
            const data = { film: { imdb: 'tt0000001', stream: { m3u8: `${up}/o/master.m3u8` }, captions: [{ src: `${up}/o/te.vtt`, code: 'te' }] } };
            return res.end(`<html><script>window.__ORBIT__ = ${JSON.stringify(data)};</script></html>`);
        }
        if (u.pathname === '/o/master.m3u8') {
            res.setHeader('content-type', 'application/vnd.apple.mpegurl');
            return res.end(['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="tel",NAME="Telugu",DEFAULT=YES,URI="audio.m3u8"',
                '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="a"', 'v720.m3u8', ''].join('\n'));
        }
        if (u.pathname === '/o/v720.m3u8' || u.pathname === '/o/audio.m3u8') {
            const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:600'];
            for (let i = 0; i < 10; i++) lines.push('#EXTINF:600.0,', `seg${i}.ts`);
            lines.push('#EXT-X-ENDLIST', '');
            return res.end(lines.join('\n'));
        }
        if (/^\/o\/seg\d+\.ts$/.test(u.pathname)) { res.setHeader('content-type', 'video/mp2t'); return res.end(ts); }
        res.statusCode = 404; res.end('no');
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    up = `https://127.0.0.1:${upstream.address().port}`;
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});

const app = require('../apiServer');
let server; let base;
test.after(() => { server.close(); upstream.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const adminCall = async (method, p, body) => {
    const res = await fetch(`${base}/api/admin${p}`, { method, headers: { ...auth.headers(), 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
};
// The web route (?client=web) and the app route (no client) for one title.
const routes = async (id) => {
    const out = {};
    for (const [name, q] of [['web', '?client=web&refresh=1'], ['app', '?refresh=1']]) {
        const all = await (await fetch(`${base}/api/streams/movie/579974${q}`)).json();
        const own = await (await fetch(`${base}/api/streams/${id}/movie/579974${q}`)).json();
        out[name] = { all: all.streams.filter((s) => s.provider === id), own: own.streams || [] };
    }
    return out;
};
const createTestOn = async (record) => {
    let r = await adminCall('POST', '/providers', { ...record, revision: 0, reason: 'new server, record only' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.provider.state, 'off');
    r = await adminCall('POST', `/providers/${record.id}/test`, {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.test.passed, true, JSON.stringify(r.body.test.steps));
    assert.ok(!r.text.includes('SECRETSIGNATURE'), 'no signed link in the test answer');
    const t = r.body.test;
    r = await adminCall('PATCH', `/providers/${record.id}`, { revision: 1, reason: 'tested', changes: { state: 'on' } });
    assert.equal(r.status, 200, r.text);
    return t;
};

test('admin cannot create a json-source provider before engine version 2', async () => {
    const schema = require('../lib/providers/schema');
    const source = require('../lib/providers/records').shippedOf('atlantic').source;
    const draft = { id: 'atlantic2', label: 'Atlantic', group: 'Atlantic', type: 'json-source', source };
    const refused = await schema.validateCreate(draft);
    assert.ok(refused.errors.some((e) => e.field === 'type'), JSON.stringify(refused.errors));
    assert.ok(!schema.createTypes().includes('json-source'));
    schema._openAllTypesForTests(); // the tests below exercise the closed path
});

test('Atlantic from an empty store, with only its record: refused when wrong, then tested, on, rows on web and app, edited', async () => {
    const records = require('../lib/providers/records');
    assert.equal(records.all().filter((r) => records.isCustom(r.id)).length, 0, 'the store starts empty');
    const source = { ...JSON.parse(JSON.stringify(records.shippedOf('atlantic').source)), base: up };
    const record = { id: 'atlantic2', label: 'Atlantic', group: 'Atlantic', type: 'json-source', source };

    // A wrong record is refused with the path of each bad field.
    const bad = await adminCall('POST', '/providers', { ...record, source: { ...source, fields: { ...source.fields, colour: 'x' }, hooks: { decode: 'nope' } }, revision: 0, reason: 'x' });
    assert.equal(bad.status, 400, bad.text);
    const fields = bad.body.errors.map((e) => e.field);
    assert.ok(fields.includes('source.fields.colour') && fields.includes('source.hooks.decode'), JSON.stringify(fields));

    const t = await createTestOn(record);
    assert.ok(t.languages.includes('Telugu'), JSON.stringify(t.languages));
    assert.equal(t.videoBytes, true);

    const got = await routes('atlantic2');
    for (const surface of ['web', 'app']) {
        for (const list of [got[surface].all, got[surface].own]) {
            assert.equal(list.length, 2, `${surface}: ${JSON.stringify(list.map((s) => s.name))}`);
            const tel = list.find((s) => (s.languages || []).includes('Telugu'));
            assert.ok(tel, surface);
            assert.equal(tel.subtitles[0].lang, 'English');
            const orig = list.find((s) => s !== tel);
            assert.deepEqual(orig.languages, [], 'the Original track is not labelled from its name');
            assert.deepEqual(tel.headers || {}, {}, 'played with no headers');
        }
    }
    assert.ok(seen.filter((l) => l.includes('/f/')).every((l) => l.endsWith('referer=-')), 'no Referer on a file read');

    // Edit: while on, a content change needs a new test; off, it saves.
    let r = await adminCall('PATCH', '/providers/atlantic2', { revision: 2, reason: 'new prefix', changes: { source: { subtitles: { ...source.subtitles, idPrefix: 'atl2' } } } });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.error, 'TEST_REQUIRED');
    r = await adminCall('PATCH', '/providers/atlantic2', { revision: 2, reason: 'off', changes: { state: 'off' } });
    assert.equal(r.status, 200, r.text);
    r = await adminCall('PATCH', '/providers/atlantic2', { revision: 3, reason: 'new prefix', changes: { source: { subtitles: { ...source.subtitles, idPrefix: 'atl2' } } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.record.source.subtitles.idPrefix, 'atl2');
    r = await adminCall('PATCH', '/providers/atlantic2', { revision: 4, reason: 'bad edit', changes: { source: { output: 'master' } } });
    assert.equal(r.status, 400, 'files fields under a master output are refused');
    assert.ok(r.body.errors.some((e) => e.field.startsWith('source.fields.')), r.text);
});

test('a made-up third site, with only a record, reaches the web and app routes', async () => {
    const record = {
        id: 'orbit', label: 'Orbit', group: 'Orbit', type: 'json-source',
        source: {
            engine: 1,
            accepts: { movie: true, tv: false, id: 'imdb' },
            base: up,
            requestUrls: { movie: '{base}/orbit/watch/{imdb}' },
            extract: { from: 'pattern', pattern: '__ORBIT__\\s*=\\s*(\\{.*\\});' },
            pick: { item: 'film', titleId: 'imdb' },
            output: 'master',
            fields: { url: 'stream.m3u8' },
            subtitles: { list: 'captions', url: ['src'], language: ['code'], idPrefix: 'orb' },
            playbackHeaders: {},
            statuses: { notListed: [404], throttled: [429], expired: [410] },
        },
    };
    const t = await createTestOn(record);
    assert.equal(t.steps.find((s) => s.step === 'title').verdict, 'ok');
    const got = await routes('orbit');
    for (const surface of ['web', 'app']) {
        for (const list of [got[surface].all, got[surface].own]) {
            assert.equal(list.length, 1, `${surface}: ${JSON.stringify(list)}`);
            assert.deepEqual(list[0].languages, ['Telugu']);
            assert.equal(list[0].subtitles[0].lang, 'Telugu');
            assert.equal(list[0].quality, '720p');
        }
    }
});
