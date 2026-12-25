import { describe, it, expect, vi } from 'vitest';
import { act, render } from '@testing-library/react';

/**
 * Duplicate captions (prod 2026-12-19, Ramayana 656908, HubCloud): the same
 * cue showed twice, once small at ~60% of the height (the browser's native
 * rendering) and once in our overlay. Measured in Chrome on prod for O.M
 * 1384528: textTracks = [subtitles:hidden:English, subtitles:showing:English
 * (WEB-DL)]. The second is the subtitle track hls.js adds from the HubCloud
 * master AFTER our <track> was found, so the one-shot silencing missed it.
 * Only our overlay may paint: every other text track must end up not showing.
 */

class FakeTrackList extends EventTarget {
  constructor() { super(); this.items = []; }
  [Symbol.iterator]() { return this.items[Symbol.iterator](); }
  get length() { return this.items.length; }
  add(t) { this.items.push(t); this.dispatchEvent(Object.assign(new Event('addtrack'), { track: t })); }
}
const track = (kind, label, mode) => Object.assign(new EventTarget(), { kind, label, mode, activeCues: [] });

const { useCueOverlay } = await import('../../lib/player/useCueOverlay');

function harness() {
  const ours = track('subtitles', 'English', 'showing');
  const list = new FakeTrackList();
  list.items.push(ours);
  const video = document.createElement('video');
  Object.defineProperty(video, 'textTracks', { value: list });
  const el = document.createElement('track');
  el.setAttribute('data-chitram-sub', '');   // as Player.jsx renders it
  Object.defineProperty(el, 'track', { value: ours });
  video.appendChild(el);
  const videoRef = { current: video };
  function Probe() { useCueOverlay({ videoRef, subUrl: 'blob:x', enabled: true }); return null; }
  render(<Probe />);
  return { ours, list };
}

describe('only our overlay renders captions', () => {
  it('hides our own track (cues still parsed) on attach', () => {
    const { ours } = harness();
    expect(ours.mode).toBe('hidden');
  });

  it('silences a subtitle track hls.js adds after ours was attached', async () => {
    const { ours, list } = harness();
    const late = track('subtitles', 'English (WEB-DL)', 'showing');
    await act(async () => { list.add(late); });
    expect(late.mode).not.toBe('showing');
    expect(ours.mode).toBe('hidden');
  });

  it('silences a foreign track that hls.js switches back to showing later', async () => {
    const { list } = harness();
    const late = track('subtitles', 'English (WEB-DL)', 'disabled');
    await act(async () => { list.add(late); });
    late.mode = 'showing';
    await act(async () => { list.dispatchEvent(new Event('change')); });
    expect(late.mode).not.toBe('showing');
  });
});
