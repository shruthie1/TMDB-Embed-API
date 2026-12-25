import { describe, it, expect, vi, afterEach } from 'vitest';
import { linkUp, LINK_CHECK_URL } from '../lib/player/linkCheck';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('linkUp: is the viewer\'s own link up?', () => {
  it('asks our origin, never from a cache, with a fresh url each time', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true }));
    expect(await linkUp({ fetchImpl, now: () => 111 })).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${LINK_CHECK_URL}?t=111`);
    expect(init).toMatchObject({ cache: 'no-store', method: 'GET' });
  });

  it('a network error is no link', async () => {
    expect(await linkUp({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } })).toBe(false);
  });

  it('no answer in time (a slow return) is no link', async () => {
    vi.useFakeTimers();
    const p = linkUp({ fetchImpl: () => new Promise(() => {}), timeoutMs: 4000 });
    await vi.advanceTimersByTimeAsync(4100);
    expect(await p).toBe(false);
  });

  it('navigator offline is no link, without a request', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const fetchImpl = vi.fn();
    expect(await linkUp({ fetchImpl })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
