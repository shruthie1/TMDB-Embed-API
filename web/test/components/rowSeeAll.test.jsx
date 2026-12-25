// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
vi.mock('next/link', () => ({ default: ({ href, children, ...p }) => <a href={href} {...p}>{children}</a> }));
import { Row } from '../../components/Row';

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
const titles = [{ id: 1, media_type: 'movie', title: 'One', poster_path: '/a.jpg' }];

describe('Row See all (My list only)', () => {
  afterEach(cleanup);
  it('shows See all to the row href when it has titles', () => {
    render(<Row label="My list" href="/list" titles={titles} />);
    const link = screen.getByText('See all');
    expect(link.getAttribute('href')).toBe('/list');
    expect(link.className).toContain('see-all');
    expect(link.hasAttribute('data-focus')).toBe(true);
  });
  it('shows no See all without an href or without titles', () => {
    const { unmount } = render(<Row label="Top 10" titles={titles} />);
    expect(screen.queryByText('See all')).toBeNull();
    unmount();
    render(<Row label="My list" href="/list" titles={[]} />);
    expect(screen.queryByText('See all')).toBeNull();
  });
});
