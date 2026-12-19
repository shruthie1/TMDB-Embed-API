import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware, config } from '../middleware';

const req = (path, cookie) => new NextRequest(`https://chtrm.example${path}`, { headers: cookie ? { cookie } : {} });

describe('admin gate in middleware', () => {
  beforeEach(() => { process.env.API_ORIGIN = 'http://api.test'; });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.API_ORIGIN; });

  it('matches /admin and its children', () => {
    expect(config.matcher).toContain('/admin/:path*');
  });

  it('redirects to login without a session cookie, keeping the page', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await middleware(req('/admin/analytics?range=7d'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://chtrm.example/admin/login?next=%2Fadmin%2Fanalytics%3Frange%3D7d');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('redirects when /auth/session says not authenticated', async () => {
    const fetchMock = vi.fn(async () => new Response('{"authenticated":false}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await middleware(req('/admin', 'session=stale'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://chtrm.example/admin/login');
    expect(fetchMock.mock.calls[0][0]).toBe('http://api.test/auth/session');
    expect(fetchMock.mock.calls[0][1].headers.cookie).toBe('session=stale');
  });

  it('lets a valid session through', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":true,"username":"admin"}', { status: 200 })));
    const res = await middleware(req('/admin/providers/vidrock', 'session=good'));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('never gates the login page', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await middleware(req('/admin/login'));
    expect(res.headers.get('x-middleware-next')).toBe('1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves the OPERATOR_SECRET gate on /stats unchanged', async () => {
    delete process.env.OPERATOR_SECRET;
    const res = await middleware(req('/stats', 'session=good'));
    expect(res.status).toBe(503);
    process.env.OPERATOR_SECRET = 's3';
    const res2 = await middleware(req('/providers'));
    expect(res2.status).toBe(404);
    delete process.env.OPERATOR_SECRET;
  });
});
