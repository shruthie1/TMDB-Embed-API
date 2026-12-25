import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let path = '/search';
vi.mock('next/navigation', () => ({ usePathname: () => path }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }) => <a href={href} {...rest}>{children}</a>,
}));

import { AppNav, TopNav } from '../../components/Nav';

const labels = (root, sel) => [...root.querySelectorAll(sel)].map(a => a.textContent.trim());

describe('AppNav (TV side rail / phone bottom tab bar)', () => {
  beforeEach(() => { path = '/search'; });

  it('four tabs in TV rail order, every one a D-pad stop', () => {
    const { container } = render(<AppNav />);
    const nav = container.querySelector('nav.app-nav[data-nav]');
    expect(nav).not.toBeNull();
    expect(labels(nav, '.app-nav-item')).toEqual(['Search', 'Home', 'My list', 'Settings']);
    expect(nav.querySelectorAll('[data-focus]')).toHaveLength(4);
    expect(nav.querySelector('a[href="/settings"]').getAttribute('aria-label')).toBe('Settings');
    // No Browse tab and no Languages button any more.
    expect(nav.querySelector('a[href="/browse"]')).toBeNull();
    expect(nav.querySelector('button')).toBeNull();
  });

  it('the search page lights the Search tab', () => {
    const { container } = render(<AppNav />);
    const on = container.querySelectorAll('.app-nav-item.on');
    expect(on).toHaveLength(1);
    expect(on[0].getAttribute('aria-current')).toBe('page');
    expect(on[0].textContent).toContain('Search');
  });

  it('the Languages screen keeps the Settings tab active', () => {
    path = '/settings/languages';
    const { container } = render(<AppNav />);
    expect(labels(container, '.app-nav-item.on')).toEqual(['Settings']);
  });

  it('phone tab bar shows Home first: Home carries data-home and nav.css orders it first', () => {
    const { container } = render(<AppNav />);
    expect(container.querySelector('[data-home]').textContent).toContain('Home');
    const css = readFileSync(join(process.cwd(), 'app/nav.css'), 'utf8');
    expect(css).toMatch(/\.app-nav-item\[data-home\]\{order:-1\}/);
  });

  it('desktop top bar: Home, Search, My list, Settings', () => {
    path = '/';
    const { container } = render(<TopNav />);
    expect(labels(container, '.nav-link')).toEqual(['Home', 'Search', 'My list', 'Settings']);
    expect(container.querySelectorAll('.nav-link[data-focus]')).toHaveLength(4);
    expect(labels(container, '.nav-link.on')).toEqual(['Home']);
  });
});
