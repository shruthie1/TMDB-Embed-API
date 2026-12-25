import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';

const rec = vi.hoisted(() => ({ body: null }));
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig()),
  fetchTitle: vi.fn(() => new Promise(() => {})),
  fetchTitleFull: vi.fn(async () => ({ ok: true, status: 200, body: rec.body })),
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ type: 'movie', id: '42' }), useRouter: () => ({ back() {}, push() {}, prefetch() {} }),
  usePathname: () => '/',
}));
vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
globalThis.fetch = vi.fn(() => new Promise(() => {}));
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
window.scrollTo = () => {};
const { default: TitlePage } = await import('../../app/title/[type]/[id]/page');
afterEach(cleanup);

const film = { tmdbId: 42, mediaType: 'movie', title: 'O.M', overview: 'x', runtimeMin: 178, cast: [], genres: [] };

describe('details hero tagline', () => {
  it('a film with no tagline keeps no blank line between the logo and the meta', async () => {
    rec.body = { ...film, tagline: null };
    const { container } = render(<TitlePage />);
    await waitFor(() => expect(container.querySelector('.detail-meta')?.textContent).toContain('2h 58m'));
    expect(container.querySelector('.tagline')).toBeNull();
  });
  it('a film with a tagline shows it', async () => {
    rec.body = { ...film, tagline: 'Trust no one' };
    const { container } = render(<TitlePage />);
    await waitFor(() => expect(container.querySelector('.tagline')?.textContent).toBe('Trust no one'));
  });
  it('the TV app draws the tagline only when there is one', () => {
    const tv = readFileSync('../android/app/src/main/java/com/chitram/app/ui/tv/TvApp.kt', 'utf8');
    expect(tv).not.toContain('t.tagline.orEmpty()');
    expect(tv).toContain('t.tagline?.takeIf { it.isNotBlank() }');
  });
});
