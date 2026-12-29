// WEB_OWN_STREAMS (next.config.mjs): off changes nothing; on moves only the
// /api/streams rewrite to `fallback`, so app/api/streams/[...path]/route.js answers.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

async function load(env) {
  vi.stubEnv('API_ORIGIN', 'http://vm.example:8790');
  if (env === undefined) vi.stubEnv('WEB_OWN_STREAMS', ''); else vi.stubEnv('WEB_OWN_STREAMS', env);
  vi.resetModules();
  const mod = await import('../next.config.mjs');
  return mod.default;
}
afterEach(() => { vi.unstubAllEnvs(); });

const STREAMS = { source: '/api/streams/:path*', destination: 'http://vm.example:8790/api/streams/:path*' };
const THUMBS = { source: '/api/thumbs/:path*', destination: 'http://vm.example:8790/api/thumbs/:path*' };

describe('WEB_OWN_STREAMS switch', () => {
  it('off: the rewrites array, unchanged, with streams on the VM and no tracing options', async () => {
    const cfg = await load(undefined);
    const r = await cfg.rewrites();
    expect(Array.isArray(r)).toBe(true);
    expect(r[0]).toEqual(STREAMS);
    expect(r).toHaveLength(19);
    for (const x of r) expect(Object.keys(x).sort()).toEqual(['destination', 'source']);
    expect(cfg.experimental).toBeUndefined();
    // "0" or any other value is off too.
    expect(Array.isArray(await (await load('0')).rewrites())).toBe(true);
  });

  it('on: only the streams and thumbs rewrites move to fallback; the rest stay afterFiles in order', async () => {
    const off = await (await load(undefined)).rewrites();
    const cfg = await load('1');
    const r = await cfg.rewrites();
    expect(r.beforeFiles).toEqual([]);
    expect(r.fallback).toEqual([STREAMS, THUMBS]);
    // Plus, only when on, the VM rewrite of our routes that hold their state in the url (rows the own host built).
    expect(r.afterFiles).toEqual([...off.filter((x) => x.source !== STREAMS.source && x.source !== THUMBS.source),
      { source: '/mm/hls/:path*', destination: expect.stringMatching(/\/mm\/hls\/:path\*$/) }]);
    expect(off.some((x) => x.source === '/mm/hls/:path*')).toBe(false);
    // The root lib (the engine the route loads at run time) is traced; the
    // exact globs belong to the packing work (W3, review F9 and L7).
    const includes = cfg.experimental.outputFileTracingIncludes['/api/streams/**'];
    expect(includes.some((x) => /^\.\.\/(lib\/|\{[^}]*\blib\b[^}]*\}\/)/.test(x))).toBe(true);
  });

  it('on: the play paths of own rows still go to the VM (vm-proxy rows, Safari native HLS, pairing)', async () => {
    const r = await (await load('1')).rewrites();
    const to = (source) => r.afterFiles.find((x) => x.source === source)?.destination;
    expect(to('/m3u8-proxy')).toBe('http://vm.example:8790/m3u8-proxy');
    expect(to('/ts-proxy')).toBe('http://vm.example:8790/ts-proxy');
    expect(to('/hybrid/:path*')).toBe('http://vm.example:8790/hybrid/:path*');
  });

  it('the own route loads the root engine at run time, never bundles it, and falls back to the VM', () => {
    const src = readFileSync(fileURLToPath(new URL('../app/api/streams/[...path]/route.js', import.meta.url)), 'utf8');
    expect(src).toMatch(/__non_webpack_require__/);
    expect(src).not.toMatch(/^import .*\.\.\/\.\.\/\.\.\/\.\.\/\.\.\//m);
    expect(src).toMatch(/forwardToVm\(/);
  });
});

// Review L4 (2026-12-29): the own host's copies of the web client's play rules
// (lib/web/ownStreams.js isHls, playRouteOf) must agree with the client code.
// Review F1: route.js refuses any path that is not a streams route, with the
// same rule as the own backend (streamsRoute), before any fetch.
import { createRequire } from 'node:module';
import * as backendLib from '../lib/backend.js';
import { streamFromRow, planPlayUrl, clientRoute } from '../lib/player/directRoute.js';

const requireRoot = createRequire(import.meta.url);
const own = requireRoot('../../lib/web/ownStreams.js');
const OWN = 'https://web.example';
const PROXY = `${OWN}/m3u8-proxy?url=${encodeURIComponent('https://cdn.example/a/master.m3u8')}&headers=x`;
const ROWS = [
  { provider: 'a', url: 'https://cdn.example/a/master.m3u8' },
  { provider: 'a', url: 'https://cdn.example/a/film.mp4' },
  { provider: 'a', url: 'https://cdn.example/a/x', container: 'hls' },
  { provider: 'a', url: 'https://cdn.example/a/x.m3u8', container: 'mp4' },
  { provider: 'a', url: PROXY },
  { provider: 'a', url: `${OWN}/ts-proxy?url=${encodeURIComponent('https://cdn.example/a/1.ts')}` },
  { provider: 'a', url: PROXY, route: { web: 'direct' }, directUrl: 'https://cdn.example/a/master.m3u8' },
  { provider: 'a', url: PROXY, route: { web: 'direct', webReferrer: 'origin' }, directUrl: 'https://cdn.example/a/master.m3u8' },
  { provider: 'a', url: `${OWN}/m3u8-proxy?url=${encodeURIComponent('https://cdn.example/a/f.mp4')}`, container: 'mp4', route: { web: 'direct', webReferrer: 'origin' }, directUrl: 'https://cdn.example/a/f.mp4' },
  { provider: 'a', url: PROXY, route: { web: 'proxy' }, directUrl: 'https://cdn.example/a/master.m3u8' },
  { provider: 'a', url: `${OWN}/hybrid/abc.m3u8`, hybrid: true, route: { web: 'direct' }, directUrl: 'https://cdn.example/a/master.m3u8' },
  { provider: 'a', url: PROXY, route: { web: 'direct' }, directUrl: '' },
];

// The web client's route for a row, in the same words as playRouteOf.
function clientView(row) {
  const src = streamFromRow(backendLib.toSource(row));
  const plan = planPlayUrl(src);
  const hlsJs = clientRoute(src, plan.mode, { native: false, fetchLoader: true });
  const native = clientRoute(src, plan.mode, { native: true });
  const urlOf = (mode) => (mode === 'direct' ? plan.url : src.masterUrl);
  return { hlsJs, native, hlsJsUrl: urlOf(hlsJs), nativeUrl: urlOf(native) };
}

describe('own host play rules match the web client (L4)', () => {
  it('isHls is the same test on both sides', () => {
    expect(typeof backendLib.isHls).toBe('function');
    for (const r of ROWS) expect(own.isHls(r), JSON.stringify(r)).toBe(backendLib.isHls(r));
  });

  it('playRouteOf says what the client does with each row', () => {
    for (const r of ROWS) {
      const got = own.playRouteOf(r, OWN);
      const c = clientView(r);
      const playsVia = (u) => (/\/(m3u8-proxy|ts-proxy)$/.test(new URL(u).pathname) ? 'proxy' : u.startsWith(OWN) ? 'memory' : 'direct');
      const hlsJs = playsVia(c.hlsJsUrl);
      const native = playsVia(c.nativeUrl);
      const want = hlsJs === 'memory' || native === 'memory' ? null
        : hlsJs === 'direct' && native === 'direct' ? { playRoute: r.route?.webReferrer === 'origin' ? 'direct-origin' : 'direct', vmProxy: 'none' }
          : hlsJs === 'direct' ? { playRoute: 'direct-origin', vmProxy: 'native-hls' }
            : { playRoute: 'vm-proxy', vmProxy: 'always' };
      // A direct row that needs a Referer only goes direct through hls.js (FetchLoader).
      if (want && want.playRoute === 'direct-origin' && want.vmProxy === 'none') want.vmProxy = 'native-hls';
      expect(got, JSON.stringify(r)).toEqual(want);
    }
  });
});

describe('route.js path check (F1)', () => {
  const CASES = [
    ['movie', '1'], ['series', '1399'], ['vidout', 'movie', '27205'], ['netmirror', 'series', '1'],
    ['movie', '../../admin/providers'], ['..', 'movie', '../status'], ['tv', '1'], ['movie', '1a'], ['movie'],
    ['movie', '1', 'x', 'y'], ['../x', 'movie', '1'], ['a', 'movie', '1'], ['.', 'movie', '1'], ['movie', ''],
  ];

  it('answers 400 for any path that is not a streams route, before any fetch, and agrees with streamsRoute', async () => {
    const asked = [];
    vi.stubEnv('API_ORIGIN', 'http://vm.example:8790');
    vi.stubGlobal('fetch', async (u) => { asked.push(String(u)); return new Response('{"success":true,"streams":[]}', { status: 200 }); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { GET } = await import('../app/api/streams/[...path]/route.js');
      for (const path of CASES) {
        asked.length = 0;
        const r = await GET(new Request(`http://web.example/api/streams/x?client=web`), { params: { path } });
        const ok = own.streamsRoute(path) !== null;
        expect(r.status === 400, JSON.stringify(path)).toBe(!ok);
        if (ok) expect(asked).toEqual([`http://vm.example:8790/api/streams/${path.join('/')}?client=web`]);
        else expect(asked).toEqual([]);
      }
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
