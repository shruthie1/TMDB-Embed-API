import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, BAD_FULL, weightsOf, qualityStep, cost, order } from '../lib/player/lift';

// The web's own copy of lib/ordering/lift.js (the web deploys from web/
// alone). Same shared cases as the server and the APK's Lift.kt.
const root = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const cases = JSON.parse(readFileSync(root('test/fixtures/order-cases.json'), 'utf8')).cases;
const server = createRequire(import.meta.url)(root('lib/ordering/lift.js'));

describe('weighted order: shared cases (test/fixtures/order-cases.json)', () => {
  it('has cases to run', () => { expect(cases.length).toBeGreaterThan(10); });
  for (const c of cases) {
    it(c.name, () => {
      expect(order(c.rows, DEFAULTS).map((i) => c.rows[i].id)).toEqual(c.want);
    });
  }
});

describe('web lift.js matches the server core', () => {
  it('shipped defaults equal lib/ordering/defaults.json', () => {
    expect(DEFAULTS).toEqual(JSON.parse(readFileSync(root('lib/ordering/defaults.json'), 'utf8')));
    expect(BAD_FULL).toBe(server.BAD_FULL);
  });

  it('weightsOf: same safe values for good, missing, bad and out-of-range input', () => {
    for (const raw of [null, undefined, {}, { favourite: 3 }, { favourite: -4, direct: 99 }, { bad: 'x', learned: NaN, quality: Infinity }, { admin: 0 }]) {
      expect(weightsOf(raw)).toEqual(server.weightsOf(raw));
    }
  });

  it('qualityStep: same step for every height', () => {
    for (const h of [0, 360, 479, 480, 719, 720, 1080, 1440, 2160, 4320, null, undefined, '1080', 'x']) {
      expect(qualityStep(h)).toBe(server.qualityStep(h));
    }
  });

  it('cost: same points for every pair of facts', () => {
    const facts = [{ bad: 0, learned: 1, step: 3 }, { bad: 5, learned: 0, step: 1 }, { bad: 1.25, step: 2 }, { step: 4 }, {}];
    const w = weightsOf({ bad: 2, learned: 0.7, quality: 1.3 });
    for (const a of facts) for (const b of facts) expect(cost(a, b, w)).toBe(server.cost(a, b, w));
  });

  it('order: same result as the server on every case, any weights', () => {
    for (const weights of [DEFAULTS, { favourite: 0, direct: 0 }, { quality: 0, learned: 0 }, { bad: 10 }]) {
      for (const c of cases) expect(order(c.rows, weights)).toEqual(server.order(c.rows, weights));
    }
  });

  it('without the optional extra cost it is the server order; with one, the extra is paid on top', () => {
    const rows = [
      { id: 'a', group: 0, lift: 0, facts: { bad: 0, step: 3 } },
      { id: 'b', group: 0, lift: 2, facts: { bad: 0, step: 2 } },
    ];
    expect(order(rows, DEFAULTS).map((i) => rows[i].id)).toEqual(['b', 'a']);
    expect(order(rows, DEFAULTS, () => 0.5).map((i) => rows[i].id)).toEqual(['b', 'a']);
    expect(order(rows, DEFAULTS, () => 1).map((i) => rows[i].id)).toEqual(['a', 'b']);
  });
});
