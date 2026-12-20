// Ad blockers hide elements whose class is `ad` or starts with `ad-`.
// On 2026-12-20 the live admin login form had zero height in a browser
// with an ad blocker. Admin markup and CSS must not use those names.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOTS = ['app/admin', 'components/admin'];
const files = [];
const walk = (d) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(jsx?|css)$/.test(n)) files.push(p);
  }
};
ROOTS.forEach(walk);

describe('admin class names avoid ad-blocker patterns', () => {
  it('finds admin files', () => expect(files.length).toBeGreaterThan(3));
  it.each(files)('%s has no `ad` or `ad-*` class', (f) => {
    const src = readFileSync(f, 'utf8');
    expect(src).not.toMatch(/(^|[\s"'`.{])ad-[a-z0-9]/m);
    expect(src).not.toMatch(/className="[^"]*\bad\b[^"]*"/);
  });
});
