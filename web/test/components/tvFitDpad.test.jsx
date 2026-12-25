import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

/**
 * TV picture fit by remote (review 2026-12-25): with ?tv=1 and no native bar,
 * and on VIDAA, the bar has no fit button, so Settings must carry Picture.
 * Real PlayerControls, real lib/dpad.js, real keydown events. jsdom has no
 * layout: bar buttons sit in a row at y 960, sheet controls stack from y 100.
 * OK on a TV remote is a native click on the focused button.
 */
vi.mock('../../components/Icon', () => ({ default: () => null }));
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const { default: PlayerControls } = await import('../../components/PlayerControls');
const { initDpad } = await import('../../lib/dpad');

const press = (key) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  act(() => { (document.activeElement || document.body).dispatchEvent(e); });
};
const ok = () => act(() => { fireEvent.click(document.activeElement); });
const name = () => {
  const a = document.activeElement;
  return a === document.body ? 'BODY' : (a.getAttribute('aria-label') || a.textContent.trim());
};
const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r())));
const box = (el, left, top) => { el.getBoundingClientRect = () => ({ left, top, width: 300, height: 48, right: left + 300, bottom: top + 48 }); };
function layout() {
  [...document.querySelectorAll('.pctl-row [data-focus]')]
    .filter((el) => !el.closest('.pmenu-sheet'))
    .forEach((el, i) => box(el, 40 + i * 100, 960));
  [...document.querySelectorAll('.pmenu-sheet [data-focus]')].forEach((el, i) => box(el, 1500, 100 + i * 60));
  for (const el of document.querySelectorAll('.pctl [data-focus]')) if (!el.getBoundingClientRect.mock && !el.closest('.pctl-row') && !el.closest('.pmenu-sheet')) box(el, 1800, 20);
}

function setup(onSetFit) {
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 6000, configurable: true });
  render(
    <div role="dialog" aria-modal="true" className="player">
      <PlayerControls videoRef={{ current: video }} title="O.M" visible tv
        fit="auto" autoAs="contain" onSetFit={onSetFit} onCycleFit={() => {}}
        onClose={() => {}} />
    </div>);
  layout();
}

describe('TV picture fit by remote (no native bar)', () => {
  let teardown;
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });
    const real = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => Object.assign(real(el), { opacity: '1', visibility: 'visible', pointerEvents: 'auto' }));
    Element.prototype.scrollIntoView = () => {};
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1080 });
    document.documentElement.dataset.tv = 'true';
    localStorage.clear();
    teardown = initDpad();
  });
  afterEach(() => { cleanup(); teardown(); delete document.documentElement.dataset.tv; vi.restoreAllMocks(); });

  it('Settings, Down to Picture, Right, Down to Fit width, OK sets width', async () => {
    const onSetFit = vi.fn();
    setup(onSetFit);
    expect(document.querySelector('.pctl-row [aria-label^="Picture fit"]')).toBeNull();
    document.querySelector('[aria-label="Settings"]').focus();
    ok();
    layout(); await frame();
    // Down walks the top menu until Picture, never losing focus to body.
    for (let i = 0; i < 6 && !name().startsWith('Picture:'); i++) { press('ArrowDown'); expect(name()).not.toBe('BODY'); }
    expect(name()).toBe('Picture: Auto (whole picture)');
    press('ArrowRight');
    layout(); await frame();
    expect(name()).toBe('Auto (whole picture)');            // the checked row
    press('ArrowDown');
    expect(name()).toBe('Fit width');
    ok();
    expect(onSetFit).toHaveBeenCalledWith('width');
  });

  it('Picture lists the five fits in web order', async () => {
    setup(() => {});
    document.querySelector('[aria-label="Settings"]').focus();
    ok(); layout(); await frame();
    fireEvent.click(document.querySelector('.pmenu-sheet [aria-label^="Picture:"]'));
    layout(); await frame();
    const rows = [...document.querySelectorAll('.pmenu-sheet-body [role="menuitemradio"], .pmenu-sheet-body .pmenu-item')].map((r) => r.textContent.trim());
    expect(rows).toEqual(['Auto (whole picture)', 'Fit width', 'Fit whole', 'Fill screen', 'Stretch']);
  });
});
