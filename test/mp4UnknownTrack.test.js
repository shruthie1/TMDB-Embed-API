'use strict';

// Review F6: a track the JS mp4 reader cannot classify is unknown, never "no audio".
// ffprobe 9.0.1 decides a track is audio from its sample entry when the hdlr type is
// damaged or not 'soun' (r8: 'soun' -> 'sou1' still lists `aac tel`). So a missing or
// unknown hdlr, a trak with no mdia, or a moov whose traks are all unreadable must make
// the file unknown (tracks null). The probe then marks the row unread (the fallback asks
// the VM's ffprobe) and never caches [] for it.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { audioTracksDetail } = require('../lib/media/mp4Tracks');
const tagHost = require('../lib/media/tagHost');

const TAGS = path.join(__dirname, 'fixtures', 'tags');
const read = (name) => fs.readFileSync(path.join(TAGS, name));
const reader = (buf) => async (s, e) => buf.subarray(s, e + 1);

// The audio trak's hdlr handler_type: the first 'soun' that sits 8 bytes into an 'hdlr' body.
function sounAt(buf) {
    for (let i = buf.indexOf('soun'); i >= 0; i = buf.indexOf('soun', i + 1)) {
        if (buf.toString('latin1', i - 12, i - 8) === 'hdlr') return i;
    }
    throw new Error('no soun hdlr');
}
function patched(name, fn) { const b = Buffer.from(read(name)); fn(b); return b; }
const put = (b, at, s) => b.write(s, at, 'latin1');

const cases = {
    "hdlr type damaged ('soun' -> 'sou1')": (b) => put(b, sounAt(b), 'sou1'),
    'hdlr type unknown (zzzz)': (b) => put(b, sounAt(b), 'zzzz'),
    'hdlr box missing (renamed free)': (b) => put(b, sounAt(b) - 12, 'free'),
    "known non-audio hdlr ('text') over an audio sample entry": (b) => put(b, sounAt(b), 'text'),
    'trak with no mdia (mdia renamed free)': (b) => put(b, b.lastIndexOf('mdia', sounAt(b)), 'free'),
    'moov with no readable trak (every trak renamed free)': (b) => {
        const moov = b.indexOf('moov');
        const end = moov - 4 + b.readUInt32BE(moov - 4);
        for (let i = b.indexOf('trak', moov); i >= 0 && i < end; i = b.indexOf('trak', i + 1)) put(b, i, 'free');
    },
};

for (const [name, fn] of Object.entries(cases)) {
    test(`unknown, not "no audio": ${name}`, async () => {
        for (const file of ['aac-tel-fast.mp4', 'hevc-aac-tel.mp4', 'audio-only-tel.m4a']) {
            const got = await audioTracksDetail(reader(patched(file, fn)));
            assert.strictEqual(got.tracks, null, `${file}: ${JSON.stringify(got)}`);
            assert.ok(got.reason, `${file}: a reason`);
        }
    });
}

test('real non-audio tracks still answer: a video-only file is [] (no audio), audio files unchanged', async () => {
    assert.deepStrictEqual((await audioTracksDetail(reader(read('video-only.mp4')))).tracks, []);
    assert.deepStrictEqual((await audioTracksDetail(reader(read('aac-tel-fast.mp4')))).tracks.map((t) => t.language), ['tel']);
});

test('no child process: an unknown track marks the file unread and is never cached as []', async () => {
    const bad = patched('aac-tel-fast.mp4', (b) => put(b, sounAt(b), 'sou1'));
    const server = http.createServer((req, res) => {
        const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
        const s = m ? Number(m[1]) : 0;
        const e = m ? Math.min(Number(m[2]), bad.length - 1) : bad.length - 1;
        res.writeHead(m ? 206 : 200, { 'Content-Range': `bytes ${s}-${e}/${bad.length}` });
        res.end(bad.subarray(s, e + 1));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const before = tagHost.useCapabilities({ childProcesses: false, persistentMemory: false, backgroundTimers: false });
    const warn = console.warn;
    console.warn = () => {};
    try {
        const probe = require('../lib/media/mp4AudioProbe');
        const url = `http://127.0.0.1:${server.address().port}/f6-unknown.mp4`;
        const tracks = await probe.probeAudioTracks(url, {});
        assert.deepStrictEqual(tracks, [], 'probeAudioTracks answers [] = nothing known');
        assert.match(String(probe.unreadReason(url)), /JS reader/, 'the row is marked unread');
        assert.strictEqual(probe.cachedAudioTracks(url), undefined, 'no cached [] ("probed, no audio")');
        assert.strictEqual(probe._cache.has(probe._cacheKey(url)), false, 'nothing in the answer cache');
    } finally {
        console.warn = warn;
        tagHost.useCapabilities(before);
        server.close();
    }
});

// Review L6: no dead code in the reader (CONTAINERS was never used).
test('the mp4 reader and probe have no unused names (eslint no-unused-vars)', async () => {
    const { ESLint } = require('eslint');
    const lint = new ESLint({ cwd: path.join(__dirname, '..'), overrideConfig: { rules: { 'no-unused-vars': ['error', { args: 'none' }] } } });
    const results = await lint.lintFiles(['lib/media/mp4Tracks.js', 'lib/media/mp4AudioProbe.js']);
    const unused = results.flatMap((r) => r.messages.filter((m) => m.ruleId === 'no-unused-vars').map((m) => `${path.basename(r.filePath)}:${m.line} ${m.message}`));
    assert.deepStrictEqual(unused, []);
});
