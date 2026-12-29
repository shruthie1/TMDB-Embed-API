'use strict';

// The audio tracks of a remote MP4 as ffprobe lists them, read in plain JS with
// a few ranged GETs. For a host with no child process (lib/runtime/environment
// childProcesses false), where lib/media/mp4AudioProbe cannot run ffprobe.
//
// Same answer shape as mp4AudioProbe's ffprobe parse: one entry per 'soun'
// track, in file order, { language, codec, channels }, where language is the
// raw tag ffprobe would print: mdhd's (ffprobe 9.0.1 ignores an elng box,
// tested 2026-12-29). Measured against
// ffprobe 9.0.1 on every MP4 in ~/.chitram-fixtures and on generated layouts
// (test/mp4TagReader.test.js). The Mac language table below is ffprobe's own,
// read back by patching mdhd codes 0..159 (2026-12-29).
//
// Never a guess. null when the file cannot be read to the end of every audio
// track's header: moov not found inside the read limit, a box that does not
// fit, a read that fails. A field ffprobe would fill but this reader cannot
// work out (an unknown sample entry's codec, E-AC-3 with dependent
// substreams) is null.

const CHUNK = 64 * 1024;
const MAX_READS = 24;
const MAX_TOP_BOXES = 32;
const MAX_TRAKS = 16;
const MAX_DEPTH = 8;

// ffprobe's mdhd Mac language codes (code < 0x400). 34, 58, 95-127 give no tag.
const MAC = ['eng', 'fra', 'ger', 'ita', 'dut', 'sve', 'spa', 'dan', 'por', 'nor', 'heb', 'jpn', 'ara', 'fin', 'gre',
    'ice', 'mlt', 'tur', 'hr ', 'chi', 'urd', 'hin', 'tha', 'kor', 'lit', 'pol', 'hun', 'est', 'lav', 'smi', 'fo ', 'per',
    'rus', 'chi', null, 'iri', 'alb', 'ron', 'ces', 'slk', 'slv', 'yid', 'sr ', 'mac', 'bul', 'ukr', 'bel', 'uzb', 'kaz',
    'aze', 'aze', 'arm', 'geo', 'mol', 'kir', 'tgk', 'tuk', 'mon', null, 'pus', 'kur', 'kas', 'snd', 'tib', 'nep', 'san',
    'mar', 'ben', 'asm', 'guj', 'pa ', 'ori', 'mal', 'kan', 'tam', 'tel', 'sin', 'bur', 'khm', 'lao', 'vie', 'ind', 'tgl',
    'may', 'may', 'amh', 'tir', 'orm', 'som', 'swa', 'kin', 'run', 'nya', 'mlg', 'epo'];
const MAC_HIGH = { 128: 'wel', 129: 'baq', 130: 'cat', 131: 'lat', 132: 'que', 133: 'grn', 134: 'aym', 135: 'tat', 136: 'uig', 137: 'dzo', 138: 'jav' };

function mdhdLanguage(code) {
    if (code >= 0x400 && code !== 0x7fff) {
        const c = (n) => String.fromCharCode(((code >> n) & 31) + 0x60);
        return `${c(10)}${c(5)}${c(0)}`;
    }
    if (code < MAC.length) return MAC[code];
    return MAC_HIGH[code] || null;
}

// ffmpeg's codec for a sample entry type, and for mp4a by esds object type.
const ENTRY_CODEC = { 'ac-3': 'ac3', 'ec-3': 'eac3', Opus: 'opus', fLaC: 'flac', alac: 'alac', '.mp3': 'mp3',
    samr: 'amr_nb', sawb: 'amr_wb', 'ac-4': 'ac4', dtsc: 'dts', dtsh: 'dts', dtsl: 'dts', twos: 'pcm_s16be', sowt: 'pcm_s16le' };
const OTI_CODEC = { 0x40: 'aac', 0x66: 'aac', 0x67: 'aac', 0x68: 'aac', 0x69: 'mp3', 0x6b: 'mp3', 0xa5: 'ac3', 0xa6: 'eac3', 0xa9: 'dts', 0xad: 'opus', 0xdd: 'vorbis' };
const AAC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 8, 0, 0, 0, 7, 8, 0, 8, 0];
const AC3_CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5];
// ffprobe takes a track's type from its sample entry whenever the hdlr type is not 'vide' or
// 'soun' (tested 2026-12-29: an AAC entry under 'text', 'meta', 'tmcd' or a damaged 'sou1' is
// listed as audio). So only these handlers are known, and a known non-audio one other than
// 'vide' counts as "not audio" only when its sample entry is a known non-audio type.
const OTHER_HANDLERS = new Set(['text', 'sbtl', 'subt', 'subp', 'clcp', 'meta', 'hint', 'tmcd', 'odsm', 'sdsm']);
const NON_AUDIO_ENTRIES = new Set(['tx3g', 'text', 'wvtt', 'stpp', 'sbtt', 'stxt', 'c608', 'c708', 'tmcd', 'rtp ', 'srtp',
    'mett', 'metx', 'mebx', 'urim', 'mp4s', 'dfxp']);

class OutOfReach extends Error {}

/** A byte source over `read(start, end)` (inclusive, Buffer back), with a read count limit. */
function byteSource(read) {
    const parts = []; // { off, buf }
    let reads = 0;
    let eof = Infinity;
    async function get(off, len) {
        for (const p of parts) if (off >= p.off && off + len <= p.off + p.buf.length) return p.buf.subarray(off - p.off, off - p.off + len);
        if (off + len > eof) throw new OutOfReach('past end of file');
        if (reads >= MAX_READS) throw new OutOfReach('read limit');
        reads += 1;
        const want = Math.max(len, CHUNK);
        const buf = await read(off, off + want - 1);
        if (!Buffer.isBuffer(buf)) throw new OutOfReach('read failed');
        if (buf.length < want) eof = off + buf.length;
        parts.push({ off, buf });
        if (buf.length < len) throw new OutOfReach('past end of file');
        return buf.subarray(0, len);
    }
    return { get, reads: () => reads };
}

async function boxAt(src, off, end) {
    if (off + 8 > end) return null;
    const h = await src.get(off, Math.min(16, end - off));
    let size = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    let header = 8;
    if (size === 1) {
        if (h.length < 16) return null;
        size = Number(h.readBigUInt64BE(8));
        header = 16;
    } else if (size === 0) {
        size = end - off;
    }
    if (size < header || off + size > end) return null;
    return { type, off, size, header, end: off + size };
}

async function children(src, box, fn, depth = 0) {
    if (depth > MAX_DEPTH) throw new OutOfReach('too deep');
    for (let at = box.off + box.header; at + 8 <= box.end;) {
        const b = await boxAt(src, at, box.end);
        if (!b) throw new OutOfReach(`bad box inside ${box.type}`);
        if ((await fn(b, depth)) === false) return;
        at = b.end;
    }
}

// The first sample entry of stsd: codec and channels as ffprobe states them.
async function sampleEntry(src, stsd) {
    const body = stsd.off + stsd.header;
    const head = await src.get(body, 8);
    if (head.readUInt32BE(4) < 1) return { codec: null, channels: null };
    const entry = await boxAt(src, body + 8, stsd.end);
    if (!entry) throw new OutOfReach('bad sample entry');
    const fixed = await src.get(entry.off + 8, Math.min(28, entry.size - 8));
    if (fixed.length < 28) return { codec: ENTRY_CODEC[entry.type] || null, channels: null };
    const version = fixed.readUInt16BE(8);
    let channels = version === 2 ? null : fixed.readUInt16BE(16) || null;
    let codec = ENTRY_CODEC[entry.type] || null;
    const kidsAt = entry.off + 36 + (version === 1 ? 16 : version === 2 ? 36 : 0);
    if (kidsAt > entry.end) return { codec, channels };
    const kids = { off: kidsAt - 8, header: 8, end: entry.end, type: entry.type };
    const visit = async (b) => {
        if (b.type === 'wave') { await children(src, b, visit); return; }
        const d = await src.get(b.off + b.header, Math.min(b.size - b.header, 256));
        if (b.type === 'esds') esds(d, channels, (c, n) => { codec = c; channels = n; });
        else if (b.type === 'dac3' && d.length >= 3) channels = AC3_CHANNELS[(d[1] >> 3) & 7] + ((d[1] >> 2) & 1);
        else if (b.type === 'dec3' && d.length >= 5) channels = dec3Channels(d);
        else if (b.type === 'dOps' && d.length >= 2) channels = d[1] || null;
        else if (b.type === 'dfLa' && d.length >= 4 + 4 + 13) channels = ((d[8 + 12] >> 1) & 7) + 1;
        else if (b.type === 'alac' && d.length >= 4 + 10) channels = d[4 + 9] || null;
    };
    await children(src, kids, visit);
    return { codec, channels };
}

// ES_Descriptor -> DecoderConfigDescriptor (object type) -> DecoderSpecificInfo (AAC AudioSpecificConfig).
function esds(d, channels, set) {
    let i = 4; // full box version and flags
    const len = () => { let n = 0; for (let k = 0; k < 4 && i < d.length; k++) { const b = d[i++]; n = (n << 7) | (b & 0x7f); if (!(b & 0x80)) break; } return n; };
    if (d[i++] !== 0x03) return set(null, channels);
    len();
    i += 2;
    const flags = d[i++];
    if (flags & 0x80) i += 2;
    if (flags & 0x40) i += 1 + d[i];
    if (flags & 0x20) i += 2;
    if (d[i++] !== 0x04) return set(null, channels);
    len();
    const oti = d[i];
    const codec = OTI_CODEC[oti] || null;
    i += 13;
    if (codec !== 'aac' || d[i++] !== 0x05) return set(codec, channels);
    const n = len();
    const asc = d.subarray(i, i + n);
    if (asc.length < 2) return set(codec, channels);
    let bit = 0;
    const bits = (k) => { let v = 0; for (let j = 0; j < k; j++, bit++) v = (v << 1) | ((asc[bit >> 3] >> (7 - (bit & 7))) & 1); return v; };
    let aot = bits(5);
    if (aot === 31) aot = 32 + bits(6);
    if (bits(4) === 15) bits(24);
    const config = bits(4);
    let ch = AAC_CHANNELS[config] || channels;
    if (aot === 29 && config === 1) ch = 2; // parametric stereo decodes to two channels
    return set(codec, ch || null);
}

// E-AC-3 (dec3): the first independent substream's acmod and lfe. A dependent
// substream adds channels ffprobe reads from the frames: unknown here.
function dec3Channels(d) {
    const acmod = (d[3] >> 1) & 7;
    const lfe = d[3] & 1;
    const numDep = (d[4] >> 1) & 15;
    return numDep ? null : AC3_CHANNELS[acmod] + lfe;
}

async function trakInfo(src, trak) {
    let handler = null;
    let language;
    let mdia = false;
    let stsd = null;
    // Depth 0: trak's children, 1: mdia's, 2: minf's, 3: stbl's. Only the boxes on the way to the
    // sample entry are opened, and none for a 'vide' track, so a film's multi-MB sample tables
    // cost no reads.
    const visit = async (b, depth) => {
        if (depth === 0) {
            if (b.type !== 'mdia') return undefined;
            mdia = true;
            await children(src, b, visit, 1);
            return false;
        }
        if ((depth === 1 && b.type === 'minf') || (depth === 2 && b.type === 'stbl')) {
            if (handler !== 'vide') await children(src, b, visit, depth + 1);
            return undefined;
        }
        if (depth === 3) {
            if (b.type !== 'stsd') return undefined;
            stsd = b;
            return false;
        }
        // The track's type is mdia's own hdlr; QuickTime puts a second one (data handler, 'alis') in minf.
        if (b.type === 'hdlr' && depth === 1) { const d = await src.get(b.off + b.header, 12); handler = d.toString('latin1', 8, 12); }
        else if (b.type === 'mdhd' && depth === 1) {
            const v = (await src.get(b.off + b.header, 1))[0];
            const at = b.off + b.header + 4 + (v === 1 ? 28 : 16);
            language = mdhdLanguage((await src.get(at, 2)).readUInt16BE(0));
        }
        return undefined;
    };
    await children(src, trak, visit, 0);
    // A track whose type cannot be read is unknown, never "not audio": ffprobe may still list it.
    if (!mdia) throw new OutOfReach('track without mdia');
    if (handler === 'vide') return { audio: false };
    if (handler !== 'soun') {
        if (!OTHER_HANDLERS.has(handler)) throw new OutOfReach('unknown track type');
        if (!NON_AUDIO_ENTRIES.has(await entryType(src, stsd))) throw new OutOfReach('unknown sample entry');
        return { audio: false };
    }
    const entry = stsd ? await sampleEntry(src, stsd) : null;
    return { audio: true, language: language || null, codec: entry ? entry.codec : null, channels: entry ? entry.channels : null };
}

// The type of stsd's first sample entry, or null when there is none.
async function entryType(src, stsd) {
    if (!stsd) return null;
    const body = stsd.off + stsd.header;
    if ((await src.get(body, 8)).readUInt32BE(4) < 1) return null;
    const entry = await boxAt(src, body + 8, stsd.end);
    return entry ? entry.type : null;
}

/**
 * The audio tracks of an MP4, or null when they cannot all be read.
 * `read(start, end)` -> Promise<Buffer> of bytes start..end (fewer at the end of the file).
 */
async function audioTracksOf(read) {
    return (await audioTracksDetail(read)).tracks;
}

/**
 * { tracks, reason }: tracks as audioTracksOf; reason says why tracks is null
 * ('read limit', 'past end of file', 'HTTP 403', ...), else null.
 */
async function audioTracksDetail(read) {
    const src = byteSource(read);
    const why = (reason) => ({ tracks: null, reason });
    try {
        let moov = null;
        let at = 0;
        for (let n = 0; n < MAX_TOP_BOXES && !moov; n++) {
            const h = await src.get(at, 16).catch((e) => { if (e instanceof OutOfReach && n > 0) return null; throw e; });
            if (!h || h.length < 8) return why('moov not found');
            let size = h.readUInt32BE(0);
            const type = h.toString('latin1', 4, 8);
            let header = 8;
            if (size === 1) { size = Number(h.readBigUInt64BE(8)); header = 16; }
            if (size === 0) { if (type !== 'moov') return why('moov not found'); }
            if (size !== 0 && size < header) return why('not an mp4');
            if (type === 'moov') { moov = { type, off: at, header, size, end: size ? at + size : Infinity }; break; }
            at += size;
        }
        if (!moov) return why('moov not found');
        const tracks = [];
        let traks = 0;
        await children(src, moov, async (b) => {
            if (b.type !== 'trak') return undefined;
            if (++traks > MAX_TRAKS) throw new OutOfReach('too many tracks');
            const info = await trakInfo(src, b);
            if (info.audio) tracks.push({ language: info.language, codec: info.codec, channels: info.channels });
            return undefined;
        });
        if (!traks) return why('no track');
        return { tracks, reason: null };
    } catch (e) {
        return why(String((e && e.message) || 'read failed').slice(0, 80));
    }
}

/**
 * A ranged reader over HTTP for audioTracksOf. Each read has its own time
 * limit; a status other than 206 (or 200 for a read from 0 of a short file) fails it.
 */
function httpReader(url, headers = {}, { fetchFn = fetch, timeoutMs = 8000 } = {}) {
    return async (start, end) => {
        const r = await fetchFn(url, { headers: { ...headers, Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(timeoutMs) });
        const okWhole = r.status === 200 && start === 0;
        if (r.status !== 206 && !okWhole) {
            if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
            if (r.status === 416) return Buffer.alloc(0);
            throw new Error(`HTTP ${r.status}`);
        }
        return bodyUpTo(r, end - start + 1);
    };
}

// At most `max` bytes of a body; the rest is never downloaded (a 200 answer to
// a ranged GET is the whole film).
async function bodyUpTo(r, max) {
    if (!r.body || !r.body.getReader) return Buffer.from(await r.arrayBuffer()).subarray(0, max);
    const reader = r.body.getReader();
    const parts = [];
    let n = 0;
    while (n < max) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(Buffer.from(value));
        n += value.length;
    }
    if (n >= max) reader.cancel().catch(() => {});
    return Buffer.concat(parts).subarray(0, max);
}

/** The audio tracks of the MP4 at `url`, or null when they cannot all be read. */
async function readAudioTracks(url, headers = {}, opts = {}) {
    return audioTracksOf(httpReader(url, headers, opts));
}

/** { tracks, reason } for the MP4 at `url` (see audioTracksDetail). */
async function readAudioTracksDetail(url, headers = {}, opts = {}) {
    return audioTracksDetail(httpReader(url, headers, opts));
}

module.exports = { audioTracksOf, audioTracksDetail, readAudioTracks, readAudioTracksDetail, httpReader, mdhdLanguage, _limits: { CHUNK, MAX_READS } };
