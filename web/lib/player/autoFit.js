/**
 * Picture fit from the REAL picture, not the encoded frame.
 *
 * A 2.39:1 film is often delivered inside a 16:9 frame with its black bars
 * baked into the pixels. Every fit mode used to size that frame, so "Fit
 * width" did not make the picture span the width and "Fill screen" still
 * showed black. Measured on O.M at 1921x967: frame 1710 wide, picture
 * 1710x716, black on all four sides.
 *
 * Two pure parts, mirrored line for line in the APK
 * (android/.../player/AutoFit.kt) and checked against one shared fixture
 * (web/test/fixtures/autofit/cases.json):
 *
 * 1. scanFrame + BarTracker: find the baked bars from small luma samples.
 *    False detection cuts picture, which is worse than none, so a bar is only
 *    used once several bright frames agree on the same edge, and it can only
 *    shrink afterwards (mixed-ratio films, credits, subtitles in the bar).
 * 2. fitBox: where the frame goes on screen for a fit mode, from the stage
 *    size, the frame size and the bars.
 */

export const AUTOFIT = Object.freeze({
  GRID: 64,            // sample is GRID x GRID luma values
  DARK: 18,            // any pixel above this is lit: never inside a bar
  BLACK_MEAN: 6,       // a bar line is flat black: mean at most this
  BRIGHT: 40,          // a lit picture pixel is at least this bright
  EDGE_MEAN: 40,       // the first picture line next to a bar: mean at least this ...
  EDGE_SHARE: 0.5,     // ... and at least this share of it BRIGHT (a sharp edge)
  PART_SHARE: 0.25,    // the other side's first picture line: at least this share lit
  LIT_SHARE: 0.5,      // a frame votes only if this share of its picture is BRIGHT ...
  DETAIL_MIN: 20,      // ... and its picture has this much detail (luma std dev)
  SCENE_DIFF: 12,      // a vote counts only if it differs this much from the last vote
  SYM_LINES: 1,        // top and bottom (left and right) match within this many lines
  MIN_BAR: 0.03,       // smaller bars are noise: ignored
  MAX_BAR: 0.3,        // larger bars are not a letterbox: ignored
  AGREE_FRAMES: 4,     // sure after this many lit scenes agree on the same line ...
  AGREE_SPAN_S: 8,     // ... spread over at least this much media time (a seek is a new scene)
  FAST_MS: 1000,       // sample interval
  SLOW_MS: 1000,       // also after sure: any lit pixel in a bar must remove the crop fast
  FAST_SAMPLES: 20,
  SHAPE_GAIN: 0.02,    // Fit whole samples only when screen and frame shapes differ by more
  COPY_LIMIT_MS: 250,  // APK: a slower PixelCopy stops sampling for the play
  MEMORY_MAX: 200,     // sure results remembered per file (title, provider, row, frame size)
  GROW_MS: 250,        // the picture grows to the crop over this long (instant on release)
});

/** Film ratios a real letterbox or pillarbox leaves (picture width / height). */
export const RATIOS = Object.freeze([1.33, 1.37, 1.43, 1.5, 1.66, 1.85, 1.9, 2, 2.2, 2.35, 2.39, 2.4, 2.55, 2.76]);

const MODES = ['width', 'contain', 'cover', 'fill'];
export const FIT_MODES = MODES;
/**
 * Default: Fit width on the REAL picture (baked bars removed), on every
 * screen. A 16:9 film on a 20:9 phone loses about 20% of its height to fill
 * the width; the owner chose that over side bars (2026-12-25, after the 10%
 * crop limit left black sides in the phone app). Re-decided on every resize
 * and rotation; an upright phone already shows the whole picture this way.
 */
export const DEFAULT_FIT = 'width';

/**
 * A stored or passed fit as a mode the player knows. 'auto' was the default
 * before 1.2.107 and is now Fit width; anything unknown is the default too.
 */
export const normalizeFit = (mode) => (MODES.includes(mode) ? mode : DEFAULT_FIT);

/** Share of the visible picture height that filling the width cuts. */
export function widthCut({ stageW, stageH, videoW, videoH, bars }) {
  if (!stageW || !stageH || !videoW || !videoH) return 0;
  const o = fitBox({ mode: 'width', stageW, stageH, videoW, videoH, bars });
  return o.picture.h > 0 ? (o.cut.top + o.cut.bottom) / o.picture.h : 0;
}

/** The fit a mode means here: an old 'auto' (or unknown) value is Fit width; others stay. */
export function resolveFit({ mode }) {
  return normalizeFit(mode);
}

/**
 * One axis. `lit(i)` counts pixels above DARK on line i, `bright(i)` pixels
 * at least BRIGHT, `sum(i)` the line's luma sum. a/b = dark lines from each
 * end; flat = every one of them is flat black; edge = the next line is a
 * clearly lit, sharp picture edge.
 */
function scanAxis(n, lit, bright, sum) {
  const C = AUTOFIT;
  let a = 0;
  while (a < n && lit(a) === 0) a++;
  if (a >= n) return null;
  let b = 0;
  while (b < n && lit(n - 1 - b) === 0) b++;
  const flat = (from, to) => { for (let i = from; i < to; i++) if (sum(i) / n > C.BLACK_MEAN) return false; return true; };
  const edge = (i) => sum(i) / n >= C.EDGE_MEAN && bright(i) >= C.EDGE_SHARE * n;
  const part = (i) => lit(i) >= C.PART_SHARE * n;
  return { a, b, flatA: flat(0, a), flatB: flat(n - b, n), edgeA: edge(a), edgeB: edge(n - 1 - b),
           partA: part(a), partB: part(n - 1 - b) };
}

/**
 * Bars in one GRID x GRID luma sample (row-major, 0-255), plus how lit and
 * detailed the picture between them is and a coarse scene signature.
 * Returns null for an all-dark frame (fade, black screen): it tells nothing.
 */
export function scanFrame(luma, grid = AUTOFIT.GRID) {
  const C = AUTOFIT;
  const rowL = new Array(grid).fill(0), rowB = new Array(grid).fill(0), rowS = new Array(grid).fill(0);
  const colL = new Array(grid).fill(0), colB = new Array(grid).fill(0), colS = new Array(grid).fill(0);
  for (let y = 0; y < grid; y++) {
    for (let x = 0; x < grid; x++) {
      const v = luma[y * grid + x];
      if (v > C.DARK) { rowL[y]++; colL[x]++; }
      if (v >= C.BRIGHT) { rowB[y]++; colB[x]++; }
      rowS[y] += v; colS[x] += v;
    }
  }
  const v = scanAxis(grid, (i) => rowL[i], (i) => rowB[i], (i) => rowS[i]);
  if (!v) return null;
  const h = scanAxis(grid, (i) => colL[i], (i) => colB[i], (i) => colS[i]);
  // Picture between this frame's own dark runs.
  let cnt = 0, lit = 0, sum = 0, sq = 0;
  for (let y = v.a; y < grid - v.b; y++) {
    for (let x = h.a; x < grid - h.b; x++) {
      const p = luma[y * grid + x];
      cnt++; sum += p; sq += p * p; if (p >= C.BRIGHT) lit++;
    }
  }
  const mean = cnt ? sum / cnt : 0;
  const std = cnt ? Math.sqrt(Math.max(0, sq / cnt - mean * mean)) : 0;
  // 8x8 block means, to tell one scene from another.
  const B = grid / 8, sig = new Array(64).fill(0);
  for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) sig[((y / B) | 0) * 8 + ((x / B) | 0)] += luma[y * grid + x];
  for (let i = 0; i < 64; i++) sig[i] /= B * B;
  return { v, h, litShare: cnt ? lit / cnt : 0, std, sig };
}

function ratioKnown(aspect, k, n, vertical) {
  // The true bar lies in [k, k+1) lines; the picture ratio in the matching range.
  const r1 = vertical ? aspect / (1 - 2 * k / n) : aspect * (1 - 2 * k / n);
  const r2 = vertical ? aspect / (1 - 2 * (k + 1) / n) : aspect * (1 - 2 * (k + 1) / n);
  const lo = Math.min(r1, r2) - 0.01, hi = Math.max(r1, r2) + 0.01;
  return RATIOS.some((r) => r >= lo && r <= hi);
}

/**
 * The line this frame votes for on each axis, or -1. A vote needs all of:
 * flat black on both sides, matching sides, a sharp lit edge on both sides,
 * a lit and detailed picture, a plausible size and a known film ratio.
 */
export function frameVote(scan, aspect = 16 / 9, grid = AUTOFIT.GRID) {
  const C = AUTOFIT;
  if (!scan) return { v: -1, h: -1 };
  const lit = scan.litShare >= C.LIT_SHARE && scan.std >= C.DETAIL_MIN;
  const one = (x, vertical) => {
    const k = Math.min(x.a, x.b);
    if (!lit || k < 1 || Math.abs(x.a - x.b) > C.SYM_LINES) return -1;
    // Flat black on both sides; a sharp lit edge on at least one side and a
    // lit (if dim) picture line on the other. Measured on O.M: night scenes
    // keep one edge dim (mean 22-36, 25-53 of 64 lit) while the other is sharp.
    if (!(x.flatA && x.flatB)) return -1;
    if (!((x.edgeA && x.partB) || (x.edgeB && x.partA))) return -1;
    if (k / grid < C.MIN_BAR || k / grid > C.MAX_BAR) return -1;
    return ratioKnown(aspect, k, grid, vertical) ? k : -1;
  };
  return { v: one(scan.v, true), h: one(scan.h, false) };
}

function newAxis() { return { minSeen: Infinity, votes: [], sure: false, claim: 0, vetoed: false, seeked: false, primed: false, held: 0, forget: false }; }

function sigDiff(a, b) { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length; }

function pushAxis(s, x, vote, sig, t, lit) {
  const C = AUTOFIT;
  if (s.vetoed) return;
  const seen = Math.min(x.a, x.b);
  if (s.held) {
    // A saved crop waits for this play's own proof: one lit frame with flat
    // black ending on the same line applies it; any lit pixel inside it
    // (a swapped file) drops it, to be forgotten, and detection goes on.
    if (seen < s.held) { s.held = 0; s.forget = true; }
    else {
      if (lit && seen === s.held && Math.abs(x.a - x.b) <= C.SYM_LINES && x.flatA && x.flatB) { s.sure = true; s.claim = s.held; s.held = 0; }
      return;
    }
  }
  if (s.sure) {
    // Any lit pixel inside the claimed bar: the crop goes, for this play.
    if (seen < s.claim) { s.sure = false; s.vetoed = true; s.claim = 0; }
    return;
  }
  // Votes count by content change, not by a time gap: a new scene, or the
  // first vote after a seek.
  s.minSeen = Math.min(s.minSeen, seen);
  s.votes = s.votes.filter((w) => w.k <= s.minSeen);
  if (vote >= 0 && vote === s.minSeen) {
    const last = s.votes[s.votes.length - 1];
    if (!last || s.seeked || sigDiff(sig, last.sig) >= C.SCENE_DIFF) {
      // After a seek, media time jumps: count the jump as the spread it is.
      s.votes.push({ k: vote, t, sig });
      s.seeked = false;
      if (s.votes.length > 20) s.votes.shift();
    }
  }
  const good = s.votes.filter((w) => w.k === s.minSeen);
  const span = good.reduce((m, w) => Math.max(m, Math.abs(w.t - good[0].t)), 0);
  if (good.length >= C.AGREE_FRAMES && span >= C.AGREE_SPAN_S) {
    s.sure = true; s.claim = s.minSeen;
  }
}

function axisFraction(s, grid) {
  return s.sure ? s.claim / grid : 0;
}

/**
 * Collects scans over time and answers only when sure: several different lit
 * scenes, spread over time, with flat black and a sharp edge on the same line.
 * Any frame lit inside the claimed bar (credits, burnt-in subtitles, a taller
 * IMAX scene) removes the crop at once and for the rest of the play.
 */
export class BarTracker {
  constructor(grid = AUTOFIT.GRID) { this.grid = grid; this.reset(); }
  reset() { this.vAxis = newAxis(); this.hAxis = newAxis(); this.samples = 0; this.won = false; }
  /** The viewer jumped: the next vote counts as a new scene. */
  seek() { this.vAxis.seeked = true; this.hAxis.seeked = true; }
  /**
   * Start from a remembered sure result for this same file (rows on the
   * GRID). Held until the first lit frame agrees; a frame lit inside it
   * drops it (vetoed then reads true, so the caller forgets it).
   */
  prime(vRows, hRows) {
    for (const [s, k] of [[this.vAxis, vRows], [this.hAxis, hRows]]) {
      if (k > 0) { s.held = k; s.primed = true; }
    }
  }
  /** Rows per axis, worth remembering: sure from this play's own votes. */
  get proven() {
    const ok = (s) => (s.sure && !s.primed ? s.claim : 0);
    return [ok(this.vAxis), ok(this.hAxis)];
  }
  /** A crop was removed by a lit pixel in the bar during this play. */
  get vetoed() { return this.vAxis.vetoed || this.hAxis.vetoed || this.vAxis.forget || this.hAxis.forget; }
  /** `scan` from scanFrame (null is ignored), `t` media seconds, `aspect` frame width / height. */
  push(scan, t, aspect = 16 / 9) {
    this.samples++;
    if (!scan) return;
    const vote = frameVote(scan, aspect, this.grid);
    const lit = scan.litShare >= AUTOFIT.LIT_SHARE && scan.std >= AUTOFIT.DETAIL_MIN;
    pushAxis(this.vAxis, scan.v, vote.v, scan.sig, t, lit);
    pushAxis(this.hAxis, scan.h, vote.h, scan.sig, t, lit);
  }
  get sure() { return this.vAxis.sure || this.hAxis.sure; }
  /** Fractions of the frame, per side. 0 until sure. */
  get bars() {
    const v = axisFraction(this.vAxis, this.grid), h = axisFraction(this.hAxis, this.grid);
    return { top: v, bottom: v, left: h, right: h };
  }
}

export const NO_BARS = Object.freeze({ top: 0, bottom: 0, left: 0, right: 0 });

/** Pixel width / height from the decoder; Infinity, NaN, 0 or negative count as 1. */
export function safePar(r) {
  return Number.isFinite(r) && r > 0 ? r : 1;
}

/** One file: title, provider, row name and frame size. Never shared across files. */
export function memoryKey(title, provider, row, w, h) {
  return [title, provider, row, `${w}x${h}`].join('|');
}

/**
 * Sure results per file, least recently used dropped past `max`. Values are
 * [vRows, hRows]. `entries()` (oldest first) is what gets stored.
 */
export class BarMemory {
  constructor(max = AUTOFIT.MEMORY_MAX, entries = []) {
    this.max = max; this.map = new Map();
    if (Array.isArray(entries)) {
      for (const e of entries) {
        if (Array.isArray(e) && typeof e[0] === 'string' && Array.isArray(e[1]) && e[1].length === 2) this.put(e[0], [Number(e[1][0]) || 0, Number(e[1][1]) || 0]);
      }
    }
  }
  get(key) {
    if (!this.map.has(key)) return null;
    const v = this.map.get(key); this.map.delete(key); this.map.set(key, v);
    return [...v];
  }
  put(key, v) {
    this.map.delete(key); this.map.set(key, [v[0], v[1]]);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  drop(key) { this.map.delete(key); }
  entries() { return [...this.map.entries()].map(([k, v]) => [k, [...v]]); }
}

/**
 * Whether reading frames can change anything. Fit whole on a screen the same
 * shape as the frame is already as large as it can be whatever bars the frame
 * carries (a 2.39 picture in a 16:9 frame on a 16:9 TV already spans the
 * width), so the weak Fire TV does no work there; Fit width the same. Fill
 * and Stretch always gain from removing bars. Re-checked on every resize,
 * rotation, mode or frame change.
 */
export function shouldSample({ mode, stageW, stageH, videoW, videoH }) {
  if (!stageW || !stageH || !videoW || !videoH) return false;
  const m = normalizeFit(mode);
  // Fit width (the default) and Fit whole: on a screen the frame's shape both
  // show the whole frame, and top and bottom bars cannot change the width
  // scale, so the weak 16:9 TV reads no frames, as before 1.2.107. The cost:
  // a 4:3 film pillarboxed inside a 16:9 frame keeps its side bars there.
  if (m === 'cover' || m === 'fill') return true;
  return Math.abs((stageW / stageH) / (videoW / videoH) - 1) > AUTOFIT.SHAPE_GAIN;
}

/**
 * Where the frame and the real picture go on a stage.
 *
 * mode: 'contain' (Fit whole: largest picture, nothing cut), 'width' (picture
 * spans the full width), 'cover' (Fill screen: picture covers the stage, the
 * overflow is cut), 'fill' (Stretch: picture stretched to the stage).
 * videoW is the display width of the frame (pixel aspect applied).
 */
export function fitBox({ mode, stageW, stageH, videoW, videoH, bars = NO_BARS }) {
  mode = normalizeFit(mode);
  const W = stageW, H = stageH;
  const b = bars || NO_BARS;
  const aw = videoW * (1 - b.left - b.right), ah = videoH * (1 - b.top - b.bottom);
  let sx, sy;
  if (mode === 'fill') { sx = W / aw; sy = H / ah; }
  else {
    const s = mode === 'width' ? W / aw
      : mode === 'cover' ? Math.max(W / aw, H / ah)
        : Math.min(W / aw, H / ah);
    sx = s; sy = s;
  }
  const pw = aw * sx, ph = ah * sy;
  const px = (W - pw) / 2, py = (H - ph) / 2;
  const raster = { x: px - b.left * videoW * sx, y: py - b.top * videoH * sy, w: videoW * sx, h: videoH * sy };
  const picture = { x: px, y: py, w: pw, h: ph };
  const vx = Math.max(0, px), vy = Math.max(0, py);
  const visible = { x: vx, y: vy, w: Math.min(W, px + pw) - vx, h: Math.min(H, py + ph) - vy };
  const black = { left: vx, top: vy, right: W - (vx + visible.w), bottom: H - (vy + visible.h) };
  const cut = { left: Math.max(0, -px), top: Math.max(0, -py),
                right: Math.max(0, px + pw - W), bottom: Math.max(0, py + ph - H) };
  return { raster, picture, visible, black, cut };
}

/** Luma grid from RGBA bytes (canvas getImageData). Rec.601, as the APK. */
export function lumaFromRgba(data, n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    out[i] = (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000;
  }
  return out;
}

/**
 * Inline style for the <video> from a fitBox `layout`.
 *
 * Normal case: the element IS the frame rect (it may overhang the stage; the
 * player clips it), object-fit:fill since the rect already has the right shape.
 *
 * Native controls (TV web): the controls are drawn on the element box, so the
 * element must stay on the stage. Then object-fit does the scaling and
 * object-view-box (where supported) crops the baked bars off first; the caller
 * passes no bars when it is not supported, so the maths matches what shows.
 */
export function videoStyle(layout, { mode, native = false, stageH = 0 } = {}) {
  if (!layout) return undefined;
  if (!native) {
    const r = layout.raster;
    return { left: r.x, top: r.y, width: r.w, height: r.h, right: 'auto', bottom: 'auto', objectFit: 'fill' };
  }
  const fitCss = mode === 'fill' ? 'fill' : mode === 'cover' ? 'cover'
    : mode === 'width' ? (layout.picture.h > stageH + 0.5 ? 'cover' : 'contain') : 'contain';
  const b = layout.bars || NO_BARS;
  const pct = (v) => `${+(v * 100).toFixed(3)}%`;
  const style = { objectFit: fitCss };
  if (b.top || b.left) style.objectViewBox = `inset(${pct(b.top)} ${pct(b.right)} ${pct(b.bottom)} ${pct(b.left)})`;
  return style;
}
