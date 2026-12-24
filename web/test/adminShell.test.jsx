// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({ usePathname: () => window.location.pathname }));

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

// Redesign foundation (2026-12-24): navigation, page header, range in the URL,
// freshness, refresh, sign out, and the app's global shortcuts kept out.
import { fireEvent } from '@testing-library/react';
import { useAdminHeader, useAdminRange } from '../components/admin/ShellContext';

function Page({ onRefresh, updatedAt }) {
  const range = useAdminRange(['24h', '7d', '30d'], '24h');
  useAdminHeader({ title: 'Plays', ranges: ['24h', '7d', '30d'], updatedAt, onRefresh });
  return <p data-testid="range">{range}</p>;
}

const signedIn = () => vi.stubGlobal('fetch', vi.fn(async () => new Response('{"authenticated":true,"username":"ops"}', { status: 200 })));

describe('AdminShell foundation', () => {
  it('links every tab and marks the current one', async () => {
    window.history.pushState({}, '', '/admin/analytics');
    signedIn();
    render(<AdminShell><p>child</p></AdminShell>);
    const nav = screen.getByRole('navigation', { name: 'Admin sections' });
    const links = [...nav.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(expect.arrayContaining(['/admin', '/admin/analytics', '/admin/plays']));
    expect(nav.querySelector('a[aria-current="page"]').getAttribute('href')).toBe('/admin/analytics');
    // A page that has not registered a header still gets its tab name as the title.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Analytics');
    await screen.findByText('ops');
  });

  it('shows the page title, range, freshness and refresh the page registers', async () => {
    window.history.pushState({}, '', '/admin/analytics');
    signedIn();
    const onRefresh = vi.fn();
    render(<AdminShell><Page onRefresh={onRefresh} updatedAt={Date.now() - 2000} /></AdminShell>);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Plays');
    expect(document.querySelector('.con-fresh-time').textContent).toMatch(/^Updated just now/);
    fireEvent.click(screen.getByRole('radio', { name: '7d' }));
    expect(window.location.search).toBe('?range=7d');
    expect(screen.getByTestId('range').textContent).toBe('7d');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalled();
    await screen.findByText('ops');
  });

  it('signs out through /auth/logout', async () => {
    window.history.pushState({}, '', '/admin');
    const go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    const f = vi.fn(async () => new Response('{"authenticated":true,"username":"ops"}', { status: 200 }));
    vi.stubGlobal('fetch', f);
    render(<AdminShell><p>child</p></AdminShell>);
    await screen.findByText('ops');
    fireEvent.click(screen.getAllByRole('button', { name: 'Sign out' })[0]);
    await waitFor(() => expect(go).toHaveBeenCalledWith('/admin/login'));
    expect(f.mock.calls.some(([u, i]) => u === '/auth/logout' && i.method === 'POST')).toBe(true);
  });

  it('keeps the viewer app shortcuts (s, /, g, ?) from leaving the admin', async () => {
    window.history.pushState({}, '', '/admin');
    signedIn();
    const appShortcut = vi.fn();
    window.addEventListener('keydown', appShortcut);
    render(<AdminShell><p>child</p></AdminShell>);
    fireEvent.keyDown(document.body, { key: 's' });
    fireEvent.keyDown(document.body, { key: '/' });
    expect(appShortcut).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(appShortcut).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', appShortcut);
    await screen.findByText('ops');
  });

  it('the login page gets no navigation', () => {
    window.history.pushState({}, '', '/admin/login');
    render(<AdminShell><p>form</p></AdminShell>);
    expect(screen.queryByRole('navigation', { name: 'Admin sections' })).toBeNull();
    expect(screen.getByText('form')).toBeTruthy();
  });
});
