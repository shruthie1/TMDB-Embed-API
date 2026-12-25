'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// 2026-12-25, Vikram (743563) on CastleTV: the PMT declares five language
// PIDs, but tel/tam/hin carry NO packets for the first ~26 segments while
// mal and kan carry byte-identical audio. `ffmpeg -map 0:1 -c copy` failed
// with "sample rate not set", so the Telugu rendition's segment 0 was a 502
// on every retry and the film never started on the web.
//
// The fixture reproduces that shape: a TS with three AAC tracks, then every
// packet of one audio PID removed so the PMT still declares it.
const castleDemux = require('../utils/castleDemux');

let dir;
function ffmpeg(args) { execFileSync(castleDemux.FFMPEG, ['-v', 'error', ...args], { cwd: dir }); }
function probe(file) {
    const out = execFileSync(castleDemux.FFPROBE, ['-v', 'error', '-show_entries',
        'stream=index,id,codec_type,sample_rate,channels,start_time,duration:stream_tags=language',
        '-of', 'json', file]);
    return JSON.parse(out).streams;
}
function dropPid(buf, pid) {
    const keep = [];
    for (let o = 0; o + 188 <= buf.length; o += 188) {
        const p = ((buf[o + 1] & 0x1f) << 8) | buf[o + 2];
        if (p !== pid) keep.push(buf.subarray(o, o + 188));
    }
    return Buffer.concat(keep);
}
// Three audio tracks tel/mal/kan. sharedPair: mal and kan map ONE encoded
// input (identical bytes, as Castle's opening); otherwise all three differ.
function muxed(name, { sharedPair }) {
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
        '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100',
        '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100',
        '-t', '2', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', sharedPair ? '2:a' : '3:a',
        '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-ac', '2',
        '-metadata:s:a:0', 'language=tel', '-metadata:s:a:1', 'language=mal', '-metadata:s:a:2', 'language=kan',
        '-output_ts_offset', '1.4', '-f', 'mpegts', name, '-y']);
    return fs.readFileSync(path.join(dir, name));
}

before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castle-absent-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

test('a present audio track is copied as before, with no fill', async () => {
    const buf = muxed('present.ts', { sharedPair: true });
    const out = await castleDemux.extractTrack(buf, 1);
    fs.writeFileSync(path.join(dir, 'o-present.ts'), out);
    const s = probe(path.join(dir, 'o-present.ts'));
    assert.strictEqual(s.length, 1);
    assert.strictEqual(Number(s[0].sample_rate), 44100);
});

test('an empty PID served while two others share identical audio: the shared audio, tagged with the asked language', async () => {
    const src = muxed('pair.ts', { sharedPair: true });
    const layout = probe(path.join(dir, 'pair.ts'));
    const telPid = parseInt(layout.find((s) => s.index === 1).id, 16);
    const p = castleDemux.pidPayloads(src);
    const [malPid, kanPid] = [2, 3].map((i) => parseInt(layout.find((s) => s.index === i).id, 16));
    assert.ok(p.get(malPid).equals(p.get(kanPid)), 'fixture: mal and kan identical');
    const holed = dropPid(src, telPid);
    fs.writeFileSync(path.join(dir, 'holed.ts'), holed);
    assert.strictEqual(Number(probe(path.join(dir, 'holed.ts')).find((s) => s.index === 1).sample_rate), 0,
        'fixture: the empty PID probes with no sample rate, as Castle does');

    const out = await castleDemux.extractTrack(holed, 1);
    fs.writeFileSync(path.join(dir, 'o-shared.ts'), out);
    const s = probe(path.join(dir, 'o-shared.ts'));
    assert.strictEqual(s.length, 1);
    assert.strictEqual(s[0].codec_type, 'audio');
    assert.strictEqual(Number(s[0].sample_rate), 44100);
    assert.strictEqual(s[0].tags.language, 'tel');
    const donor = probe(path.join(dir, 'holed.ts')).find((x) => x.index === 2);
    assert.strictEqual(Number(s[0].start_time).toFixed(3), Number(donor.start_time).toFixed(3), 'same timeline as the source');
    assert.ok(castleDemux.pidPayloads(out).size > 0);
});

test('an empty PID with no shared audio: silence on the segment timeline, not a 502', async () => {
    const src = muxed('diff.ts', { sharedPair: false });
    const layout = probe(path.join(dir, 'diff.ts'));
    const telPid = parseInt(layout.find((s) => s.index === 1).id, 16);
    const holed = dropPid(src, telPid);
    fs.writeFileSync(path.join(dir, 'holed2.ts'), holed);
    const plan = await castleDemux.absentTrackPlan(path.join(dir, 'holed2.ts'), holed, 1);
    assert.strictEqual(plan.kind, 'silence');
    assert.strictEqual(plan.language, 'tel');
    const out = await castleDemux.extractTrack(holed, 1);
    fs.writeFileSync(path.join(dir, 'o-silence.ts'), out);
    const s = probe(path.join(dir, 'o-silence.ts'));
    assert.strictEqual(s.length, 1);
    assert.strictEqual(Number(s[0].sample_rate), 44100);
    assert.strictEqual(s[0].tags.language, 'tel');
    assert.ok(Math.abs(Number(s[0].start_time) - plan.start) < 0.03, `start ${s[0].start_time} vs ${plan.start}`);
    assert.ok(Number(s[0].duration) >= plan.duration - 0.05);
});

test('a track that has packets but fails for another reason still fails', async () => {
    const src = muxed('fail.ts', { sharedPair: true });
    await assert.rejects(castleDemux.extractTrack(src, 9));
    fs.writeFileSync(path.join(dir, 'fail-in.ts'), src);
    assert.strictEqual(await castleDemux.absentTrackPlan(path.join(dir, 'fail-in.ts'), src, 1), null);
    assert.strictEqual(await castleDemux.absentTrackPlan(path.join(dir, 'fail-in.ts'), src, 0), null, 'video is never filled');
});
