import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * One bottom space for every page (user 2026-12-25: about 130px of blank page
 * under Home's last row; measured 132px desktop = main 96px + the last row's
 * 32px margin, 105px TV, details 101px). Now the page ends one row gap under
 * the last content: --page-end (desktop 32px, TV 40px for the focused card's
 * 40px scroll margin), phones clear the tab bar and safe area plus the 16px
 * gutter. The last row drops its own margin. APK mirror: PageEnd in
 * ui/common/Common.kt (phone 16dp, TV 40 css px = 20dp).
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = read('../app/tokens.css');
const css = read('../app/globals.css') + read('../app/tv-compact.css');
const kt = (p) => readFileSync(fileURLToPath(new URL(`../../android/app/src/main/java/com/chitram/app/${p}`, import.meta.url)), 'utf8');
const space = (n) => Number(tokens.match(new RegExp(`--space-${n}:(\\d+)px`))[1]);
const tvBlock = (() => {
  const i = tokens.search(/^\[data-tv="true"\]\{/m);
  return tokens.slice(i, tokens.indexOf('\n}', i));
})();

describe('page end space', () => {
  it('tokens: desktop 32px, TV 40px, phone gutter 16px', () => {
    expect(tokens).toMatch(/--page-end:var\(--space-8\)/);
    expect(tokens).toMatch(/--page-end-phone:var\(--space-4\)/);
    expect(tvBlock).toMatch(/--page-end:var\(--space-10\)/);
    expect([space(8), space(10), space(4)]).toEqual([32, 40, 16]);
  });

  it('every main padding-bottom is the token, phones add the tab bar and safe area', () => {
    const pads = [...css.matchAll(/main\{([^}]*)\}/g)].map((m) => m[1])
      .filter((b) => /padding(-bottom)?:/.test(b) && !/padding-(top|left|right):/.test(b));
    expect(pads.length).toBeGreaterThan(0);
    for (const b of pads) {
      const bottom = b.match(/padding-bottom:([^;]+)/)?.[1] ?? b.match(/padding:\s*\S+\s+\S+\s+(.+?)(;|$)/)?.[1];
      expect(bottom, b).toMatch(/^(var\(--page-end\)|calc\(var\(--tabbar-h\) \+ var\(--safe-b\) \+ var\(--page-end-phone\)\))$/);
    }
  });

  it('the last row adds no margin of its own', () => {
    // TV too: tv-compact.css sets [data-tv] .row-sec margins later in the cascade.
    expect(css).toMatch(/\.row-sec:last-child,\[data-tv="true"\] \.row-sec:last-child\{margin-bottom:0\}/);
  });

  it('APK mirrors the web: PageEnd phone 16dp, TV 40 css px', () => {
    const common = kt('ui/common/Common.kt');
    expect(common).toMatch(/object PageEnd \{[\s\S]*?const val PHONE_DP = 16f[\s\S]*?const val TV_CSS_PX = 40f/);
    const phone = kt('ui/phone/PhoneApp.kt');
    const tv = kt('ui/tv/TvApp.kt');
    // No hand-picked bottom padding left on the page lists.
    expect(phone).not.toMatch(/contentPadding = PaddingValues\((start = GUTTER, end = GUTTER, )?bottom = (48|40|24)\.dp\)/);
    expect(tv).not.toMatch(/contentPadding = PaddingValues\((top = TvWeb\.DETAIL_TOP\.px, )?bottom = 72\.dp\)/);
    expect((phone.match(/PageEnd\.PHONE_DP\.dp/g) || []).length).toBeGreaterThanOrEqual(3);
    expect((tv.match(/PageEnd\.TV_CSS_PX\.px/g) || []).length).toBeGreaterThanOrEqual(3);
  });
});
