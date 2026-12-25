// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderHook, act } from '@testing-library/react';
import { useTvScrub } from '../lib/player/useTvScrub';
import { SCRUB_SETTLE_MS } from '../lib/player/tvScrub';
import { SEEK_REPEAT_MS } from '../lib/tvKeys';

const src = readFileSync(join(process.cwd(), 'components/Player.jsx'), 'utf8');

afterEach(() => vi.useRealTimers());

function video(start = 100) {
  let t = start;
  const v = { duration: 6000, seeks: 0, pauses: 0, play: vi.fn(() => Promise.resolve()), pause() { this.pauses++; } };
  Object.defineProperty(v, 'currentTime', { get: () => t, set: (x) => { t = x; v.seeks++; } });
  return v;
}
const key = (type, init) => { const e = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }); window.dispatchEvent(e); return e; };

describe('Player: every TV key that moves the film goes through the scrub', () => {
  it('no immediate seek is left on a TV key path', () => {
    expect(src).not.toMatch(/seekBy\(/);
    expect(src).not.toMatch(/MEDIA_SEEK_SECS/);
  });

  it('hidden-bar first press, media keys, native arrows and TV-device arrows press the scrub', () => {
    const hidden = src.slice(src.indexOf("if (act === 'rewind' || act === 'forward')"), src.indexOf("} else if (act === 'toggle')"));
    expect(hidden).toMatch(/tvScrub\.press\(/);
    expect(hidden).toMatch(/stopPropagation\(\)/);
    const media = src.slice(src.indexOf("if (media === 'forward' || media === 'rewind')"), src.indexOf("if (media === 'play')"));
    expect(media).toMatch(/tvScrub\.press\(/);
    const native = src.slice(src.indexOf('if (useNative) {\n        if (onControl) return;'), src.indexOf('// Everything else on native'));
    expect(native).toMatch(/tvScrub\.press\(/);
    expect(src).toMatch(/case 'ArrowRight': if \(navigating\) return; if \(onTvDevice\) tvScrub\.press/);
  });

  it('the scrub listener is installed before the keydown effect, so Back and OK reach it first', () => {
    const hook = src.indexOf('useTvScrub({');
    const keys = src.indexOf("window.addEventListener('keydown', onKey, true)");
    expect(hook).toBeGreaterThan(0);
    expect(hook).toBeLessThan(keys);
    expect(src).toMatch(/tvScrub=\{tvScrub\}/);
  });
});

describe('useTvScrub: window keys', () => {
  it('hold 3 s with the bar hidden: 0 seeks and 0 pauses before keyup, 1 seek after', () => {
    vi.useFakeTimers();
    const v = video();
    const { result } = renderHook(() => useTvScrub({ videoRef: { current: v } }));
    result.current.press('right');
    for (let i = 0; i < 15; i++) { act(() => { vi.advanceTimersByTime(SEEK_REPEAT_MS); }); result.current.press('right', { repeat: true }); }
    expect(v.seeks).toBe(0);
    expect(v.pauses).toBe(0);
    key('keyup', { key: 'ArrowRight' });
    act(() => { vi.advanceTimersByTime(SCRUB_SETTLE_MS); });
    expect(v.seeks).toBe(1);
    expect(v.play).toHaveBeenCalled();
  });

  it('media FastForward keyup (VIDAA keyCode 417) settles the scrub', () => {
    vi.useFakeTimers();
    const v = video();
    const { result } = renderHook(() => useTvScrub({ videoRef: { current: v } }));
    result.current.press('right');
    key('keyup', { key: 'Unidentified', keyCode: 417 });
    act(() => { vi.advanceTimersByTime(SCRUB_SETTLE_MS); });
    expect(v.currentTime).toBe(110);
  });

  it('Back during a scrub cancels it, is consumed, and never seeks', () => {
    vi.useFakeTimers();
    const v = video();
    const { result } = renderHook(() => useTvScrub({ videoRef: { current: v } }));
    const later = vi.fn();
    window.addEventListener('keydown', later, true);
    result.current.press('right');
    const e = key('keydown', { key: 'Backspace', keyCode: 8 });
    window.removeEventListener('keydown', later, true);
    key('keyup', { key: 'ArrowRight' });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(e.defaultPrevented).toBe(true);
    expect(later).not.toHaveBeenCalled();           // the player's Back did not also run
    expect(v.seeks).toBe(0);
  });

  it('OK during a scrub waits for its own keyup', () => {
    const v = video();
    const { result } = renderHook(() => useTvScrub({ videoRef: { current: v } }));
    result.current.press('left');
    key('keyup', { key: 'ArrowLeft' });
    const e = key('keydown', { key: 'Enter' });
    expect(e.defaultPrevented).toBe(true);
    expect(v.seeks).toBe(0);
    key('keyup', { key: 'Enter' });
    expect(v.currentTime).toBe(90);
  });

  it('window blur while the key is down cancels without a seek', () => {
    vi.useFakeTimers();
    const v = video();
    const { result } = renderHook(() => useTvScrub({ videoRef: { current: v } }));
    result.current.press('right');
    window.dispatchEvent(new Event('blur'));
    act(() => { vi.advanceTimersByTime(5000); });
    expect(v.seeks).toBe(0);
    expect(result.current.active).toBe(false);
  });

  it('unmount cancels a pending scrub', () => {
    vi.useFakeTimers();
    const v = video();
    const { result, unmount } = renderHook(() => useTvScrub({ videoRef: { current: v } }));
    result.current.press('right');
    key('keyup', { key: 'ArrowRight' });
    unmount();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(v.seeks).toBe(0);
  });

  it('a new title, season or episode cancels a pending scrub; the same request keeps it', () => {
    vi.useFakeTimers();
    const v = video();
    const videoRef = { current: v };                // stable, as Player's useRef
    const { result, rerender } = renderHook((p) => useTvScrub({ videoRef, request: p.request }), { initialProps: { request: 'tv/1/1/1' } });
    result.current.press('right');
    key('keyup', { key: 'ArrowRight' });
    rerender({ request: 'tv/1/1/1' });              // a source switch in the same episode
    expect(result.current.active).toBe(true);
    rerender({ request: 'tv/1/1/2' });              // the next episode
    act(() => { vi.advanceTimersByTime(5000); });
    expect(v.seeks).toBe(0);
    expect(result.current.active).toBe(false);
  });

  it('OK on the next-episode card or an open menu goes to them, never commits the scrub', () => {
    const v = video();
    const { result } = renderHook(() => useTvScrub({ videoRef: { current: v }, overlay: () => true }));
    result.current.press('left');
    key('keyup', { key: 'ArrowLeft' });
    const e = key('keydown', { key: 'Enter' });
    expect(e.defaultPrevented).toBe(false);
    key('keyup', { key: 'Enter' });
    expect(v.seeks).toBe(0);
  });

  it('OK with focus inside an overlay is not taken by the scrub', () => {
    const v = video();
    const card = document.createElement('div'); card.className = 'overlay nextup';
    const btn = document.createElement('button'); card.appendChild(btn); document.body.appendChild(card);
    btn.focus();
    try {
      const { result } = renderHook(() => useTvScrub({ videoRef: { current: v } }));
      result.current.press('left');
      key('keyup', { key: 'ArrowLeft' });
      const e = key('keydown', { key: 'Enter' });
      expect(e.defaultPrevented).toBe(false);
      key('keyup', { key: 'Enter' });
      expect(v.seeks).toBe(0);
    } finally { card.remove(); }
  });

  it('Player passes the request and the overlay state to the scrub', () => {
    expect(src).toMatch(/useTvScrub\(\{[^}]*request: resolve\.requestKey/);
    expect(src).toMatch(/scrubOverlayRef\.current = Boolean\(menuOpen \|\| sourceChooserOpen \|\| \(ep\.ended && ep\.nextEp\)/);
  });

  it('Player refuses to switch to a row of another request; the controls gate reads the device', () => {
    expect(src).toContain('if (!playableFor(src, resolve.requestKey)) return;');
    const ctl = readFileSync(join(process.cwd(), 'components/PlayerControls.jsx'), 'utf8');
    expect(ctl).toMatch(/hiddenPlayerAllowed\(\{ tv, device: isTvDevice\(\)/);
  });
});

