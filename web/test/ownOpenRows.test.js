// Review N12 (rev-web REVIEW.md "Recheck 2"): our server down, an own server
// erred part way. The first answer settles it and names it in `ownOpen`. The
// client leaves it out of `settled=`, so it runs again, and drops a follow-up
// row that is the same file as a row it already holds. A row that differs in
// languages, subtitles, quality, headers or label stays.
import { describe, it, expect } from 'vitest';
import { endpoint, settledEcho, withSettledRows } from '../lib/backend';

const hub = (file, sig, extra = {}) => ({ provider: 'hubcloud', url: `https://cdn.example/hubcloud/${file}.mp4?sig=${sig}`,
  quality: '1080p', languages: ['Telugu'], ...extra });
const vid = (file) => ({ provider: 'vidout', url: `https://v.example/${file}.m3u8`, quality: '1080p', languages: ['Hindi'] });

describe('ownOpen: an erred own server runs again with no file listed twice', () => {
  it('the echo leaves an open server out of settled=', () => {
    const first = { ownSettled: ['hubcloud', 'vidout'], ownOpen: ['hubcloud'], streams: [] };
    expect(settledEcho(first)).toEqual(['vidout']);
    expect(endpoint('movie', 1, { full: true, settled: settledEcho(first) })).toContain('settled=vidout&');
    expect(settledEcho({ ownSettled: ['vidout'], streams: [] })).toEqual(['vidout']);
  });

  it('a re-signed copy of a held file is replaced by the held row; a new file is added', () => {
    const first = { ownSettled: ['hubcloud', 'vidout'], ownOpen: ['hubcloud'], streams: [hub('a', 1), vid('v'), hub('b', 1)] };
    const full = { ownSettledKept: ['vidout'], streams: [hub('a', 2), hub('b', 2), hub('c', 2)] };
    const merged = withSettledRows(full, first);
    const urls = merged.streams.map((s) => s.url.split('/').pop());
    expect(urls.filter((u) => u.startsWith('a.mp4'))).toEqual(['a.mp4?sig=1']);
    expect(urls.filter((u) => u.startsWith('b.mp4'))).toEqual(['b.mp4?sig=1']);
    expect(urls).toContain('c.mp4?sig=2');
    expect(urls).toContain('v.m3u8');
    expect(merged.count).toBe(4);
  });

  it('same file, but other languages, subtitles, quality, headers or label: both rows stay', () => {
    const first = { ownSettled: ['hubcloud'], ownOpen: ['hubcloud'], streams: [hub('a', 1)] };
    const variants = [
      hub('a', 2, { languages: ['Telugu', 'Hindi'] }),
      hub('a', 3, { subtitles: [{ lang: 'en', url: 'https://cdn.example/s/en.vtt' }] }),
      hub('a', 4, { quality: '720p' }),
      hub('a', 5, { headers: { Referer: 'https://other.example/' } }),
      hub('a', 6, { label: 'HubCloud mirror' }),
    ];
    const merged = withSettledRows({ streams: variants }, first);
    expect(merged.streams.length).toBe(6);
    expect(merged.streams.map((s) => s.url.split('=').pop()).sort()).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('a held row the re-run did not find is still listed', () => {
    const first = { ownSettled: ['hubcloud'], ownOpen: ['hubcloud'], streams: [hub('a', 1), hub('b', 1)] };
    const merged = withSettledRows({ streams: [hub('a', 2)] }, first);
    expect(merged.streams.map((s) => s.url.split('/').pop()).sort()).toEqual(['a.mp4?sig=1', 'b.mp4?sig=1']);
  });

  it('an answer with no ownOpen and no ownSettledKept is unchanged', () => {
    const full = { streams: [hub('a', 2)] };
    expect(withSettledRows(full, { streams: [hub('a', 1)] })).toBe(full);
  });
});
