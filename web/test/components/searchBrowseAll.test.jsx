import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, back() {} }), usePathname: () => '/search' }));
vi.mock('next/link', () => ({
  default: ({ href, children, onClick, ...p }) => (
    <a href={href} {...p} onClick={(e) => { onClick?.(e); e.preventDefault(); }}>{children}</a>),
}));
vi.mock('../../components/search/useTrending', () => ({ useTrending: () => ({ titles: [], loading: false }) }));

import Search from '../../app/search/page';
import { BROWSE_ALL } from '../../components/search/SearchIdle';

/** Browse is no longer a tab: Search's empty state opens it from its first row. */
const browseAll = () => document.querySelector('a.search-browse-all');

beforeEach(() => { localStorage.clear(); });
afterEach(() => cleanup());

describe('Search empty state: Browse all', () => {
  it('is the first row, opens /browse, and names only filters that exist', () => {
    render(<Search />);
    const a = browseAll();
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe('/browse');
    expect(a.hasAttribute('data-focus')).toBe(true);
    expect(a.querySelector('.search-browse-all-title').textContent).toBe('Browse all');
    expect(a.querySelector('.search-browse-all-sub').textContent).toBe('By language, genre or decade');
    expect(BROWSE_ALL.title).toBe('Browse all');
    // First interactive thing under the search field.
    const idle = document.querySelector('.search-idle');
    expect(idle.querySelector('[data-focus]')).toBe(a);
    // The filters it names are real Browse filters.
    const filters = readFileSync(join(process.cwd(), 'components/Filters.jsx'), 'utf8');
    for (const f of ['Language', 'Genre', 'Decade']) expect(filters).toContain(`>${f}</p>`);
  });

  it('is gone once a query is typed', () => {
    render(<Search />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'devara' } });
    expect(browseAll()).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    expect(browseAll()).not.toBeNull();
  });

  it('Back from Browse puts focus on Browse all, not the field', () => {
    render(<Search />);
    // The page keeps its query across visits (module state); start empty.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    fireEvent.click(browseAll());
    cleanup();
    render(<Search />);
    expect(document.activeElement).toBe(browseAll());
  });
});
