import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, cleanup } from '@testing-library/react';
import { useEffect } from 'react';
import { useControlVisibility, HIDE_TV_MS } from '../../lib/player/useControlVisibility';
import { tvPlayerBack } from '../../lib/tvKeys';

/**
 * TV Back in the first second of playback (live repro 2026-12-21, web TV mode,
 * O.M): Back pressed on the loading screen was spent hiding a bar that was not
 * on screen (useControlVisibility holds it "visible" while !playing), and the
 * start of playback brought the bar back. So Back did nothing, twice.
 *
 * The probe wires the REAL hook and the REAL Back decision the way Player.jsx
 * does: a capture-phase window keydown, holdOpen = menuOpen || !playing || stalled.
 */
const BACK = { key: 'Backspace', keyCode: 8 };
const press = (init) => act(() => {
  window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
});

function Probe({ framed, playing, stalled = false, menuOpen = false, chooserOpen = false, surface = null, log }) {
  const controls = useControlVisibility({ holdOpen: menuOpen || !playing || stalled, surface, hideMs: HIDE_TV_MS });
  log.visible = controls.visible;
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.key === 'Backspace' || e.key === 'Escape')) return;
      const action = tvPlayerBack({ menuOpen, chooserOpen, controlsVisible: controls.visible, framed });
      log.actions.push(action);
      if (action === 'hide-controls') controls.hide();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [framed, menuOpen, chooserOpen, controls.visible, controls.hide, log]);
  return null;
}

function mount(props) {
  const log = { actions: [], visible: null };
  const view = render(<Probe log={log} {...props} />);
  return { log, set: (next) => view.rerender(<Probe log={log} {...props} {...next} />) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('TV Back from the first frame and during loading', () => {
  it('on the loading screen (no frame yet) the first Back leaves', () => {
    const { log } = mount({ framed: false, playing: false });
    press(BACK);
    expect(log.actions).toEqual(['exit']);
  });

  it('with the server chooser open on the loading screen, Back closes it first', () => {
    const { log } = mount({ framed: false, playing: false, chooserOpen: true });
    press(BACK);
    expect(log.actions).toEqual(['close-chooser']);
  });

  it('first frame: Back hides the bar, a start-up stall does not bring it back, the next Back leaves', () => {
    const { log, set } = mount({ framed: false, playing: false });
    set({ framed: true, playing: true });
    expect(log.visible).toBe(true);
    press(BACK);
    expect(log.visible).toBe(false);
    // hls.js start: waiting, then playing again, inside the first second.
    set({ framed: true, playing: true, stalled: true });
    expect(log.visible).toBe(false);
    set({ framed: true, playing: true, stalled: false });
    press(BACK);
    expect(log.actions).toEqual(['hide-controls', 'exit']);
  });

  it('the video surface arriving after a Back hide does not bring the bar back', () => {
    const { log, set } = mount({ framed: true, playing: true });
    press(BACK);
    const el = document.createElement('div');
    document.body.appendChild(el);
    set({ framed: true, playing: true, surface: el });
    expect(log.visible).toBe(false);
    press(BACK);
    expect(log.actions).toEqual(['hide-controls', 'exit']);
  });

  it('any other key after a Back hide still wakes the bar, and a pause then holds it', () => {
    const { log, set } = mount({ framed: true, playing: true });
    press(BACK);
    press({ key: 'ArrowUp' });
    expect(log.visible).toBe(true);
    set({ framed: true, playing: false });
    act(() => { vi.advanceTimersByTime(HIDE_TV_MS * 2); });
    expect(log.visible).toBe(true);
  });

  it('after 3 s of playback: panel, then controls, then exit (unchanged)', () => {
    const { log, set } = mount({ framed: true, playing: true, menuOpen: true });
    act(() => { vi.advanceTimersByTime(3000); });
    press(BACK);
    set({ framed: true, playing: true, menuOpen: false });
    press(BACK);
    press(BACK);
    expect(log.actions).toEqual(['close-menu', 'hide-controls', 'exit']);
  });
});
