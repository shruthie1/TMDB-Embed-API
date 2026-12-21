// Admin keyboard focus (WCAG 2.4.7). globals.css strips every outline and the
// user rule is "no outlines anywhere", so admin.css must give each admin
// control a visible :focus-visible state from the shared tokens instead.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../app/admin/admin.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const rules = css.split('}').map((r) => r.split('{')).filter((p) => p.length === 2)
  .map(([sel, body]) => ({ sel, body }));
const ruleFor = (cls) => rules.find((r) => r.sel.split(',').some((s) => s.trim() === `.ops ${cls}:focus-visible`));

describe('admin focus indicator', () => {
  it.each(['.st-search', 'select'])('%s focuses with a brighter box and a white underline', (cls) => {
    const r = ruleFor(cls);
    expect(r, cls).toBeTruthy();
    expect(r.body).toMatch(/background-color:var\(--btn-bg-hover\)/);
    expect(r.body).toMatch(/box-shadow:inset 0 calc\(-1 \* var\(--sel-mark-h\)\) 0 var\(--color-white\)/);
  });

  it.each(['.st-tab', '.st-sortbtn', '.st-mini', '.ops-primary', '.ops-link'])(
    '%s focuses with the white button fill and a dark underline', (cls) => {
      const r = ruleFor(cls);
      expect(r, cls).toBeTruthy();
      expect(r.body).toMatch(/background:var\(--btn-bg-focus\)/);
      expect(r.body).toMatch(/color:var\(--btn-fg-focus\)/);
      expect(r.body).toMatch(/box-shadow:inset 0 calc\(-1 \* var\(--sel-mark-h\)\) 0 var\(--sel-mark-focus\)/);
    });

  it('never draws an outline', () => {
    for (const r of rules) if (/focus/.test(r.sel)) expect(r.body).not.toMatch(/outline:(?!none)/);
  });
});
