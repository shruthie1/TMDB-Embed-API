import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Fluid wordmark, rails and hero (2026-12-19). jsdom cannot lay out CSS, so
 * these parse the real stylesheets. Measured before the change on a local
 * production build (getBoundingClientRect, 12 widths + TV):
 * - Telugu wordmark hidden under 520px; 15px beside a 24px Latin on desktop
 *   and beside 36px on TV (ratio .625 vs .417).
 * - Rails used fixed 132/176px cards; the last card showed 10%-95% of itself
 *   (820px tablet 14%, 4K TV 10%).
 * - Home hero dropped 503 -> 405px at 720px (two height formulas).
 * - Grids: 2 columns of 252px at exactly 560px (max-width:560 vs 559).
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const globals = read('../app/globals.css');
const tokens = read('../app/tokens.css');
const cards = read('../app/cards.css');
const tv = read('../app/tv-compact.css');
const all = [tokens, globals, tv, cards].join('\n');

const decl = (css, re) => css.match(re)?.[1]?.trim();

describe('wordmark', () => {
  it('Telugu is never hidden', () => {
    expect(all).not.toMatch(/\.brand-te\s*\{[^}]*display\s*:\s*none/);
  });
  it('Telugu size is relative to the Latin (em), with no px override', () => {
    expect(decl(tokens, /--brand-te-ratio:([^;]+);/)).toMatch(/^\.?\d*\.?\d+em$/);
    const sizes = [...all.matchAll(/\.brand-te\s*\{([^}]*)\}/g)].map((m) => m[1]).join(';');
    expect(sizes).toMatch(/font-size:var\(--brand-te-ratio\)/);
    expect(sizes).not.toMatch(/font-size:\s*\d+px/);
  });
  it('Latin size is fluid and TV sets the token, not a px font-size', () => {
    expect(decl(tokens, /--brand-size:([^;]+);/)).toMatch(/^clamp\(/);
    expect(all).not.toMatch(/\.brand\s*\{[^}]*font-size:\s*\d+px/);
    expect(tv).toMatch(/html\[data-tv="true"\] \.brand\{--brand-size:/);
  });
  it('wordmark stays on one line', () => {
    expect(globals).toMatch(/\.brand\{[^}]*white-space:nowrap/);
  });
});

describe('rails', () => {
  it('row is a size container and cards are sized from it', () => {
    expect(cards).toMatch(/\.rail-wrap\{container:rail \/ inline-size\}/);
    const basis = [...cards.matchAll(/\.rail > \*\{flex-basis:([^}]+)\}/g)].map((m) => m[1]);
    expect(basis.length).toBe(2); // phone/desktop and TV
    for (const b of basis) expect(b).toMatch(/100cqi.*var\(--rail-n\).*var\(--rail-peek\)/);
  });
  it('peek is between 30% and 50% of a card', () => {
    const peek = Number(decl(cards, /--rail-peek:([^;]+);/));
    expect(peek).toBeGreaterThanOrEqual(0.3);
    expect(peek).toBeLessThanOrEqual(0.5);
  });
  it('card count steps up with row width, never down', () => {
    for (const tvOnly of [false, true]) {
      const re = tvOnly
        ? /@container rail \(min-width:(\d+)px\)\{ html\[data-tv="true"\] \.rail\{--rail-n:(\d+)\} \}/g
        : /@container rail \(min-width:(\d+)px\)\{ html \.rail\{--rail-n:(\d+)\} \}/g;
      const steps = [...cards.matchAll(re)].map((m) => [Number(m[1]), Number(m[2])]);
      expect(steps.length).toBeGreaterThan(5);
      for (let i = 1; i < steps.length; i++) {
        expect(steps[i][0]).toBeGreaterThan(steps[i - 1][0]);
        expect(steps[i][1]).toBe(steps[i - 1][1] + 1);
      }
    }
  });
  // Card width at a given row width, from the same formula and steps as the CSS.
  it('cards stay between 110 and 270px from 320px phones to 2560px desktops', () => {
    const steps = [[0, 2], ...[...cards.matchAll(/@container rail \(min-width:(\d+)px\)\{ html \.rail\{--rail-n:(\d+)\} \}/g)]
      .map((m) => [Number(m[1]), Number(m[2])])];
    for (let vw = 320; vw <= 2560; vw += 10) {
      const pad = vw < 560 ? 16 : 20, gap = vw < 560 ? 10 : 16, w = vw - 2 * pad;
      const n = steps.filter(([min]) => w >= min).pop()[1];
      const cw = (w + 12 - n * gap) / (n + 0.4);
      expect(cw, `vw=${vw}`).toBeGreaterThan(110);
      expect(cw, `vw=${vw}`).toBeLessThan(270);
    }
  });
});

describe('hero and grids', () => {
  it('one hero height formula from 640px up', () => {
    const base = decl(tokens, /:root\{[\s\S]*?--hero-height:([^;]+);/);
    const wide = decl(tokens, /@media \(min-width:720px\)\{\s*:root\{[^}]*--hero-height:([^;]+);/);
    expect(base).toBe(wide);
  });
  it('grid breakpoint matches the 559px phone block', () => {
    expect(globals).not.toMatch(/@media \(max-width:560px\)\{ \.grid-titles/);
    expect(decl(tokens, /--grid-card-min:([^;]+);/)).toMatch(/^clamp\(/);
  });
});
