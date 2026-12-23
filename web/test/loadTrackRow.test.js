import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadTrack } from '../lib/subtitles';
import { describeFailures } from '../lib/player/useSubtitles';

URL.createObjectURL ??= () => 'blob:x';
const vtt = 'WEBVTT\n\n' + Array.from({ length: 30 }, (_, i) =>
  `00:${String(i).padStart(2, '0')}:00.000 --> 00:${String(i).padStart(2, '0')}:02.000\nline ${i}`).join('\n\n');
const reply = (body, status = 200) => ({ ok: status < 400, status, text: async () => body });

afterEach(() => { vi.unstubAllGlobals(); });

describe('loadTrack for row subtitles', () => {
  it('a dead file ("OK", 2 bytes) fails, and is not called a song', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply('OK')));
    const err = await loadTrack('https://h/dead.vtt').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/no cues/);
    expect(describeFailures([err.message], 1)).toBe('That subtitle could not be loaded.');
  });

  it('a host without CORS is read again through /sub-proxy when asked', async () => {
    const f = vi.fn(async (u) => {
      if (String(u).startsWith('https://')) throw new TypeError('Failed to fetch');
      return reply(vtt);
    });
    vi.stubGlobal('fetch', f);
    await expect(loadTrack('https://h/a.vtt', { proxy: true })).resolves.toBeTruthy();
    expect(f.mock.calls.map((c) => c[0])).toEqual(['https://h/a.vtt', '/sub-proxy?url=https%3A%2F%2Fh%2Fa.vtt']);
  });

  it('without the flag a network error is not retried (catalogue host has CORS)', async () => {
    const f = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    vi.stubGlobal('fetch', f);
    await expect(loadTrack('https://h/a.vtt')).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('an HTTP error is not retried through the proxy: the file is gone, not blocked', async () => {
    const f = vi.fn(async () => reply('', 404));
    vi.stubGlobal('fetch', f);
    await expect(loadTrack('https://h/a.vtt', { proxy: true })).rejects.toThrow(/404/);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
