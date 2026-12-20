import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Top 10 rank badge tokens: web tokens.css --rank-* and the APK Rank object
 * (android ui/common/Common.kt) must hold the same values. android
 * RankSpecTest checks the same pairs from the Kotlin side.
 */
const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const tokens = read('../app/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
const cards = read('../app/cards.css').replace(/\/\*[\s\S]*?\*\//g, '');
const common = read('../../android/app/src/main/java/com/chitram/app/ui/common/Common.kt');
const card = read('../components/Card.jsx');

const css = (name) => {
  const m = tokens.match(new RegExp(`${name}:([^;]+);`));
  if (!m) throw new Error(`missing ${name}`);
  return m[1].trim();
};
const num = (v) => parseFloat(v);
const weight = (v) => num(/^var\(/.test(v) ? css(v.match(/var\((--[\w-]+)\)/)[1]) : v);
const kt = (name) => {
  const m = common.match(new RegExp(`const val ${name} = (-?[0-9.]+)f?\\b`));
  if (!m) throw new Error(`missing Rank.${name}`);
  return num(m[1]);
};
const ktList = (name) => common.match(new RegExp(`val ${name} = listOf\\(([^)]*)\\)`))[1]
  .split(',').map((s) => num(s));

describe('rank badge tokens: web and APK match', () => {
  it('sizes, weights, tracking and alpha', () => {
    expect(num(css('--rank-num-ratio'))).toBe(kt('NUM_RATIO'));
    expect(num(css('--rank-hash-ratio'))).toBe(kt('HASH_RATIO'));
    expect(num(css('--rank-inset-ratio'))).toBe(kt('INSET_RATIO'));
    expect(num(css('--rank-scrim-h-ratio'))).toBe(kt('SCRIM_H_RATIO'));
    expect(weight(css('--rank-num-weight'))).toBe(kt('NUM_WEIGHT'));
    expect(weight(css('--rank-hash-weight'))).toBe(kt('HASH_WEIGHT'));
    expect(css('--rank-tracking')).toMatch(/em$/);
    expect(num(css('--rank-tracking'))).toBe(kt('TRACKING_EM'));
    expect(num(css('--rank-hash-gap'))).toBe(kt('HASH_GAP_EM'));
    expect(num(css('--rank-hash-alpha'))).toBe(kt('HASH_ALPHA'));
  });

  it('the "#" is smaller than the numeral, and "#10" stays in the left half', () => {
    const ratio = num(css('--rank-num-ratio'));
    const hash = num(css('--rank-hash-ratio'));
    expect(hash).toBeGreaterThan(0.3);
    expect(hash).toBeLessThan(0.6);
    // Measured 2026-12-20 in Chrome: "#10" right edge at 0.506 of the poster
    // width, top at 0.80 of its height. Keep the numeral under a third.
    expect(ratio).toBeLessThanOrEqual(0.33);
  });

  it('shadow and scrim', () => {
    const shadow = css('--rank-shadow');
    const [, y, blur, a] = shadow.match(/0 ([0-9.]+)px ([0-9.]+)px rgb\(var\(--rgb-black\) \/ ([0-9.]+)\)/);
    expect(num(y)).toBe(kt('SHADOW_Y'));
    expect(num(blur)).toBe(kt('SHADOW_BLUR'));
    expect(num(a)).toBe(kt('SHADOW_ALPHA'));
    const scrim = css('--rank-scrim');
    expect(scrim).toMatch(/^radial-gradient\(farthest-corner at 0% 100%/);
    const stops = [...scrim.matchAll(/rgb\(var\(--rgb-bg\) \/ ([0-9.]+)\) ([0-9.]+)%/g)];
    expect(stops.map((m) => num(m[1]))).toEqual(ktList('SCRIM_ALPHAS'));
    expect(stops.map((m) => num(m[2]) / 100)).toEqual(ktList('SCRIM_STOPS'));
  });

  it('one badge rule: top10 only, 1 to 10, "Rank N" on both platforms', () => {
    expect(card).toMatch(/RANK_KIND = 'top10'/);
    expect(card).toMatch(/RANK_MAX = 10/);
    expect(card).toMatch(/rankLabel = \(rank\) => `Rank \$\{rank\}`/);
    expect(common).toMatch(/const val KIND = "top10"/);
    expect(common).toMatch(/const val MAX = 10\b/);
    expect(common).toMatch(/fun label\(rank: Int\) = "Rank \$rank"/);
  });

  it('cards.css reads the tokens, uses tabular numerals and paints no outline', () => {
    const rules = cards.match(/html \.card \.card-rank[^{]*\{[^}]*\}/g) || [];
    expect(rules.length).toBeGreaterThanOrEqual(4);
    const all = rules.join('\n');
    for (const name of ['--rank-num-ratio', '--rank-hash-ratio', '--rank-inset-ratio', '--rank-num-weight',
      '--rank-hash-weight', '--rank-tracking', '--rank-hash-gap', '--rank-hash-alpha', '--rank-shadow',
      '--rank-scrim', '--rank-scrim-h-ratio']) expect(all).toContain(`var(${name})`);
    expect(all).toMatch(/tabular-nums/);
    expect(all).toMatch(/font-family:var\(--font-display\)/);
    expect(all).not.toMatch(/outline|border:/);
    // No raw px sizes: everything scales with the poster.
    expect(all).not.toMatch(/font-size:\s*\d+px/);
  });
});
