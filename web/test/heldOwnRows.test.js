// The web host's own run keeps no memory between calls. Replay cases
// lt-used-once and syn-late-tel-answered (w4-multimovies, our server down):
// the first answer lists a Telugu row, a later ask of the same title (Refresh
// sources, Retry) gets an answer where that source answered empty, and only
// our server remembers the row. The answers below are the host's answers for
// those cases (lib/web/ownStreams.js oneProvider, trimmed to the row facts).
// Through the client (resolveLive, refreshStreams): the viewer keeps the
// Telugu row while its address lives. A row that failed is not kept (R11).
// An answer with no `ownRunOnly` (the VM, switch off) is unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveLive, refreshStreams, forgetTitleStreams, withHeldRows, STREAMS_RETRY_DELAYS_MS } from '../lib/backend';
import { getSlot, titleKey, _resetStreamCache } from '../lib/streamCache';

const H = encodeURIComponent(JSON.stringify({ Origin: 'https://vidbolt.example', Referer: 'https://vidbolt.example/' }));
const proxied = (target, sig = 1) => `https://web.example/m3u8-proxy?url=${encodeURIComponent(`${target}?s=${sig}`)}&headers=${H}`;
const row = (target, lang, variant, sig = 1) => ({ provider: 'multimovies', providerGroup: 'VidBolt', serverLabel: 'VidBolt', url: proxied(target, sig),
  quality: '720p', container: 'hls', languages: [lang], language: lang, variant, title: `MultiMovies · VidBolt · ${lang}` });
const answer = (id, streams, extra = {}) => ({ success: true, provider: 'multimovies', tmdbId: String(id), count: streams.length,
  providerTimings: { multimovies: 1000 }, streams, ownRunOnly: ['multimovies'], ...extra });

const LT_TEL = row('https://m1.example-cdn.net/lt-tel/master.m3u8', 'Telugu', 'quantum');
const LT_EN = row('https://m2.example-cdn.net/lt-early/master.m3u8', 'English', 'vega');
const LT = [
  answer(912011, [LT_TEL, LT_EN]),
  answer(912011, [LT_EN], { providerError: 'multimovies vidbolt server(s) not heard: default' }),
  answer(912011, [LT_EN]),
];
const SYN_TEL = row('https://m1.example-cdn.net/lateTel/master.m3u8', 'Telugu', 'quantum');
const SYN_EN = row('https://m2.example-cdn.net/early/master.m3u8', 'English', 'vega');
const SYN = [answer(910203, [SYN_TEL, SYN_EN]), answer(910203, [SYN_EN])];

const res = (json) => ({ ok: true, status: 200, json: async () => json });
function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
}
// The host answers the case's calls in order, whatever the path.
function host(calls) {
  let i = 0;
  const f = vi.fn(async (u) => {
    if (!String(u).includes('/api/streams')) return res({});
    return res(calls[Math.min(i++, calls.length - 1)]);
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const play = (id, extra = {}) => new Promise((resolve) => {
  resolveLive('movie', id, { ...extra, onDone: (d) => resolve(d.sources), onFail: (e) => resolve({ err: e }) });
});
const telugu = (sources) => (Array.isArray(sources) ? sources : []).filter((s) => (s.languages || []).includes('Telugu'));
const kept = (id) => getSlot(titleKey('movie', id), 'vm')?.streams || [];
const fileOfRow = (r) => decodeURIComponent(new URL(r.url).searchParams.get('url')).split('?')[0];

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  _resetStreamCache();
  STREAMS_RETRY_DELAYS_MS.splice(0, STREAMS_RETRY_DELAYS_MS.length, 1, 1);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('a row the own host gave once is kept on the next ask', () => {
  it('lt-used-once: Play, Refresh sources, Retry: the Telugu row stays listed', async () => {
    host(LT);
    expect(telugu(await play(912011)).length).toBe(1);
    const refreshed = await refreshStreams('movie', 912011);
    expect(refreshed.streams.map(fileOfRow)).toContain('https://m1.example-cdn.net/lt-tel/master.m3u8');
    const retried = await play(912011, { refresh: true });
    expect(telugu(retried).map((s) => s.languages)).toEqual([['Telugu']]);
    // The next Play starts from the kept answer, Telugu row included.
    expect(kept(912011).map(fileOfRow)).toEqual(['https://m1.example-cdn.net/lt-tel/master.m3u8', 'https://m2.example-cdn.net/lt-early/master.m3u8']);
  });

  it('syn-late-tel-answered: Play, then Retry: the Telugu row stays listed', async () => {
    host(SYN);
    expect(telugu(await play(910203)).length).toBe(1);
    const retried = await play(910203, { refresh: true });
    expect(telugu(retried).length).toBe(1);
    expect(kept(910203)[0].keptFromEarlier).toBe(true);
  });

  it('a held Telugu row that failed to play is not kept: the next row is used (R11)', async () => {
    host(LT);
    await play(912011);
    forgetTitleStreams('movie', 912011, { reason: 'row-failed' });
    const retried = await play(912011, { refresh: true });
    expect(telugu(retried).length).toBe(0);
    expect(retried.map((s) => s.languages)).toEqual([['English']]);
  });

  it('a re-signed copy of the same file is not listed twice', () => {
    const fresh = answer(1, [row('https://m1.example-cdn.net/lt-tel/master.m3u8', 'Telugu', 'quantum', 2), LT_EN]);
    expect(withHeldRows(fresh, LT[0])).toBe(fresh);
  });

  it('the held row keeps its place in the order', () => {
    const merged = withHeldRows(answer(1, [LT_EN]), LT[0]);
    expect(merged.streams.map((r) => r.language)).toEqual(['Telugu', 'English']);
    expect(merged.count).toBe(2);
  });

  it('an answer with no ownRunOnly (our server, switch off) is unchanged', async () => {
    const { ownRunOnly: _a, ...vm1 } = LT[0];
    const { ownRunOnly: _b, ...vm2 } = LT[1];
    host([vm1, vm2]);
    await play(912011);
    const retried = await play(912011, { refresh: true });
    expect(telugu(retried).length).toBe(0);
    expect(withHeldRows(vm2, vm1)).toBe(vm2);
  });

  it('a held row of a server the new answer did not run on this host is not added', () => {
    const fresh = answer(1, [LT_EN], { ownRunOnly: ['hubcloud'] });
    expect(withHeldRows(fresh, LT[0])).toBe(fresh);
  });
});
