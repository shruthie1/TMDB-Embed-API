import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeFit, AUTOFIT, BarMemory, BarTracker, DEFAULT_FIT, memoryKey, safePar, resolveFit, widthCut, RATIOS, fitBox, frameVote, scanFrame, shouldSample, videoStyle } from '../lib/player/autoFit';

/**
 * Picture fit from the real picture (baked bars removed), web side.
 * The same fixture runs in android AutoFitTest.kt, and the constants are
 * compared with AutoFit.kt below, so web and APK cannot drift.
 */
const read = (p) => { try { return readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8'); } catch { return ''; } };
const cases = JSON.parse(read('./fixtures/autofit/cases.json'));

function paint(spec, grid = AUTOFIT.GRID) {
  const g = new Uint8Array(grid * grid).fill(spec.bg);
  const rect = ([x0, y0, x1, y1, v]) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g[y * grid + x] = v; };
  (spec.rects || []).forEach(rect);
  for (const [x0, y0, x1, y1, c, a, b] of spec.checkers || []) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g[y * grid + x] = (Math.floor(x / c) + Math.floor(y / c)) % 2 ? b : a;
  }
  (spec.over || []).forEach(rect);
  return g;
}
const frame = (name) => paint(cases.frames[name]);
const near = (got, want) => want.forEach((w, i) => expect(got[i]).toBeCloseTo(w, 1));
const rect = (r) => [r.x, r.y, r.w, r.h];

describe('scanFrame and frameVote (shared fixture)', () => {
  for (const c of cases.scans) {
    it(c.name, () => {
      const s = scanFrame(frame(c.frame));
      if (c.null) { expect(s).toBeNull(); return; }
      expect([s.v.a, s.v.b]).toEqual(c.v);
      expect([s.h.a, s.h.b]).toEqual(c.h);
      const v = frameVote(s, c.aspect || 16 / 9);
      expect([v.v, v.h]).toEqual(c.vote);
    });
  }
});

describe('BarTracker (shared fixture)', () => {
  for (const c of cases.tracks) {
    it(c.name, () => {
      const t = new BarTracker();
      if (c.prime) t.prime(c.prime[0], c.prime[1]);
      const at = new Map((c.at || []).map(([i, v]) => [i, v]));
      c.steps.forEach(([f, sec], i) => {
        if (f === '@seek') t.seek();
        else t.push(scanFrame(frame(f)), sec, c.aspect || 16 / 9);
        if (at.has(i)) expect(t.bars.top, `after step ${i}`).toBeCloseTo(at.get(i), 5);
      });
      expect(t.bars.top).toBeCloseTo(c.top, 5);
      expect(t.bars.bottom).toBeCloseTo(c.top, 5);
      expect(t.bars.left).toBeCloseTo(c.left, 5);
      if (c.forget !== undefined) expect(t.vetoed).toBe(c.forget);
    });
  }
  it('reset forgets the previous source', () => {
    const t = new BarTracker();
    for (const [f, sec] of [['sceneA', 0], ['sceneB', 6], ['sceneC', 12], ['sceneD', 20]]) t.push(scanFrame(frame(f)), sec);
    expect(t.bars.top).toBe(0.125);
    t.reset();
    expect(t.bars.top).toBe(0);
  });
});

describe('default fit (shared fixture): always Fit width on the real picture', () => {
  it('the default is Fit width, with no crop limit', () => {
    expect(DEFAULT_FIT).toBe('width');
    expect(AUTOFIT).not.toHaveProperty('MAX_CROP');
  });
  it("an old 'auto' value (saved or passed) is Fit width; unknown values too", () => {
    expect(normalizeFit('auto')).toBe('width');
    expect(normalizeFit(undefined)).toBe('width');
    expect(normalizeFit('zoom')).toBe('width');
    for (const m of ['width', 'contain', 'cover', 'fill']) expect(normalizeFit(m)).toBe(m);
  });
  for (const c of cases.auto) {
    it(c.name, () => {
      const [top, bottom, left, right] = c.bars || [0, 0, 0, 0];
      const a = { stageW: c.stage[0], stageH: c.stage[1], videoW: c.video[0], videoH: c.video[1], bars: { top, bottom, left, right } };
      expect(widthCut(a)).toBeCloseTo(c.cut, 3);
      for (const mode of [DEFAULT_FIT, 'auto']) {
        expect(resolveFit({ mode, ...a })).toBe(c.want);
        const o = fitBox({ mode, ...a });
        // no side bars: the real picture spans the stage width
        expect(o.picture.w).toBeCloseTo(c.stage[0], 3);
        expect(o.black.left + o.black.right).toBeLessThan(1e-6);
        // subtitles stay on screen: the visible box is inside the stage
        expect(o.visible.y).toBeGreaterThanOrEqual(-1e-6);
        expect(o.visible.y + o.visible.h).toBeLessThanOrEqual(c.stage[1] + 1e-6);
      }
    });
  }
});

describe('safePar (shared fixture): a broken pixel ratio counts as 1', () => {
  for (const [r, want] of cases.par) it(`${r} -> ${want}`, () => expect(safePar(Number(r))).toBe(want));
});

describe('BarMemory (shared fixture): a sure result per file, bounded', () => {
  for (const c of cases.memory) {
    it(c.name, () => {
      const m = new BarMemory(c.max);
      for (const [op, k, v] of c.ops) { if (op === 'put') m.put(k, v); else if (op === 'get') m.get(k); else m.drop(k); }
      for (const [k, v] of Object.entries(c.want)) expect(m.get(k)).toEqual(v);
      expect(m.entries().length).toBeLessThanOrEqual(c.max);
    });
  }
  it('survives a round trip through storage', () => {
    const m = new BarMemory(3); m.put('a', [8, 0]); m.put('b', [0, 4]);
    expect(new BarMemory(3, m.entries()).get('b')).toEqual([0, 4]);
    expect(new BarMemory(3, 'junk').entries()).toEqual([]);
  });
  for (const c of cases.memoryKeys) {
    it(c.name, () => { expect(memoryKey(...c.a) === memoryKey(...c.b)).toBe(c.same); });
  }
});

describe('shouldSample (shared fixture): no frame reads when bars cannot change the size', () => {
  for (const c of cases.sampling) {
    it(c.name, () => {
      expect(shouldSample({ mode: c.mode, stageW: c.stage[0], stageH: c.stage[1], videoW: c.video[0], videoH: c.video[1] })).toBe(c.sample);
    });
  }
  it('the web hook gates its timer on shouldSample', () => {
    expect(read('../lib/player/useAutoFit.js')).toMatch(/shouldSample\(/);
  });
});

describe('fitBox (shared fixture)', () => {
  for (const c of cases.boxes) {
    it(c.name, () => {
      const [top, bottom, left, right] = c.bars;
      const o = fitBox({ mode: c.mode, stageW: c.stage[0], stageH: c.stage[1],
                         videoW: c.video[0], videoH: c.video[1], bars: { top, bottom, left, right } });
      near(rect(o.raster), c.raster);
      near(rect(o.visible), c.visible);
      near([o.cut.left, o.cut.top, o.cut.right, o.cut.bottom], c.cut);
    });
  }

  it('the default always fills the width on every screen, cutting only top and bottom', () => {
    for (const [W, H] of [[1921, 967], [390, 844], [844, 390], [919, 412], [2560, 1080], [1024, 768], [1920, 1080], [915, 412], [1440, 900]]) {
      for (const [vw, vh] of [[1920, 1080], [1280, 720], [1920, 800], [1440, 1080]]) {
        for (const bar of [0, 0.125]) {
          const o = fitBox({ mode: DEFAULT_FIT, stageW: W, stageH: H, videoW: vw, videoH: vh,
                             bars: { top: bar, bottom: bar, left: 0, right: 0 } });
          expect(Math.max(o.cut.left, o.cut.right)).toBeLessThan(1e-6);
          expect(o.black.left + o.black.right).toBeLessThan(1e-6);
          expect(o.visible.w).toBeCloseTo(W, 3);
        }
      }
    }
  });

  it('rotation re-places it: the same film fills the width upright and on its side', () => {
    const film = { videoW: 1920, videoH: 1080, bars: { top: 0, bottom: 0, left: 0, right: 0 } };
    const up = fitBox({ mode: DEFAULT_FIT, stageW: 412, stageH: 919, ...film });
    const side = fitBox({ mode: DEFAULT_FIT, stageW: 919, stageH: 412, ...film });
    // upright: unchanged, the whole picture with bars above and below, nothing cut
    expect(up.cut.top + up.cut.bottom).toBeLessThan(1e-6);
    expect(up.picture.w).toBeCloseTo(412, 3);
    // on its side: full width, about 20% of the height cut
    expect(side.picture.w).toBeCloseTo(919, 3);
    expect((side.cut.top + side.cut.bottom) / side.picture.h).toBeCloseTo(0.2, 2);
  });

  it('each name is true on the real picture', () => {
    const base = { stageW: 1921, stageH: 967, videoW: 1920, videoH: 1080, bars: { top: 0.125, bottom: 0.125, left: 0, right: 0 } };
    expect(fitBox({ ...base, mode: 'width' }).picture.w).toBeCloseTo(1921, 3);
    const cover = fitBox({ ...base, mode: 'cover' });
    for (const v of Object.values(cover.black)) expect(v).toBeCloseTo(0, 6);
    const fill = fitBox({ ...base, mode: 'fill' });
    near([fill.picture.w, fill.picture.h], [1921, 967]);
  });
});

describe('videoStyle', () => {
  const bars = { top: 0.125, bottom: 0.125, left: 0, right: 0 };
  const lay = (mode, b = bars) => ({ bars: b, ...fitBox({ mode, stageW: 1921, stageH: 967, videoW: 1920, videoH: 1080, bars: b }) });
  it('places the frame rect itself for our own controls', () => {
    expect(videoStyle(lay('contain'), { mode: 'contain' })).toMatchObject({ left: 0, width: 1921, objectFit: 'fill' });
    expect(videoStyle(lay('contain'), { mode: 'contain' }).top).toBeCloseTo(-56.78, 1);
  });
  it('keeps the element on the stage with native controls and crops the bars with object-view-box', () => {
    expect(videoStyle(lay('contain'), { mode: 'contain', native: true, stageH: 967 }))
      .toEqual({ objectFit: 'contain', objectViewBox: 'inset(12.5% 0% 12.5% 0%)' });
    const none = { top: 0, bottom: 0, left: 0, right: 0 };
    expect(videoStyle(lay('width', none), { mode: 'width', native: true, stageH: 967 })).toEqual({ objectFit: 'cover' });
    expect(videoStyle(lay('width'), { mode: 'width', native: true, stageH: 967 }).objectFit).toBe('contain');
  });
  it('nothing before the frame size is known', () => {
    expect(videoStyle(null, { mode: 'contain' })).toBeUndefined();
  });
});

describe('web and APK use the same values', () => {
  const kt = read('../../android/app/src/main/java/com/chitram/app/player/AutoFit.kt');
  for (const [key, val] of Object.entries(AUTOFIT)) {
    it(`${key} = ${val}`, () => {
      const m = kt.match(new RegExp(`const val ${key}\\s*=\\s*([0-9.]+)[fL]?`));
      expect(m, `AutoFit.kt declares ${key}`).not.toBeNull();
      expect(Number(m[1])).toBe(val);
    });
  }
  it('RATIOS match', () => {
    const m = kt.match(/val RATIOS = doubleArrayOf\(([^)]*)\)/);
    expect(m, 'AutoFit.kt declares RATIOS').not.toBeNull();
    expect(m[1].split(',').map(Number)).toEqual([...RATIOS]);
  });
  it('AutoFit.kt has no crop limit either', () => {
    expect(kt).not.toMatch(/MAX_CROP/);
  });
  it('Picture lists one Fit width and no Auto, same rows, order and words on both', () => {
    const kt = read('../../android/app/src/main/java/com/chitram/app/ui/common/PlayerMenuLayout.kt');
    const order = kt.match(/val FIT_ORDER = listOf\(([\s\S]*?)\)/)[1].match(/VideoFit\.(\w+)/g).map((x) => x.slice(9));
    expect(order).toEqual(['FitWidth', 'Fit', 'Fill', 'Stretch']);
    for (const [f, w] of [['FitWidth', 'Fit width'], ['Fit', 'Fit whole'], ['Fill', 'Fill screen'], ['Stretch', 'Stretch']]) {
      expect(kt).toContain(`VideoFit.${f} -> "${w}"`);
    }
    expect(kt).not.toMatch(/autoLabel|Auto \(/);
    const web = read('../components/PlayerControls.jsx');
    expect(web).toMatch(/const FITS = \[\['width', 'Fit width'\], \['contain', 'Fit whole'\], \['cover', 'Fill screen'\], \['fill', 'Stretch'\]\];/);
    const tvbar = read('../components/player/TvBar.jsx');
    expect(tvbar).toMatch(/\[\['width', 'Fit width'\], \['contain', 'Fit whole'\], \['cover', 'Fill screen'\], \['fill', 'Stretch'\]\]/);
    expect(web + tvbar).not.toMatch(/autoLabel|autoAs/);
  });
  it('default mode is Fit width on both, and an old saved Auto reads as Fit width', () => {
    expect(DEFAULT_FIT).toBe('width');
    const store = read('../../android/app/src/main/java/com/chitram/app/data/Store.kt');
    expect(store).toMatch(/fun fitFor\(isTv: Boolean\): VideoFit = VideoFit\.FitWidth\b/);
    expect(store).not.toMatch(/^\s*Auto\(/m);
    expect(store).toMatch(/"Auto" -> FitWidth/);
  });
});

describe('the web player sizes the picture with fitBox', () => {
  const player = read('../components/Player.jsx');
  const css = read('../app/globals.css');
  it('starts every film in the default fit, never a stored one', () => {
    expect(player).toMatch(/useState\(DEFAULT_FIT\)/);
    expect(player).not.toMatch(/localStorage\.getItem\('chitram\.fit'\)/);
  });
  it('places the video from useAutoFit, not from CSS object-fit modes', () => {
    expect(player).toMatch(/useAutoFit\(/);
    expect(player).not.toMatch(/objectFit: fit/);
    expect(css).not.toMatch(/\.video\[data-fit="width"\]/);
  });
  const hook = read('../lib/player/useAutoFit.js');
  it('passes the file identity, so a remembered crop never reaches another file', () => {
    expect(player).toMatch(/useAutoFit\(\{[^}]*file: autoFitFile/);
    expect(hook).toMatch(/memoryKey\(file\[0\], file\[1\], file\[2\], frame\.w, frame\.h\)/);
  });
  it('primes from memory only for a fresh tracker, inside the shouldSample gate', () => {
    expect(hook).toMatch(/if \(!video \|\| !active[^\n]*\) return undefined;[\s\S]*tracker\.samples === 0[\s\S]*tracker\.prime\(/);
    expect(hook).toMatch(/tracker\.vetoed && !forgotten\) \{ forgotten = true; barMemory\(\)\.drop\(fileKey\)/);
  });
  it('counts a seek as a new scene', () => {
    expect(hook).toMatch(/addEventListener\('seeking', onSeek\)/);
    expect(hook).toMatch(/const onSeek = \(\) => tracker\.seek\(\)/);
  });
  it('grows smoothly, releases at once, and respects reduced motion', () => {
    expect(hook).toMatch(/prefers-reduced-motion: reduce/);
    expect(hook).toMatch(/bars\.top \+ bars\.left <= prev\.top \+ prev\.left \|\| reducedMotion\(\)\) \{ setGrow\(false\)/);
    expect(hook).toMatch(/AUTOFIT\.GROW_MS/);
  });
});
