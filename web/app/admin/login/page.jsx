'use client';
import { useEffect, useRef, useState } from 'react';
import { adminNav, login, safeNext } from '../../../lib/adminApi';
import AdminIcon from '../../../components/admin/AdminIcon';

/**
 * Sign-in for the admin pages (2026-12-24 redesign; authentication unchanged:
 * lib/adminApi.js login, POST /auth/login, HttpOnly session cookie). The form
 * posts JSON from script; it has method="post" so that even with script off
 * the password never lands in a query string.
 */
export default function AdminLoginPage() {
  const [username, setUsername] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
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
    <section className="con-auth-card" aria-labelledby="con-auth-title">
      <div className="con-auth-brand">
        <span className="con-brand-word" aria-hidden="true">Chi<em>tram</em> <span className="con-auth-te">చిత్రం</span></span>
        <h1 className="con-auth-title" id="con-auth-title">Admin sign-in</h1>
        <p className="con-auth-sub">Provider health, plays and repairs.</p>
      </div>
      <form method="post" action="/admin/login" onSubmit={submit} noValidate aria-describedby={error ? 'con-login-err' : undefined}>
        <label className="con-field">
          <span className="con-field-label">Username</span>
          <input ref={userRef} className="con-input" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
                 value={username} onChange={(e) => setUsername(e.target.value)} disabled={busy} />
        </label>
        <div className="con-field">
          <label className="con-field-label" htmlFor="con-login-pw">Password</label>
          <div className="con-pw">
            <input ref={pw} id="con-login-pw" className="con-input" name="password" type={show ? 'text' : 'password'}
                   autoComplete="current-password" disabled={busy} />
            <button type="button" className="con-icon-btn" aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}
                    onClick={() => setShow((v) => !v)} disabled={busy}>
              <AdminIcon name={show ? 'eyeoff' : 'eye'} size={18} />
            </button>
          </div>
        </div>
        {error && (
          <div className="con-auth-error">
            <AdminIcon name="bad" size={16} />
            <p id="con-login-err" role="alert">{error}</p>
          </div>
        )}
        <button type="submit" className="con-btn con-btn-primary con-btn-block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <p className="con-auth-foot"><AdminIcon name="lock" size={14} />Session lasts 12 hours. Five wrong tries lock sign-in for a few minutes.</p>
    </section>
  );
}
