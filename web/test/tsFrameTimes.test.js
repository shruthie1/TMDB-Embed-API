import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { repairFrameTimes, readFrames } from '../lib/player/tsFrameTimes';
import { buildFrames, VIKRAM_245, VIKRAM_246, CLEAN_949229_195 } from './fixtures/tsFrames';

const STEP = 3750; // one frame at 24 fps, 90 kHz

/** Display-order PTS gaps of a segment. */
function gaps(u8) {
  const p = readFrames(u8).map(f => f.pts).sort((a, b) => a - b);
  return p.slice(1).map((t, i) => t - p[i]);
}
const counts = (xs) => xs.reduce((m, x) => ({ ...m, [x]: (m[x] || 0) + 1 }), {});

/** Next DTS hls.js expects after this segment: last DTS plus the last DTS step. */
function hlsNext(u8) {
  const d = readFrames(u8).map(f => f.dts);
  return 2 * d[d.length - 1] - d[d.length - 2];
}

describe('repairFrameTimes on Vikram (real frame times)', () => {
  it('starts with the measured defect: every third time repeated, then an empty slot', () => {
    expect(counts(gaps(buildFrames(VIKRAM_245)))).toEqual({ 0: 13, 1: 2, 3750: 15, 7500: 13, 7499: 2 });
  });

  it('spaces every frame one step apart in display order', () => {
    const u8 = buildFrames(VIKRAM_245);
    expect(repairFrameTimes(u8)).toBe(16);
    expect(counts(gaps(u8))).toEqual({ [STEP]: 45 });
  });

  it('keeps decode order: DTS strictly rises and no frame shows before it decodes', () => {
    const u8 = buildFrames(VIKRAM_245);
    repairFrameTimes(u8);
    const f = readFrames(u8);
    f.slice(1).forEach((x, i) => expect(x.dts).toBeGreaterThan(f[i].dts));
    f.forEach(x => expect(x.pts).toBeGreaterThanOrEqual(x.dts));
  });

  it('keeps the H.264 display order (POC) and the byte order of every frame', () => {
    const before = readFrames(buildFrames(VIKRAM_245));
    const u8 = buildFrames(VIKRAM_245);
    repairFrameTimes(u8);
    const after = readFrames(u8);
    expect(after.map(f => [f.at, f.poc])).toEqual(before.map(f => [f.at, f.poc]));
    const byPoc = [...after].sort((a, b) => a.poc - b.poc).map(f => f.pts);
    expect(byPoc).toEqual([...byPoc].sort((a, b) => a - b));
  });

  it('a frame whose PES has no DTS field decodes at its PTS, so it moves only where decode order allows', () => {
    const u8 = buildFrames(VIKRAM_245);
    repairFrameTimes(u8);
    const f = readFrames(u8);
    f.forEach((x, i) => { if (VIKRAM_245.frames[i][3] & 4) expect(x.dts).toBe(x.pts); });
  });

  it('writes only PTS and DTS bytes: audio, PMT and picture bytes are unchanged', () => {
    const before = buildFrames(VIKRAM_245);
    const u8 = before.slice();
    repairFrameTimes(u8);
    const times = new Set();
    for (const f of readFrames(before)) for (let k = 0; k < 5; k++) { times.add(f.at + k); if (f.dtsAt >= 0) times.add(f.dtsAt + k); }
    const changed = [];
    for (let i = 0; i < u8.length; i++) if (u8[i] !== before[i]) changed.push(i);
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.every(i => times.has(i))).toBe(true);
  });

  it('joins two repaired segments exactly: one step in display, no hole or overlap for hls.js', () => {
    const a = buildFrames(VIKRAM_245);
    const b = buildFrames(VIKRAM_246);
    repairFrameTimes(a);
    repairFrameTimes(b);
    const lastA = Math.max(...readFrames(a).map(f => f.pts));
    const firstB = Math.min(...readFrames(b).map(f => f.pts));
    expect(firstB - lastA).toBe(STEP);
    // hls.js shifts a segment whose first DTS is past one step (hole) or before -1 tick (overlap).
    const gap = readFrames(b)[0].dts - hlsNext(a);
    expect(gap).toBeGreaterThanOrEqual(-1);
    expect(gap).toBeLessThan(STEP);
  });

  it('the untouched join is one hls.js shifts: a 7498-tick hole', () => {
    const gap = readFrames(buildFrames(VIKRAM_246))[0].dts - hlsNext(buildFrames(VIKRAM_245));
    expect(gap).toBe(7498);
  });

  it('a second pass finds nothing to do', () => {
    const u8 = buildFrames(VIKRAM_245);
    repairFrameTimes(u8);
    const once = u8.slice();
    expect(repairFrameTimes(u8)).toBe(0);
    expect(u8).toEqual(once);
  });
});

describe('repairFrameTimes leaves everything else byte for byte', () => {
  const same = (u8) => { const copy = u8.slice(); expect(repairFrameTimes(u8)).toBe(0); expect(u8).toEqual(copy); };

  it('a clean CastleTV segment (Leo, real frame times)', () => {
    expect(counts(gaps(buildFrames(CLEAN_949229_195)))).toEqual({ [STEP]: 39 });
    same(buildFrames(CLEAN_949229_195));
  });

  it('bytes that are not TS: empty, fMP4-like, lost sync, a cut packet', () => {
    same(new Uint8Array(0));
    same(new Uint8Array(188 * 8));
    const lost = buildFrames(VIKRAM_245); lost[188 * 5] = 0;
    same(lost);
    same(buildFrames(VIKRAM_245).slice(0, 188 * 40 + 100));
  });

  it('a stream it cannot read the display order of: POC type 1, or no SPS', () => {
    same(buildFrames(VIKRAM_245, { pocType: 1 }));
    same(buildFrames(VIKRAM_245, { noSps: true }));
  });

  it('display order (POC) that contradicts the times', () => {
    const swapped = { ...VIKRAM_245, frames: VIKRAM_245.frames.map(f => [f[0], f[1], f[3] & 1 ? f[2] : 200 - f[2], f[3]]) };
    same(buildFrames(swapped));
  });

  it('three frames on one time: no slot to move into, left as it was', () => {
    const f = CLEAN_949229_195.frames.map(x => [...x]);
    const at20 = f.find(x => x[2] === 20)[0];
    for (const poc of [22, 24]) {
      const x = f.find(y => y[2] === poc);
      x[0] = at20;
      expect(x[1]).toBeLessThanOrEqual(x[0]); // still a valid stream
    }
    same(buildFrames({ ...CLEAN_949229_195, frames: f }));
  });
});

describe('useHls wiring', () => {
  it('repairs main-fragment bytes in the same loader that picks the audio track', () => {
    const src = readFileSync(new URL('../lib/player/useHls.js', import.meta.url), 'utf8');
    expect(src).toMatch(/import \{ repairFrameTimes \} from '\.\/tsFrameTimes'/);
    const transform = src.slice(src.indexOf('transform(response, ctx)'), src.indexOf('muxedRef.current = muxed'));
    expect(transform).toMatch(/repairFrameTimes\(u8\)/);
  });
});
