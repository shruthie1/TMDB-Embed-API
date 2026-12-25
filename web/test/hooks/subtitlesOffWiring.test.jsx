import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';

/**
 * Owner report 2026-12-26: "I see subtitle being loaded from video even when
 * it is turned off in controls". Headless Chrome, O.M 1384528, HubCloud,
 * subtitles Off: textTracks = [subtitles:showing:English:cues=3284], one
 * subtitle playlist fetch. The player must (1) build hls.js so it selects no
 * master rendition and (2) disable any text track it did not add, with
 * subtitles Off as well as On.
 */
const made = { last: null };
class FakeHls {
  static Events = { MANIFEST_PARSED: 'm', LEVEL_SWITCHED: 's', ERROR: 'e',
    AUDIO_TRACKS_UPDATED: 'atu', AUDIO_TRACK_SWITCHED: 'ats', SUBTITLE_TRACK_SWITCH: 'sts' };
  static isSupported = () => true;
  constructor(cfg) { this.cfg = cfg; this.levels = []; this.audioTracks = [];
    this.currentLevel = -1; this.nextLevel = -1; this.autoLevelCapping = -1;
    this.audioTrack = 0; this.subtitleTrack = -1; this.subtitleDisplay = true; this.h = {}; made.last = this; }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); }
  emit(ev, d) { (this.h[ev] || []).forEach(f => f(ev, d)); }
  loadSource() {} attachMedia() {} destroy() {}
}
vi.mock('hls.js', () => ({ default: FakeHls }));
vi.mock('../../lib/api', () => ({ playableUrl: (u) => u }));
vi.mock('../../lib/subtitles', async (orig) => await orig());

const { useHls } = await import('../../lib/player/useHls');
const { useCueOverlay } = await import('../../lib/player/useCueOverlay');
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => { made.last = null; });

describe('hls.js is built with no subtitle rendition', () => {
  it('passes a subtitle preference that matches no group, and hides display', async () => {
    const videoRef = { current: Object.assign(document.createElement('video'), { canPlayType: () => '' }) };
    // Stable identities: a new stream object per render restarts the load.
    const stream = { masterUrl: 'https://x/m.m3u8' };
    const config = { maxBufferLength: 30 };
    function Probe() { useHls({ videoRef, stream, config }); return null; }
    render(<Probe />);
    await flush();
    expect(made.last.cfg.subtitlePreference?.groupId).toBe('chitram-no-hls-subtitles');
    expect(made.last.cfg.maxBufferLength).toBe(30);
    expect(made.last.subtitleDisplay).toBe(false);
  });

  it('switches a rendition hls.js selects later straight back off', async () => {
    const videoRef = { current: Object.assign(document.createElement('video'), { canPlayType: () => '' }) };
    const stream = { masterUrl: 'https://x/m.m3u8' };
    function Probe() { useHls({ videoRef, stream }); return null; }
    render(<Probe />);
    await flush();
    made.last.subtitleTrack = 0;
    act(() => { made.last.emit('sts', { id: 0 }); });
    expect(made.last.subtitleTrack).toBe(-1);
  });
});

class FakeTrackList extends EventTarget {
  constructor() { super(); this.items = []; }
  [Symbol.iterator]() { return this.items[Symbol.iterator](); }
  get length() { return this.items.length; }
  add(t) { this.items.push(t); this.dispatchEvent(Object.assign(new Event('addtrack'), { track: t })); }
}
const track = (kind, label, mode) => Object.assign(new EventTarget(), { kind, label, mode, activeCues: [] });

function overlay({ subUrl, enabled = true, ours = null }) {
  const list = new FakeTrackList();
  const video = document.createElement('video');
  Object.defineProperty(video, 'textTracks', { value: list });
  if (ours) {
    list.items.push(ours);
    const el = document.createElement('track');
    el.setAttribute('data-chitram-sub', '');
    Object.defineProperty(el, 'track', { value: ours });
    video.appendChild(el);
  }
  const videoRef = { current: video };
  function Probe() { useCueOverlay({ videoRef, subUrl, enabled }); return null; }
  render(<Probe />);
  return { list, video };
}

describe('subtitles Off: no text track from the video shows', () => {
  it('disables a rendition hls.js adds as showing while subtitles are Off', async () => {
    const { list } = overlay({ subUrl: null });
    const stray = track('subtitles', 'English', 'showing');
    await act(async () => { list.add(stray); });
    expect(stray.mode).toBe('disabled');
  });

  it('disables a stray track that turns showing later, while Off', async () => {
    const { list } = overlay({ subUrl: null });
    const stray = track('subtitles', 'English', 'disabled');
    await act(async () => { list.add(stray); });
    stray.mode = 'showing';
    await act(async () => { list.dispatchEvent(new Event('change')); });
    expect(stray.mode).toBe('disabled');
  });

  it('disables an in-band caption track (CEA-608) while Off', async () => {
    const { list } = overlay({ subUrl: null });
    const cea = track('captions', 'English', 'hidden');
    await act(async () => { list.add(cea); });
    expect(cea.mode).toBe('disabled');
  });

  it('native controls path (TV): our track stays showing, a stray one is disabled', async () => {
    const ours = track('subtitles', 'Telugu', 'showing');
    const { list } = overlay({ subUrl: 'blob:x', enabled: false, ours });
    const stray = track('subtitles', 'English', 'showing');
    await act(async () => { list.add(stray); });
    expect(stray.mode).toBe('disabled');
    expect(ours.mode).toBe('showing');
  });

  it('subtitles On: our track is kept (hidden, painted by the overlay)', async () => {
    const ours = track('subtitles', 'Telugu', 'showing');
    const { list } = overlay({ subUrl: 'blob:x', ours });
    const stray = track('subtitles', 'English', 'showing');
    await act(async () => { list.add(stray); });
    expect(ours.mode).toBe('hidden');
    expect(stray.mode).toBe('disabled');
  });
});
