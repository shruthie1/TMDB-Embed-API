import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lengthVerdict } from '../lib/player/runtimeCheck';

// Films: the "too short" floor is min(40 min, 0.6 x runtime) when the runtime
// is known (server lib/media/rowLength.js, APK PlayPolicy). A 0.6-0.82 cut of
// a film under 40 minutes is a shorter version, not a mismatch.
const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, '../../test/fixtures/same-title/castle-candidates.json'), 'utf8'));
const tier = (v) => (v === 'mismatch' ? 2 : v === 'shorter' ? 1 : 0);

describe('short-film floor', () => {
  for (const c of fixture.tiers.cases.filter((x) => /35-min film/.test(x.name))) {
    it(`fixture: ${c.name}`, () => {
      const got = c.lengths.map((l) => tier(lengthVerdict(c.runtimeSec / 60, l, c.type)));
      expect(got).toEqual(c.expect);
    });
  }

  it('a 25-min cut of a 35-min film (0.71) is a shorter version', () => {
    expect(lengthVerdict(35, 1500, 'movie')).toBe('shorter');
  });

  it('a cut under 0.6 of a 35-min film is still a mismatch', () => {
    expect(lengthVerdict(35, 1000, 'movie')).toBe('mismatch');
  });

  it('long films keep the 40-min floor and the 0.6 ratio', () => {
    expect(lengthVerdict(163, 6407, 'movie')).toBe('shorter');
    expect(lengthVerdict(150, 600, 'movie')).toBe('mismatch');
  });
});
