import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { reportPlayback } from '../lib/api';

const nextConfig = readFileSync(fileURLToPath(new URL('../next.config.mjs', import.meta.url)), 'utf8');

afterEach(() => { vi.unstubAllGlobals(); });

describe('reportPlayback sink', () => {
  it('POSTs every field the learning layer needs, with keepalive', () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    reportPlayback({ mediaType: 'tv', tmdbId: 1399, season: 1, episode: 2, provider: 'CastleTV', ok: true,
      startupMs: 900, stallCount: 1, stallMs: 300, recoveryCount: 0, device: 'mobile',
      mediaUrl: '/m3u8-proxy?url=https%3A%2F%2Fcdn.x%2Fa.m3u8', audioLang: 'Telugu', langOk: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/playback-report');
    expect(init.method).toBe('POST');
    expect(init.keepalive).toBe(true);
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ tmdbId: 1399, type: 'tv', season: 1, episode: 2, provider: 'CastleTV',
      playedOk: true, startupMs: 900, stallCount: 1, stallMs: 300, recoveryCount: 0,
      audioLang: 'Telugu', langOk: false, device: 'mobile' });
    expect(body).toHaveProperty('mediaIdentity');
    expect(body.mediaUrl).toContain('m3u8-proxy');
  });

  it('names the client and the playback session, so the server counts one play per session (lib/plays/counter.js)', () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    reportPlayback({ mediaType: 'movie', tmdbId: 1, provider: 'x', ok: true, playId: 'a1b2c3d4e5f6' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.client).toBe('web');
    expect(body.playId).toBe('a1b2c3d4e5f6');
    reportPlayback({ mediaType: 'movie', tmdbId: 1, provider: 'x', ok: true });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).playId).toBeNull();
  });

  it('forwards prefOk from Player.jsx, so a play without the preferred language never confirms the row (review 2026-12-19 H1)', () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    reportPlayback({ mediaType: 'movie', tmdbId: 656908, provider: 'x', ok: true, prefOk: false, playId: 'abc123' });
    reportPlayback({ mediaType: 'movie', tmdbId: 656908, provider: 'x', ok: true, prefOk: true });
    reportPlayback({ mediaType: 'movie', tmdbId: 656908, provider: 'x', ok: true });
    reportPlayback({ mediaType: 'movie', tmdbId: 656908, provider: 'x', ok: true, prefOk: 'no' });
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    expect(bodies.map((b) => b.prefOk)).toEqual([false, true, null, null]);
  });

  it('sends langOk as null unless the caller states a boolean', () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    reportPlayback({ mediaType: 'movie', tmdbId: 1, provider: 'x', ok: false });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).langOk).toBeNull();
  });

  it('swallows a failed POST and a throwing fetch', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    expect(() => reportPlayback({ mediaType: 'movie', tmdbId: 1, provider: 'x', ok: true })).not.toThrow();
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('boom'); }));
    expect(() => reportPlayback({ mediaType: 'movie', tmdbId: 1, provider: 'x', ok: true })).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });

  it('sends nothing without a provider or title', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    reportPlayback({ mediaType: 'movie', tmdbId: 1, provider: null, ok: true });
    reportPlayback({ mediaType: 'movie', tmdbId: 0, provider: 'x', ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is routed to the Express backend, not answered by Next', () => {
    expect(nextConfig).toMatch(/source: '\/api\/playback-report',\s*destination: `\$\{origin\}\/api\/playback-report`/);
  });

  it('routes batched device events (/api/events) to the Express backend too', () => {
    expect(nextConfig).toMatch(/source: '\/api\/events',\s*destination: `\$\{origin\}\/api\/events`/);
  });
});
