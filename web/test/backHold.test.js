import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { bindBackHold } from '../lib/player/useBackHold';

function setup({ paused, readyState }) {
  const doc = new EventTarget(); doc.hidden = false;
  const v = new EventTarget();
  Object.assign(v, { paused, readyState });
  v.pause = vi.fn(() => { v.paused = true; });
  v.play = vi.fn(() => { v.paused = false; v.dispatchEvent(new Event('play')); return Promise.resolve(); });
  const off = bindBackHold(v, doc);
  const show = (visible) => { doc.hidden = !visible; doc.dispatchEvent(new Event('visibilitychange')); };
  return { v, show, off };
}

describe('TV: Home stops the film', () => {
  it('pauses, and stays paused on return', () => {
    const { v, show } = setup({ paused: false, readyState: 4 });
    show(false); expect(v.paused).toBe(true);
    show(true); expect(v.paused).toBe(true);
  });
  it('a film still loading waits for the viewer', () => {
    const { v, show } = setup({ paused: false, readyState: 0 });
    show(false); v.play(); expect(v.paused).toBe(true);
    show(true); expect(v.paused).toBe(false);
  });
  it('a paused film stays paused', () => {
    const { v, show } = setup({ paused: true, readyState: 4 });
    show(false); show(true); expect(v.play).not.toHaveBeenCalled();
  });
  it('is on for TV only', () => {
    const src = fs.readFileSync(new URL('../components/Player.jsx', import.meta.url), 'utf8');
    expect(src).toContain('useBackHold({ videoRef, enabled: tvRemote,');
  });
});
