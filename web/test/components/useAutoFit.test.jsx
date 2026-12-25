// @vitest-environment jsdom
import React, { useRef } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { useAutoFit } from '../../lib/player/useAutoFit';

/* The hook on a real <video> node, with a fake canvas that shows a 2.39:1 film
   baked into a 16:9 frame (black rows top and bottom). */
let out;
function Probe({ fit }) {
  const v = useRef(null), s = useRef(null);
  out = useAutoFit({ videoRef: v, stageRef: s, fit });
  return <div ref={s}><video ref={v} /></div>;
}
const define = (o, k, get) => Object.defineProperty(o, k, { configurable: true, get });
function setup({ w, h, vw, vh }) {
  vi.useFakeTimers();
  define(document, 'hidden', () => false);
  define(HTMLElement.prototype, 'clientWidth', () => w);
  define(HTMLElement.prototype, 'clientHeight', () => h);
  define(HTMLVideoElement.prototype, 'videoWidth', () => vw);
  define(HTMLVideoElement.prototype, 'videoHeight', () => vh);
  let t = 100, n = 0;
  define(HTMLMediaElement.prototype, 'currentTime', () => (t += 1));
  define(HTMLMediaElement.prototype, 'paused', () => false);
  define(HTMLMediaElement.prototype, 'readyState', () => 4);
  HTMLCanvasElement.prototype.getContext = () => ({
    drawImage() {},
    getImageData(_x, _y, cw, ch) {
      const data = new Uint8ClampedArray(cw * ch * 4);
      n++; // every frame is a new, detailed scene
      for (let y = 8; y < ch - 8; y++) for (let x = 0; x < cw; x++) {
        data.fill(((x >> 3) + (y >> 3) + n) % 3 ? 200 : 90, (y * cw + x) * 4, (y * cw + x) * 4 + 3);
      }
      return { data };
    },
  });
}
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('useAutoFit', () => {
  it('drops bars found in Fill once the default (Fit width) stops checking them on a 16:9 TV', () => {
    for (const back of ['width', 'auto']) {
      setup({ w: 1920, h: 1080, vw: 1920, vh: 1080 });
      const r = render(<Probe fit="cover" />);
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(out.layout.bars.top).toBeGreaterThan(0.05);
      r.rerender(<Probe fit={back} />);
      expect(out.layout.bars.top).toBe(0);
      expect(out.resolved).toBe('width');
      cleanup(); vi.useRealTimers();
    }
  });
  it('fills the width of a 919x412 phone with a 16:9 film: no side bars, top and bottom cut', () => {
    setup({ w: 919, h: 412, vw: 1280, vh: 720 });
    render(<Probe fit="width" />);
    expect(out.resolved).toBe('width');
    expect(out.layout.picture.w).toBeCloseTo(919, 3);
    expect(out.layout.black.left + out.layout.black.right).toBeLessThan(1e-6);
    expect(out.layout.visible).toEqual({ x: 0, y: 0, w: 919, h: 412 });
    expect(out).not.toHaveProperty('autoAs');
  });
  it('rotation re-places it: upright shows the whole picture, nothing cut', () => {
    setup({ w: 412, h: 919, vw: 1280, vh: 720 });
    render(<Probe fit="width" />);
    expect(out.layout.cut.top + out.layout.cut.bottom).toBeLessThan(1e-6);
    expect(out.layout.picture.w).toBeCloseTo(412, 3);
  });
});
