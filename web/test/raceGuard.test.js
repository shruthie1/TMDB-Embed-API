import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RACE_ROWS, RACE_GRACE_MS, RACE_MAX_MS, PROVEN_NO_FRAME_MS, RACE_MP4_BYTES, RACE_MIN_SEGMENT_BYTES,
  HEDGE_START_MS, HEDGE_SWITCH_MS,
} from '../lib/player/startRace';

// RACE-SPEC.md: the race constants are one contract for web and the APK.
const here = dirname(fileURLToPath(import.meta.url));
const ktRoot = join(here, '../../android/app/src/main/java');

function ktFiles(dir) {
  let out = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out = out.concat(ktFiles(p));
    else if (n.endsWith('.kt')) out.push(p);
  }
  return out;
}

function ktConst(name) {
  for (const f of ktFiles(ktRoot)) {
    // A plain number or a product of numbers: `4_000L`, `256 * 1024`.
    const m = readFileSync(f, 'utf8').match(new RegExp(`const val ${name}\\s*(?::\\s*\\w+)?\\s*=\\s*([\\d_]+L?(?:\\s*\\*\\s*[\\d_]+L?)*)`));
    if (m) return m[1].split('*').reduce((n, t) => n * Number(t.trim().replace(/[_L]/g, '')), 1);
  }
  return null;
}

describe('start race constants: web and APK', () => {
  // Shared: one value on both platforms. The APK declares all of them, so a
  // missing one fails here; it is never skipped.
  const shared = { RACE_ROWS, RACE_GRACE_MS, RACE_MAX_MS, PROVEN_NO_FRAME_MS, RACE_MP4_BYTES, RACE_MIN_SEGMENT_BYTES };
  for (const [name, value] of Object.entries(shared)) {
    it(`${name} = ${value} on both`, () => {
      expect(ktConst(name)).toBe(value);
    });
  }
});

describe('hedge timings: declared per platform (RACE-SPEC-V2.md)', () => {
  // HEDGE_START_MS and HEDGE_SWITCH_MS differ by platform on purpose. Each is
  // measured on its own platform, so only the declaration is checked, never
  // equality. The APK sets them later from phone and TV plays: until then its
  // case is SKIPPED (not passed), so the gap stays visible. These two are the
  // only constants allowed to wait.
  const hedge = { HEDGE_START_MS, HEDGE_SWITCH_MS };
  for (const [name, value] of Object.entries(hedge)) {
    it(`${name}: web declares it`, () => {
      expect(Number.isFinite(value) && value > 0).toBe(true);
    });
    it(`${name}: APK declares it (waits: the APK sets it later from phone/TV plays)`, (ctx) => {
      const kt = ktConst(name);
      if (kt == null) ctx.skip();
      expect(kt).toBeGreaterThan(0);
    });
  }
  it('start comes before switch on web', () => {
    expect(HEDGE_START_MS).toBeLessThan(HEDGE_SWITCH_MS);
  });
});
