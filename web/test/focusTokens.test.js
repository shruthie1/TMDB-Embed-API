import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Focus, selected and motion tokens (2026-12-20 UI gap audit,
 * docs/diagnostics/2026-12-20-ui-gaps-outlines.md). One spec, shared with the
 * APK (Focus.Phone / Focus.Tv in ui/common/Common.kt):
 * - no ring on any platform (2026-12-20 user decision): focus is the white
 *   fill on buttons and scale plus shadow on pictures;
 * - picture lift 1.05 (TV 1.08), control lift 1.04 (TV 1.08);
 * - a selected chip is an accent tint plus an underline bar, so it cannot pass
 *   for the white focused chip. Button rules: test/buttonStyle.test.js.
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = read('../app/tokens.css');
const globals = read('../app/globals.css');
const cards = read('../app/cards.css');

// The top-level rule for `selector` (a line that starts with it), so the
// reduced-motion `html[data-tv="true"]{...}` override is not picked up.
const block = (css, selector) => {
  const m = css.match(new RegExp(`^${selector.replace(/[[\]"().*]/g, '\\$&')}\\{`, 'm'));
  if (!m) return '';
  const i = m.index;
  return css.slice(i, css.indexOf('}', i));
};
const tvTokens = block(tokens, '[data-tv="true"]');
const rootTokens = block(tokens, ':root');

describe('focus tokens', () => {
  it('no ring: nothing paints the --focus-ring outline', () => {
    for (const css of [globals, cards]) expect(css).not.toMatch(/outline:var\(--focus-ring\)/);
  });

  it('picture and control lift are tokens, with TV values in the TV block', () => {
    expect(rootTokens).toMatch(/--focus-scale:1\.04/);
    expect(rootTokens).toMatch(/--focus-scale-picture:1\.05/);
    expect(tvTokens).toMatch(/--focus-scale:1\.08/);
    expect(tvTokens).toMatch(/--focus-scale-picture:1\.08/);
    expect(rootTokens).toMatch(/--card-scale-focus:var\(--focus-scale-picture\)/);
    expect(rootTokens).toMatch(/--card-shadow-focus:0 18px 36px/);
    expect(cards).toMatch(/--lift-scale:var\(--card-scale-focus\)/);
    expect(cards).toMatch(/--lift-shadow:var\(--card-shadow-focus\)/);
    // No hard-coded focus scale left in globals.css.
    expect(globals).not.toMatch(/\.focusable[^{]*:focus[^{]*\{[^}]*transform:scale\(1\.0\d\)/);
  });

  it('a selected chip is an accent tint plus a bar, never the white focus fill', () => {
    expect(rootTokens).toMatch(/--sel-bg:rgb\(var\(--rgb-accent-to\) \/ \.22\)/);
    expect(rootTokens).toMatch(/--chip-on-bg:var\(--sel-bg\)/);
    expect(rootTokens).toMatch(/--chip-on-border:transparent/);
    expect(tvTokens).not.toMatch(/--chip-on-bg/);
  });

  it('hero Play is the one primary exception: brighter accent, the control lift, a blur-only glow', () => {
    expect(rootTokens).toMatch(/--btn-primary-scale-focus:var\(--focus-scale\)/);
    expect(rootTokens).toMatch(/--btn-primary-glow:0 0 \d+px rgb\(var\(--rgb-accent-from\) \/ \.\d+\)/);
    // TV gets 1.08 through --focus-scale, so the TV block sets no primary override.
    expect(tvTokens).not.toMatch(/--btn-primary-/);
  });

  it('a focused card shows a white title (focus stays visible without a ring)', () => {
    expect(cards).toMatch(/\.card-title,[^{]*\.ep-body b\{color:var\(--color-white\)\}/);
  });

  it('a mouse click does not leave a control scaled (plain :focus lift is TV only)', () => {
    const unscoped = globals.split('}').filter((r) => {
      const sel = r.split('{')[0];
      return /transform:scale\(var\(--focus-scale\)\)/.test(r)
        && sel.split(',').some((s) => /\.focusable:focus(?![-\w])/.test(s) && !/data-tv/.test(s));
    });
    expect(unscoped).toEqual([]);
  });

  it('loading source list focuses with the button fill, not a ring', () => {
    expect(globals).not.toMatch(/\.ov-load-row:focus-visible[^{]*\{[^}]*outline:var/);
    const btns = read('../app/buttons.css');
    expect(btns).toMatch(/\.ov-load-row\.focusable/);
  });

  it('loading overlay spacing uses --space-* tokens', () => {
    const rules = globals.match(/[^}]*\.ov-resolving[^{]*\{[^}]*\}/g) || [];
    const raw = rules.filter((r) => /(?:^|[;{])\s*(?:gap|padding|margin(?:-top)?)\s*:[^;}]*\b\d+px/.test(r));
    expect(raw).toEqual([]);
  });
});
