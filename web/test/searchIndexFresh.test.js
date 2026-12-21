import { describe, it, expect } from 'vitest';
import { indexBuiltAt, indexSize } from '../lib/searchIndex';

/**
 * The committed search index (lib/data/search-index.json) goes stale: new
 * Indian releases are missing from short-prefix search until it is rebuilt.
 * Refresh (250 TMDB requests, ~13 s, one pass), then commit the JSON:
 *   node web/scripts/build-search-index.mjs
 */
const MAX_AGE_DAYS = 45;

describe('search index freshness', () => {
  it(`was built within the last ${MAX_AGE_DAYS} days`, () => {
    const age = (Date.now() - Date.parse(`${indexBuiltAt()}T00:00:00Z`)) / 86400e3;
    expect(age, `search index built ${indexBuiltAt()}; run: node web/scripts/build-search-index.mjs`).toBeLessThan(MAX_AGE_DAYS);
    expect(age).toBeGreaterThan(-2);
  });

  it('holds a full build', () => {
    expect(indexSize()).toBeGreaterThan(2000);
  });
});
