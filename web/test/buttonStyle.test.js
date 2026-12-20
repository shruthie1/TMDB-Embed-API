import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * One button style, no rings, lighter TV type, a plain rail (2026-12-20 user
 * decisions, docs/diagnostics/2026-12-20-ui-gaps-outlines.md "Buttons: one
 * style"). The APK mirror is Btn / Focus in ui/common/Common.kt, checked by
 * FocusSpecTest.
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const FILES = ['tokens.css', 'globals.css', 'tv-compact.css', 'prefs-modal.css', 'nav.css', 'cards.css', 'buttons.css'];
const css = Object.fromEntries(FILES.map((f) => [f, read(`../app/${f}`)]));
const buttons = css['buttons.css'];
const tokens = css['tokens.css'];

const BUTTON_CLASSES = ['.btn', '.icon-btn', '.chip', '.lang-opt', '.detail-back', '.see-all',
  '.detail-overview-toggle', '.clear-all', '.tvbar-btn', '.ov-back', '.ov-pill', '.pbuffer-btn',
  '.pctl-pick-btn', '.pmenu-item', '.sub-seg-btn', '.sub-step', '.sub-reset', '.row-retry',
  '.pnetwork-retry', '.ov-load-row.focusable'];

/** Every `selector{body}` rule (at-rule wrappers are skipped, their inner rules kept). */
const rules = (text) => {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) out.push({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] });
  return out;
};
const block = (text, selector) => {
  const m = text.match(new RegExp(`^${selector.replace(/[[\]"().*]/g, '\\$&')}\\{`, 'm'));
  return m ? text.slice(m.index, text.indexOf('}', m.index)) : '';
};
const decl = (body, prop) => {
  const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : null;
};

describe('one button style', () => {
  const rest = rules(buttons)[0];

  it('the rest rule lists every button class and uses the tokens', () => {
    for (const c of BUTTON_CLASSES) expect(rest.sel).toContain(c);
    expect(rest.body).toMatch(/background-color:var\(--btn-bg\)/);
    expect(rest.body).toMatch(/color:var\(--btn-fg\)/);
    expect(rest.body).toMatch(/outline:none/);
  });

  it('focus is the white fill, dark ink and the lift token, with no outline', () => {
    const focus = rules(buttons).find((r) => /:focus-visible/.test(r.sel) && /--btn-bg-focus\)/.test(r.body));
    expect(focus).toBeTruthy();
    expect(focus.sel).toContain('html[data-tv="true"] :is(');
    expect(focus.sel).toMatch(/\):focus(?![-\w])/);
    expect(focus.body).toMatch(/color:var\(--btn-fg-focus\)/);
    expect(focus.body).toMatch(/transform:scale\(var\(--btn-scale-focus\)\)/);
    expect(focus.body).toMatch(/outline:none/);
  });

  it('hover is mouse only, selected is tint plus a bar, disabled uses the opacity token', () => {
    expect(buttons).toMatch(/@media \(hover:hover\)\{[^{]*\{[^}]*--btn-bg-hover/);
    const sel = rules(buttons).find((r) => /aria-pressed="true"/.test(r.sel) && !/:focus/.test(r.sel));
    expect(sel.body).toMatch(/--sel-bg/);
    expect(sel.body).toMatch(/--sel-mark/);
    expect(buttons).toMatch(/:disabled[^{]*\{[^}]*opacity:var\(--btn-disabled-opacity\)/);
  });

  it('tokens exist, and no permanent white primary button is left', () => {
    for (const t of ['--btn-bg', '--btn-bg-hover', '--btn-bg-pressed', '--btn-bg-focus', '--btn-fg-focus',
      '--btn-scale-focus', '--sel-bg', '--sel-mark', '--card-scale-focus', '--card-shadow-focus',
      '--nav-focus-bg', '--nav-active-bar', '--hero-actions-gap', '--hero-overview-gap']) {
      expect(tokens).toContain(`${t}:`);
    }
    for (const f of FILES) {
      const white = rules(css[f]).filter((r) => /\.btn\.primary(?![-\w])/.test(r.sel) && !/:focus|:hover/.test(r.sel)
        && /background(?:-color)?:\s*(?:#fff\b|var\(--color-white\)|rgb\(var\(--rgb-white\)\))/.test(r.body));
      expect(white.map((r) => `${f}: ${r.sel}`)).toEqual([]);
    }
  });
});

describe('the player is excluded from the generic button style', () => {
  // The user rejected the translucent and white-fill look on player controls
  // (2026-12-20). The v2 player has its own style in player-v2.css.
  const EXCLUDE = ':where(:not([data-player-ui="v2"] *))';
  it('every generic button rule that names .ov-load-row carries the exclusion', () => {
    const generic = rules(buttons).filter((r) => r.sel.includes('.ov-load-row.focusable)'));
    expect(generic.length).toBeGreaterThan(0);
    for (const r of generic) {
      const parts = r.sel.split(/,(?![^(]*\))/).filter((x) => x.includes('.ov-load-row.focusable)'));
      for (const part of parts) expect(part, part).toContain(EXCLUDE);
    }
  });
  it('the exclusion adds no specificity outside the player (zero-specificity :where)', () => {
    expect(buttons).not.toMatch(/:not\(\[data-player-ui="v2"\] \*\)(?!\))/);
  });
});

describe('the one primary exception: hero Play (.btn-play)', () => {
  // 2026-12-20 user request: Play / Resume / Watch now on the two heroes take
  // the accent fill. Nothing else may: .btn.primary (Retry, Done, Try again)
  // keeps the one style. test/components/primaryPlay.test.jsx covers the rest.
  it('only .btn-play rules use --btn-primary-*, and none of them is white', () => {
    for (const f of FILES) {
      for (const { sel, body } of rules(css[f])) {
        if (!/--btn-primary-/.test(body)) continue;
        if (f === 'tokens.css') continue;
        expect(`${f}: ${sel}`).toMatch(/\.btn-play(?![-\w])/);
      }
    }
    const root = block(tokens, ':root');
    expect(root).toMatch(/--btn-primary-bg:var\(--color-accent-gradient\)/);
    expect(root).toMatch(/--btn-primary-fg:var\(--color-on-accent\)/);
    expect(root).not.toMatch(/--btn-primary-bg(?:-focus|-hover)?:(?:#fff|var\(--color-white\)|rgb\(var\(--rgb-white\)\))/);
  });
});

describe('no focus rings, on any element', () => {
  it('no focus rule sets an outline, a spread ring or a border colour', () => {
    const bad = [];
    for (const f of FILES) {
      for (const { sel, body } of rules(css[f])) {
        if (!/:focus|\[data-focused\]/.test(sel)) continue;
        const ol = decl(body, 'outline');
        if (ol && !/^(none|0)\b/.test(ol)) bad.push(`${f} ${sel} outline:${ol}`);
        if (/(?:^|;)\s*outline-(?:width|style|color)\s*:/.test(body)) bad.push(`${f} ${sel} outline-*`);
        const bs = decl(body, 'box-shadow');
        // A 0 0 0 Npx shadow is a ring. The open-rail page scrim (100vmax) is not.
        if (bs && /(^|,)\s*(inset\s+)?0(px)?\s+0(px)?\s+0(px)?\s+[1-9]\d*(?:\.\d+)?px/.test(bs)) bad.push(`${f} ${sel} ring:${bs}`);
        const bd = decl(body, 'border(?:-(?:top|bottom|left|right))?(?:-color)?');
        if (bd && !/transparent|none|^0\b/.test(bd)) bad.push(`${f} ${sel} border:${bd}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('TV typography equals desktop weight', () => {
  it('no [data-tv] rule sets a font weight, and the TV token block sets no --weight-*', () => {
    const heavy = [];
    for (const f of FILES) {
      for (const { sel, body } of rules(css[f])) {
        if (/data-tv="true"/.test(sel) && !/:not\(\[data-tv/.test(sel) && /font-weight\s*:/.test(body)) heavy.push(`${f} ${sel}`);
      }
    }
    expect(heavy).toEqual([]);
    expect(block(tokens, '[data-tv="true"]')).not.toMatch(/--weight-/);
  });

  it('TV body text is at least 20px at 1920 wide, headings about 1.1x desktop', () => {
    const tv = css['tv-compact.css'];
    for (const s of ['.btn', '.chip', '.home-hero-overview', '.detail-overview']) {
      const sizes = [...tv.matchAll(new RegExp(`html\\[data-tv="true"\\] ${s.replace('.', '\\.')}\\{[^}]*font-size:(\\d+)px`, 'g'))].map((m) => +m[1]);
      expect(sizes.length).toBeGreaterThan(0);
      expect(sizes.at(-1)).toBeGreaterThanOrEqual(20);
      expect(sizes.at(-1)).toBeLessThanOrEqual(22);
    }
    expect(tv).toMatch(/html\[data-tv="true"\] \.home-hero-title\{font-size:clamp\(36px,2\.8vw,52px\)\}/);
  });
});

describe('navigation stays plain', () => {
  const nav = css['nav.css'];
  const navRules = [...rules(nav), ...rules(buttons), ...rules(css['globals.css'])]
    .filter((r) => /\.app-nav-item|\.nav-link/.test(r.sel));

  it('rail and top links set no background at rest or collapsed focus', () => {
    const bad = navRules.filter((r) => {
      if (/focus-within/.test(r.sel)) return false; // the open rail, below
      if (/::(?:before|after)/.test(r.sel)) return false; // active-page indicators
      const bg = decl(r.body, 'background(?:-color)?');
      return bg && !/^(none|transparent)\b/.test(bg);
    });
    expect(bad.map((r) => r.sel)).toEqual([]);
  });

  it('open rail: the focused row uses --nav-focus-bg, the active page --nav-active-bar', () => {
    expect(nav).toMatch(/\.app-nav:focus-within \.app-nav-item:focus\{[^}]*background-color:var\(--nav-focus-bg\)/);
    expect(nav).toMatch(/\.app-nav:focus-within \.app-nav-item\.on::before\{[^}]*background:var\(--nav-active-bar\)/);
    expect(nav).toMatch(/\.app-nav:focus-within \.app-nav-item\{color:var\(--nav-dim\)\}/);
  });
});

describe('details hero rhythm', () => {
  it('synopsis-to-buttons is one token step above meta-to-synopsis', () => {
    const g = css['globals.css'];
    expect(g).toMatch(/\.hero-actions\{[^}]*margin-top:var\(--hero-actions-gap\)/);
    expect(g).toMatch(/\.detail-overview\{[^}]*margin[^;]*var\(--hero-overview-gap\)/);
    const root = block(tokens, ':root');
    expect(root).toMatch(/--hero-overview-gap:var\(--space-4-5\)/);
    expect(root).toMatch(/--hero-actions-gap:var\(--space-5\)/);
    // No reserved blank lines under the synopsis.
    expect(g).not.toMatch(/\.detail-overview\{[^}]*min-height:calc\(3em/);
  });
});
