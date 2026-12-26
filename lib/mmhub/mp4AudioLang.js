'use strict';

// The audio language an mp4 file's own header states: the ISO-639-2 code in
// the mdhd box of its one 'soun' track. Read with small ranged GETs: the
// head of the file (ftyp, moov header, first trak header), then the first
// few KB of each later trak (mdhd and hdlr sit at the start of mdia).
//
// Live 2026-12-23, Srimathi 1737773, VidBolt atlas "Telugu" 480p on bcdnt:
// ftyp@0+32, moov@32+5203763 (faststart), video trak then sound trak, sound
// mdhd "tel". The same MovieBox packaging whose index.mpd `lang` matched
// speech ID on 6 of 6 Telugu titles (providers/multimovies.js MPD_EVIDENCE).
//
// Returns the lower-case code, or null: moov not at the front, no sound
// track, several sound tracks with different codes, a failed read. Never a
// guess. `read(start, end)` -> Buffer of bytes start..end (inclusive).

const HEAD_BYTES = 65536;
const TRAK_BYTES = 4096;
const MAX_TRAKS = 6;
// Every read, the head included. A moov whose other children each sit past
// the head would cost one read per box (review of app 1.2.110: 191,814 reads
// for a 1.6 MB file); past this many there is no answer, never a guess.
const MAX_READS = 12;

function boxAt(buf, off) {
    if (off + 8 > buf.length) return null;
    let size = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    let header = 8;
    if (size === 1) {
        if (off + 16 > buf.length) return null;
        size = Number(buf.readBigUInt64BE(off + 8));
        header = 16;
    }
    if (size !== 0 && size < header) return null;
    return { type, off, size, header };
}

function unpackLang(code) {
    const c = (n) => String.fromCharCode(((code >> n) & 31) + 0x60);
    return `${c(10)}${c(5)}${c(0)}`;
}

// The handler and mdhd language of one trak, from a buffer that starts at
// the trak box. null when the bytes do not reach them.
function trakInfo(buf) {
    const trak = boxAt(buf, 0);
    if (!trak || trak.type !== 'trak') return null;
    const end = Math.min(buf.length, trak.size || buf.length);
    for (let off = trak.header; off < end;) {
        const b = boxAt(buf, off);
        if (!b || !b.size) return null;
        if (b.type === 'mdia') {
            let handler = null;
            let lang = null;
            const mEnd = Math.min(buf.length, off + b.size);
            for (let o = off + b.header; o < mEnd;) {
                const c = boxAt(buf, o);
                if (!c || !c.size) break;
                if (c.type === 'mdhd' && o + c.size <= buf.length) {
                    const v = buf[o + 8];
                    const at = o + 12 + (v === 1 ? 24 : 12) + 4;
                    if (at + 2 <= buf.length) lang = unpackLang(buf.readUInt16BE(at));
                }
                if (c.type === 'hdlr' && o + 20 <= buf.length) handler = buf.toString('latin1', o + 16, o + 20);
                if (handler && lang) break;
                o += c.size;
            }
            return handler && lang ? { handler, lang } : null;
        }
        off += b.size;
    }
    return null;
}

// The film length the moov header states (mvhd duration / timescale), in
// seconds, or null. Read from the bytes already fetched for the language:
// mvhd is moov's first child in faststart files (Leo 949229, 2026-12-24:
// 6407.4 s on all three VidBolt "Telugu" files, the animated Leo).
function mvhdSeconds(buf, moov) {
    const end = Math.min(buf.length, moov.off + (moov.size || buf.length));
    for (let off = moov.off + moov.header, n = 0; off + 8 <= end && n < 4; n++) {
        const b = boxAt(buf, off);
        if (!b || !b.size) return null;
        if (b.type === 'mvhd') {
            const v = buf[off + 8];
            const ts = v === 1 ? off + 28 : off + 20;
            if (ts + (v === 1 ? 12 : 8) > buf.length) return null;
            const scale = buf.readUInt32BE(ts);
            const dur = v === 1 ? Number(buf.readBigUInt64BE(ts + 4)) : buf.readUInt32BE(ts + 4);
            const sec = scale > 0 ? dur / scale : 0;
            return sec > 0 && sec < 86400 && dur !== 0xffffffff ? Math.round(sec * 10) / 10 : null;
        }
        off += b.size;
    }
    return null;
}

// { lang, durationSec }: either may be null. Same reads as before.
async function mp4InfoOf(read) {
    let durationSec = null;
    let reads = 1;
    const lang = await (async () => { try {
        const head = await read(0, HEAD_BYTES - 1);
        let off = 0;
        let moov = null;
        for (let i = 0; i < 8; i++) {
            const b = boxAt(head, off);
            if (!b || !b.size) return null;
            if (b.type === 'moov') { moov = b; break; }
            if (b.type === 'mdat') return null; // moov at the end: not read here
            off += b.size;
        }
        if (!moov) return null;
        durationSec = mvhdSeconds(head, moov);
        const langs = new Set();
        let at = moov.off + moov.header;
        const moovEnd = moov.off + moov.size;
        for (let n = 0; at < moovEnd && n < MAX_TRAKS + 2;) {
            let b = at + 16 <= head.length ? boxAt(head, at) : null;
            let buf = null;
            if (b && b.type === 'trak' && at + Math.min(b.size, TRAK_BYTES) <= head.length) buf = head.subarray(at);
            if (!b || (b.type === 'trak' && !buf)) {
                if (reads >= MAX_READS) return null;
                reads += 1;
                buf = await read(at, at + TRAK_BYTES - 1);
                b = boxAt(buf, 0);
                if (!b) return null;
            }
            if (!b.size) return null;
            if (b.type === 'trak') {
                n += 1;
                if (n > MAX_TRAKS) return null;
                const info = trakInfo(buf || head.subarray(at));
                if (!info) return null;
                if (info.handler === 'soun') langs.add(info.lang.toLowerCase());
            }
            at += b.size;
        }
        return langs.size === 1 ? [...langs][0] : null;
    } catch {
        return null;
    } })();
    return { lang, durationSec };
}

module.exports = { mp4InfoOf, mvhdSeconds, HEAD_BYTES, TRAK_BYTES, MAX_READS };
