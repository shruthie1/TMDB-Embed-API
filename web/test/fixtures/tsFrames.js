// MPEG-TS segments rebuilt from REAL frame times, for tsFrameTimes.js.
//
// Each frame is [PTS - base, DTS - base, POC, flags] in decode order, read
// 2026-12-25 from CastleTV segments with ffprobe and checked against ffmpeg's
// display order. flags: 1 IDR, 2 reference picture, 4 PES carries no DTS.
// Vikram (movie/743563, 720p) segments 245 and 246 repeat every third time;
// Leo (movie/949229, 720p) segment 195 is a clean file. No picture data is
// kept: each frame is an SPS/PPS (IDR only) and a slice header.
import { buildTs, CASTLE } from './ts';

// VIKRAM_245: 245.ts, first DTS 72411001
export const VIKRAM_245 = { base: 72411001, frames: [[11249,0,0,3],[44999,7499,16,2],[29999,11249,8,2],[22499,11250,4,2],[18749,18749,2,4],[22499,22499,6,4],[33749,22500,12,2],[33749,29999,10,0],[41249,33749,14,0],[74999,33750,32,2],[56249,41249,24,2],[52499,44999,20,2],[45000,45000,18,4],[56249,52499,22,0],[67499,56249,28,2],[63749,56250,26,0],[67499,63749,30,0],[101249,67499,48,2],[89999,67500,40,2],[78749,74999,36,2],[78749,78749,34,4],[86249,78750,38,0],[97499,86249,44,2],[89999,89999,42,4],[101249,90000,46,0],[134999,97499,64,2],[119999,101249,56,2],[112499,101250,52,2],[108749,108749,50,4],[112499,112499,54,4],[123749,112500,60,2],[123749,119999,58,0],[131249,123749,62,0],[164999,123750,80,2],[146249,131249,72,2],[142499,134999,68,2],[135000,135000,66,4],[146249,142499,70,0],[157499,146249,76,2],[153749,146250,74,0],[157499,153749,78,0],[179999,157499,90,2],[168749,157500,84,2],[168749,164999,82,2],[176249,168749,86,2],[179999,168750,88,0]] };
// VIKRAM_246: 246.ts, first DTS 72587250
export const VIKRAM_246 = { base: 72587250, frames: [[11250,0,0,3],[26250,3750,8,2],[15000,3751,4,2],[15000,11250,2,0],[22500,15000,6,0],[37500,15001,16,2],[33750,22500,12,2],[26250,26250,10,4],[37500,26251,14,0],[71250,33750,32,2],[56250,37500,24,2],[48750,37501,20,2],[45000,45000,18,4],[48750,48750,22,4],[60000,48751,28,2],[60000,56250,26,0],[67500,60000,30,0],[101250,60001,48,2],[82500,67500,40,2],[78750,71250,36,2],[71251,71251,34,4],[82500,78750,38,0],[93750,82500,44,2],[90000,82501,42,0],[93750,90000,46,0],[116250,93750,56,2],[105000,93751,52,2],[105000,101250,50,0],[112500,105000,54,0],[127500,105001,64,2],[123750,112500,60,2],[116250,116250,58,4],[127500,116251,62,0],[146250,123750,72,2],[138750,127500,68,2],[135000,127501,66,0],[138750,135000,70,0],[161250,138750,82,2],[150000,138751,76,2],[150000,146250,74,2],[157500,150000,78,2],[161250,150001,80,0]] };
// CLEAN_949229_195: 195.ts, first DTS 54321000
export const CLEAN_949229_195 = { base: 54321000, frames: [[11250,0,0,3],[41250,3750,16,2],[26250,7500,8,2],[18750,11250,4,2],[15000,15000,2,4],[22500,18750,6,0],[33750,22500,12,2],[30000,26250,10,0],[37500,30000,14,0],[71250,33750,32,2],[56250,37500,24,2],[48750,41250,20,2],[45000,45000,18,4],[52500,48750,22,0],[63750,52500,28,2],[60000,56250,26,0],[67500,60000,30,0],[101250,63750,48,2],[86250,67500,40,2],[78750,71250,36,2],[75000,75000,34,4],[82500,78750,38,0],[93750,82500,44,2],[90000,86250,42,0],[97500,90000,46,0],[131250,93750,64,2],[116250,97500,56,2],[108750,101250,52,2],[105000,105000,50,4],[112500,108750,54,0],[123750,112500,60,2],[120000,116250,58,0],[127500,120000,62,0],[157500,123750,78,2],[142500,127500,70,2],[135000,131250,66,2],[138750,135000,68,0],[150000,138750,74,2],[146250,142500,72,0],[153750,146250,76,0]] };

class BitWriter {
  constructor() { this.bits = []; }
  u(n, v) { for (let k = n - 1; k >= 0; k--) this.bits.push(Math.floor(v / 2 ** k) % 2); return this; }
  ue(v) { const x = v + 1; const n = Math.floor(Math.log2(x)); return this.u(n, 0).u(n + 1, x); }
  bytes() {
    const b = [...this.bits, 1];
    while (b.length % 8) b.push(0);
    const raw = [];
    for (let i = 0; i < b.length; i += 8) raw.push(parseInt(b.slice(i, i + 8).join(''), 2));
    const out = []; // emulation prevention
    let zeros = 0;
    for (const x of raw) {
      if (zeros >= 2 && x <= 3) { out.push(3); zeros = 0; }
      out.push(x);
      zeros = x === 0 ? zeros + 1 : 0;
    }
    return out;
  }
}

const POC_BITS = 7;
const nal = (type, ref, body) => [0, 0, 0, 1, (ref << 5) | type, ...body];

export function sps({ pocType = 0 } = {}) {
  const w = new BitWriter().u(8, 100).u(8, 0).u(8, 32).ue(0) // High, level 3.2, id 0
    .ue(1).ue(0).ue(0).u(1, 0).u(1, 0)                        // 4:2:0, 8 bit, no scaling lists
    .ue(2).ue(pocType);                                       // frame_num 6 bits
  if (pocType === 0) w.ue(POC_BITS - 4);
  w.ue(4).u(1, 0).ue(106).ue(44).u(1, 1);                     // refs, 1712x720, frames only
  return nal(7, 3, w.bytes());
}
const pps = () => nal(8, 3, new BitWriter().ue(0).ue(0).bytes());
function slice(f, i) {
  const idr = f[3] & 1;
  const w = new BitWriter().ue(0).ue(idr ? 7 : 5).ue(0).u(6, i % 64);
  if (idr) w.ue(0);
  w.u(POC_BITS, f[2] % (1 << POC_BITS)).u(8, 0x9a);
  return nal(idr ? 5 : 1, f[3] & 2 ? 2 : 0, w.bytes());
}

function time(prefix, t) {
  return [(prefix << 4) | ((Math.floor(t / 2 ** 30) & 7) << 1) | 1, (t >>> 22) & 0xff,
    (((t >>> 15) & 0x7f) << 1) | 1, (t >>> 7) & 0xff, ((t & 0x7f) << 1) | 1];
}

function packets(pid, data, cc) {
  const out = [];
  for (let off = 0, first = true; off < data.length || first; first = false) {
    const p = new Uint8Array(188).fill(0xff);
    p[0] = 0x47; p[1] = (first ? 0x40 : 0) | (pid >> 8); p[2] = pid & 0xff;
    const left = data.length - off;
    if (left >= 184) { p[3] = 0x10 | (cc.n++ & 15); p.set(data.subarray(off, off + 184), 4); off += 184; }
    else { // adaptation field stuffing fills the last packet
      p[3] = 0x30 | (cc.n++ & 15); p[4] = 183 - left; if (p[4]) p[5] = 0x00;
      p.set(data.subarray(off), 188 - left); off = data.length;
    }
    out.push(p);
  }
  return out;
}

/**
 * A TS segment: PAT, PMT (H.264 0x100 and five tagged AAC tracks), then each
 * frame's PES, with one audio packet per language after every video frame.
 * `bodyBytes` pads each picture so most frames span several packets.
 */
export function buildFrames({ base, frames }, { pocType = 0, bodyBytes = 300, noSps = false } = {}) {
  const head = buildTs(CASTLE).subarray(0, 188 * 2);
  const audio = buildTs(CASTLE).subarray(188 * 3);
  const parts = [head];
  const cc = { n: 0 };
  frames.forEach((f, i) => {
    const es = [...(f[3] & 1 && !noSps ? [...sps({ pocType }), ...pps()] : []), ...slice(f, i)];
    const body = [...es, ...new Array(bodyBytes).fill(0).map((_, k) => 0x40 + (k % 64))];
    const ptsOnly = f[3] & 4;
    const hdr = [0, 0, 1, 0xe0, 0, 0, 0x80, ptsOnly ? 0x80 : 0xc0, ptsOnly ? 5 : 10,
      ...time(ptsOnly ? 2 : 3, base + f[0]), ...(ptsOnly ? [] : time(1, base + f[1]))];
    for (const p of packets(0x100, new Uint8Array([...hdr, ...body]), cc)) parts.push(p);
    parts.push(audio);
  });
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0;
  for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
