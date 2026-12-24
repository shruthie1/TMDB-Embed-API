// Admin keyboard focus (WCAG 2.4.7). globals.css strips every outline and the
// user rule is "no outlines anywhere", so console.css gives every admin
// control a visible :focus-visible ring from the shared tokens instead.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../app/admin/console.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const rules = css.split('}').map((r) => r.split('{')).filter((p) => p.length === 2)
  .map(([sel, body]) => ({ sel: sel.trim(), body }));
const ruleWith = (sel) => rules.find((r) => r.sel.split(',').some((s) => s.trim() === sel));

describe('admin focus indicator', () => {
  it.each(['.con a:focus-visible', '.con button:focus-visible', '.con [tabindex]:focus-visible', '.con summary:focus-visible'])(
    '%s draws the focus ring', (sel) => {
      const r = ruleWith(sel);
      expect(r, sel).toBeTruthy();
      expect(r.body).toMatch(/box-shadow:var\(--con-focus\)/);
    });

  it.each(['.con input:focus-visible', '.con select:focus-visible', '.con textarea:focus-visible'])(
    '%s draws the ring and a stronger border', (sel) => {
      const r = ruleWith(sel);
      expect(r, sel).toBeTruthy();
      expect(r.body).toMatch(/box-shadow:var\(--con-focus\)/);
      expect(r.body).toMatch(/border-color:var\(--con-line-strong\)/);
    });

  it('a focused button takes the white fill', () => {
    const r = ruleWith('.con .con-btn:focus-visible');
    expect(r).toBeTruthy();
    expect(r.body).toMatch(/background:var\(--btn-bg-focus\)/);
    expect(r.body).toMatch(/color:var\(--btn-fg-focus\)/);
  });

  it('never draws an outline', () => {
    for (const r of rules) if (/focus/.test(r.sel)) expect(r.body).not.toMatch(/outline:(?!none)/);
  });

  it('the old admin.css is gone', () => {
    expect(existsSync(fileURLToPath(new URL('../app/admin/admin.css', import.meta.url)))).toBe(false);
  });
});

describe('admin touch targets', () => {
  it('every shared control is at least 44 px on a phone or a coarse pointer', () => {
    const block = css.split('@media (max-width:719px),(pointer:coarse){').slice(1).join('');
    expect(block).toMatch(/\.con-btn,\.con-btn-sm\{min-height:44px\}/);
    expect(block).toMatch(/\.con-sort\{min-height:44px/);
    expect(block).toMatch(/\.con-seg-btn\{height:44px\}/);
    expect(block).toMatch(/\.con-icon-btn,\.con-icon-btn-sm\{width:44px;height:44px\}/);
    expect(block).toMatch(/a\.con-att-title\{[^}]*min-height:44px/);
    expect(block).toMatch(/\.con-input,\.con-select\{height:44px\}/);
  });
});
