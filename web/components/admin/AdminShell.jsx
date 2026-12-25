'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { getSession, logout, toLogin } from '../../lib/adminApi';
import AdminIcon from './AdminIcon';
import Freshness from './Freshness';
import RangeControl from './RangeControl';
import { ShellCtx } from './ShellContext';
import { ToastProvider } from './Toast';

/**
 * The admin frame (2026-12-24 redesign, docs/admin-redesign.md): navigation
 * for every tab, the page title, live or stale state with the last update,
 * the time range, refresh and sign out. Left sidebar from 1100 px, top bar
 * from 720 px, bottom tab bar on a phone.
 *
 * middleware.js already redirects a signed-out browser before the page loads.
 * The session check here is the second layer, for the case where the
 * middleware could not reach the API and let the page through.
 */
export const NAV = [
  { href: '/admin', label: 'Overview', icon: 'overview', match: (p) => p === '/admin' || p.startsWith('/admin/providers/') },
  { href: '/admin/analytics', label: 'Analytics', icon: 'analytics' },
  { href: '/admin/plays', label: 'Plays', icon: 'plays' },
  // Provider records: create, test, turn on and off, edit, favourites (app/admin/providers/page.jsx).
  { href: '/admin/providers', label: 'Providers', icon: 'table', match: (p) => p === '/admin/providers' || p === '/admin/providers/' },
];
// The component gallery exists only in development (app/admin/gallery/page.jsx).
const DEV_NAV = process.env.NODE_ENV === 'production' ? [] : [{ href: '/admin/gallery', label: 'Gallery', icon: 'gallery', dev: true }];

const isCurrent = (item, path) => (item.match ? item.match(path) : path === item.href || path.startsWith(`${item.href}/`));

// The viewer app's global shortcuts (components/Shortcuts.jsx) listen on
// window: "s" or "/" opened /search and "g h" went home from inside the admin.
// Stopping these keys at document keeps them away from window while React's
// own handlers (on the root) still see them.
const APP_SHORTCUT_KEYS = new Set(['s', '/', 'g', '?']);

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export default function AdminShell({ children }) {
  const pathname = usePathname() || '';
  const onLogin = pathname.startsWith('/admin/login');
  const [user, setUser] = useState(null);
  const [header, setHeaderState] = useState(null);
  const setHeader = useCallback((h) => setHeaderState(h), []);
  const ctx = useMemo(() => ({ setHeader }), [setHeader]);
  const root = useRef(null);
  const head = useRef(null);

  useEffect(() => {
    if (onLogin) return undefined;
    let live = true;
    getSession()
      .then((s) => { if (!live) return; if (s?.authenticated) setUser(s.username || 'admin'); else toLogin(); })
      .catch(() => { /* API down: the page's own data calls show that error */ });
    return () => { live = false; };
  }, [onLogin]);

  useEffect(() => {
    const stop = (e) => { if (!e.metaKey && !e.ctrlKey && !e.altKey && APP_SHORTCUT_KEYS.has(e.key)) e.stopPropagation(); };
    document.addEventListener('keydown', stop);
    return () => document.removeEventListener('keydown', stop);
  }, []);

  // Sticky table headers sit under the sticky page header: publish its height.
  useIsoLayoutEffect(() => {
    const h = head.current;
    const r = root.current;
    if (!h || !r || typeof ResizeObserver === 'undefined') return undefined;
    const set = () => {
      const sticky = getComputedStyle(h).position === 'sticky';
      r.style.setProperty('--con-sticky-top', sticky ? `${Math.round(h.getBoundingClientRect().height)}px` : '0px');
    };
    const ro = new ResizeObserver(set);
    ro.observe(h);
    set();
    return () => ro.disconnect();
  }, [onLogin]);

  if (onLogin) return <div className="con con-auth">{children}</div>;

  const items = [...NAV, ...DEV_NAV];
  const current = items.find((i) => isCurrent(i, pathname));
  const title = header?.title || current?.label || 'Admin';
  // A provider page always has the Overview crumb: show it before the page registers, so the title does not move.
  const crumb = header?.crumb || (pathname.startsWith('/admin/providers/') ? [{ href: '/admin', label: 'Overview' }] : null);

  return (
    <ShellCtx.Provider value={ctx}>
      <ToastProvider>
        <div className="con" ref={root}>
          <a className="con-skip" href="#con-content">Skip to content</a>
          <div className="con-frame">
            <div className="con-side">
              <a className="con-brand" href="/admin" aria-label="Chitram admin, overview">
                <span className="con-brand-word">Chi<em>tram</em></span>
                <span className="con-brand-tag">Admin</span>
              </a>
              <nav className="con-nav" aria-label="Admin sections">
                {items.map((i) => (
                  <a key={i.href} href={i.href} className={i.dev ? 'con-nav-dev' : undefined} aria-current={isCurrent(i, pathname) ? 'page' : undefined}>
                    <AdminIcon name={i.icon} size={18} />
                    <span>{i.label}</span>
                  </a>
                ))}
              </nav>
              <div className="con-user">
                {user && <span className="con-user-name" title={`Signed in as ${user}`}>{user}</span>}
                <button type="button" className="con-btn con-btn-ghost con-btn-sm" onClick={() => logout()} aria-label="Sign out">
                  <AdminIcon name="signout" size={16} /><span className="con-signout-text">Sign out</span>
                </button>
              </div>
            </div>

            <div className="con-main">
              <header className="con-head" ref={head}>
                <div className="con-head-titles">
                  {crumb && (
                    <ol className="con-crumb" aria-label="Breadcrumb">
                      {crumb.map((c) => (
                        <li key={c.href} style={{ display: 'contents' }}>
                          <a href={c.href}>{c.label}</a><AdminIcon name="chevron" size={12} />
                        </li>
                      ))}
                    </ol>
                  )}
                  <h1 className="con-title">{title}</h1>
                </div>
                {/* Always present, with its height reserved, so the header does not jump when the page sets it. */}
                <div className="con-head-tools">
                  {header && (header.updatedAt != null || header.error || header.ranges || header.onRefresh) && (<>
                    {(header.updatedAt != null || header.error || header.onRefresh) && (
                      <Freshness updatedAt={header.updatedAt} error={header.error} staleAfterMs={header.staleAfterMs} mode={header.mode} />
                    )}
                    {header.ranges && <RangeControl ranges={header.ranges} defaultRange={header.defaultRange} />}
                    {header.onRefresh && (
                      <button type="button" className="con-btn con-btn-sm" onClick={header.onRefresh} aria-label="Refresh" aria-busy={header.loading || undefined}>
                        <AdminIcon name="refresh" size={14} className={header.loading ? 'con-spin' : ''} />
                        <span className="con-head-refresh-text">Refresh</span>
                      </button>
                    )}
                  </>)}
                </div>
              </header>
              <div id="con-content" className="con-content" tabIndex={-1}>
                {children}
              </div>
            </div>
          </div>
        </div>
      </ToastProvider>
    </ShellCtx.Provider>
  );
}
