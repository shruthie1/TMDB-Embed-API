// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { adminNav } from '../lib/adminApi';
import AdminLoginPage from '../app/admin/login/page';
import FX from '../mocks/admin-fixtures.json';

const SECRET = 'not-a-real-password-123';

function fill(user, pass) {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: user } });
  screen.getByLabelText('Password').value = pass;
  fireEvent.submit(screen.getByRole('button', { name: 'Sign in' }).closest('form'));
}

describe('admin login', () => {
  let go;
  let logs;
  beforeEach(() => {
    window.history.pushState({}, '', '/admin/login?next=%2Fadmin%2Fanalytics');
    go = vi.spyOn(adminNav, 'go').mockImplementation(() => {});
    logs = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k));
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('posts JSON, then goes to the safe `next` page', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, username: 'admin' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AdminLoginPage />);
    fill(FX.credentials.username, SECRET);
    await waitFor(() => expect(go).toHaveBeenCalledWith('/admin/analytics'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ username: 'admin', password: SECRET });
    // The password is never in a url, the address bar, or a log line.
    expect(url).not.toContain(SECRET);
    expect(window.location.href).not.toContain(SECRET);
    for (const spy of logs) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(SECRET);
    vi.unstubAllGlobals();
  });

  it('shows the wrong-password error and clears the password field', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'INVALID_CREDENTIALS', remaining: 3 }), { status: 401 })));
    render(<AdminLoginPage />);
    fill('admin', SECRET);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Wrong username or password. 3 attempts left.');
    expect(screen.getByLabelText('Password').value).toBe('');
    expect(go).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('shows the lockout wait from a 429', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'LOCKED', retryAfter: 300 }), { status: 429 })));
    render(<AdminLoginPage />);
    fill('admin', SECRET);
    expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 5 min.');
    vi.unstubAllGlobals();
  });

  it('does not call the server with an empty field', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<AdminLoginPage />);
    fill('admin', '');
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a username and a password.');
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('ignores an off-site `next`', async () => {
    window.history.pushState({}, '', '/admin/login?next=%2F%2Fevil.example%2Fadmin');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })));
    render(<AdminLoginPage />);
    fill('admin', SECRET);
    await waitFor(() => expect(go).toHaveBeenCalledWith('/admin'));
    vi.unstubAllGlobals();
  });
});

describe('admin login, redesign', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('the show-password button toggles the field and does not submit', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<AdminLoginPage />);
    const pw = screen.getByLabelText('Password');
    expect(pw.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(pw.type).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed')).toBe('true');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
