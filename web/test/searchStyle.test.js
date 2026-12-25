import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * search.css follows the same user rules as buttons.css (buttonStyle.test.js):
 * no outlines, no rings of its own (chips take the pill ring from buttons.css,
 * posters the card ring from cards.css), TV type at desktop weight, tokens
 * only, no raw colour. 2026-12-25 spec: no top result panel, no groups.
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
const css = strip(read('../app/search.css'));
const tv = strip(read('../app/tv-compact.css'));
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

  it('no outline, ring or border colour on any rule', () => {
    const bad = [];
    for (const { sel, body } of rules(css)) {
      const ol = body.match(/(?:^|;)\s*outline\s*:\s*([^;]+)/);
      if (ol && !/^(none|0)\b/.test(ol[1].trim())) bad.push(`${sel} outline`);
      if (/(?:^|;)\s*border(?:-(?:top|bottom|left|right))?(?:-color)?\s*:/.test(body)) bad.push(`${sel} border`);
      if (/box-shadow/.test(body)) bad.push(`${sel} box-shadow`);
    }
    expect(bad).toEqual([]);
  });

  it('the old layout is gone: no top result, groups, per-chip remove or Browse row', () => {
    expect(css).not.toMatch(/search-top|search-group|search-recent-item|search-browse|search-eyebrow|lang-chip/);
    // .see-all stays: My list keeps its See all to /list.
    expect(tv).not.toMatch(/search-top|search-recent-item|sort-select|fbar-right/);
  });

  it('recent is one line: the list wraps only so useOneLine can hide the overflow; Clear never shrinks', () => {
    const line = rules(css).find((r) => r.sel === '.search-recent-line');
    expect(line.body).toMatch(/display:flex/);
    const clear = rules(css).find((r) => r.sel === '.search-recent-line .clear-all');
    expect(clear.body).toMatch(/flex:none/);
    const people = rules(css).find((r) => r.sel === '.search-people');
    expect(people.body).toMatch(/flex-wrap:nowrap/);
  });

  it('TV rules set no font weight, and no raw colour is used', () => {
    for (const { sel, body } of rules(css)) {
      if (/data-tv="true"/.test(sel)) expect(body, sel).not.toMatch(/font-weight/);
      expect(body, sel).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(\d/i);
    }
  });
});
