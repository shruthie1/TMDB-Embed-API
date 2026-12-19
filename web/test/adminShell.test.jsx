// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({ usePathname: () => '/admin/analytics' }));

import AdminShell from '../components/admin/AdminShell';
import { adminNav } from '../lib/adminApi';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('AdminShell session check', () => {
  it('redirects to login when /auth/session answers 200 {authenticated:false}', async () => {
    window.history.pushState({}, '', '/admin/analytics');
    const go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":false}', { status: 200 })));
    render(<AdminShell><p>child</p></AdminShell>);
    await waitFor(() => expect(go).toHaveBeenCalledWith('/admin/login?next=%2Fadmin%2Fanalytics'));
  });

  it('shows the user when signed in, and does not redirect', async () => {
    window.history.pushState({}, '', '/admin/analytics');
    const go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":true,"username":"ops"}', { status: 200 })));
    render(<AdminShell><p>child</p></AdminShell>);
    expect(await screen.findByText('ops')).toBeTruthy();
    expect(go).not.toHaveBeenCalled();
  });
});
