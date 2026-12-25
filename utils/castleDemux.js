// CastleTV ships one MPEG-TS carrying H.264 plus FIVE muxed AAC tracks, each
// with a real ISO language tag (measured: hin/tam/tel/mal/kan on PIDs
// 0x101-0x105). MSE plays only the first of those and gives the browser no way
// to reach the rest, which is why a Castle stream labelled
// "[Telugu/Hindi/Tamil/Malayalam/Kannada]" offers no audio menu at all.
//
// Splitting the tracks apart server-side turns that single file into a proper
// HLS master: one video-only variant plus one audio rendition per language.
// This supersedes the CastleTV+NetMirror merge for any title Castle can play -
// same cut by construction, so no duration matching and no cross-provider
// drift - and it needs nothing from NetMirror.
//
// Demuxing is `ffmpeg -map 0:N -c copy`: a stream copy, no re-encode. Measured
// at ~0.05-0.25s per segment. It still cannot run upfront - a 3,141 segment
// playlist times six outputs is 18,846 ffmpeg runs for a film the viewer may
// watch five minutes of - so it runs per segment, on demand.
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const os = require('os');
const path = require('path');
const fs = require('fs').promises;
const crypto = require('crypto');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

// ISO 639-2 -> display name for the menu. Castle tags with three-letter codes.
const LANG_NAMES = {
    hin: 'Hindi', tam: 'Tamil', tel: 'Telugu', mal: 'Malayalam',
    kan: 'Kannada', eng: 'English', ben: 'Bengali', mar: 'Marathi',
    guj: 'Gujarati', pan: 'Punjabi', urd: 'Urdu', ori: 'Odia',
    asm: 'Assamese', und: 'Unknown',
};

function langName(code) {
    if (!code) return null;
    const c = String(code).toLowerCase();
    return LANG_NAMES[c] || c.toUpperCase();
}

// Probing costs a segment fetch plus an ffprobe run, and the answer is a
// property of the title, not of the segment. Cache it per playlist URL.
const probeCache = new Map();
const PROBE_TTL_MS = 30 * 60 * 1000;

// Reads the elementary streams out of one segment. Returns the video stream
// index plus an ordered list of audio tracks with their language tags.
async function probeTracks(segmentBuffer) {
    const tmp = path.join(os.tmpdir(), `castle-probe-${crypto.randomBytes(8).toString('hex')}.ts`);
    try {
        await fs.writeFile(tmp, segmentBuffer);
        const { stdout } = await execFileAsync(FFPROBE, [
            '-v', 'error',
            '-show_entries', 'stream=index,codec_name,profile,codec_type,sample_rate,channels,width,height:stream_tags=language',
            '-of', 'json', tmp,
        ], { maxBuffer: 4 * 1024 * 1024 });
        const streams = (JSON.parse(stdout).streams || []);
        const video = streams.find(s => s.codec_type === 'video');
        const audio = streams
            .filter(s => s.codec_type === 'audio')
            .map(s => ({
                index: s.index,
                codec: s.codec_name,
                // AAC object type (LC / HE-AAC / HE-AACv2). The demux is -c copy,
                // so this is also the codec of every served audio segment, and
                // the master's CODECS is filled from it (audioCodecString).
                profile: s.profile || null,
                sampleRate: Number(s.sample_rate) || 0,
                channels: Number(s.channels) || 2,
                language: (s.tags && s.tags.language) || null,
            }));
        // Carry the video dimensions through so the republished master can
        // advertise RESOLUTION. Without it our own demux master was the one
        // manifest a probe could not read a quality out of.
        return {
            videoIndex: video ? video.index : 0,
            videoWidth: video && Number(video.width) ? Number(video.width) : null,
            videoHeight: video && Number(video.height) ? Number(video.height) : null,
            audio,
        };
    } finally {
        fs.unlink(tmp).catch(() => {});
    }
}

// RFC 6381 codec string for one probed audio track, for the master's CODECS.
// Only pairs ffprobe actually reported: a probe stored before `profile` was
// read has none, and gets null, so the master stays video-only rather than
// naming a codec nobody measured.
const AAC_PROFILE_CODECS = { lc: 'mp4a.40.2', 'he-aac': 'mp4a.40.5', 'he-aacv2': 'mp4a.40.29' };
function audioCodecString(track) {
    if (!track || String(track.codec || '').toLowerCase() !== 'aac' || !track.profile) return null;
    return AAC_PROFILE_CODECS[String(track.profile).toLowerCase()] || null;
}

// Pulls one elementary stream out of a segment. `-c copy` so this is a remux,
// not a transcode. ffmpeg needs a real file for TS input seeking, so the
// segment lands in tmp for the duration of the call.
// The PTS a segment actually starts at, in seconds, for one track type.
//
// Needed because a hybrid pairs two providers whose timelines do not start at
// the same place, and the shift must be MEASURED per title rather than
// hardcoded: 1.478556s is what Devara happens to carry, not a constant of the
// provider. Returns null when the segment cannot be probed, so a caller can
// fall back to no shift rather than to a wrong one.
async function probeStartPts(segmentBuffer, kind = 'a') {
    const tmp = path.join(os.tmpdir(), `castle-pts-${crypto.randomBytes(8).toString('hex')}.ts`);
    try {
        await fs.writeFile(tmp, segmentBuffer);
        const { stdout } = await execFileAsync(FFPROBE, [
            '-v', 'error',
            '-select_streams', `${kind}:0`,
            '-show_entries', 'stream=start_time',
            '-of', 'json', tmp,
        ], { maxBuffer: 1024 * 1024 });
        const v = Number(((JSON.parse(stdout).streams || [])[0] || {}).start_time);
        return Number.isFinite(v) ? v : null;
    } catch {
        return null;
    } finally {
        fs.unlink(tmp).catch(() => {});
    }
}

// Elementary-stream bytes per PID: every PES payload of the segment, PES
// headers stripped, concatenated in order. Pure, so it is testable on a buffer.
function pidPayloads(buf) {
    const out = new Map();
    for (let o = 0; o + 188 <= buf.length; o += 188) {
        if (buf[o] !== 0x47) break;
        const pid = ((buf[o + 1] & 0x1f) << 8) | buf[o + 2];
        const afc = (buf[o + 3] >> 4) & 3;
        if (!(afc & 1)) continue;
        let p = o + 4;
        if (afc & 2) p += 1 + buf[p];
        if (p >= o + 188) continue;
        let payload = buf.subarray(p, o + 188);
        if (buf[o + 1] & 0x40) {
            // PES start: 00 00 01, stream id, length (2), flags (2), header length.
            if (payload.length < 9 || payload[0] !== 0 || payload[1] !== 0 || payload[2] !== 1) continue;
            payload = payload.subarray(Math.min(payload.length, 9 + payload[8]));
        }
        if (!out.has(pid)) out.set(pid, []);
        out.get(pid).push(payload);
    }
    const joined = new Map();
    for (const [pid, parts] of out) joined.set(pid, Buffer.concat(parts));
    return joined;
}

// CastleTV declares every language PID in the PMT, but some carry NO packets
// for the opening of a film. Measured 2026-12-25 on Vikram (743563), 720p and
// 480p: segments 0, 1, 2, 5 and 20 hold no packets on tel/tam/hin (PIDs
// 0x101/0x102/0x104), while mal and kan (0x103/0x105) carry byte-identical
// audio; by segment 200 all five carry their own audio. ffprobe reports
// sample_rate 0 for the empty PIDs and `ffmpeg -map 0:1 -c copy` fails with
// "sample rate not set", so the Telugu rendition's segment 0 was a 502 on
// every retry and the film never started.
//
// Returns how to fill such a track, or null when the track is not measurably
// absent (the caller then rethrows the real error):
// - 'shared': two or more other audio tracks carry byte-identical audio in
//   this segment, so it belongs to no one language (logos, music). It is
//   served under the requested track's language tag. Nothing is relabelled
//   that differs between languages.
// - 'silence': otherwise, silent AAC at the segment's rate and timing, so the
//   track plays on through the gap and its own audio follows when it starts.
async function absentTrackPlan(inFile, segmentBuffer, streamIndex) {
    let streams;
    try {
        const { stdout } = await execFileAsync(FFPROBE, [
            '-v', 'error',
            '-show_entries', 'stream=index,id,codec_type,sample_rate,channels,start_time,duration:stream_tags=language',
            '-of', 'json', inFile,
        ], { maxBuffer: 4 * 1024 * 1024 });
        streams = JSON.parse(stdout).streams || [];
    } catch {
        return null;
    }
    const pidOf = (s) => parseInt(s.id, 16);
    const target = streams.find((s) => s.index === Number(streamIndex));
    if (!target || target.codec_type !== 'audio' || !Number.isFinite(pidOf(target))) return null;
    const payloads = pidPayloads(segmentBuffer);
    const bytesOf = (s) => payloads.get(pidOf(s)) || Buffer.alloc(0);
    if (bytesOf(target).length > 0) return null;
    const language = (target.tags && target.tags.language) || null;
    const donors = streams.filter((s) => s !== target && s.codec_type === 'audio'
        && Number(s.sample_rate) > 0 && bytesOf(s).length > 0);
    for (const d of donors) {
        const same = donors.filter((o) => bytesOf(o).equals(bytesOf(d)));
        if (same.length >= 2) {
            return { kind: 'shared', donorIndex: d.index, language, sharedBy: same.map((o) => o.index) };
        }
    }
    const video = streams.find((s) => s.codec_type === 'video');
    const timed = [...donors, video].filter((s) => s && Number.isFinite(Number(s.start_time)) && Number(s.duration) > 0);
    if (!timed.length) return null;
    const start = Math.min(...timed.map((s) => Number(s.start_time)));
    const end = Math.max(...timed.map((s) => Number(s.start_time) + Number(s.duration)));
    const ref = donors[0] || {};
    return {
        kind: 'silence', language, start, duration: end - start,
        sampleRate: Number(ref.sample_rate) || 48000,
        channels: Number(ref.channels) || 2,
    };
}

// `ptsOffsetSeconds` rebases the output onto a DIFFERENT stream's timeline.
//
// Only a hybrid needs it. A Castle stream played on its own is already
// self-consistent - measured on Devara (811941), its own segment 0 carries
// video at 1.525s and audio at 1.478556s, 47ms apart and imperceptible - so
// the default of 0 leaves standalone demux playback byte-identical.
//
// A hybrid is the problem case: showsst video segment 0 starts at PTS 0.000
// while Castle audio segment 0 starts at 1.478556. hls.js aligns the two by
// PTS, so without a shift the borrowed audio runs ~1.48s late for the whole
// film. Measured constant, not drift: the gap between playlist position and
// real PTS held at 1.478/1.401/1.422/1.406/1.413s across segments
// 1/500/1500/2500/3370 of a 170-minute film.
async function extractTrack(segmentBuffer, streamIndex, ptsOffsetSeconds = 0) {
    const id = crypto.randomBytes(8).toString('hex');
    const inFile = path.join(os.tmpdir(), `castle-in-${id}.ts`);
    const outFile = path.join(os.tmpdir(), `castle-out-${id}.ts`);
    const offsetArgs = (seconds) => (seconds ? ['-output_ts_offset', String(seconds)] : []);
    const copyArgs = (index, language) => [
        '-v', 'error',
        '-i', inFile,
        '-map', `0:${index}`,
        '-c', 'copy',
        // Keeping the original timestamps is what lets hls.js line the
        // separated audio and video back up. Letting ffmpeg regenerate
        // them would slide the tracks apart across segment boundaries.
        '-copyts',
        // Applied on top of -copyts, which preserves the source timestamps
        // and keeps the track self-consistent across segment boundaries.
        // This shifts that whole preserved timeline by a constant so it
        // lines up with the video provider's baseline.
        ...offsetArgs(ptsOffsetSeconds),
        ...(language ? ['-metadata:s:a:0', `language=${language}`] : []),
        '-muxdelay', '0', '-muxpreload', '0',
        '-f', 'mpegts', outFile, '-y',
    ];
    try {
        await fs.writeFile(inFile, segmentBuffer);
        try {
            await execFileAsync(FFMPEG, copyArgs(streamIndex), { maxBuffer: 64 * 1024 * 1024 });
        } catch (copyError) {
            // Only a track MEASURED as absent from this segment is filled in;
            // any other failure is rethrown unchanged (see absentTrackPlan).
            const plan = await absentTrackPlan(inFile, segmentBuffer, streamIndex);
            if (!plan) throw copyError;
            if (plan.kind === 'shared') {
                await execFileAsync(FFMPEG, copyArgs(plan.donorIndex, plan.language), { maxBuffer: 64 * 1024 * 1024 });
            } else {
                // AAC priming: the encoder starts 1024 samples early, so the
                // offset is moved by that much to start where the segment does.
                const start = plan.start + 1024 / plan.sampleRate + (Number(ptsOffsetSeconds) || 0);
                await execFileAsync(FFMPEG, [
                    '-v', 'error',
                    '-f', 'lavfi', '-i', `anullsrc=r=${plan.sampleRate}:cl=${plan.channels === 1 ? 'mono' : 'stereo'}`,
                    '-t', String(plan.duration),
                    '-c:a', 'aac', '-b:a', '64k',
                    ...offsetArgs(start),
                    ...(plan.language ? ['-metadata:s:a:0', `language=${plan.language}`] : []),
                    '-muxdelay', '0', '-muxpreload', '0',
                    '-f', 'mpegts', outFile, '-y',
                ], { maxBuffer: 64 * 1024 * 1024 });
            }
            console.log(`[castle-demux] track ${streamIndex} (${plan.language || 'und'}) has no packets in this segment:`
                + ` served ${plan.kind === 'shared' ? `the audio tracks ${plan.sharedBy.join('+')} share` : `${plan.duration.toFixed(2)}s of silence`}`);
        }
        return await fs.readFile(outFile);
    } finally {
        fs.unlink(inFile).catch(() => {});
        fs.unlink(outFile).catch(() => {});
    }
}

// The memory cache is keyed on the signed playlist url, which Castle re-signs
// on every resolve, so it only helps within one burst. The persisted layer
// (audio_evidence, utils/store.js) is keyed on the MEDIA identity - query and
// the rotating `_<NNN>.m3u8` suffix dropped, as castletv.js mediaIdentity() -
// so a probe of this file in any earlier request or process is reused and the
// segment fetch + ffprobe are skipped. The layout (stream indices, language
// tags) is a property of the file, so it does not go stale.
function getProbe(playlistUrl) {
    const hit = probeCache.get(playlistUrl);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    probeCache.delete(playlistUrl);
    try {
        const { getStore, mediaIdentityOf, resolveAudioEvidence } = require('./store');
        const ev = resolveAudioEvidence(getStore().audioEvidenceFor(mediaIdentityOf(playlistUrl)), 'castle');
        if (ev.probe && Array.isArray(ev.probe.audio)) {
            probeCache.set(playlistUrl, { value: ev.probe, expiresAt: Date.now() + PROBE_TTL_MS });
            return ev.probe;
        }
    } catch (e) {
        console.warn(`[castle-demux] evidence read failed: ${e.message}`);
    }
    return null;
}

function setProbe(playlistUrl, value) {
    probeCache.set(playlistUrl, { value, expiresAt: Date.now() + PROBE_TTL_MS });
    // A probe that found no audio may be one bad segment, not the file:
    // keep it for the memory TTL only, never persist it.
    if (!value || !Array.isArray(value.audio) || !value.audio.length) return;
    try {
        const { getStore, mediaIdentityOf } = require('./store');
        getStore().putAudioEvidence({ mediaIdentity: mediaIdentityOf(playlistUrl), provider: 'castletv',
            source: 'ffprobe', lang: '', detail: { kind: 'castle', value } });
    } catch (e) {
        console.warn(`[castle-demux] evidence write failed: ${e.message}`);
    }
}

setInterval(() => {
    const now = Date.now();
    for (const [k, v] of probeCache) if (v.expiresAt < now) probeCache.delete(k);
}, 5 * 60 * 1000).unref();

module.exports = {
    FFMPEG, FFPROBE, LANG_NAMES, langName,
    probeTracks, probeStartPts, extractTrack, getProbe, setProbe, audioCodecString,
    pidPayloads, absentTrackPlan,
};
