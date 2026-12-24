'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import Icon from './Icon';
import { NAV_TABS, TV_TAB_ORDER, navActive } from '../lib/settings';

/**
 * Navigation for TV and phone (nav.css). Desktop keeps TopNav instead.
 *   - TV: a left icon rail that opens to icon + label when focus enters it.
 *     Rail order is TV_TAB_ORDER: Search first, as in Netflix and Hotstar.
 *   - Phone: a bottom tab bar. CSS `order` puts Home first (nav.css), which
 *     gives NAV_TABS order: Home, Search, My list, Settings.
 * Browse is not a tab: Search opens it, and the Search tab stays lit there.
 */
export function AppNav() {
  const path = usePathname();
  return (
    <nav className="app-nav" aria-label="Primary" data-nav="" data-focus-group="">
      {TV_TAB_ORDER.map(i => {
        const on = navActive(path, i.href);
        return (
          <Link key={i.href} href={i.href} data-focus=""
                className={`app-nav-item focusable${on ? ' on' : ''}`}
                data-home={i.href === '/' ? '' : undefined}
                aria-label={i.label}
                aria-current={on ? 'page' : undefined}>
            <Icon name={i.icon} size={22} />
            <span className="app-nav-label">{i.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** Desktop top bar links. Hidden on TV and phone (nav.css), where AppNav is. */
export function TopNav() {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Primary" data-focus-group="">
      {NAV_TABS.map(i => {
        const on = navActive(path, i.href);
        return (
          <Link key={i.href} href={i.href} data-focus=""
                className={`nav-link focusable ${on ? 'on' : ''}`}
                aria-label={i.label}
                aria-current={on ? 'page' : undefined}>
            <Icon name={i.icon} size={15} />
            <span>{i.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
