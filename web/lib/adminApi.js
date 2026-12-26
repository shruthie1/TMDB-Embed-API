/**
 * Client for the admin API on the Express server.
 *
 * Every call is same-origin: next.config.mjs rewrites /auth/* and
 * /api/admin/* to API_ORIGIN, so the HttpOnly `session` cookie set by
 * /auth/login rides along without CORS. A 401 from any admin call sends the
 * browser back to /admin/login, carrying the page it came from.
 */

export class AdminAuthError extends Error {
  constructor() { super('not signed in'); this.name = 'AdminAuthError'; }
}

/** Indirection so tests can watch navigation without a real window.location. */
export const adminNav = {
  go(url) { window.location.assign(url); },
};

/**
 * Only an /admin path may be a post-login target. Anything else (another
 * origin, `//evil`, a non-admin page) falls back to /admin, so the `next`
 * parameter cannot become an open redirect.
 */
export function safeNext(next) {
  if (typeof next !== 'string') return '/admin';
  if (!/^\/admin(\/|\?|$)/.test(next) || /^\/admin\/login/.test(next)) return '/admin';
  return next;
}

export function loginUrl(next) {
  const target = safeNext(next);
  return target === '/admin' ? '/admin/login' : `/admin/login?next=${encodeURIComponent(target)}`;
}

/** Send the browser to the login page, unless it is already there. */
export function toLogin() {
  if (typeof window === 'undefined') return;
  const here = window.location.pathname + window.location.search;
  if (/^\/admin\/login/.test(window.location.pathname)) return;
  adminNav.go(loginUrl(here));
}

/**
 * The server answers 401 {success:false, error:'AUTH_REQUIRED'} (routes/admin.js).
 * UNAUTHENTICATED is kept for older builds. Any 401 counts, whatever its body.
 */
const AUTH_ERRORS = new Set(['AUTH_REQUIRED', 'UNAUTHENTICATED']);
export const isAuthError = (body) => Boolean(body && AUTH_ERRORS.has(body.error));

export async function adminFetch(path, { signal } = {}) {
  const r = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal,
  });
  if (r.status === 401) {
    toLogin();
    throw new AdminAuthError();
  }
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    if (isAuthError(j)) { toLogin(); throw new AdminAuthError(); }
    throw new Error(j?.error ? `${j.error} (HTTP ${r.status})` : `HTTP ${r.status}`);
  }
  return r.json();
}

/**
 * POST JSON to an admin action (e.g. /api/admin/heals/undo). Same 401 rule as
 * adminFetch. The server takes application/json only, so a cross-site form
 * cannot trigger an action.
 */
export async function adminPost(path, body) {
  const r = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body || {}),
  });
  if (r.status === 401) { toLogin(); throw new AdminAuthError(); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error ? `${j.error} (HTTP ${r.status})` : `HTTP ${r.status}`);
  return j;
}

/** Accept, reject or undo one app path repair (POST /api/admin/repairs/<action>, routes/admin.js). */
export function appRepairAction(action, id) {
  if (!['accept', 'reject', 'undo'].includes(action)) return Promise.reject(new Error('unknown action'));
  return adminPost(`/api/admin/repairs/${action}`, { id });
}

/**
 * POST /auth/login. Returns { ok, username } or { ok:false, message }.
 * The password goes in the JSON body only. It is never logged, never put in a
 * url, and never kept after this call returns.
 */
export async function login(username, password) {
  let r;
  try {
    r = await fetch('/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    return { ok: false, message: 'Cannot reach the server. Check the connection and try again.' };
  }
  const j = await r.json().catch(() => ({}));
  if (r.ok && j.success !== false) return { ok: true, username: j.username || username };
  return { ok: false, message: loginErrorMessage(r.status, j) };
}

/** Error codes from routes/auth.js, in words. */
export function loginErrorMessage(status, j = {}) {
  if (status === 429 || j.error === 'LOCKED' || j.error === 'TOO_MANY_ATTEMPTS') {
    const s = Number(j.retryAfter);
    const wait = s > 0 ? (s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`) : 'a few minutes';
    return `Too many attempts. Try again in ${wait}.`;
  }
  if (status === 400 || j.error === 'MISSING_CREDENTIALS') return 'Enter a username and a password.';
  if (status === 401 || j.error === 'INVALID_CREDENTIALS') {
    const left = Number.isFinite(j.remaining) ? ` ${j.remaining} attempt${j.remaining === 1 ? '' : 's'} left.` : '';
    return `Wrong username or password.${left}`;
  }
  if (status >= 500) return `The server failed (HTTP ${status}). Try again.`;
  return `Sign-in failed (HTTP ${status}).`;
}

export async function logout() {
  try {
    await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
  } finally {
    adminNav.go('/admin/login');
  }
}

/**
 * GET /auth/session answers 200 {authenticated:false} when signed out, so the
 * caller must check `authenticated`, not only the status. A 401 is treated
 * the same way.
 */
export async function getSession() {
  const r = await fetch('/auth/session', { credentials: 'same-origin', cache: 'no-store' });
  if (r.status === 401) return { authenticated: false };
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  return { ...j, authenticated: j?.authenticated === true };
}
