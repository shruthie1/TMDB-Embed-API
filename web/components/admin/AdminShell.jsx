'use client';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { getSession, logout, toLogin } from '../../lib/adminApi';

/**
 * Header for the admin pages: section links, who is signed in, sign out.
 *
 * middleware.js already redirects a signed-out browser before the page loads.
 * This check is the second layer, for the case where the middleware could not
 * reach the API and let the page through.
 */
export default function AdminShell({ children }) {
  const pathname = usePathname() || '';
  const onLogin = pathname.startsWith('/admin/login');
  const [user, setUser] = useState(null);

  useEffect(() => {
    if (onLogin) return;
    let live = true;
    getSession()
      .then(s => { if (!live) return; if (s?.authenticated) setUser(s.username || 'admin'); else toLogin(); })
      .catch(() => { /* API down: the page's own data calls show that error */ });
    return () => { live = false; };
  }, [onLogin]);

  if (onLogin) return <main className="st ops">{children}</main>;

  const links = [['/admin', 'Overview'], ['/admin/analytics', 'Analytics'], ['/admin/plays', 'Plays']];
  const current = (href) => (href === '/admin' ? pathname === '/admin' || pathname.startsWith('/admin/providers') : pathname.startsWith(href));
  return (
    <main className="st ops">
      <header className="st-head">
        <h1>Admin</h1>
        <nav className="st-tabs" aria-label="Admin sections">
          {links.map(([href, label]) => (
            <a key={href} href={href} className={`st-tab ${current(href) ? 'on' : ''}`}
               aria-current={current(href) ? 'page' : undefined}>{label}</a>
          ))}
        </nav>
        <span className="ops-user">
          {user && <span className="st-sub">{user}</span>}
          <button type="button" className="st-mini" onClick={() => logout()}>Sign out</button>
        </span>
      </header>
      {children}
    </main>
  );
}
