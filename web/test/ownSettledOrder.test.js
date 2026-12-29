// Recheck N8 (~/.chitram-fixtures/work/rev-web/REVIEW.md, repro r15): after the
// full=1 follow-up, the rows of the servers the first answer settled stand
// where the server ranked them, not last in their Telugu tier.
import { describe, it, expect } from 'vitest';
import { rankSources, toSource, withSettledRows } from '../lib/backend';

const ids = (d) => rankSources(d.streams.map(toSource)).map((s) => `${s.provider} ${s.masterUrl.split('/').pop()}`);

describe('own settled rows keep the server order after the follow-up', () => {
  it('r15: a settled hubcloud row ranked first stays first', () => {
    const first = { ownSettled: ['hubcloud'], streams: [
      { provider: 'hubcloud', url: 'https://h/a.m3u8', languages: ['tel'] },
      { provider: 'vidrock', url: 'https://v/1.m3u8', languages: ['tel'] }] };
    const full = { ownSettledKept: ['hubcloud'], streams: [
      { provider: 'vidrock', url: 'https://v/1.m3u8', languages: ['tel'] },
      { provider: 'vidrock', url: 'https://v/2.m3u8', languages: ['tel'] }] };
    expect(ids(first)).toEqual(['hubcloud a.m3u8', 'vidrock 1.m3u8']);
    const merged = withSettledRows(full, first);
    expect(ids(merged)).toEqual(['hubcloud a.m3u8', 'vidrock 1.m3u8', 'vidrock 2.m3u8']);
    expect(merged.count).toBe(3);
    expect(merged.ownSettledKept).toBeUndefined();
  });

  it('a non-favourite settled row the server ranked above others on learned facts keeps that place', () => {
    // The server put silverline (not a favourite, learned score higher) between
    // the favourite vidrock row and the vidout row. Settled, it is left out of
    // the follow-up, which answers the same vidrock and vidout rows and one new one.
    const t = (provider, n) => ({ provider, url: `https://${provider}.example/${n}.m3u8`, languages: ['Telugu'], quality: '1080p' });
    const first = { ownSettled: ['silverline'], streams: [t('vidrock', 1), t('silverline', 1), t('silverline', 2), t('vidout', 1)] };
    const full = { ownSettledKept: ['silverline'], streams: [t('vidrock', 1), t('vidout', 1), t('vidout', 2)] };
    expect(ids(withSettledRows(full, first))).toEqual(['vidrock 1.m3u8', 'silverline 1.m3u8', 'silverline 2.m3u8', 'vidout 1.m3u8', 'vidout 2.m3u8']);
  });

  it('a settled row the first answer listed first stays first even when no full row matches', () => {
    const first = { streams: [{ provider: 'hubcloud', url: 'https://h/a.m3u8', languages: ['Telugu'] }] };
    const full = { ownSettledKept: ['hubcloud'], streams: [{ provider: 'vidrock', url: 'https://v/9.m3u8', languages: ['Telugu'] }] };
    expect(ids(withSettledRows(full, first))).toEqual(['hubcloud a.m3u8', 'vidrock 9.m3u8']);
  });

  it('an answer with no ownSettledKept (the VM) is unchanged', () => {
    const full = { streams: [{ provider: 'vidrock', url: 'https://v/1.m3u8' }] };
    expect(withSettledRows(full, { streams: [{ provider: 'hubcloud', url: 'https://h/a.m3u8' }] })).toBe(full);
  });
});
