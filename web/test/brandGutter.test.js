import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Phone wordmark gutter. Under 560px main uses a 16px side gutter, but the top
 * bar kept 20px, so "Chitram" sat 4px right of every row title and poster
 * (home: brand x=20, cards x=16) and, on title pages, 4px left of the right
 * edge (brand right 370 vs content 374). Measured with getBoundingClientRect
 * at 390x844 on chtrm2.vercel.app, 2026-12-19. jsdom cannot lay out CSS, so
 * this parses the real stylesheet: inside the same phone block the top bar's
 * inline padding must equal main's.
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const globals = read('../app/globals.css');

// The phone media block that styles the top bar (there are several 559px blocks).
function block(query, mustContain) {
  let at = -1;
  for (let from = 0; ; from = at + 1) {
    at = globals.indexOf(query, from);
    expect(at).toBeGreaterThan(-1);
    if (body(at).includes(mustContain)) return body(at);
  }
}
function body(at) {
  let depth = 0;
  const i = globals.indexOf('{', at);
  for (let j = i; j < globals.length; j++) {
    if (globals[j] === '{') depth++;
    if (globals[j] === '}' && --depth === 0) return globals.slice(i + 1, j);
  }
  throw new Error('unclosed block');
}

// Second value of a two-value `padding` shorthand = the inline padding.
function inlinePad(css, selector) {
  const m = css.match(new RegExp(`(?:^|[\\s}])${selector.replace('.', '\\.')}\\{\\s*padding:([^;}]+)`));
  if (!m) throw new Error(`${selector} padding missing`);
  const parts = m[1].trim().split(/\s+(?![^(]*\))/);
  return parts[1] ?? parts[0];
}

describe('phone wordmark gutter', () => {
  it('top bar inline padding matches main under 560px', () => {
    const phone = block('@media (max-width:559px){', '.topbar{');
    expect(inlinePad(phone, '.topbar')).toBe(inlinePad(phone, 'main'));
  });
});
