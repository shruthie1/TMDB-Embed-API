'use strict';
// Synthetic ISO BMFF files for the mp4 audio-language tests.
function box(type, ...parts) {
    const body = Buffer.concat(parts);
    const h = Buffer.alloc(8);
    h.writeUInt32BE(8 + body.length, 0);
    h.write(type, 4, 'latin1');
    return Buffer.concat([h, body]);
}
function packLang(l) {
    return ((l.charCodeAt(0) - 0x60) << 10) | ((l.charCodeAt(1) - 0x60) << 5) | (l.charCodeAt(2) - 0x60);
}
function trak({ handler, lang, pad = 0 }) {
    const mdhd = Buffer.alloc(24); // version 0: flags, ctime, mtime, timescale, duration, lang, quality
    mdhd.writeUInt32BE(1000, 12);
    mdhd.writeUInt16BE(packLang(lang), 20);
    const hdlr = Buffer.concat([Buffer.alloc(8), Buffer.from(handler, 'latin1'), Buffer.alloc(12), Buffer.from('Handler\0')]);
    const stbl = box('stbl', Buffer.alloc(pad));
    return box('trak', box('tkhd', Buffer.alloc(84)), box('mdia', box('mdhd', mdhd), box('hdlr', hdlr), box('minf', stbl)));
}
// A minimal ISO BMFF file: ftyp, moov (mvhd + traks), mdat.
// mvhd: zeros (no length) unless { timescale, duration } is given;
// version 1 (64-bit times) with { mvhdV1: true }.
function mvhd({ timescale = 0, duration = 0, mvhdV1 = false } = {}) {
    const b = Buffer.alloc(mvhdV1 ? 112 : 100);
    if (mvhdV1) { b[0] = 1; b.writeUInt32BE(timescale, 20); b.writeBigUInt64BE(BigInt(duration), 24); }
    else { b.writeUInt32BE(timescale, 12); b.writeUInt32BE(duration, 16); }
    return box('mvhd', b);
}
// { freeBoxes, freePad }: a 'free' box of freePad bytes, then freeBoxes empty
// 'free' boxes, between mvhd and the traks (a hostile moov: each box past
// the head costs one read).
function freeRun(freeBoxes = 0, freePad = 0) {
    if (!freeBoxes && !freePad) return [];
    return [box('free', Buffer.alloc(freePad)), ...Array.from({ length: freeBoxes }, () => box('free'))];
}
function buildTestMp4({ tracks, moovLast = false, timescale, duration, mvhdV1, freeBoxes, freePad }) {
    const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isomavc1', 'latin1'));
    const moov = box('moov', mvhd({ timescale, duration, mvhdV1 }), ...freeRun(freeBoxes, freePad), ...tracks.map(trak));
    const mdat = box('mdat', Buffer.alloc(300000));
    return moovLast ? Buffer.concat([ftyp, mdat, moov]) : Buffer.concat([ftyp, moov, mdat]);
}


module.exports = { buildTestMp4 };
