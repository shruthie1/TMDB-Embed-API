// Recheck N7 and N9 (next.config.mjs, app/api/thumbs/[kind]/route.js).
// Switch off: /api/thumbs stays a plain rewrite to the VM. Switch on: it moves to
// `fallback` like streams, so the own route answers; that route serves the rows
// this host named and asks the VM for every other url. N9: apiServer.js is not packed.
import { describe, it, expect, afterEach, vi } from 'vitest';

const THUMBS = { source: '/api/thumbs/:path*', destination: 'http://vm.example:8790/api/thumbs/:path*' };

async function load(env) {
  vi.stubEnv('API_ORIGIN', 'http://vm.example:8790');
  vi.stubEnv('WEB_OWN_STREAMS', env);
  vi.resetModules();
  return (await import('../next.config.mjs')).default;
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('own thumbs switch', () => {
  it('off: /api/thumbs is the plain VM rewrite', async () => {
    const r = await (await load('')).rewrites();
    expect(r).toContainEqual(THUMBS);
  });

  it('on: /api/thumbs moves to fallback, and its route packs the same root files as streams', async () => {
    const cfg = await load('1');
    const r = await cfg.rewrites();
    expect(r.fallback).toContainEqual(THUMBS);
    expect(r.afterFiles).not.toContainEqual(THUMBS);
    const inc = cfg.experimental.outputFileTracingIncludes;
    expect(inc['/api/thumbs/**']).toEqual(inc['/api/streams/**']);
  });

  it('N9: the switch-on trace does not pack apiServer.js', async () => {
    const cfg = await load('1');
    expect(cfg.experimental.outputFileTracingIncludes['/api/streams/**']).not.toContain('../apiServer.js');
  });

  it('the route asks the VM, with the same query, for a url this host never named', async () => {
    const asked = [];
    vi.stubEnv('API_ORIGIN', 'http://vm.example:8790');
    vi.stubGlobal('fetch', async (u) => { asked.push(String(u)); return new Response('{"error":"THUMBS_NOT_ALLOWED"}', { status: 403, headers: { 'content-type': 'application/json' } }); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET } = await import('../app/api/thumbs/[kind]/route.js');
    const r = await GET(new Request('http://web.example/api/thumbs/vtt?u=https%3A%2F%2Fa.example%2Ft.vtt'), { params: { kind: 'vtt' } });
    expect(r.status).toBe(403);
    expect(asked).toEqual(['http://vm.example:8790/api/thumbs/vtt?u=https%3A%2F%2Fa.example%2Ft.vtt']);
  });

  it('an unknown kind is never sent anywhere', async () => {
    const asked = [];
    vi.stubGlobal('fetch', async (u) => { asked.push(String(u)); return new Response('x'); });
    const { GET } = await import('../app/api/thumbs/[kind]/route.js');
    const r = await GET(new Request('http://web.example/api/thumbs/..%2Fadmin?u=x'), { params: { kind: '../admin' } });
    expect(r.status).toBe(404);
    expect(asked).toEqual([]);
  });
});
