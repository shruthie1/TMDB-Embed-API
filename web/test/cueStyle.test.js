import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  cueFontPx, isPhoneCaptions, cueBottomPx, cueLiftPx, capCueLines,
} from '../lib/player/cueStyle.js';
import { SIZES } from '../lib/subtitles.js';

/**
 * Caption look, matched to the HubCloud player study
 * (docs/diagnostics/2026-12-19-hubcloud-player-study.md, section 3):
 * size is a fraction of the PICTURE height, 2.66% on desktop/TV and 4.2% on a
 * phone, bottom offset 8% of the picture, lifted clear of the controls.
 */
describe('caption size follows the picture height', () => {
  it('is 2.66% of height on desktop and TV', () => {
    expect(cueFontPx(720, { phone: false })).toBeCloseTo(19.15, 1);
    expect(cueFontPx(1080, { phone: false })).toBeCloseTo(28.73, 1);
  });

  it('is 4.2% of height on a phone', () => {
    // 360x800 portrait, 16:9 film: picture 360x202.5.
    expect(cueFontPx(202.5, { phone: true })).toBeCloseTo(13, 0);
    // Same phone in landscape, picture 800x450.
    expect(cueFontPx(450, { phone: true })).toBeCloseTo(18.9, 1);
  });

  it('clamps to a readable floor and a sane ceiling', () => {
    expect(cueFontPx(100, { phone: false })).toBe(11);
    expect(cueFontPx(100, { phone: true })).toBe(13);
    expect(cueFontPx(10000, { phone: false })).toBe(96);
  });

  it('treats a coarse pointer with a short side of 600px or less as a phone', () => {
    expect(isPhoneCaptions({ coarse: true, viewW: 360, viewH: 800 })).toBe(true);
    expect(isPhoneCaptions({ coarse: true, viewW: 800, viewH: 360 })).toBe(true);
    expect(isPhoneCaptions({ coarse: true, viewW: 1024, viewH: 1366 })).toBe(false);
    expect(isPhoneCaptions({ coarse: false, viewW: 360, viewH: 800 })).toBe(false);
    // A TV is never a phone, whatever its pointer reports.
    expect(isPhoneCaptions({ coarse: true, viewW: 960, viewH: 540, tv: true })).toBe(false);
  });
});

describe('caption bottom offset', () => {
  it('sits 8% of the picture height up while the controls are hidden', () => {
    expect(cueBottomPx(720, 0)).toBeCloseTo(57.6, 5);
    expect(cueBottomPx(1080, 0)).toBeCloseTo(86.4, 5);
  });

  it('rises to overlap + 12px while the controls cover the picture', () => {
    expect(cueBottomPx(720, 100)).toBe(112);
  });

  it('never drops below 8% when the controls barely touch the picture', () => {
    expect(cueBottomPx(720, 10)).toBeCloseTo(57.6, 5);
  });

  it('measures the lift as the real overlap, capped at 40% of the picture', () => {
    const layer = { bottom: 720, height: 720 };
    expect(cueLiftPx({ layer, bar: { top: 620 }, visible: true })).toBe(100);
    expect(cueLiftPx({ layer, bar: { top: 900 }, visible: true })).toBe(0);
    expect(cueLiftPx({ layer, bar: { top: 620 }, visible: false })).toBe(0);
    expect(cueLiftPx({ layer: { bottom: 200, height: 100 }, bar: { top: 0 }, visible: true })).toBe(40);
  });
});

describe('at most two caption lines', () => {
  const seg = (text, i = false) => ({ text, i, b: false });

  it('leaves one or two lines alone', () => {
    const two = [[seg('a')], [seg('b')]];
    expect(capCueLines(two)).toEqual(two);
  });

  it('folds extra lines into the second without losing text or italics', () => {
    const out = capCueLines([[seg('one')], [seg('two')], [seg('three', true)]]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual([seg('one')]);
    expect(out[1].map(s => s.text).join('')).toBe('two three');
    expect(out[1].at(-1)).toEqual(seg('three', true));
  });
});

describe('caption css carries the HubCloud look', () => {
  const css = readFileSync(fileURLToPath(new URL('../app/globals.css', import.meta.url)), 'utf8');
  const rule = (sel) => {
    const at = css.indexOf(sel + '{');
    if (at === -1) throw new Error(`no rule for ${sel}`);
    return css.slice(at + sel.length + 1, css.indexOf('}', at));
  };

  it('uses #f2f2f2, weight 500, line-height 1.25 and no box', () => {
    const span = rule('.cue-text > span');
    expect(span).toMatch(/color:#f2f2f2/i);
    expect(span).toMatch(/font-weight:500/);
    expect(rule('.cue-text')).toMatch(/line-height:1\.25/);
    expect(span).not.toMatch(/background(-color)?:\s*(?!transparent)/);
  });

  it('draws a four-layer edge, three of them em-relative', () => {
    const shadow = rule('.cue-text > span').match(/text-shadow:([^;]+);/)[1];
    const layers = shadow.split(/,(?![^(]*\))/);
    expect(layers).toHaveLength(4);
    expect(layers.filter(l => /em/.test(l))).toHaveLength(3);
  });

  it('sizes from the JS height value, scaled so Medium is the study size', () => {
    const span = rule('.cue-text > span');
    expect(span).toMatch(/var\(--cue-px/);
    // Medium (the default preset) must map to exactly 1x of the study size.
    const medium = SIZES.find(s => s.label === 'Medium').key;
    expect(span).toContain(`/ ${medium}`);
  });

  it('takes the bottom offset from JS', () => {
    expect(rule('.cue-layer')).toMatch(/var\(--cue-bottom/);
  });
});
