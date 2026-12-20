import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// User 2026-12-20: the details Back button "flickers and then hides" while the
// page loads. Cause (measured): it was in flow with z-index auto, so the hero
// art painted over it once the backdrop landed. These tests pin the markup
// side: Back is in the server HTML and the first client render alike, and the
// same node survives loading -> loaded. The CSS side is checked at the end.

const params = vi.hoisted(() => ({ value: { type: 'movie', id: '42' } }));
const gates = vi.hoisted(() => ({ list: [] }));
const router = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), prefetch() {} }));
const TITLE = { tmdbId: 42, mediaType: 'movie', title: 'Kubera', year: 2025, poster: '/p.jpg', backdrop: '/b.jpg' };
const gated = (body) => new Promise((resolve) => gates.list.push(() => resolve({ ok: true, body })));
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig()),
  fetchTitle: vi.fn(() => gated(TITLE)),
  fetchTitleFull: vi.fn(() => gated(TITLE)),
  fetchSimilar: vi.fn(async () => ({ ok: true, body: { titles: [] } })),
}));
vi.mock('next/navigation', () => ({
  useParams: () => params.value, useRouter: () => router, usePathname: () => '/',
}));
vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
vi.mock('next/dynamic', () => ({ default: () => function PlayerStub() { return null; } }));
vi.mock('../../components/EpisodeList', () => ({
  default: () => <div className="episodes" />, EpisodeListSkeleton: () => <div className="episodes skel" />,
}));
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
window.scrollTo = () => {};

const { default: TitlePage } = await import('../../app/title/[type]/[id]/page');
const { default: TitleSkeleton } = await import('../../components/TitleSkeleton');

beforeEach(() => {
  gates.list = [];
  router.back.mockClear(); router.push.mockClear();
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = vi.fn(() => new Promise(() => {}));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const release = async () => { await act(async () => { gates.list.splice(0).forEach((go) => go()); }); await settle(); };

describe('details Back button', () => {
  for (const [name, El] of [['title page', TitlePage], ['route loading boundary', TitleSkeleton]]) {
    it(`${name}: server HTML and the first client render both have Back, with no hydration error`, async () => {
      const html = renderToString(<El />);
      expect(html).toContain('class="detail-back focusable"');
      const host = document.createElement('div');
      host.innerHTML = html;
      document.body.appendChild(host);
      const errors = [];
      vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.join(' ')));
      let root;
      await act(async () => { root = hydrateRoot(host, <El />, { onRecoverableError: (e) => errors.push(String(e)) }); });
      await settle();
      expect(host.querySelector('.detail-back')).not.toBeNull();
      expect(errors.filter((e) => /hydrat|did not match|server rendered/i.test(e))).toEqual([]);
      act(() => root.unmount());
      host.remove();
    });
  }

  it('the same Back node stays mounted from loading to loaded', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    expect(container.querySelector('.title-skeleton')).not.toBeNull();
    const back = container.querySelector('.detail-back');
    expect(back).not.toBeNull();
    await release();
    expect(container.querySelector('.title-skeleton')).toBeNull();
    expect(container.querySelector('.detail-back')).toBe(back);
    expect(back.isConnected).toBe(true);
  });

  it('goes back when there is history, Home when opened on a deep link', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    const back = container.querySelector('.detail-back');
    const len = vi.spyOn(window.history, 'length', 'get');
    len.mockReturnValue(3);
    fireEvent.click(back);
    expect(router.back).toHaveBeenCalledTimes(1);
    len.mockReturnValue(1);
    fireEvent.click(back);
    expect(router.push).toHaveBeenCalledWith('/');
  });

  it('CSS: Back paints above the hero art and the topbar, keeps its spot, and TV hides it before paint', () => {
    const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = css.match(/\n\.detail-back\{([^}]*)\}/)[1];
    expect(rule).toMatch(/position:sticky/);
    expect(rule).toMatch(/z-index:calc\(var\(--z-header\) \+ 1\)/);
    expect(css).toMatch(/html\[data-tv="true"\] \.detail-back\{display:none\}/);
    // Nothing else may give TV Back a display back.
    for (const f of ['tv-compact.css', 'nav.css', 'buttons.css', 'prefs-modal.css']) {
      const other = readFileSync(path.join(process.cwd(), 'app', f), 'utf8');
      expect(other).not.toMatch(/data-tv="true"\][^{]*\.detail-back[^{]*\{[^}]*display:/);
    }
  });
});
