'use strict';

// The JS mp4 tag reader (lib/media/mp4Tracks) gives the same audio tracks as
// ffprobe: language, codec and channels, track by track. Each file is served
// from a local HTTP server with Range, as a CDN serves it. The ffprobe answers
// were recorded with ffprobe 9.0.1 over the same kind of server
// (test/fixtures/tags/ffprobe.json). Real files: the ShowSST probe fixtures,
// the app's mp4 fixtures and a VidBolt init; the rest are generated layouts
// and codecs (faststart, moov at the tail, fragmented, QuickTime, a moov
// bigger than one read, AAC 5.1, AC-3, E-AC-3, MP3, Opus, FLAC, ALAC).

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const recorded = require('./fixtures/tags/ffprobe.json');
const { readAudioTracks, audioTracksOf, mdhdLanguage } = require('../lib/media/mp4Tracks');
const tagHost = require('../lib/media/tagHost');

const NOT = new Set(['und', 'unk', 'unknown', 'mis', 'mul', 'zxx', 'qaa']);
const real = (t) => { const v = String(t || '').trim(); return v && !NOT.has(v.toLowerCase()) ? v : null; };
const asProbe = (tracks) => tracks && tracks.map((t) => ({ language: real(t.language), codec: t.codec || null, channels: Number(t.channels) || null }));

let server;
let base;
let reads = 0;
// /<mode>/<repo path>; /cut/... serves only the first 64 KB (a recording that holds the head alone).
test.before(async () => {
    server = http.createServer((req, res) => {
        const [, mode, ...rest] = decodeURIComponent(req.url.split('?')[0]).split('/');
        const file = path.join(ROOT, rest.join('/'));
        if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
        let buf = fs.readFileSync(file);
        const size = buf.length;
        if (mode === 'cut') buf = buf.subarray(0, 65536);
        reads += 1;
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        if (!m) { res.writeHead(200, { 'Content-Length': buf.length }); return res.end(buf); }
        const s = Number(m[1]);
        if (s >= buf.length) { res.writeHead(mode === 'cut' ? 503 : 416); return res.end(); }
        const e = Math.min(m[2] ? Number(m[2]) : buf.length - 1, buf.length - 1);
        res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': e - s + 1 });
        return res.end(buf.subarray(s, e + 1));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); tagHost.useCapabilities(null); });

const files = Object.entries(recorded.files);

test('the recorded set covers real fixtures and every layout', () => {
    assert.ok(files.length >= 30, `${files.length} files`);
    for (const [p] of files) assert.ok(fs.existsSync(path.join(ROOT, p)), p);
    assert.ok(files.some(([, t]) => t.length >= 3), 'a three-track file');
    assert.ok(files.some(([, t]) => t.length === 0), 'a file with no audio');
});

for (const [p, want] of files) {
    test(`JS reader = ffprobe: ${p}`, async () => {
        reads = 0;
        const got = await readAudioTracks(`${base}/full/${p}`);
        assert.deepStrictEqual(asProbe(got), want);
        assert.ok(reads <= 4, `${reads} reads`);
    });
}

test('no child process: probeAudioTracks gives the ffprobe answer for every file, ffprobe never spawned', async () => {
    const { probeAudioTracks } = require('../lib/media/mp4AudioProbe');
    const before = tagHost.useCapabilities({ childProcesses: false, persistentMemory: false, backgroundTimers: false });
    // With no PATH and no FFPROBE_PATH, a spawned ffprobe fails (ENOENT) and the answer would be [].
    const path0 = process.env.PATH;
    const ff0 = process.env.FFPROBE_PATH;
    process.env.PATH = '';
    delete process.env.FFPROBE_PATH;
    try {
        for (const [p, want] of files) assert.deepStrictEqual(await probeAudioTracks(`${base}/full/${p}`, {}), want, p);
    } finally {
        process.env.PATH = path0;
        if (ff0 !== undefined) process.env.FFPROBE_PATH = ff0;
        tagHost.useCapabilities(before);
    }
});

let haveFfprobe = false;
try { execFileSync(process.env.FFPROBE_PATH || 'ffprobe', ['-version'], { stdio: 'ignore' }); haveFfprobe = true; } catch { /* not installed */ }

test('child processes on (VM): probeAudioTracks still runs ffprobe and gives the same answers', { skip: !haveFfprobe && 'ffprobe not installed' }, async () => {
    const { probeAudioTracks } = require('../lib/media/mp4AudioProbe');
    const before = tagHost.useCapabilities({ childProcesses: true, persistentMemory: true, backgroundTimers: true });
    try {
        for (const [p, want] of files) assert.deepStrictEqual(await probeAudioTracks(`${base}/on/${p}`, {}), want, p);
    } finally { tagHost.useCapabilities(before); }
});

test('a file whose audio track header cannot be read is unknown, never a guess', async () => {
    // A moov bigger than the 64 KB that exists: the reader stops, it does not answer [].
    assert.strictEqual(await readAudioTracks(`${base}/cut/test/fixtures/tags/bigmoov-fast-tel.mp4`), null);
    assert.strictEqual(await readAudioTracks(`${base}/full/test/fixtures/tags/missing.mp4`), null);
    assert.strictEqual(await audioTracksOf(async () => { throw new Error('reset'); }), null);
    assert.strictEqual(await audioTracksOf(async (s, e) => Buffer.alloc(e - s + 1, 7)), null);
    const { probeAudioTracks } = require('../lib/media/mp4AudioProbe');
    const before = tagHost.useCapabilities({ childProcesses: false });
    try {
        assert.deepStrictEqual(await probeAudioTracks(`${base}/cut/test/fixtures/tags/bigmoov-tail-tel.mp4`, {}), []);
    } finally { tagHost.useCapabilities(before); }
});

test('a 200 answer to a ranged read is cut at the bytes asked for', async () => {
    const plain = http.createServer((req, res) => {
        const buf = fs.readFileSync(path.join(ROOT, 'test/fixtures/tags/tel.mp4'));
        res.writeHead(200, { 'Content-Length': buf.length });
        res.end(buf);
    });
    await new Promise((r) => plain.listen(0, '127.0.0.1', r));
    try {
        const got = await readAudioTracks(`http://127.0.0.1:${plain.address().port}/tel.mp4`);
        assert.deepStrictEqual(asProbe(got), recorded.files['test/fixtures/tags/tel.mp4']);
    } finally { plain.close(); }
});

test('mdhd language codes follow ffprobe: packed ISO, Mac codes, none', () => {
    assert.strictEqual(mdhdLanguage(0x50ac), 'tel');
    assert.strictEqual(mdhdLanguage(0x55c4), 'und');
    assert.strictEqual(mdhdLanguage(0), 'eng');
    assert.strictEqual(mdhdLanguage(75), 'tel');
    assert.strictEqual(mdhdLanguage(21), 'hin');
    assert.strictEqual(mdhdLanguage(34), null);
    assert.strictEqual(mdhdLanguage(0x7fff), null);
    assert.strictEqual(mdhdLanguage(0x3ff), null);
});
