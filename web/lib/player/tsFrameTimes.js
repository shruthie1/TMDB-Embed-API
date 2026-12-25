/**
 * Repairs repeated video frame times inside one MPEG-TS segment, in place.
 *
 * CastleTV's Vikram (movie/743563) stamps every third frame with the display
 * time of the frame before it and leaves the next slot empty: display gaps run
 * 42, 0, 83 ms. Chrome shows one frame per time, so hls.js played it at 13.19
 * fps with 127 of 434 frames dropped (2026-12-25). The APK repairs the same
 * files at its renderer (android FrameTimes.kt). This is the web half.
 *
 * TS carries frames in DECODE order. Two frames that share a time are B and P
 * frames, and which one shows first is set by the H.264 picture order count
 * (POC), not by byte order: measured on six Vikram segments, the later-shown
 * frame of a pair was the later-decoded one only 74 times in 151. So the POC is
 * read from each slice header, frames are put in display order, and only the
 * later-shown frame of a pair moves: to the middle of the empty slot.
 *
 * Only the 5-byte PTS and DTS fields of video PES headers change. Audio, the
 * PMT, picture data and every other byte stay as they were, so languages and
 * subtitles are untouched. A frame whose PES has no DTS field decodes at its
 * PTS, so decode times are re-planned to keep decode order (see decodeTimes).
 * A clean segment has no pair and comes back byte for byte. Anything
 * unexpected (no H.264, POC type 1 or 2, fields, a PES without its picture, POC
 * order that disagrees with the times, no decode plan that fits) returns
 * before any byte is written.
 */

const PACKET = 188;
const SYNC = 0x47;
const STREAM_TYPE_H264 = 0x1b;
/** 2 ms at 90 kHz. Vikram's pairs differ by 0 or 1 tick, real frames by 3750. */
const SAME = 180;
/** A frame step between 8 and 70 ms, as on the APK. */
const STEP_MIN = 720;
const STEP_MAX = 6300;
/** Bytes of a PES kept to find the first slice header: SPS, PPS and SEI come first. */
const HEAD_MAX = 16 * 1024;

const pidOf = (u8, i) => ((u8[i + 1] & 0x1f) << 8) | u8[i + 2];

function payloadStart(u8, i) {
  const afc = (u8[i + 3] >> 4) & 0x03;
  if (afc === 1) return i + 4;
  if (afc === 3) return i + 5 + u8[i + 4];
  return -1;
}

function section(u8, pid, tableId) {
  for (let i = 0; i + PACKET <= u8.length; i += PACKET) {
    if (pidOf(u8, i) !== pid || !(u8[i + 1] & 0x40)) continue;
    let s = payloadStart(u8, i);
    if (s < 0 || s >= i + PACKET) continue;
    s += 1 + u8[s];
    if (s + 3 > i + PACKET || u8[s] !== tableId) continue;
    const len = ((u8[s + 1] & 0x0f) << 8) | u8[s + 2];
    if (s + 3 + len > i + PACKET) return null;
    return { start: s, end: s + 3 + len - 4 };
  }
  return null;
}

/** The H.264 PID from the PMT, or -1. */
function videoPid(u8) {
  const pat = section(u8, 0, 0x00);
  if (!pat) return -1;
  let pmtPid = -1;
  for (let p = pat.start + 8; p + 4 <= pat.end; p += 4) {
    const program = (u8[p] << 8) | u8[p + 1];
    if (program !== 0) { pmtPid = ((u8[p + 2] & 0x1f) << 8) | u8[p + 3]; break; }
  }
  if (pmtPid < 0) return -1;
  const pmt = section(u8, pmtPid, 0x02);
  if (!pmt) return -1;
  const s = pmt.start;
  let found = -1;
  for (let p = s + 12 + (((u8[s + 10] & 0x0f) << 8) | u8[s + 11]); p + 5 <= pmt.end;) {
    const type = u8[p];
    const pid = ((u8[p + 1] & 0x1f) << 8) | u8[p + 2];
    if (type === STREAM_TYPE_H264) { if (found >= 0) return -1; found = pid; }
    p += 5 + (((u8[p + 3] & 0x0f) << 8) | u8[p + 4]);
  }
  return found;
}

function readTime(u8, p) {
  return (((u8[p] >> 1) & 0x07) * 1073741824)
    + (u8[p + 1] << 22) + ((u8[p + 2] >> 1) << 15) + (u8[p + 3] << 7) + (u8[p + 4] >> 1);
}

function writeTime(u8, p, t) {
  u8[p] = (u8[p] & 0xf0) | ((Math.floor(t / 1073741824) & 0x07) << 1) | 1;
  u8[p + 1] = (t >>> 22) & 0xff;
  u8[p + 2] = (((t >>> 15) & 0x7f) << 1) | 1;
  u8[p + 3] = (t >>> 7) & 0xff;
  u8[p + 4] = ((t & 0x7f) << 1) | 1;
}

/** RBSP bits of one NAL unit, emulation prevention removed. */
class Bits {
  constructor(u8, from, to) {
    const out = [];
    for (let i = from, zeros = 0; i < to; i++) {
      const b = u8[i];
      if (zeros >= 2 && b === 3) { zeros = 0; continue; }
      zeros = b === 0 ? zeros + 1 : 0;
      out.push(b);
    }
    this.b = out;
    this.i = 0;
  }
  u(n) {
    let v = 0;
    for (let k = 0; k < n; k++) {
      const byte = this.b[this.i >> 3];
      if (byte === undefined) throw new Error('short');
      v = v * 2 + ((byte >> (7 - (this.i & 7))) & 1);
      this.i += 1;
    }
    return v;
  }
  ue() {
    let z = 0;
    while (this.u(1) === 0) if (++z > 31) throw new Error('ue');
    return z ? (2 ** z - 1) + this.u(z) : 0;
  }
  se() { const k = this.ue(); return k & 1 ? (k + 1) / 2 : -k / 2; }
}

const HIGH = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);

function skipScaling(r, size) {
  let last = 8;
  let next = 8;
  for (let j = 0; j < size; j++) {
    if (next !== 0) next = (last + r.se() + 256) % 256;
    last = next === 0 ? last : next;
  }
}

function parseSps(r) {
  const profile = r.u(8);
  r.u(16);
  const id = r.ue();
  let separate = 0;
  if (HIGH.has(profile)) {
    const chroma = r.ue();
    if (chroma === 3) separate = r.u(1);
    r.ue(); r.ue(); r.u(1);
    if (r.u(1)) for (let k = 0; k < (chroma === 3 ? 12 : 8); k++) if (r.u(1)) skipScaling(r, k < 6 ? 16 : 64);
  }
  const frameNumBits = r.ue() + 4;
  const pocType = r.ue();
  if (pocType !== 0) return { id, pocType };
  const pocBits = r.ue() + 4;
  r.ue(); r.u(1); r.ue(); r.ue();
  return { id, pocType, separate, frameNumBits, pocBits, frameOnly: r.u(1) };
}

/** NAL units of an Annex B buffer: [type, ref_idc, start, end]. */
function nals(u8, len) {
  const out = [];
  let start = -1;
  for (let i = 0; i + 2 < len; i++) {
    if (u8[i] !== 0 || u8[i + 1] !== 0 || u8[i + 2] !== 1) continue;
    if (start >= 0) out.push(start);
    start = i + 3;
    i += 2;
  }
  if (start >= 0) out.push(start);
  return out.map((s, k) => {
    let e = k + 1 < out.length ? out[k + 1] - 3 : len;
    while (e > s && u8[e - 1] === 0) e -= 1;
    return [u8[s] & 0x1f, (u8[s] >> 5) & 0x03, s, e];
  });
}

/**
 * Video frames of the segment in decode order, or null to leave it alone.
 * Each frame: { at (offset of its PTS bytes), pts, dts, idr, ref, lsb }.
 */
export function readFrames(u8) {
  if (!(u8 instanceof Uint8Array) || u8.length < PACKET * 4 || u8.length % PACKET) return null;
  for (let i = 0; i < u8.length; i += PACKET) if (u8[i] !== SYNC) return null;
  const pid = videoPid(u8);
  if (pid < 0) return null;

  const pes = [];
  let cur = null;
  for (let i = 0; i < u8.length; i += PACKET) {
    if (pidOf(u8, i) !== pid) continue;
    const p = payloadStart(u8, i);
    if (p < 0 || p >= i + PACKET) continue;
    if (u8[i + 1] & 0x40) {
      if (u8[p] !== 0 || u8[p + 1] !== 0 || u8[p + 2] !== 1 || p + 9 > i + PACKET) return null;
      const flags = u8[p + 7] >> 6;
      const body = p + 9 + u8[p + 8];
      if (!(flags & 2) || p + 14 > i + PACKET || body > i + PACKET) return null;
      if (flags === 3 && p + 19 > i + PACKET) return null;
      // A PES with no DTS field decodes at its PTS: moving its PTS moves its DTS too.
      cur = { at: p + 9, pts: readTime(u8, p + 9), dts: 0, dtsAt: flags === 3 ? p + 14 : -1, head: new Uint8Array(HEAD_MAX), n: 0 };
      cur.dts = flags === 3 ? readTime(u8, p + 14) : cur.pts;
      pes.push(cur);
      const take = Math.min(i + PACKET - body, HEAD_MAX);
      cur.head.set(u8.subarray(body, body + take), 0);
      cur.n = take;
    } else if (cur && cur.n < HEAD_MAX) {
      const take = Math.min(i + PACKET - p, HEAD_MAX - cur.n);
      cur.head.set(u8.subarray(p, p + take), cur.n);
      cur.n += take;
    }
  }
  if (pes.length < 2) return null;

  const sps = new Map();
  const pps = new Map();
  const frames = [];
  for (const e of pes) {
    let pic = null;
    for (const [type, ref, s, end] of nals(e.head, e.n)) {
      if (type === 7) {
        const v = parseSps(new Bits(e.head, s + 1, end));
        if (v.pocType !== 0) return null;
        sps.set(v.id, v);
      } else if (type === 8) {
        const r = new Bits(e.head, s + 1, Math.min(end, s + 16));
        const id = r.ue();
        pps.set(id, r.ue());
      } else if (type === 1 || type === 5) {
        const r = new Bits(e.head, s + 1, Math.min(end, s + 48));
        const firstMb = r.ue();
        r.ue();
        const sp = sps.get(pps.get(r.ue()));
        if (!sp) return null;
        if (firstMb !== 0) { if (!pic) return null; continue; }
        if (pic) return null; // two pictures in one PES
        if (sp.separate) r.u(2);
        r.u(sp.frameNumBits);
        if (!sp.frameOnly && r.u(1)) return null; // field picture
        if (type === 5) r.ue();
        pic = { at: e.at, dtsAt: e.dtsAt, pts: e.pts, dts: e.dts, idr: type === 5, ref, lsb: r.u(sp.pocBits), max: 2 ** sp.pocBits };
      }
    }
    if (!pic) return null;
    frames.push(pic);
  }

  // POC (H.264 8.2.1.1, type 0). A segment that opens on a non-IDR picture
  // starts from zero: only the order inside the segment is used.
  let prevMsb = 0;
  let prevLsb = 0;
  let period = 0;
  for (const f of frames) {
    if (f.idr) { prevMsb = 0; prevLsb = 0; period += 1; }
    let msb = prevMsb;
    if (f.lsb < prevLsb && prevLsb - f.lsb >= f.max / 2) msb += f.max;
    else if (f.lsb > prevLsb && f.lsb - prevLsb > f.max / 2) msb -= f.max;
    f.poc = msb + f.lsb;
    f.period = period;
    if (f.ref) { prevMsb = msb; prevLsb = f.lsb; }
  }
  return frames;
}

/**
 * Decode times for the new display times, or null. A frame with no DTS field
 * decodes at its new PTS. Any other frame takes its `target`, or the nearest
 * later time that keeps decode order, never past its own PTS.
 */
function planDts(frames, newPts, target) {
  const out = [];
  let prev = -Infinity;
  for (let i = 0; i < frames.length; i++) {
    const d = frames[i].dtsAt < 0 ? newPts[i] : Math.max(prev + 1, Math.min(target[i], newPts[i]));
    if (d <= prev || d > newPts[i]) return null;
    out.push(d);
    prev = d;
  }
  return out;
}

/**
 * hls.js expects the next segment to start one frame after this one's last
 * DTS, measured by the last DTS step. Vikram's own steps run 83, 42, 0 ms, so
 * at most joins hls.js saw a hole or an overlap and shifted the next segment's
 * first frame onto its neighbours (2 to 4 frames lost at each join, measured).
 * When the new display times are evenly spaced, decode times go on the same
 * grid, so every repaired segment ends exactly one step before the next starts.
 * Otherwise the first and last DTS stay as they were.
 */
function decodeTimes(frames, newPts, shownFirstPts) {
  const sorted = [...newPts].sort((a, b) => a - b);
  const n = sorted.length;
  const step = Math.round((sorted[n - 1] - sorted[0]) / (n - 1));
  const even = sorted.every((t, k) => !k || Math.abs(t - sorted[k - 1] - step) <= 2);
  const delay = Math.round((shownFirstPts - frames[0].dts) / step);
  if (even && delay >= 0 && delay <= 16) {
    const grid = frames.map((_, i) => sorted[0] + (i - delay) * step);
    const d = planDts(frames, newPts, grid);
    // hls.js sees a hole above one step and an overlap below -1 tick.
    const gap = d && grid[n - 1] + step - (2 * d[n - 1] - d[n - 2]);
    if (d && d[0] === grid[0] && gap >= -1 && gap < step - 1) return d;
  }
  const d = planDts(frames, newPts, frames.map(f => f.dts));
  return d && d[0] === frames[0].dts && d[n - 1] === frames[n - 1].dts ? d : null;
}

/**
 * Moves each repeated frame time into the empty slot after it.
 *
 * @param {Uint8Array} u8 one TS segment; changed in place only when repaired
 * @returns {number} frames moved (0 = not a single byte written)
 */
export function repairFrameTimes(u8) {
  let frames;
  try { frames = readFrames(u8); } catch { return 0; }
  if (!frames || frames.length < 4) return 0;
  const shown = frames.map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.period - b.f.period) || (a.f.poc - b.f.poc) || (a.i - b.i))
    .map(x => x.f);
  const pts = shown.map(f => f.pts);
  for (let k = 1; k < pts.length; k++) {
    if (pts[k] < pts[k - 1] - SAME) return 0; // POC order disagrees with the times
  }
  const span = pts[pts.length - 1] - pts[0];
  if (span <= 0 || span > 2 ** 31) return 0; // also catches a 33-bit wrap
  const step = span / (pts.length - 1);
  if (step < STEP_MIN || step > STEP_MAX) return 0;

  const inner = new Map();
  for (let k = 1; k + 1 < pts.length; k++) {
    if (pts[k] - pts[k - 1] >= SAME) continue;
    // A third frame on one time, or no empty slot after it: leave it.
    if (k >= 2 && pts[k - 1] - pts[k - 2] < SAME) continue;
    if (pts[k + 1] - pts[k] <= step * 1.5) continue;
    const t = Math.round((pts[k - 1] + pts[k + 1]) / 2);
    if (t - pts[k - 1] < step / 2 || pts[k + 1] - t < step / 2) continue;
    inner.set(shown[k], t);
  }
  if (!inner.size) return 0;
  // A pair can straddle two segments. Only in a segment already shown to
  // repeat (two pairs or more): a first frame followed by an empty slot moves
  // into it, and a last frame on its neighbour's time moves one step on. On
  // Vikram the next segment then starts one step later, as it should.
  const edges = new Map(inner);
  if (inner.size >= 2) {
    const n = pts.length;
    if (pts[1] - pts[0] > step * 1.5 && pts[2] - pts[1] >= SAME) edges.set(shown[0], Math.round((pts[0] + pts[1]) / 2));
    const local = pts[n - 2] - pts[n - 3];
    if (pts[n - 1] - pts[n - 2] < SAME && local > step / 2 && local < step * 1.5) edges.set(shown[n - 1], pts[n - 2] + local);
  }
  for (const moves of [edges, inner]) {
    const newPts = frames.map(f => moves.get(f) ?? f.pts);
    const dts = decodeTimes(frames, newPts, pts[0]);
    if (!dts) continue;
    frames.forEach((f, i) => {
      if (newPts[i] !== f.pts) writeTime(u8, f.at, newPts[i]);
      if (f.dtsAt >= 0 && dts[i] !== f.dts) writeTime(u8, f.dtsAt, dts[i]);
    });
    return moves.size;
  }
  return 0;
}
