// Table logic (lib/adminTable.js): search, filter and sort, pure.
import { describe, it, expect } from 'vitest';
import { searchRows, filterRows, sortRows, nextSort } from '../lib/adminTable';

const ROWS = [
  { name: 'vidrock', calls: 120, rate: 92, client: 'web', last: 3 },
  { name: 'netmirror', calls: 40, rate: null, client: 'apk', last: 9 },
  { name: 'MultiMovies', calls: 300, rate: 55, client: 'apk', last: 1 },
  { name: 'nexus', calls: 0, rate: 0, client: 'web', last: null },
];

describe('searchRows', () => {
  it('matches every word, any case, in the listed fields', () => {
    expect(searchRows(ROWS, 'multi', ['name']).map((r) => r.name)).toEqual(['MultiMovies']);
    expect(searchRows(ROWS, 'apk net', ['name', 'client']).map((r) => r.name)).toEqual(['netmirror']);
  });
  it('an empty query keeps everything', () => expect(searchRows(ROWS, '  ', ['name'])).toHaveLength(4));
});

describe('filterRows', () => {
  it('keeps rows whose value is in the chosen set', () => {
    expect(filterRows(ROWS, { client: ['web'] }).map((r) => r.name)).toEqual(['vidrock', 'nexus']);
  });
  it('uses an accessor when given', () => {
    const got = filterRows(ROWS, { state: ['busy'] }, { state: (r) => (r.calls > 100 ? 'busy' : 'quiet') });
    expect(got.map((r) => r.name)).toEqual(['vidrock', 'MultiMovies']);
  });
  it('an empty selection does not filter', () => expect(filterRows(ROWS, { client: [] })).toHaveLength(4));
});

describe('sortRows', () => {
  it('sorts numbers both ways and keeps nulls last both ways', () => {
    expect(sortRows(ROWS, { key: 'rate', dir: 'desc' }).map((r) => r.rate)).toEqual([92, 55, 0, null]);
    expect(sortRows(ROWS, { key: 'rate', dir: 'asc' }).map((r) => r.rate)).toEqual([0, 55, 92, null]);
  });
  it('sorts text without case', () => {
    expect(sortRows(ROWS, { key: 'name', dir: 'asc' }).map((r) => r.name)).toEqual(['MultiMovies', 'netmirror', 'nexus', 'vidrock']);
  });
  it('uses a column accessor', () => {
    const cols = [{ key: 'calls', sortValue: (r) => -r.calls }];
    expect(sortRows(ROWS, { key: 'calls', dir: 'asc' }, cols)[0].name).toBe('MultiMovies');
  });
  it('is stable and does not mutate', () => {
    const copy = ROWS.slice();
    sortRows(ROWS, { key: 'client', dir: 'asc' });
    expect(ROWS).toEqual(copy);
    expect(sortRows(ROWS, { key: 'client', dir: 'asc' }).map((r) => r.name)).toEqual(['netmirror', 'MultiMovies', 'vidrock', 'nexus']);
  });
  it('no key keeps the given order', () => expect(sortRows(ROWS, {})).toEqual(ROWS));
});

describe('nextSort', () => {
  it('a new column starts at its default direction, the same column flips', () => {
    expect(nextSort({ key: 'name', dir: 'asc' }, 'calls', 'desc')).toEqual({ key: 'calls', dir: 'desc' });
    expect(nextSort({ key: 'calls', dir: 'desc' }, 'calls', 'desc')).toEqual({ key: 'calls', dir: 'asc' });
    expect(nextSort({ key: 'calls', dir: 'asc' }, 'calls', 'desc')).toEqual({ key: 'calls', dir: 'desc' });
  });
});
