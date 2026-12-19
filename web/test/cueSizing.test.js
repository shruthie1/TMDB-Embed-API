import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SIZES } from '../lib/subtitles.js';
import { cueFontPx, cueBottomPx } from '../lib/player/cueStyle.js';

/**
 * 2026-12-19: captions moved from a width-based size (4.8cqw, 10-32px) to the
 * HubCloud look: 2.66% of picture height (4.2% on a phone), bottom 8% of the
 * picture. See docs/diagnostics/2026-12-19-hubcloud-player-study.md and
 * cueStyle.test.js. These checks keep the preset ladder honest against it.
 */
const read = (f) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
const css = read('../app/globals.css');

function rule(selector) {
  const at = css.indexOf(selector + '{');
  if (at === -1) throw new Error(`no rule for ${selector}`);
  return css.slice(at + selector.length + 1, css.indexOf('}', at));
}

/** Evaluate the shipped font-size expression for a picture and preset. */
function fontAt(height, scale, phone = false) {
  const m = rule('.cue-text > span').match(
    /font-size:max\(([\d.]+)px,\s*calc\(var\(--cue-px, [\d.]+px\) \* var\(--cue-scale\) \/ ([\d.]+)\)\);/);
  if (!m) throw new Error('font-size expression changed shape');
  return Math.max(+m[1], (cueFontPx(height, { phone }) * scale) / +m[2]);
}

const medium = SIZES.find(s => s.label === 'Medium').key;

describe('caption size presets on the height-based base', () => {
  it('Medium is exactly the study size', () => {
    expect(fontAt(720, medium)).toBeCloseTo(19.15, 1);
    expect(fontAt(1080, medium)).toBeCloseTo(28.73, 1);
  });

  it('never drops Small below what is readable', () => {
    for (const h of [202.5, 180, 150]) {
      expect(fontAt(h, SIZES[0].key, true)).toBeGreaterThanOrEqual(10);
    }
  });

  it('keeps every preset distinguishable on a 1080p picture', () => {
    const sizes = SIZES.map(s => fontAt(1080, s.key));
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]).toBeGreaterThan(sizes[i - 1] + 3);
    }
  });

  it('never renders larger on a smaller picture', () => {
    let prev = Infinity;
    for (const h of [1080, 720, 540, 405, 214, 160]) {
      const v = fontAt(h, medium);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
  });

  it('caps the text block so a long cue never reaches the frame edge', () => {
    const cap = rule('.cue-text').match(/max-width:\s*(\d+)%/);
    expect(cap).not.toBeNull();
    expect(Number(cap[1])).toBeLessThanOrEqual(90);
  });
});

describe('caption bottom offset', () => {
  it('never spends more than a tenth of the frame at rest', () => {
    for (const h of [1080, 720, 214, 160]) {
      expect(cueBottomPx(h, 0) / h).toBeLessThan(0.1);
    }
  });

  it('has no css lift rule left that ignores the JS offset', () => {
    expect(css).not.toMatch(/\.player:has\(\.pctl\.show\) \.cue-layer/);
    expect(rule('.cue-layer')).toMatch(/var\(--cue-bottom/);
  });
});
