import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import manifest from '../app/manifest.js';

const root = resolve(__dirname, '..');

/**
 * Load the REAL public/sw.js and pull its rules out.
 *
 * Deliberately not a re-implementation: the whole point of these tests is to
 * catch the shipped file losing its bypass, and a copied predicate in the test
 * file would happily keep passing while sw.js regressed.
 */
function loadSw(origin = 'https://chtrm.vercel.app', fetchImpl = null) {
  const src = readFileSync(resolve(root, 'public/sw.js'), 'utf8');
  const listeners = {};
  const storage = new Map();
  const key = request => request?.url ?? String(request);
  const sandbox = {
    self: null,
    caches: {
      keys: async () => [...storage.keys()],
      open: async name => {
        if (!storage.has(name)) storage.set(name, new Map());
        const entries = storage.get(name);
        return {
          match: async req => entries.get(key(req))?.clone(),
          put: async (req, res) => {
            sandbox.__puts.push(key(req));
            // Cache API put replaces the entry and appends it: keys() order moves.
            entries.delete(key(req));
            entries.set(key(req), res.clone());
          },
          keys: async () => [...entries.keys()],
          delete: async req => entries.delete(key(req)),
          add: async () => {},
        };
      },
      delete: async name => storage.delete(name),
    },
    __puts: [],
    fetch: fetchImpl || (async () => new Response('x', { status: 200 })),
    URL,
    Date,
    Headers,
    Response,
    console,
  };
  const self = {
    location: new URL(origin),
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => {},
    clients: { claim: async () => {} },
  };
  sandbox.self = self;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { self, listeners, origin, puts: sandbox.__puts, caches: sandbox.caches };
}

describe('service worker: video is never cached or intercepted', () => {
  let sw;
  beforeAll(() => { sw = loadSw(); });

  const o = 'https://chtrm.vercel.app';

  // The requirement, stated as data. Each of these MUST be left to the network.
  const mustBypass = [
    ['segment relay', `${o}/api/seg?u=https%3A%2F%2Fcdn.example%2Fx.ts&k=abc`],
    ['segment relay bare', `${o}/api/seg`],
    ['m3u8 playlist route', `${o}/api/m3u8?u=https%3A%2F%2Fcdn.example%2Fmaster.m3u8`],
    ['vm proxy', `${o}/api/vm/health`],
    ['vm proxy deep path', `${o}/api/vm/some/nested/path?x=1`],
    ['resolve stream (SSE)', `${o}/api/resolve/movie/12345/stream`],
    ['resolve progress', `${o}/api/resolve/tv/999/progress`],
    ['.ts segment', `${o}/media/chunk-00042.ts`],
    ['.ts with query', `${o}/media/chunk.ts?token=deadbeef`],
    ['.m4s segment', `${o}/media/seg-1.m4s`],
    ['.mp4 file', `${o}/media/movie.mp4`],
    ['.m3u8 file', `${o}/media/index.m3u8`],
    ['other api route', `${o}/api/search?q=arjun`],
    // Stream resolution answers carry expiring CDN urls.
    ['express streams', `${o}/api/streams/movie/12345`],
    ['express streams query', `${o}/api/streams/tv/1399:1:1?lang=te`],
    ['resolve bare', `${o}/api/resolve`],
    ['m3u8 proxy', `${o}/m3u8-proxy?url=https%3A%2F%2Fcdn%2Fx.m3u8`],
    ['ts proxy', `${o}/ts-proxy?url=https%3A%2F%2Fcdn%2Fx`],
    ['sub proxy', `${o}/sub-proxy?url=https%3A%2F%2Fcdn%2Fx`],
    ['hybrid master', `${o}/hybrid/abc123/master`],
    ['pts rebase', `${o}/pts-rebase?u=x`],
    ['castle demux', `${o}/castle-demux/a/b`],
    ['providers api', `${o}/api/providers`],
    ['capabilities', `${o}/api/capabilities`],
    ['status', `${o}/api/status`],
    ['unknown title subroute', `${o}/api/title/movie/12345/resolve`],
    ['unknown api route', `${o}/api/somethingnew/1`],
    ['rsc flight data', `${o}/title/movie/1?_rsc=abc`],
    ['operator page', `${o}/stats`],
    ['segment on an image host', 'https://image.tmdb.org/x/seg.ts'],
  ];

  for (const [label, url] of mustBypass) {
    it(`bypasses ${label}`, () => {
      expect(sw.self.shouldBypass(url, 'GET')).toBe(true);
    });
  }

  it('bypasses every media URL as a group (single assertion over the set)', () => {
    const intercepted = mustBypass
      .map(([label, url]) => [label, sw.self.shouldBypass(url, 'GET')])
      .filter(([, bypassed]) => bypassed !== true)
      .map(([label]) => label);
    expect(intercepted).toEqual([]);
  });

  it('never caches a non-GET request', () => {
    expect(sw.self.shouldBypass(`${o}/_next/static/chunk.js`, 'POST')).toBe(true);
  });

  it('leaves cross-origin requests alone, except the artwork hosts', () => {
    expect(sw.self.shouldBypass('https://fonts.googleapis.com/css2?family=x', 'GET')).toBe(true);
    // No CORS header: an opaque body would cost ~7MB of quota each.
    expect(sw.self.shouldBypass('https://images.metahub.space/poster/small/tt1/img', 'GET')).toBe(true);
    expect(sw.self.shouldBypass('https://cdn.example/x.jpg', 'GET')).toBe(true);
  });

  it('the fetch handler does not call respondWith for a segment', () => {
    let respondedWith = false;
    sw.listeners.fetch({
      request: { url: `${o}/api/seg?u=x`, method: 'GET', headers: { get: () => null } },
      respondWith: () => { respondedWith = true; },
      waitUntil: () => {},
    });
    expect(respondedWith).toBe(false);
  });

  it('the fetch handler does not call respondWith for a .ts URL', () => {
    let respondedWith = false;
    sw.listeners.fetch({
      request: { url: `${o}/x/seg.ts`, method: 'GET', headers: { get: () => null } },
      respondWith: () => { respondedWith = true; },
      waitUntil: () => {},
    });
    expect(respondedWith).toBe(false);
  });

  /*
   * Defence in depth.
   *
   * The handler drops media for two independent reasons: shouldBypass says so,
   * AND isShellAsset does not claim it. That redundancy is good, but it means a
   * test that only drives the handler stays green when the bypass is deleted —
   * isShellAsset silently covers for it. (Verified: deleting the bypass rules
   * left the handler-level tests passing.)
   *
   * So this asserts the bypass carries the media set ON ITS OWN, which is the
   * guarantee that survives someone later widening what counts as shell.
   */
  it('the bypass rule alone rejects media, without relying on isShellAsset', () => {
    const notCoveredByBypass = mustBypass
      .filter(([, url]) => sw.self.shouldBypass(url, 'GET') !== true)
      .map(([label]) => label);
    expect(notCoveredByBypass).toEqual([]);
  });

  it('isShellAsset alone also rejects media, as the second line of defence', () => {
    const claimedAsShell = mustBypass
      .filter(([, url]) => sw.self.isShellAsset(url) === true)
      .map(([label]) => label);
    expect(claimedAsShell).toEqual([]);
  });

  it('no media URL ever reaches cache.put, end to end through the handler', async () => {
    const fresh = loadSw();
    for (const [, url] of mustBypass) {
      const event = {
        request: { url, method: 'GET', headers: { get: () => null } },
        respondWith: (p) => { event.__promise = p; },
        waitUntil: () => {},
      };
      fresh.listeners.fetch(event);
      if (event.__promise) await event.__promise;
    }
    // Let any cache.put microtasks the handler kicked off settle.
    await new Promise((r) => setTimeout(r, 0));
    expect(fresh.puts).toEqual([]);
  });

  it('ignores range requests even for otherwise-shell URLs', () => {
    let respondedWith = false;
    sw.listeners.fetch({
      request: {
        url: `${o}/_next/static/chunk.js`,
        method: 'GET',
        headers: { get: (h) => (h === 'range' ? 'bytes=0-100' : null) },
      },
      respondWith: () => { respondedWith = true; },
      waitUntil: () => {},
    });
    expect(respondedWith).toBe(false);
  });
});

describe('service worker: the app shell IS cached', () => {
  let sw;
  beforeAll(() => { sw = loadSw(); });
  const o = 'https://chtrm.vercel.app';

  const shell = [
    `${o}/_next/static/chunks/main-abc123.js`,
    `${o}/_next/static/css/app.css`,
    `${o}/icons/icon-192.png`,
  ];

  for (const url of shell) {
    it(`caches ${url.replace(o, '')}`, () => {
      expect(sw.self.shouldBypass(url, 'GET')).toBe(false);
      expect(sw.self.isShellAsset(url)).toBe(true);
    });
  }

  it('calls respondWith for a static chunk', () => {
    let respondedWith = false;
    sw.listeners.fetch({
      request: {
        url: `${o}/_next/static/chunks/main-abc.js`,
        method: 'GET',
        headers: { get: () => null },
      },
      respondWith: () => { respondedWith = true; },
      waitUntil: () => {},
    });
    expect(respondedWith).toBe(true);
  });
});

describe('service worker: artwork and catalogue strategies', () => {
  let sw;
  beforeAll(() => { sw = loadSw(); });
  const o = 'https://chtrm.vercel.app';

  const cases = [
    ['https://image.tmdb.org/t/p/w342/a.jpg', 'GET', 'no-cors', 'image'],
    ['https://m.media-amazon.com/images/M/x._V1_SX300.jpg', 'GET', 'no-cors', 'image'],
    [`${o}/api/rows/top10?langs=te`, 'GET', 'cors', 'catalog'],
    [`${o}/api/title/movie/12345`, 'GET', 'cors', 'catalog'],
    [`${o}/api/title/tv/1399/full`, 'GET', 'cors', 'catalog'],
    [`${o}/api/season/1399/2`, 'GET', 'cors', 'catalog'],
    [`${o}/api/similar/movie/12345`, 'GET', 'cors', 'catalog'],
    [`${o}/api/person/287`, 'GET', 'cors', 'catalog'],
    [`${o}/api/discover?genre=28`, 'GET', 'cors', 'catalog'],
    [`${o}/_next/static/chunks/main-abc.js`, 'GET', 'no-cors', 'static'],
    [`${o}/icons/icon-192.png`, 'GET', 'no-cors', 'asset'],
    [`${o}/`, 'GET', 'navigate', 'navigate'],
    [`${o}/title/movie/12345`, 'GET', 'navigate', 'navigate'],
    [`${o}/api/rows/top10`, 'POST', 'cors', 'bypass'],
    [`${o}/api/streams/movie/1`, 'GET', 'cors', 'bypass'],
    [`${o}/api/search?q=x`, 'GET', 'cors', 'bypass'],
    [`${o}/some/data.json`, 'GET', 'cors', 'bypass'],
  ];

  for (const [url, method, mode, want] of cases) {
    it(`${method} ${url.replace(o, '')} (${mode}) -> ${want}`, () => {
      expect(sw.self.classify(url, method, mode)).toBe(want);
    });
  }
});

describe('service worker: artwork refetch survives a no-cors HTTP cache entry', () => {
  // image.tmdb.org sends access-control-allow-origin only when the request
  // carries Origin, and sends no Vary: Origin (curl, 2026-11-22). A plain <img>
  // stores an entry without the header; a later CORS fetch served from that
  // entry fails ("blocked by CORS policy", reproduced in clean Chrome).
  // 'no-cache' revalidates: the 304 carries the header, the body stays cached.
  it('refetches tmdb artwork in CORS mode with cache: no-cache', async () => {
    const calls = [];
    const sw = loadSw('https://chtrm.vercel.app', async (input, init) => {
      calls.push({ url: typeof input === 'string' ? input : input.url, init });
      return new Response('img', { status: 200 });
    });
    let responded;
    const url = 'https://image.tmdb.org/t/p/w342/a.jpg';
    sw.listeners.fetch({
      request: { url, method: 'GET', mode: 'no-cors', destination: 'image', headers: { get: () => null } },
      respondWith: (p) => { responded = p; },
      waitUntil: () => {},
    });
    expect(responded).toBeDefined();
    const res = await responded;
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(url);
    expect(calls[0].init).toMatchObject({ mode: 'cors', credentials: 'omit', cache: 'no-cache' });
  });
});

describe('service worker: artwork stays on the device, bounded', () => {
  const day = 24 * 3600e3;
  async function get(sw, url) {
    const waits = [];
    let responded;
    sw.listeners.fetch({
      request: { url, method: 'GET', mode: 'no-cors', destination: 'image', headers: { get: () => null } },
      respondWith: (p) => { responded = p; },
      waitUntil: (p) => { waits.push(p); },
    });
    const res = await responded;
    await Promise.all(waits);
    return res;
  }
  const img = (at) => new Response('img', { status: 200, headers: { 'x-sw-cached-at': String(at) } });

  it('second open: a stored logo is served from the cache with no network request', async () => {
    let calls = 0;
    const sw = loadSw('https://chtrm.vercel.app', async () => { calls += 1; return new Response('img', { status: 200 }); });
    const url = 'https://image.tmdb.org/t/p/w500/logo.png';
    await get(sw, url);
    expect(calls).toBe(1);
    const again = await get(sw, url);
    expect(again.status).toBe(200);
    expect(calls).toBe(1);
  });

  it('a hit older than a day is stored again, so the least recently used goes first', async () => {
    const sw = loadSw('https://chtrm.vercel.app', async () => { throw new Error('no network expected'); });
    const cache = await sw.caches.open('chitram-img-v1');
    const a = 'https://image.tmdb.org/t/p/w500/a.png';
    const b = 'https://image.tmdb.org/t/p/w342/b.jpg';
    await cache.put(a, img(Date.now() - 2 * day));
    await cache.put(b, img(Date.now() - 2 * day));
    await get(sw, a);
    expect(await cache.keys()).toEqual([b, a]);
  });

  it('hero backdrops (original, w1280) have their own short list', async () => {
    const sw = loadSw('https://chtrm.vercel.app', async () => new Response('big', { status: 200 }));
    await get(sw, 'https://image.tmdb.org/t/p/original/bg.jpg');
    await get(sw, 'https://image.tmdb.org/t/p/w342/p.jpg');
    expect(await (await sw.caches.open('chitram-img-big-v1')).keys()).toEqual(['https://image.tmdb.org/t/p/original/bg.jpg']);
    expect(await (await sw.caches.open('chitram-img-v1')).keys()).toEqual(['https://image.tmdb.org/t/p/w342/p.jpg']);
  });

  it('the caps are set for small TVs', () => {
    const src = readFileSync(resolve(root, 'public/sw.js'), 'utf8');
    expect(Number(src.match(/IMAGE_MAX_ENTRIES = (\d+)/)[1])).toBeLessThanOrEqual(800);
    expect(Number(src.match(/IMAGE_BIG_MAX_ENTRIES = (\d+)/)[1])).toBeLessThanOrEqual(30);
  });
});

describe('web app manifest', () => {
  const m = manifest();

  it('parses as valid JSON', () => {
    expect(() => JSON.parse(JSON.stringify(m))).not.toThrow();
  });

  it('has the fields Android requires for an install', () => {
    expect(m.name).toBe('Chitram');
    expect(m.short_name).toBeTruthy();
    expect(m.short_name.length).toBeLessThanOrEqual(12);
    expect(m.start_url).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.orientation).toBe('any');
  });

  it('uses the dark app theme', () => {
    // Must match --color-bg in app/tokens.css (6 7 12).
    expect(m.theme_color).toBe('#06070C');
    expect(m.background_color).toBe('#06070C');
  });

  it('declares a 192 and a 512 PNG plus a maskable icon', () => {
    const sizes = m.icons.map((i) => i.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    expect(m.icons.every((i) => i.type === 'image/png')).toBe(true);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    expect(m.icons.some((i) => i.purpose === 'any')).toBe(true);
  });

  it('every icon file it references exists on disk', () => {
    for (const icon of m.icons) {
      const p = resolve(root, 'public', icon.src.replace(/^\//, ''));
      expect(existsSync(p), `${icon.src} missing`).toBe(true);
    }
  });

  it('every icon is a real PNG at its declared dimensions', () => {
    for (const icon of m.icons) {
      const p = resolve(root, 'public', icon.src.replace(/^\//, ''));
      const buf = readFileSync(p);
      // PNG signature
      expect(
        buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        `${icon.src} is not a PNG`,
      ).toBe(true);
      // IHDR width/height live at bytes 16..24
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(width, `${icon.src} width`).toBe(w);
      expect(height, `${icon.src} height`).toBe(h);
      // A placeholder/empty file would be a few hundred bytes at most.
      expect(buf.length, `${icon.src} suspiciously small`).toBeGreaterThan(1000);
    }
  });

  it('does not also ship a static manifest that would shadow the route', () => {
    expect(existsSync(resolve(root, 'public/manifest.webmanifest'))).toBe(false);
  });
});


describe('service worker: bounded typed catalog runtime', () => {
  const origin = 'https://chtrm.vercel.app';
  const hour = 3600e3;
  const now = Date.parse('2026-12-08T10:00:00Z');
  const json = (body, headers = {}) => new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json', ...headers },
  });
  const healthy = (fetchedAt = now, expiresAt = now + hour) => ({ titles: [{ tmdbId: 7 }],
    status: 'success', stale: false, source: 'tmdb', fetchedAt, expiresAt });
  const request = url => ({ url, method: 'GET', mode: 'cors', headers: { get: () => null } });
  async function run(sw, url, cacheMode) {
    const waits = [];
    let response;
    sw.listeners.fetch({ request: { ...request(url), ...(cacheMode ? { cache: cacheMode } : {}) }, respondWith: p => { response = p; },
      waitUntil: p => { waits.push(p); } });
    const result = await response;
    await Promise.all(waits);
    return result;
  }
  async function seed(sw, url, body, at = now) {
    const cache = await sw.caches.open('chitram-api-v2');
    await cache.put(url, json(body, { 'x-sw-cached-at': String(at) }));
    sw.puts.length = 0;
    return cache;
  }
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('does not store an unavailable answer; the next successful request is cached', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('unavailable', {
      status: 503, headers: { 'cache-control': 'no-store' },
    })).mockResolvedValueOnce(json(healthy()));
    // A list Home does not date by Age (home rows always ask the network: test below).
    const sw = loadSw(origin, fetcher), url = `${origin}/api/discover?row=recent`;
    expect((await run(sw, url)).status).toBe(503);
    expect(sw.puts).toEqual([]);
    expect((await (await run(sw, url)).json()).status).toBe('success');
    expect((await (await run(sw, url)).json()).fetchedAt).toBe(now);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  // Home dates a row from its HTTP Age. A stored copy keeps the Age it came
  // with, so serving one as fresh made the hero refresh late by the time it
  // sat here. Home keeps its own copy; the worker's is only an outage fallback.
  it('a home row always asks the network; the stored copy is only the outage fallback', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn().mockResolvedValueOnce(json({ ...healthy(), titles: [{ tmdbId: 8 }] }, { age: '0' }))
      .mockRejectedValueOnce(new Error('offline'));
    const sw = loadSw(origin, fetcher), url = `${origin}/api/rows/hero?langs=te`;
    await seed(sw, url, healthy(now - 60e3, now + 540e3), now - 60e3);
    expect((await (await run(sw, url)).json()).titles[0].tmdbId).toBe(8);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const fallback = await (await run(sw, url)).json();
    expect(fallback).toMatchObject({ status: 'degraded', stale: true, titles: [{ tmdbId: 8 }] });
  });

  for (const path of ['/api/rows/recent', '/api/discover?row=recent', '/api/similar/movie/7']) {
    it(`preserves source provenance for stale ${path} despite a recent SW stamp`, async () => {
      vi.useFakeTimers(); vi.setSystemTime(now);
      const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
      const sw = loadSw(origin, fetcher), url = origin + path;
      const body = healthy(now - 2 * hour, now - hour);
      await seed(sw, url, body, now);
      const res = await run(sw, url);
      expect(await res.json()).toMatchObject({ status: 'degraded', stale: true,
        cacheSource: 'service-worker', source: 'tmdb', fetchedAt: body.fetchedAt, expiresAt: body.expiresAt });
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(sw.puts).toEqual([]);
    });
  }

  it('honors an early source expiresAt even while storage age is fresh', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const sw = loadSw(origin, vi.fn().mockRejectedValue(new Error('offline')));
    const url = `${origin}/api/discover`;
    await seed(sw, url, healthy(now - 1000, now - 1));
    expect((await (await run(sw, url)).json()).status).toBe('degraded');
  });

  it('never serves a list past 24h and recovers on the next network success', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(json(healthy()));
    const sw = loadSw(origin, fetcher), url = `${origin}/api/discover`;
    const cache = await seed(sw, url, healthy(now - 24 * hour, now - 23 * hour), now);
    await expect(run(sw, url)).rejects.toThrow('offline');
    expect(await cache.match(url)).toBeUndefined();
    expect((await (await run(sw, url)).json()).status).toBe('success');
  });

  it('does not cache degraded no-store answers or accept old schema bodies', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn().mockResolvedValueOnce(json({ ...healthy(), status: 'degraded' }, { 'cache-control': 'no-store' }))
      .mockRejectedValueOnce(new Error('offline'));
    const sw = loadSw(origin, fetcher), url = `${origin}/api/rows/recent`;
    expect((await (await run(sw, url)).json()).status).toBe('degraded');
    expect(sw.puts).toEqual([]);
    const cache = await seed(sw, url, { titles: [] });
    await expect(run(sw, url)).rejects.toThrow('offline');
    expect(await cache.match(url)).toBeUndefined();
  });

  it('bounds legacy detail fallback too, without rewriting a title as a list', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const sw = loadSw(origin, vi.fn().mockRejectedValue(new Error('offline')));
    const url = `${origin}/api/title/movie/7`;
    const cache = await seed(sw, url, { tmdbId: 7, title: 'Title' }, now - 24 * hour);
    await expect(run(sw, url)).rejects.toThrow('offline');
    expect(await cache.match(url)).toBeUndefined();
  });

  it('an explicit reload returns repaired results to the same caller instead of stale data', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const repaired = { ...healthy(), titles: [{ tmdbId: 99 }] };
    const fetcher = vi.fn().mockResolvedValue(json(repaired));
    const sw = loadSw(origin, fetcher), url = `${origin}/api/discover?row=recent`;
    await seed(sw, url, healthy(now - 2 * hour, now - hour));
    const res = await run(sw, url, 'reload');
    expect(await res.json()).toMatchObject({ status: 'success', stale: false, titles: [{ tmdbId: 99 }] });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await (await run(sw, url)).json()).titles).toEqual([{ tmdbId: 99 }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('no-cache retries use bounded fallback after failure and the next retry can succeed', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(json(healthy()));
    const sw = loadSw(origin, fetcher), url = `${origin}/api/discover`;
    await seed(sw, url, healthy(now - 2 * hour, now - hour));
    expect((await (await run(sw, url, 'no-cache')).json()).status).toBe('degraded');
    expect((await (await run(sw, url, 'no-cache')).json()).status).toBe('success');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reload uses fresh cache only as a bounded fallback on HTTP503 and no-store bypasses it', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(json(healthy()));
    const sw = loadSw(origin, fetcher), url = `${origin}/api/similar/movie/7`;
    await seed(sw, url, healthy());
    expect((await (await run(sw, url, 'reload')).json()).status).toBe('degraded');
    expect((await (await run(sw, url, 'no-store')).json()).status).toBe('success');
    expect(sw.puts).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('activation removes old API/shell schemas and retains the new artwork/cache', async () => {
    const sw = loadSw(origin);
    await sw.caches.open('chitram-api-v1'); await sw.caches.open('chitram-v4-shell');
    await sw.caches.open('chitram-api-v2'); await sw.caches.open('chitram-v5-shell');
    await sw.caches.open('chitram-img-v1');
    let done;
    sw.listeners.activate({ waitUntil: p => { done = p; } });
    await done;
    expect((await sw.caches.keys()).sort()).toEqual(['chitram-api-v2', 'chitram-img-v1', 'chitram-v5-shell']);
  });
});
