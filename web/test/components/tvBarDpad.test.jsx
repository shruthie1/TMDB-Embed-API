import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';

/**
 * TV D-pad across the player bar (user, 2026-12-20: "arrow keys cannot move
 * between back 10s, play, forward 10s"). Real PlayerControls, real lib/dpad.js,
 * real keydown events. jsdom has no layout, so each control gets a box by its
 * place in the DOM: timeline row at y 900, button row at y 960, Close at top.
 * TV mode is <html data-tv="true"> only (no 24h override): the case that was dead.
 */
vi.mock('../../components/Icon', () => ({ default: () => null }));
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const { default: PlayerControls } = await import('../../components/PlayerControls');
const { initDpad } = await import('../../lib/dpad');

const press = (key) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  (document.activeElement || document.body).dispatchEvent(e);
  return e;
};
const name = () => {
  const a = document.activeElement;
  return a === document.body ? 'BODY' : (a.getAttribute('aria-label') || a.textContent.trim());
};

function setup() {
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 6000, configurable: true });
  Object.defineProperty(video, 'currentTime', { value: 100, writable: true, configurable: true });
  const utils = render(
    <div role="dialog" aria-modal="true" className="player">
      <PlayerControls videoRef={{ current: video }} title="O.M" visible tv
        audioTracks={[{ id: 0, name: 'Telugu', lang: 'te' }, { id: 1, name: 'Hindi', lang: 'hi' }]} currentAudio={0}
        levels={[{ index: 0, label: '1080p', height: 1080 }, { index: 1, label: '720p', height: 720 }]} currentLevel={-1}
        onPickAudio={() => {}} onPickLevel={() => {}} onClose={() => {}} />
    </div>);
  // Boxes: the bar row in DOM order left to right, the slider above, Close at the top right.
  const row = [...document.querySelectorAll('.pctl-row [data-focus]')];
  row.forEach((el, i) => { el.getBoundingClientRect = () => ({ left: 40 + i * 100, top: 960, width: 64, height: 64, right: 104 + i * 100, bottom: 1024 }); });
  const slider = document.querySelector('.pctl [role="slider"]');
  if (slider) slider.getBoundingClientRect = () => ({ left: 40, top: 900, width: 1840, height: 28, right: 1880, bottom: 928 });
  for (const el of document.querySelectorAll('.pctl [data-focus]')) {
    if (!row.includes(el) && el !== slider) el.getBoundingClientRect = () => ({ left: 1800, top: 20, width: 64, height: 64, right: 1864, bottom: 84 });
  }
  return { ...utils, row, slider };
}

describe('TV bar D-pad (the one player)', () => {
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

  it('Play, then Right walks every bar button in order and stops at the end', () => {
    const { row } = setup();
    const play = document.querySelector('.pctl-row [data-primary]');
    play.focus();
    const start = row.indexOf(play);
    const want = row.slice(start).map((el) => el.getAttribute('aria-label') || el.textContent.trim());
    const seen = [name()];
    for (let i = 0; i < row.length + 2; i++) { press('ArrowRight'); seen.push(name()); }
    expect(seen.slice(0, want.length)).toEqual(want);
    expect(seen.slice(want.length).every((n) => n === want.at(-1))).toBe(true);   // no wrap
    expect(want.length).toBeGreaterThanOrEqual(5);
    // The redesign's bar, in visual order (docs/diagnostics/2026-12-20-player-redesign.md §4).
    expect(want.map((n) => n.split(/[:.]/)[0])).toEqual(['Play', 'Back 10 seconds', 'Forward 10 seconds', 'Mute', 'Audio language', 'Subtitles', 'Settings']);
  });

  it('Left walks back to Play; nothing is ever lost to body', () => {
    const { row } = setup();
    row.at(-1).focus();
    for (let i = 0; i < row.length + 2; i++) { press('ArrowLeft'); expect(name()).not.toBe('BODY'); }
    expect(document.activeElement).toBe(row[0]);
  });

  it('Up from a button goes to the timeline; Down from the timeline returns to Play', () => {
    const { row, slider } = setup();
    row[2].focus();
    press('ArrowUp');
    expect(document.activeElement).toBe(slider);
    press('ArrowDown');
    expect(document.activeElement).toBe(document.querySelector('.pctl-row [data-primary]'));
  });

  it('Down from the button row does nothing', () => {
    const { row } = setup();
    row[1].focus();
    press('ArrowDown');
    expect(document.activeElement).toBe(row[1]);
  });
});
