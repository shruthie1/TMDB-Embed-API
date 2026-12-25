import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';

// User 2026-12-25: the phone skeleton's action row sat 57px above the loaded
// one. The cause: the title slot (one 28px text line) grew to the 84px logo
// box when the full record brought a logo. 58 of 60 Home-row titles have a
// logo (measured on :3220), so the skeleton and the not-yet-full page reserve
// the logo box; the loaded page keeps it only when there is a logo.

const params = vi.hoisted(() => ({ value: { type: 'movie', id: '42' } }));
const gates = vi.hoisted(() => ({ list: [], full: null }));
vi.mock('../../lib/progress', async (orig) => ({ ...(await orig()), getProgress: () => null, getNextUp: () => null }));
const FAST = { tmdbId: 42, mediaType: 'movie', title: 'Kubera', year: 2025, poster: '/p.jpg', backdrop: '/b.jpg' };
const gated = (body) => new Promise((resolve) => gates.list.push(() => resolve({ ok: true, body })));
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig()),
  fetchTitle: vi.fn(() => gated(FAST)),
  fetchTitleFull: vi.fn(() => gated(gates.full)),
  fetchSimilar: vi.fn(async () => ({ ok: true, body: { titles: [] } })),
}));
vi.mock('next/navigation', () => ({
  useParams: () => params.value, useRouter: () => ({ back() {}, push() {}, prefetch() {} }), usePathname: () => '/',
}));
vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
window.scrollTo = () => {};
const { default: TitlePage } = await import('../../app/title/[type]/[id]/page');
const { default: TitleSkeleton } = await import('../../components/TitleSkeleton');

beforeEach(() => { gates.list = []; gates.full = { ...FAST, logo: '/logo.png' }; globalThis.fetch = vi.fn(() => new Promise(() => {})); });
afterEach(cleanup);
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const h1 = (c) => c.querySelector('.detail-title');

describe('details title slot', () => {
  it('the route skeleton reserves the logo box', () => {
    const { container } = render(<TitleSkeleton />);
    expect(h1(container).classList.contains('logo-slot')).toBe(true);
  });

  it('the page skeleton and the fast record (no logo field yet) reserve it', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    expect(h1(container).classList.contains('logo-slot')).toBe(true);
    await act(async () => { gates.list[0](); });
    await settle();
    expect(h1(container).textContent).toContain('Kubera');
    expect(h1(container).classList.contains('logo-slot')).toBe(true);
  });

  it('full record with a logo: the logo fills the box, no extra slot', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    await act(async () => { gates.list.splice(0).forEach((go) => go()); });
    await settle();
    expect(h1(container).classList.contains('logo-slot')).toBe(false);
    expect(container.querySelector('.title-logo')).not.toBeNull();
  });

  it('full record without a logo: no reserved blank space', async () => {
    gates.full = { ...FAST, logo: null };
    const { container } = render(<TitlePage />);
    await settle();
    await act(async () => { gates.list.splice(0).forEach((go) => go()); });
    await settle();
    expect(h1(container).classList.contains('logo-slot')).toBe(false);
  });

  it('full record failed, fast record in: no tagline shimmer, no logo slot left behind', async () => {
    gates.full = null;
    const api = await import('../../lib/api');
    api.fetchTitleFull.mockImplementationOnce(async () => ({ ok: false, status: 502 }));
    const { container } = render(<TitlePage />);
    await settle();
    await act(async () => { gates.list.splice(0).forEach((go) => go()); });
    await settle();
    expect(container.querySelector('.hero-text .tagline')).toBeNull();
    expect(h1(container).classList.contains('logo-slot')).toBe(false);
    expect(container.querySelector('.hero-actions').getAttribute('aria-hidden')).toBeNull();
  });

  it('the slot height equals the logo box height at every breakpoint', () => {
    const css = readFileSync('app/globals.css', 'utf8');
    const logo = css.match(/\.title-logo\{[^}]*height:(clamp\([^)]*\))/)[1];
    // The Home hero shares the rule while its logo is looked up (TitleLogo hold).
    const slots = '\\.detail-title\\.logo-slot,\\.home-hero-title\\.logo-slot';
    expect(css).toMatch(new RegExp(`${slots}\\{[^}]*min-height:${logo.replace(/[()]/g, '\\$&')}`));
    expect(css).toMatch(new RegExp(`\\{ \\.title-logo\\{width:min\\(100%,17rem\\);height:84px\\} ${slots}\\{min-height:84px\\} \\}`));
    expect(css).toMatch(/\.detail \.title-logo\{height:56px;width:min\(100%,15rem\)\}\s*\.detail \.detail-title\.logo-slot\{min-height:56px\}/);
  });
});
