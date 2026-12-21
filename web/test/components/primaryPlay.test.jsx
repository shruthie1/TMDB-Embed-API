import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Primary Play (2026-12-20 user request): Play / Resume / Watch now on the
 * details hero and the home hero carousel take the accent style (.btn-play,
 * --btn-primary-* tokens). Every other button keeps the one generic style.
 * The home hero shows no My List button; the details page keeps it.
 * APK mirror: BtnPrimary in ui/common/Common.kt (FocusSpecTest).
 */

const tv = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/dpad', async (orig) => ({ ...(await orig()), isTv: () => tv.on }));
const progress = vi.hoisted(() => ({ value: null }));
vi.mock('../../lib/progress', async (orig) => ({
  ...(await orig()),
  getProgress: () => progress.value,
  getNextUp: () => progress.value,
}));
const TITLE = { tmdbId: 42, mediaType: 'movie', title: 'Kubera', year: 2025, poster: '/p.jpg', backdrop: '/b.jpg' };
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig()),
  fetchTitle: vi.fn(async () => ({ ok: true, body: TITLE })),
  fetchTitleFull: vi.fn(async () => ({ ok: true, body: TITLE })),
  fetchSimilar: vi.fn(async () => ({ ok: true, body: { titles: [] } })),
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ type: 'movie', id: '42' }), useRouter: () => ({ back() {}, push() {}, prefetch() {} }),
  usePathname: () => '/',
}));
vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
window.scrollTo = () => {};

const { default: Hero } = await import('../../components/Hero');
const { default: TitlePage } = await import('../../app/title/[type]/[id]/page');

const titles = [1, 2, 3].map((n) => ({ tmdbId: n, mediaType: 'movie', title: `T${n}`, backdrop: `/b${n}.jpg` }));
const active = (c) => [...c.querySelectorAll('.hero-dot')].findIndex((d) => d.classList.contains('on'));
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

beforeEach(() => { tv.on = false; progress.value = null; globalThis.fetch = vi.fn(() => new Promise(() => {})); });
afterEach(() => { cleanup(); });

describe('home hero', () => {
  it('has one action, Watch now, in the primary style, and no My List', () => {
    const { container } = render(<Hero titles={titles} />);
    const actions = container.querySelectorAll('.home-hero .actions [data-focus]');
    expect(actions.length).toBe(1);
    expect(actions[0].textContent.trim()).toBe('Watch now');
    expect(actions[0].classList.contains('btn-play')).toBe(true);
    expect(container.textContent).not.toMatch(/My List/);
  });

  it('TV: Right on Watch now shows the next slide, Left is left to the D-pad (rail)', () => {
    tv.on = true;
    const { container } = render(<Hero titles={titles} />);
    const watch = container.querySelector('.btn-play');
    act(() => { watch.focus(); });
    const right = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    act(() => { watch.dispatchEvent(right); });
    expect(right.defaultPrevented).toBe(true);
    expect(active(container)).toBe(1);
    const left = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
    act(() => { watch.dispatchEvent(left); });
    expect(left.defaultPrevented).toBe(false);
    expect(active(container)).toBe(1);
  });
});

describe('details hero', () => {
  it('Play is primary; My List, Start over and Refresh keep the generic style', async () => {
    progress.value = { positionSec: 600, durationSec: 7200, resume: true };
    const { container } = render(<TitlePage />);
    await settle();
    const row = container.querySelector('.hero-actions .actions');
    const btns = [...row.querySelectorAll('button')];
    expect(btns[0].classList.contains('btn-play')).toBe(true);
    expect(btns.slice(1).some((b) => b.classList.contains('btn-play'))).toBe(false);
    expect(btns.map((b) => b.textContent.trim())).toContain('My List');
  });
});

const css = (f) => readFileSync(path.join(__dirname, '..', '..', 'app', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('primary tokens and rules', () => {
  const tokens = css('tokens.css');
  const buttons = css('buttons.css');
  const root = tokens.slice(tokens.search(/^:root\{/m));
  const tok = (name) => (root.match(new RegExp(`${name}:([^;]+);`)) || [])[1];

  // User decision 2026-12-20: "use gradients". Same 120deg as --color-accent-gradient.
  const grad = (name) => {
    const m = (tok(name) || '').match(/^linear-gradient\(120deg,rgb\(var\((--rgb-[\w-]+)\)\),rgb\(var\((--rgb-[\w-]+)\)\)\)$/);
    return m ? [m[1], m[2]] : null;
  };
  const stop = (v) => tokens.match(new RegExp(`${v}:(\\d+) (\\d+) (\\d+);`)).slice(1).map(Number);

  it('tokens come from the accent theme: the accent gradient at rest, lighter stops on focus', () => {
    expect(tok('--btn-primary-bg')).toBe('var(--color-accent-gradient)');
    expect(tok('--btn-primary-fg')).toBe('var(--color-on-accent)');
    expect(grad('--btn-primary-bg-hover')).toEqual(['--rgb-btn-primary-hover-from', '--rgb-btn-primary-hover-to']);
    expect(grad('--btn-primary-bg-focus')).toEqual(['--rgb-btn-primary-focus-from', '--rgb-btn-primary-focus-to']);
    expect(grad('--btn-primary-bg-pressed')).toEqual(['--rgb-btn-primary-pressed-from', '--rgb-btn-primary-pressed-to']);
    expect(tokens).toMatch(/--color-accent-gradient:linear-gradient\(120deg,var\(--color-accent-from\),var\(--color-accent-to\)\)/);
    // A soft blur only: x 0, y 0, blur > 0, no spread value.
    expect(tok('--btn-primary-glow')).toMatch(/^0 0 \d+px rgb\(var\(--rgb-accent-from\) \/ \.\d+\)$/);
    expect(tok('--btn-primary-scale-focus')).toBe('var(--focus-scale)');
  });

  it('rest, hover, focus, pressed use the tokens; focus is brighter, scaled and glowing', () => {
    const rule = (re) => { const m = buttons.match(re); return m ? m[1] : ''; };
    const rest = rule(/html \.btn\.btn-play:not\(\.skel\)\{([^}]*)\}/);
    expect(rest).toMatch(/background-image:var\(--btn-primary-bg\)/);
    expect(rest).toMatch(/background-origin:border-box/);
    expect(rest).toMatch(/color:var\(--btn-primary-fg\)/);
    expect(rest).toMatch(/font-weight:var\(--weight-medium\)/);
    expect(rest).toMatch(/outline:none/);
    expect(rest).toMatch(/border-color:transparent/);
    expect(buttons).toMatch(/@media \(hover:hover\)\{\s*html \.btn\.btn-play:not\(\.skel\):hover\{[^}]*background-image:var\(--btn-primary-bg-hover\)/);
    const focus = rule(/html \.btn\.btn-play:not\(\.skel\):focus-visible,\s*html\[data-tv="true"\] \.btn\.btn-play:not\(\.skel\):focus\{([^}]*)\}/);
    expect(focus).toMatch(/background-image:var\(--btn-primary-bg-focus\)/);
    expect(focus).toMatch(/color:var\(--btn-primary-fg\)/);
    // The white pill ring plus the accent glow (2026-12-21).
    expect(focus).toMatch(/box-shadow:var\(--btn-primary-ring-focus\)/);
    expect(tokens).toMatch(/--btn-primary-ring-focus:var\(--focus-ring\),var\(--btn-primary-glow\)/);
    expect(focus).toMatch(/transform:scale\(var\(--btn-primary-scale-focus\)\)/);
    expect(buttons).toMatch(/html \.btn\.btn-play:not\(\.skel\):active\{[^}]*background-image:var\(--btn-primary-bg-pressed\)/);
  });

  // The measured check: focused Play must differ from rest on a TV, where it
  // is often focused first. WCAG relative luminance of each gradient stop.
  it('focus is visibly brighter than rest at both stops; white text readable at the violet stop', () => {
    const lum = ([r, g, b]) => [r, g, b].map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const contrastWhite = (l) => 1.05 / (l + 0.05);
    const from = lum(stop('--rgb-accent-from'));
    const to = lum(stop('--rgb-accent-to'));
    const fFrom = lum(stop('--rgb-btn-primary-focus-from'));
    const fTo = lum(stop('--rgb-btn-primary-focus-to'));
    const hFrom = lum(stop('--rgb-btn-primary-hover-from'));
    const pFrom = lum(stop('--rgb-btn-primary-pressed-from'));
    expect(fFrom / from).toBeGreaterThanOrEqual(1.3);
    expect(fTo / to).toBeGreaterThanOrEqual(1.15);
    expect(hFrom).toBeGreaterThan(from);
    expect(hFrom).toBeLessThan(fFrom);
    expect(pFrom).toBeLessThan(from);
    expect(contrastWhite(from)).toBeGreaterThanOrEqual(4.3);
    expect(contrastWhite(fFrom)).toBeGreaterThanOrEqual(3);
  });
});
