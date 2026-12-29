// Held rows (web/lib/backend.js withHeldRows) with WEB_OWN_STREAMS on, review
// rev-web2 F1 and F3:
//   F1: a kept row goes where the ranking puts it (Telugu first, rankSources'
//       compareSources), never above a new Telugu row.
//   F3: a kept row lives no longer than the answer that first gave it. A
//       refresh does not renew it, so a row the source stopped giving goes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveLive, refreshStreams, withHeldRows, STREAMS_RETRY_DELAYS_MS } from '../lib/backend';
import { getSlot, putSlot, titleKey, _resetStreamCache, STREAM_CACHE_TTL_MS } from '../lib/streamCache';

const row = (provider, file, lang) => ({ provider, url: `https://cdn.example/${provider}/${file}/master.m3u8`, quality: '1080p',
  container: 'hls', languages: [lang], language: lang, title: `${provider} ${file} ${lang}` });
const answer = (streams, ownRunOnly) => ({ success: true, tmdbId: '1', count: streams.length, streams, ...(ownRunOnly ? { ownRunOnly } : {}) });
const names = (d) => d.streams.map((r) => `${r.provider}:${r.language}`);

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
}
const res = (json) => ({ ok: true, status: 200, json: async () => json });
function host(calls) {
  let i = 0;
  vi.stubGlobal('fetch', vi.fn(async (u) => (String(u).includes('/api/streams') ? res(calls[Math.min(i++, calls.length - 1)]) : res({}))));
}
const play = (id) => new Promise((resolve) => {
  resolveLive('movie', id, { onDone: (d) => resolve(d.sources), onFail: (e) => resolve({ err: e }) });
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  _resetStreamCache();
  STREAMS_RETRY_DELAYS_MS.splice(0, STREAMS_RETRY_DELAYS_MS.length, 1, 1);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('F1: a held row goes where the ranking puts it (R10)', () => {
  it('a held Hindi row never goes above a new Telugu row (review probe)', () => {
    const held = answer([row('a', 1, 'Telugu'), row('vb', 1, 'Hindi')]);
    const fresh = answer([row('a', 1, 'Telugu'), row('a', 2, 'Telugu'), row('b', 1, 'Hindi')], ['vb']);
    expect(names(withHeldRows(fresh, held))).toEqual(['a:Telugu', 'a:Telugu', 'vb:Hindi', 'b:Hindi']);
  });

  it('a held Telugu row goes above new Hindi rows, and is never lost', () => {
    const held = answer([row('a', 1, 'Hindi'), row('vb', 1, 'Telugu')]);
    const fresh = answer([row('a', 1, 'Hindi'), row('b', 1, 'English')], ['vb']);
    const out = withHeldRows(fresh, held);
    expect(names(out)).toEqual(['vb:Telugu', 'a:Hindi', 'b:English']);
    expect(out.count).toBe(3);
  });

  it('within one language the held place stands (the server order)', () => {
    const held = answer([row('a', 1, 'Telugu'), row('vb', 1, 'Telugu'), row('b', 1, 'Telugu')]);
    const fresh = answer([row('a', 1, 'Telugu'), row('b', 1, 'Telugu')], ['vb']);
    expect(withHeldRows(fresh, held).streams.map((r) => r.provider)).toEqual(['a', 'vb', 'b']);
  });
});

describe('F3: a held row lives no longer than the answer that first gave it', () => {
  const T0 = 1_800_000_000_000;
  const held = answer([row('vb', 1, 'Telugu'), row('vb', 2, 'English')]);
  const fresh = answer([row('vb', 2, 'English')], ['vb']);

  it('the first carry takes the held answer\'s end; a later carry keeps it, and past it the row goes', () => {
    const first = withHeldRows(fresh, held, { now: T0, heldUntil: T0 + 60_000 });
    expect(first.streams[0].keptUntil).toBe(T0 + 60_000);
    const again = withHeldRows(fresh, first, { now: T0 + 30_000, heldUntil: T0 + 30 * 60_000 });
    expect(again.streams[0].keptUntil).toBe(T0 + 60_000);
    expect(withHeldRows(fresh, again, { now: T0 + 60_001, heldUntil: T0 + 40 * 60_000 })).toBe(fresh);
  });

  it('the slot holding a held row ends with it', () => {
    const key = titleKey('movie', 5);
    const kept = { ...fresh, streams: [{ ...row('vb', 1, 'Telugu'), keptFromEarlier: true, keptUntil: T0 + 1000 }, ...fresh.streams] };
    expect(putSlot(key, 'vm', kept, T0)).toBe(true);
    expect(getSlot(key, 'vm', T0 + 999)).not.toBe(null);
    expect(getSlot(key, 'vm', T0 + 1001)).toBe(null);
  });

  it('through the client: refreshes do not keep a row the source stopped giving past its first life', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    host([held, fresh, fresh]);
    await play(77);
    vi.setSystemTime(T0 + 20 * 60_000);
    const r1 = await refreshStreams('movie', 77);
    expect(names(r1)).toEqual(['vb:Telugu', 'vb:English']);
    vi.setSystemTime(T0 + STREAM_CACHE_TTL_MS + 5 * 60_000);
    const r2 = await refreshStreams('movie', 77);
    expect(names(r2)).toEqual(['vb:English']);
  });
});
