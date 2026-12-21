import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * search.css follows the same user rules as buttons.css (buttonStyle.test.js):
 * no outlines, rings only from the focus tokens (2026-12-21), TV type at
 * desktop weight, tokens only, no raw colour.
 * APK mirror: SearchModel.wideCardScale (android SearchModelTest.kt).
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const css = read('../app/search.css').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = (text) => {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) out.push({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] });
  return out;
};

describe('search.css', () => {
  it('is loaded by the root layout with the other stylesheets', () => {
    expect(read('../app/layout.jsx')).toMatch(/import '\.\/buttons\.css';\nimport '\.\/search\.css';/);
  });

  it('no outline, raw ring or border colour on any rule', () => {
    const bad = [];
    for (const { sel, body } of rules(css)) {
      const ol = body.match(/(?:^|;)\s*outline\s*:\s*([^;]+)/);
      if (ol && !/^(none|0)\b/.test(ol[1].trim())) bad.push(`${sel} outline`);
      if (/(?:^|;)\s*border(?:-[a-z]+)*\s*:/.test(body) && !/border-radius/.test(body.match(/(?:^|;)\s*(border(?:-[a-z]+)*)\s*:/)[1])) bad.push(`${sel} border`);
      if (/box-shadow:[^;]*\b0(px)?\s+0(px)?\s+0(px)?\s+[1-9]/.test(body)) bad.push(`${sel} ring`);
    }
    expect(bad).toEqual([]);
  });

  it('focus is fill, lift and the card ring (ring, halo, card shadow) from tokens', () => {
    const focus = rules(css).find((r) => r.sel.includes('.search-top:focus-visible'));
    expect(focus.sel).toContain('html[data-tv="true"] .search-top:focus');
    expect(focus.body).toMatch(/background-color:var\(--color-fill-3\)/);
    expect(focus.body).toMatch(/box-shadow:var\(--card-ring-focus\)/);
    // Half the control lift: 1.02 desktop, 1.04 TV. The APK uses the same formula.
    expect(focus.body).toMatch(/transform:scale\(calc\(1 \+ \(var\(--focus-scale\) - 1\) \/ 2\)\)/);
  });

  it('TV rules set no font weight, and no raw colour is used', () => {
    for (const { sel, body } of rules(css)) {
      if (/data-tv="true"/.test(sel)) expect(body, sel).not.toMatch(/font-weight/);
      expect(body, sel).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(\d/i);
    }
    const title = rules(css).find((r) => r.sel === '.search-top-title');
    expect(title.body).toMatch(/font-weight:500/);
  });
});
