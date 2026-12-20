'use client';
import { useEffect, useRef, useState } from 'react';
import { adminNav, login, safeNext } from '../../../lib/adminApi';

/**
 * Sign-in for the admin pages. The form posts JSON from script; it has
 * method="post" so that even with script off the password never lands in a
 * query string.
 */
export default function AdminLoginPage() {
  const [username, setUsername] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const pw = useRef(null);
  const userRef = useRef(null);

  useEffect(() => { userRef.current?.focus(); }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const password = pw.current?.value || '';
    if (!username.trim() || !password) { setError('Enter a username and a password.'); return; }
    setBusy(true);
    setError(null);
    const res = await login(username.trim(), password);
    if (res.ok) {
      const next = new URLSearchParams(window.location.search).get('next');
      adminNav.go(safeNext(next));
      return;
    }
    if (pw.current) pw.current.value = '';
    setError(res.message);
    setBusy(false);
    pw.current?.focus();
  };

  return (
    <section className="ops-login">
      <h1 className="ops-login-title">Admin sign-in</h1>
      <form method="post" action="/admin/login" onSubmit={submit} noValidate aria-describedby={error ? 'ops-login-err' : undefined}>
        <label className="ops-field">
          <span>Username</span>
          <input ref={userRef} className="st-search" name="username" autoComplete="username"
                 value={username} onChange={e => setUsername(e.target.value)} disabled={busy} />
        </label>
        <label className="ops-field">
          <span>Password</span>
          <input ref={pw} className="st-search" name="password" type="password"
                 autoComplete="current-password" disabled={busy} />
        </label>
        {error && <p id="ops-login-err" className="st-err" role="alert">{error}</p>}
        <button type="submit" className="ops-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </section>
  );
}
