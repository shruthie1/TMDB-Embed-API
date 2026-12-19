// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { adminFetch, adminNav, AdminAuthError, getSession, loginUrl, safeNext } from '../lib/adminApi';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('401 from an admin call', () => {
  it('sends the browser to login with the current page as `next`', async () => {
    window.history.pushState({}, '', '/admin/providers/vidrock?x=1');
    const go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"UNAUTHENTICATED"}', { status: 401 })));
    await expect(adminFetch('/api/admin/overview')).rejects.toBeInstanceOf(AdminAuthError);
    expect(go).toHaveBeenCalledWith('/admin/login?next=%2Fadmin%2Fproviders%2Fvidrock%3Fx%3D1');
  });

  it('accepts the real AUTH_REQUIRED body as signed out', async () => {
    window.history.pushState({}, '', '/admin');
    const go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"success":false,"error":"AUTH_REQUIRED"}', { status: 401 })));
    await expect(adminFetch('/api/admin/overview')).rejects.toBeInstanceOf(AdminAuthError);
    expect(go).toHaveBeenCalledWith('/admin/login');
  });

  it('getSession reads 200 {authenticated:false} as signed out', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":false}', { status: 200 })));
    expect((await getSession()).authenticated).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":"yes"}', { status: 200 })));
    expect((await getSession()).authenticated).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":true,"username":"admin"}', { status: 200 })));
    expect(await getSession()).toEqual({ authenticated: true, username: 'admin' });
  });

  it('does not redirect from the login page itself', async () => {
    window.history.pushState({}, '', '/admin/login');
    const go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    await expect(adminFetch('/api/admin/overview')).rejects.toBeInstanceOf(AdminAuthError);
    expect(go).not.toHaveBeenCalled();
  });

  it('reports other failures with their status and does not redirect', async () => {
    window.history.pushState({}, '', '/admin');
    const go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"BOOM"}', { status: 502 })));
    await expect(adminFetch('/api/admin/overview')).rejects.toThrow('BOOM (HTTP 502)');
    expect(go).not.toHaveBeenCalled();
  });

  it('only allows /admin targets after login', () => {
    expect(safeNext('/admin/analytics')).toBe('/admin/analytics');
    expect(safeNext('//evil.example/admin')).toBe('/admin');
    expect(safeNext('https://evil.example')).toBe('/admin');
    expect(safeNext('/stats')).toBe('/admin');
    expect(safeNext('/admin/login?next=/admin')).toBe('/admin');
    expect(safeNext('/administrator')).toBe('/admin');
    expect(loginUrl('/admin')).toBe('/admin/login');
  });
});
