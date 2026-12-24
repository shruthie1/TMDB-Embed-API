// Filter and range state lives in the URL (lib/adminUrlState.js), so a link
// or a refresh keeps the view. Bad values fall back to the defaults.
import { describe, it, expect } from 'vitest';
import { readParams, writeParams } from '../lib/adminUrlState';

const SCHEMA = {
  range: { type: 'enum', values: ['24h', '7d', '30d'], default: '24h' },
  q: { type: 'string', default: '' },
  client: { type: 'list', values: ['web', 'apk'] },
  sort: { type: 'string', default: '' },
  dir: { type: 'enum', values: ['asc', 'desc'], default: 'desc' },
};

describe('readParams', () => {
  it('gives defaults for an empty query', () => {
    expect(readParams('', SCHEMA)).toEqual({ range: '24h', q: '', client: [], sort: '', dir: 'desc' });
  });
  it('reads typed values', () => {
    expect(readParams('?range=7d&q=pushpa&client=apk,web&sort=plays&dir=asc', SCHEMA))
      .toEqual({ range: '7d', q: 'pushpa', client: ['apk', 'web'], sort: 'plays', dir: 'asc' });
  });
  it('drops values outside the allowed set', () => {
    expect(readParams('?range=constructor&client=tv,apk&dir=sideways', SCHEMA))
      .toMatchObject({ range: '24h', client: ['apk'], dir: 'desc' });
  });
  it('trims and caps free text', () => {
    expect(readParams(`?q=${'x'.repeat(300)}`, SCHEMA).q).toHaveLength(120);
    expect(readParams('?q=%20%20a%20', SCHEMA).q).toBe('a');
  });
});

describe('writeParams', () => {
  it('omits defaults and keeps unknown keys', () => {
    expect(writeParams('?next=1&range=7d', SCHEMA, { range: '24h', q: 'rrr' })).toBe('?next=1&q=rrr');
  });
  it('writes lists comma separated and removes empty ones', () => {
    expect(writeParams('', SCHEMA, { client: ['apk', 'web'] })).toBe('?client=apk%2Cweb');
    expect(writeParams('?client=apk', SCHEMA, { client: [] })).toBe('');
  });
  it('refuses values outside the schema', () => {
    expect(writeParams('', SCHEMA, { range: '1y' })).toBe('');
  });
  it('round-trips', () => {
    const s = writeParams('', SCHEMA, { range: '30d', q: 'a b', client: ['web'], sort: 'fails', dir: 'asc' });
    expect(readParams(s, SCHEMA)).toEqual({ range: '30d', q: 'a b', client: ['web'], sort: 'fails', dir: 'asc' });
  });
});
