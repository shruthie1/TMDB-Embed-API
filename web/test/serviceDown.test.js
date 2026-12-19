import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { _resetStreamCache } from '../lib/streamCache';
import { resolveLive, SERVICE_PROBE, SERVICE_DOWN_REASON, STREAMS_RETRY_DELAYS_MS } from '../lib/backend';
import { describe as describeEvent } from '../lib/player/useResolve';
import { loadingView, Phase, Copy } from '../lib/player/loadingModel';

// Uptime audit 2026-12-19: a hung API held the player on "Finding sources"
// for up to 120 s. A failed /api/health while /api/streams is pending now
// says "streams service is down" within seconds, without cutting the
// streams request short.

const STREAM = { url: 'https://cdn/x.m3u8', provider: 'CastleTV', quality: '720p', container: 'hls', languages: ['Telugu'] };
const body = (streams) => ({ success: true, count: streams.length, providerTimings: {}, streams });
const res = (status, json) => ({ ok: status >= 200 && status < 300, status, json: async () => json });

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k), clear: () => m.clear() };
}

/** A fetch whose /api/streams answer is held until release(). */
function fetchWith({ health }) {
  let release;
  const streams = new Promise((r) => { release = r; });
  const calls = [];
  const fn = vi.fn((url, opts) => {
    calls.push(String(url));
    if (String(url).includes('/api/health')) return health(opts);
    return new Promise((resolve, reject) => {
      streams.then(resolve);
      opts?.signal?.addEventListener('abort', () => reject(opts.signal.reason), { once: true });
    });
  });
  return { fn, calls, release: (r) => release(r) };
}

const saved = { ...SERVICE_PROBE };
beforeEach(() => {
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
  _resetStreamCache();
  Object.assign(SERVICE_PROBE, { afterMs: 10, timeoutMs: 50, everyMs: 20 });
  STREAMS_RETRY_DELAYS_MS.splice(0, STREAMS_RETRY_DELAYS_MS.length, 1, 1);
});
afterEach(() => { Object.assign(SERVICE_PROBE, saved); vi.unstubAllGlobals(); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('service-down probe', () => {
  it('a failed /api/health emits service-down, and the streams answer still plays', async () => {
    const f = fetchWith({ health: () => Promise.resolve(res(502, {})) });
    vi.stubGlobal('fetch', f.fn);
    const events = [];
    let done = null;
    resolveLive('movie', 901, { onEvent: (e) => events.push(e.type), onDone: (d) => { done = d; } });
    await wait(40);
    expect(events).toContain('service-down');
    expect(events.filter((t) => t === 'service-down')).toHaveLength(1);
    f.release(res(200, body([STREAM])));
    await wait(10);
    expect(done?.masterUrl).toBe(STREAM.url);
    const probes = f.calls.filter((u) => u.includes('/api/health')).length;
    await wait(60);
    // Settled: re-probing stopped.
    expect(f.calls.filter((u) => u.includes('/api/health')).length).toBe(probes);
  });

  it('a hung /api/health counts as down after the probe timeout', async () => {
    const f = fetchWith({ health: (opts) => new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true });
    }) });
    vi.stubGlobal('fetch', f.fn);
    const events = [];
    const cancel = resolveLive('movie', 902, { onEvent: (e) => events.push(e.type) });
    await wait(90);
    expect(events).toContain('service-down');
    cancel();
  });

  it('a healthy /api/health emits nothing (slow but healthy API keeps its budget)', async () => {
    const f = fetchWith({ health: () => Promise.resolve(res(200, { ok: true })) });
    vi.stubGlobal('fetch', f.fn);
    const events = [];
    const cancel = resolveLive('movie', 903, { onEvent: (e) => events.push(e.type) });
    await wait(60);
    expect(events).not.toContain('service-down');
    expect(f.calls.filter((u) => u.includes('/api/health'))).toHaveLength(1);
    cancel();
  });

  it('down then up emits service-up', async () => {
    let up = false;
    const f = fetchWith({ health: () => Promise.resolve(up ? res(200, { ok: true }) : res(502, {})) });
    vi.stubGlobal('fetch', f.fn);
    const events = [];
    const cancel = resolveLive('movie', 904, { onEvent: (e) => events.push(e.type) });
    await wait(30);
    up = true;
    await wait(40);
    expect(events.indexOf('service-down')).toBeGreaterThan(-1);
    expect(events.indexOf('service-up')).toBeGreaterThan(events.indexOf('service-down'));
    cancel();
  });

  it('a failure while down carries the service-down reason', async () => {
    const f = fetchWith({ health: () => Promise.resolve(res(502, {})) });
    vi.stubGlobal('fetch', f.fn);
    const failed = new Promise((resolve) => resolveLive('movie', 905, { onFail: resolve }));
    await wait(30);
    f.release(res(502, {}));
    const err = await failed;
    expect(err.reason).toBe(SERVICE_DOWN_REASON);
  });

  it('a fast answer sends no probe at all', async () => {
    const fn = vi.fn(async () => res(200, body([STREAM])));
    vi.stubGlobal('fetch', fn);
    await new Promise((resolve) => resolveLive('movie', 906, { onDone: resolve }));
    await wait(30);
    expect(fn.mock.calls.filter(([u]) => String(u).includes('/api/health'))).toHaveLength(0);
  });
});

describe('service-down copy', () => {
  it('log line', () => {
    expect(describeEvent({ type: 'service-down' })).toBe('Streams service is down · retrying');
  });
  it('loading view says the service is down instead of Finding sources', () => {
    const v = loadingView({ now: 5000, playAt: 0, title: 'X', sources: null, attempts: [], checks: [], serviceDown: true });
    expect(v.phase).toBe(Phase.SERVICE_DOWN);
    expect(v.headline).toBe(Copy.SERVICE_DOWN);
    expect(v.showTryAgain).toBe(true);
  });
  it('end card names the outage', () => {
    const v = loadingView({ now: 46000, playAt: 0, title: 'X', sources: null, attempts: [], checks: [], serviceDown: true });
    expect(v.phase).toBe(Phase.FAILED);
    expect(v.detail).toBe(Copy.SERVICE_DOWN_FAILED);
  });
});
