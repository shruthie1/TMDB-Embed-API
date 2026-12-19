// Web direct for CDNs that need a Referer (2026-12-20, docs/diagnostics/
// 2026-12-19-web-slow.md §5). The server marks the row route.webReferrer =
// 'origin'; the browser then sends its OWN origin as Referer on those
// requests (fetch referrerPolicy 'origin'), overriding the site's
// no-referrer meta for these requests only. Nothing is spoofed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { planPlayUrl, markDirectFailed, _resetDirectFailures } from '../lib/player/directRoute';
import { warmSource } from '../lib/player/warmSources';
import { toSource } from '../lib/backend';

const DIRECT = 'https://2zo6sb3myz7fapc.globalexportgoods.shop/a/master.m3u8';
const PROXY = 'https://vm.example/m3u8-proxy?url=x';
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nv720.m3u8\n';
const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\ns0.ts\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST\n';

beforeEach(() => _resetDirectFailures());

describe('toSource: webReferrer', () => {
  it('web-direct row with route.webReferrer origin keeps it', () => {
    const s = toSource({ url: PROXY, directUrl: DIRECT, route: { web: 'direct', apk: 'direct', webReferrer: 'origin' }, provider: 'vidout' });
    expect(s.webDirectUrl).toBe(DIRECT);
    expect(s.webReferrer).toBe('origin');
  });
  it('any other value, or a web-proxy row, gets none', () => {
    expect(toSource({ url: PROXY, directUrl: DIRECT, route: { web: 'direct', webReferrer: 'unsafe-url' }, provider: 'x' }).webReferrer).toBe(null);
    expect(toSource({ url: PROXY, directUrl: DIRECT, route: { web: 'proxy', webReferrer: 'origin' }, provider: 'x' }).webReferrer).toBe(null);
    expect(toSource({ url: PROXY, directUrl: DIRECT, route: { web: 'direct' }, provider: 'x' }).webReferrer).toBe(null);
  });
});

describe('planPlayUrl: referrerPolicy', () => {
  const src = { id: 'vidout-0', provider: 'vidout', masterUrl: PROXY, webDirectUrl: DIRECT, webReferrer: 'origin' };
  it('direct attempt carries referrerPolicy origin', () => {
    expect(planPlayUrl(src)).toEqual({ url: DIRECT, mode: 'direct', reason: 'config-direct', referrerPolicy: 'origin' });
  });
  it('proxy attempt after a direct failure has none', () => {
    markDirectFailed(src);
    expect(planPlayUrl(src).referrerPolicy).toBeUndefined();
  });
  it('a progressive row cannot set a Referer on <video src>: proxy', () => {
    expect(planPlayUrl({ ...src, progressive: true })).toEqual({ url: PROXY, mode: 'proxy', reason: 'referrer-needs-fetch' });
  });
});

describe('warmSource: same Referer policy as the player', () => {
  const fake = () => {
    const calls = [];
    const fn = vi.fn(async (url, init) => {
      calls.push({ url, init });
      const body = url.endsWith('master.m3u8') ? MASTER : url.endsWith('v720.m3u8') ? MEDIA : '';
      return { ok: true, status: 200, text: async () => body, arrayBuffer: async () => new ArrayBuffer(4) };
    });
    fn.calls = calls;
    return fn;
  };
  it('every warm request of a referrer-origin direct row sends referrerPolicy origin', async () => {
    const f = fake();
    await warmSource({ id: 'v', masterUrl: PROXY, webDirectUrl: DIRECT, webReferrer: 'origin' }, { height: 720, fetchImpl: f });
    expect(f.calls.length).toBeGreaterThan(2);
    expect(f.calls.every((c) => c.init.referrerPolicy === 'origin')).toBe(true);
  });
  it('a plain direct row sets no referrerPolicy', async () => {
    const f = fake();
    await warmSource({ id: 'w', masterUrl: PROXY, webDirectUrl: DIRECT }, { height: 720, fetchImpl: f });
    expect(f.calls.every((c) => c.init.referrerPolicy === undefined)).toBe(true);
  });
});
