import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Focus, selected and motion tokens (2026-12-20 UI gap audit,
 * docs/diagnostics/2026-12-20-ui-gaps-outlines.md). One spec, shared with the
 * APK (Focus.Phone / Focus.Tv / Focus.Ring in ui/common/Common.kt):
 * - a shape-matched focus ring per component (2026-12-21 user feedback on
 *   APK 1.2.91, replacing the 2026-12-20 "no ring" rule), drawn as a
 *   box-shadow spread, never the outline property, never at rest;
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
  it('never the outline property: nothing paints the ring as an outline', () => {
    for (const css of [globals, cards, read('../app/buttons.css'), read('../app/search.css'), read('../app/nav.css')]) {
      expect(css).not.toMatch(/outline:var\(--focus-ring/);
      expect(css).not.toMatch(/outline(-width|-style|-color)?:\s*(?!none|0)[^;}]*\d/);
    }
  });

  it('ring tokens: 2px at a 2px offset, 3px at 3px on TV, white with a page-ink gap', () => {
    expect(rootTokens).toMatch(/--focus-ring-w:2px/);
    expect(rootTokens).toMatch(/--focus-ring-offset:2px/);
    expect(tvTokens).toMatch(/--focus-ring-w:3px/);
    expect(tvTokens).toMatch(/--focus-ring-offset:3px/);
    expect(rootTokens).toMatch(/--focus-ring-color:rgb\(var\(--rgb-white\)\)/);
    expect(rootTokens).toMatch(/--focus-ring-gap:var\(--color-bg\)/);
    // A box-shadow spread follows each component's border-radius: the gap, then the ring.
    expect(rootTokens).toMatch(/--focus-ring:0 0 0 var\(--focus-ring-offset\) var\(--focus-ring-gap\),0 0 0 calc\(var\(--focus-ring-offset\) \+ var\(--focus-ring-w\)\) var\(--focus-ring-color\)/);
    for (const t of ['--card-ring-focus', '--avatar-ring-focus', '--btn-ring-focus', '--btn-primary-ring-focus']) {
      expect(rootTokens).toMatch(new RegExp(`${t}:var\\(--(focus-ring|card-focus-ring|card-ring-focus)\\)`));
    }
    expect(rootTokens).toMatch(/--nav-ring-focus:inset 0 0 0 var\(--focus-ring-w\) var\(--focus-ring-color\)/);
  });

  // 2026-12-25 user: the card outline was thick white; make it slimmer and
  // silver. Cards only (posters, Top 10, Continue watching, stills, cast,
  // similar). Buttons, chips, nav and the player keep --focus-ring.
  it('card ring: slim silver, 1.5px at 2px, TV 2px at 2px; buttons keep the white ring', () => {
    expect(rootTokens).toMatch(/--rgb-silver:196 201 209/);
    expect(rootTokens).toMatch(/--card-focus-ring-color:rgb\(var\(--rgb-silver\)\)/);
    expect(rootTokens).toMatch(/--card-focus-ring-w:1\.5px/);
    expect(rootTokens).toMatch(/--card-focus-ring-offset:2px/);
    expect(tvTokens).toMatch(/--card-focus-ring-w:2px/);
    expect(tvTokens).toMatch(/--card-focus-ring-offset:2px/);
    expect(rootTokens).toMatch(/--card-focus-ring:0 0 0 var\(--card-focus-ring-offset\) var\(--focus-ring-gap\),0 0 0 calc\(var\(--card-focus-ring-offset\) \+ var\(--card-focus-ring-w\)\) var\(--card-focus-ring-color\)/);
    expect(rootTokens).toMatch(/--card-ring-focus:var\(--card-focus-ring\),/);
    expect(rootTokens).toMatch(/--avatar-ring-focus:var\(--card-ring-focus\)/);
    expect(rootTokens).toMatch(/--focus-ring-halo:0 0 20px rgb\(var\(--rgb-silver\) \/ \.18\)/);
    expect(tvTokens).toMatch(/--focus-ring-halo:0 0 28px rgb\(var\(--rgb-silver\) \/ \.22\)/);
    // Slimmer than the control ring on every surface.
    expect(parseFloat(/--card-focus-ring-w:([\d.]+)px/.exec(rootTokens)[1])).toBeLessThan(parseFloat(/--focus-ring-w:([\d.]+)px/.exec(rootTokens)[1]));
    expect(parseFloat(/--card-focus-ring-w:([\d.]+)px/.exec(tvTokens)[1])).toBeLessThan(parseFloat(/--focus-ring-w:([\d.]+)px/.exec(tvTokens)[1]));
    // Controls stay white.
    expect(rootTokens).toMatch(/--btn-ring-focus:var\(--focus-ring\),/);
    expect(rootTokens).toMatch(/--btn-primary-ring-focus:var\(--focus-ring\),/);
  });

  it('each component takes its ring on focus only', () => {
    const btns = read('../app/buttons.css');
    const search = read('../app/search.css');
    const nav = read('../app/nav.css');
    // Posters, Top 10 and stills: rounded rect; avatars: circle (their own radius).
    expect(cards).toMatch(/\.card\.focusable:is\(:focus,:focus-visible\) \.poster,\s*html \.ep\.focusable:is\(:focus,:focus-visible\) \.ep-still\{\s*box-shadow:var\(--lift-ring\)/);
    expect(cards).toMatch(/--lift-ring:var\(--card-ring-focus\)/);
    expect(cards).toMatch(/\.person\.focusable:is\(:focus,:focus-visible\) \.person-ph\{\s*box-shadow:var\(--avatar-ring-focus\)/);
    expect(globals).toMatch(/html\[data-tv="true"\] \.person\.focusable:focus \.person-ph\{box-shadow:var\(--avatar-ring-focus\)\}/);
    // Search (2026-12-25): recent chips and people are .chip (the pill ring
    // from buttons.css); search.css draws no ring of its own.
    expect(search).not.toMatch(/ring-focus/);
    expect(search).toMatch(/\.search-person-photo\{[^}]*border-radius:var\(--radius-pill\)/);
    // The field: one white frame, the ring width, no fill and no underline.
    const field = /html \.search-field:has\(\.search-input:focus-visible\)\{([^}]*)\}/.exec(globals)?.[1] || '';
    expect(field).toMatch(/box-shadow:inset 0 0 0 var\(--focus-ring-w\) var\(--focus-ring-color\)/);
    expect(field).not.toMatch(/background|sel-mark/);
    // Buttons and chips; Play keeps its gradient and adds the ring.
    expect(btns).toMatch(/:focus\{\s*box-shadow:var\(--btn-ring-focus\);\s*\}/);
    expect(btns).toMatch(/\.btn-play:not\(\.skel\):focus\{[^}]*box-shadow:var\(--btn-primary-ring-focus\)/);
    // TV rail: an inner ring on the focused row's pill.
    expect(nav).toMatch(/\.app-nav-item:focus\{[^}]*box-shadow:var\(--nav-ring-focus\)/);
    // No ring at rest: the ring tokens appear only in focus rules.
    for (const css of [cards, btns, search, nav, globals]) {
      const rules = css.split('}').filter((r) => /box-shadow:var\(--((card|avatar|btn|btn-primary|nav)-ring-focus|lift-ring)\)/.test(r.split('{')[1] || ''));
      for (const r of rules) expect(r.split('{')[0], r).toMatch(/:focus/);
    }
  });

  it('rows leave room for the TV ring above, below and at the sides', () => {
    expect(cards).toMatch(/html\[data-tv="true"\]\{--rail-focus-pad:calc\(var\(--space-6\) \+ var\(--focus-ring-offset\) \+ var\(--focus-ring-w\)\)\}/);
    expect(read('../app/nav.css')).toMatch(/--rail-pad-x:calc\(var\(--space-4\) \+ var\(--focus-ring-offset\) \+ var\(--focus-ring-w\)\)/);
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

  it('hero Play is the one primary exception: brighter accent, the control lift, a blur-only glow and the ring', () => {
    expect(rootTokens).toMatch(/--btn-primary-scale-focus:var\(--focus-scale\)/);
    expect(rootTokens).toMatch(/--btn-primary-glow:0 0 \d+px rgb\(var\(--rgb-accent-from\) \/ \.\d+\)/);
    // TV gets 1.08 through --focus-scale, so the TV block sets no primary override.
    expect(tvTokens).not.toMatch(/--btn-primary-/);
  });

  it('a focused card shows a white title, beside the ring', () => {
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

  it('loading source list (player side) focuses with the button fill, not a ring', () => {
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
