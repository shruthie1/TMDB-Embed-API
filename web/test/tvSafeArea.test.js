import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * TV overscan safe area (2026-12-21). The APK ends every TV page 96px from the
 * right edge of 1920 (TvWeb.SAFE_X in android ui/tv/TvNav.kt, 5% of the width).
 * Web TV mode used --tv-gap (30.72px), so rows, grids and the detail wordmark
 * ended in the overscan band. --tv-safe-end mirrors SAFE_X; this test fails
 * when the two drift or when a TV page stops using it.
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = read('../app/tokens.css');
const nav = read('../app/nav.css');
const tvNav = readFileSync(fileURLToPath(new URL(
  '../../android/app/src/main/java/com/chitram/app/ui/tv/TvNav.kt', import.meta.url)), 'utf8');

const tvBlock = (() => {
  const i = tokens.search(/^\[data-tv="true"\]\{/m);
  return i < 0 ? '' : tokens.slice(i, tokens.indexOf('}', i));
})();

describe('TV safe area matches the APK', () => {
  const m = tvBlock.match(/--tv-safe-end:clamp\((\d+)px,([\d.]+)vw,(\d+)px\)/);
  const apk = Number(tvNav.match(/const val SAFE_X = ([\d.]+)f/)?.[1]);

  it('the token exists in the TV block and the APK value is readable', () => {
    expect(m).toBeTruthy();
    expect(apk).toBeGreaterThan(0);
  });

  it('at 1920 the token resolves to SAFE_X (5% of the width, capped at SAFE_X)', () => {
    const [, min, vw, max] = m.map(Number);
    const at1920 = Math.min(Math.max(min, (1920 * vw) / 100), max);
    expect(at1920).toBe(apk);
    expect(max).toBe(apk);
    expect(apk / 1920).toBeCloseTo(0.05, 5);
  });

  it('TV pages and the wordmark end at the safe area on the right', () => {
    expect(nav).toMatch(/html\[data-tv="true"\] main\{[^}]*padding-right:var\(--tv-safe-end\)/);
    expect(nav).toMatch(/html\[data-tv="true"\] \.topbar\{[^}]*padding-right:var\(--tv-safe-end\)/);
  });

  it('hero art still bleeds to the right screen edge through the safe area', () => {
    expect(nav).toMatch(/html\[data-tv="true"\] \.home-hero\{margin-inline:calc\(-1 \* var\(--tv-gap\)\) calc\(-1 \* var\(--tv-safe-end\)\);padding-inline:var\(--tv-gap\) var\(--tv-safe-end\)\}/);
    expect(nav).toMatch(/html\[data-tv="true"\] \.hero \.page-backdrop\{right:calc\(var\(--space-5\) - var\(--tv-safe-end\)\)\}/);
  });
});
