import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Player style (docs/diagnostics/2026-12-20-player-redesign.md): no
 * background at rest, no outline, no border, its own tokens, and none of the
 * generic button tokens. The APK mirror is PlayerUi, checked by PlayerUiTest.
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('../app/player.css');
const tokens = read('../app/tokens.css');
const layout = read('../app/layout.jsx');

const rules = (text) => {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) out.push({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] });
  return out;
};
const decl = (body, prop) => {
  const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : null;
};
const tok = (name, scope = tokens) => {
  const m = scope.match(new RegExp(`${name}:\\s*([^;]+);`));
  return m ? m[1].trim() : null;
};
const tvBlock = tokens.slice(tokens.indexOf('[data-tv="true"]{'));
const all = rules(css);
const CONTROLS = ['.icon-btn', '.pctl-pick-btn', '.pbtn'];

describe('web TV bar', () => {
  it('stays slim: no older TV rule sets a target over 52px', () => {
    const old = read('../app/tv-compact.css');
    const m = old.match(/\.pctl \.icon-btn\{min-width:clamp\((\d+)px,[\d.]+vw,(\d+)px\)/);
    expect(Number(m[1])).toBeLessThanOrEqual(40);
    expect(Number(m[2])).toBeLessThanOrEqual(52);
  });
});

describe('player tokens', () => {
  it('exist in :root with the agreed sizes', () => {
    expect(tok('--player-icon')).toBe('20px');
    expect(tok('--player-hit')).toBe('36px');
    expect(tok('--player-hit-touch')).toBe('44px');
    expect(css).toMatch(/@media \(pointer:coarse\)\{html:not\(\[data-tv="true"\]\):root \.player\{--player-hit:var\(--player-hit-touch\);--player-row-h:var\(--player-row-h-touch\)/);
    expect(tok('--player-row-h')).toBe('40px');
    expect(tok('--player-row-h-touch')).toBe('48px');
    expect(tok('--player-row-font')).toBe('15px');
    expect(tok('--player-panel-w')).toBe('320px');
    expect(tok('--player-focus-bg')).toBe('rgb(var(--rgb-white))');
    expect(tok('--player-focus-fg')).toBe('var(--color-bg)');
    expect(tok('--player-focus-fg-muted')).toMatch(/--rgb-bg\) \/ \.7\)/);
    expect(tok('--player-row-focus-bg')).toBe('var(--player-focus-bg)');
    expect(tok('--player-panel-bg')).toBe('rgb(12 12 16 / .88)');
  });
  it('TV sizes live in --player-tv-* and are mapped under [data-tv]', () => {
    expect(tok('--player-tv-icon')).toBe('28px');
    expect(tok('--player-tv-hit')).toBe('48px');
    expect(tok('--player-tv-row-h')).toBe('48px');
    expect(tok('--player-tv-row-font')).toBe('18px');
    expect(tok('--player-tv-panel-w')).toBe('420px');
    expect(tok('--player-tv-title')).toBe('28px');
    expect(tok('--player-tv-subtitle')).toBe('18px');
    for (const k of ['icon', 'hit', 'row-h', 'row-font', 'panel-w', 'panel-bottom', 'title', 'subtitle']) {
      expect(tok(`--player-${k}`, tvBlock)).toBe(`var(--player-tv-${k})`);
    }
  });
  it('player.css loads after buttons.css', () => {
    expect(layout.indexOf("'./player.css'")).toBeGreaterThan(layout.indexOf("'./buttons.css'"));
  });
});

describe('player style', () => {
  it('every rule is scoped to the player', () => {
    for (const r of all) {
      for (const part of r.sel.split(/,(?![^(]*\))/)) {
        if (/^(@|from|to|\d)/.test(part.trim())) continue;
        expect(part, part).toMatch(/(^|\s)\.player(\s|$)/);
      }
    }
  });
  it('controls have no background, border, outline or shadow at rest', () => {
    const rest = all.find((r) => CONTROLS.every((c) => r.sel.includes(c)) && !/:(hover|focus|active)/.test(r.sel));
    expect(rest).toBeTruthy();
    expect(decl(rest.body, 'background')).toMatch(/^(none|transparent)/);
    expect(decl(rest.body, 'border')).toBe('0');
    expect(decl(rest.body, 'outline')).toBe('none');
    expect(decl(rest.body, 'box-shadow')).toBe('none');
  });
  it('no focus rule leaves white ink on the white fill', () => {
    for (const r of all) if (/:focus/.test(r.sel)) expect(r.body, r.sel).not.toMatch(/(^|;|\s)color:var\(--player-fg/);
  });
  it('focus is the solid white fill with dark ink (owner 2026-12-25)', () => {
    const focus = all.find((r) => CONTROLS.every((c) => r.sel.includes(c)) && /:focus-visible/.test(r.sel));
    expect(decl(focus.body, 'background')).toBe('var(--player-focus-bg)');
    expect(decl(focus.body, 'color')).toBe('var(--player-focus-fg)');
    expect(focus.sel).toContain('html[data-tv="true"]');
  });
  it('no rule sets an outline, a border colour, or a border on focus', () => {
    for (const r of all) {
      const o = decl(r.body, 'outline');
      if (o) expect(o, r.sel).toBe('none');
      if (/:focus/.test(r.sel)) {
        const b = decl(r.body, 'border') || decl(r.body, 'border-color');
        if (b) expect(b, r.sel).toMatch(/^(0|none|transparent)$/);
      }
    }
  });
  it('no player rule uses the generic button tokens', () => {
    expect(css).not.toMatch(/var\(--btn-/);
  });
  it('rows: no fill when selected, no transform on focus', () => {
    const sel = all.find((r) => r.sel.includes('.pmenu-item') && r.sel.includes('[aria-checked="true"]'));
    expect(decl(sel.body, 'background')).toBe('none');
    const focus = all.find((r) => r.sel.includes('.pmenu-item') && /:focus-visible(?! \*)/.test(r.sel) && /background/.test(r.body));
    expect(decl(focus.body, 'background')).toBe('var(--player-row-focus-bg)');
    expect(decl(focus.body, 'transform')).toBe('none');
  });
  it('panels hug their content: height auto, bottom anchored, no full-height sheet', () => {
    const panels = all.filter((r) => r.sel.includes('.pmenu-sheet') && /position:fixed/.test(r.body));
    expect(panels.length).toBeGreaterThanOrEqual(2);
    for (const p of panels) {
      expect(decl(p.body, 'height')).toBe('auto');
      expect(decl(p.body, 'top')).toBe('auto');
    }
    const tv = panels.find((p) => p.sel.startsWith('html[data-tv="true"]'));
    expect(tv.sel).toContain('.pctl'); // beats globals.css `html[data-tv] .pctl .pmenu-sheet`
  });
  it('the meta line (audio languages) is never cut, outside server cards', () => {
    const meta = all.filter((r) => r.sel.includes('.pmenu-meta') && !r.sel.includes('oneline'));
    expect(meta.some((r) => decl(r.body, '-webkit-line-clamp') === 'unset')).toBe(true);
    for (const r of meta) expect(decl(r.body, 'text-overflow') ?? 'clip').toBe('clip');
  });
  // 2026-12-24, user: server cards show "only a single line", overflow hidden.
  // Only the language names give way (ellipsis); count, quality and notes
  // stay. No visible "+N"; every language stays in the row's aria-label and
  // the Audio menu (rule 1).
  it('server cards: one meta line, only the names shrink', () => {
    const find = (sel) => all.find((r) => r.sel === sel);
    for (const box of [':root .player .pmenu-copy .pmenu-meta.pmenu-oneline', ':root .player .tvbar-btn.tvbar-oneline']) {
      const r = find(box);
      expect(r, box).toBeTruthy();
      expect(decl(r.body, 'display')).toBe('flex');
      expect(decl(r.body, 'white-space')).toBe('nowrap');
      expect(decl(r.body, 'overflow')).toBe('hidden');
      expect(decl(r.body, 'max-width')).toBe('100%');
    }
    const tv = find('html[data-tv="true"]:root .player .pmenu-copy .pmenu-meta.pmenu-oneline');
    expect(decl(tv.body, 'display')).toBe('flex');
    // No :is() here: Fire TV Silk can be Chrome 70 (globals.css .tvbar-add).
    const both = (part) => all.find((r) => r.sel === `:root .player .pmenu-oneline ${part}, :root .player .tvbar-oneline ${part}`);
    const langs = both('.pmenu-langs');
    expect(decl(langs.body, 'min-width')).toBe('0');
    expect(decl(langs.body, 'overflow')).toBe('hidden');
    expect(decl(langs.body, 'text-overflow')).toBe('ellipsis');
    expect(decl(langs.body, 'flex')).toBe('0 1 auto');
    for (const part of ['.pmenu-fixed']) {
      const fixed = both(part);
      expect(decl(fixed.body, 'flex'), part).toBe('none');
      expect(decl(fixed.body, 'white-space'), part).toBe('pre');
    }
  });
  it('no close X in a TV panel: Back is the remote key', () => {
    const r = all.find((x) => x.sel.startsWith('html[data-tv="true"]') && x.sel.includes('[aria-label^="Close"]'));
    expect(decl(r.body, 'display')).toBe('none');
  });
});

describe('TV bar headings read whole (review 2026-12-25: "PIC...", "SER...")', () => {
  // Measured at 1920x1080 on ?tv=1&native=1: "Subtitles" needed 119px in a 76px
  // column with 12px side padding. The column is 112px and the padding is gone.
  it('label column is 112px with no side padding', () => {
    expect(css).toContain(':root .player .tvbar{--tvbar-k:112px}');
    expect(css).toContain(':root .player .tvbar-k{padding-left:0;padding-right:0;letter-spacing:.04em}');
  });
});
