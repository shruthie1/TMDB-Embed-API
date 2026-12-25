import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';

/**
 * Owner 2026-12-26: the video's own subtitle tracks are offered, loaded only
 * when picked, and shown through our overlay. useHls lists them and loads the
 * picked one; useCueOverlay reads it like our own file.
 */
const made = { last: null };
class FakeHls {
  static Events = { MANIFEST_PARSED: 'm', LEVEL_SWITCHED: 's', ERROR: 'e', LEVEL_LOADED: 'll',
    AUDIO_TRACKS_UPDATED: 'atu', AUDIO_TRACK_SWITCHED: 'ats', SUBTITLE_TRACK_SWITCH: 'sts',
    SUBTITLE_TRACKS_UPDATED: 'stu', SUBTITLE_TRACK_LOADED: 'stl' };
  static isSupported = () => true;
  constructor(cfg) { this.cfg = cfg; this.levels = []; this.audioTracks = []; this.subtitleTracks = [];
    this.currentLevel = -1; this.nextLevel = -1; this.autoLevelCapping = -1;
    this.audioTrack = 0; this._sub = -1; this.subSets = []; this.h = {}; made.last = this; }
  get subtitleTrack() { return this._sub; }
  set subtitleTrack(v) { this.subSets.push(v); const was = this._sub; this._sub = v; if (v !== was) this.emit('sts', { id: v }); }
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

const node = (label) => ({ track: Object.assign(new EventTarget(), { kind: 'subtitles', label, mode: 'disabled', activeCues: [] }) });

function mountHls() {
  const api = {};
  const videoRef = { current: Object.assign(document.createElement('video'), { canPlayType: () => '' }) };
  const stream = { masterUrl: 'https://x/m.m3u8' };
  function Probe() { Object.assign(api, useHls({ videoRef, stream })); return null; }
  render(<Probe />);
  return api;
}

beforeEach(() => { made.last = null; });

describe('useHls: the video\'s own subtitle tracks', () => {
  it('lists them by name once the level is in, and selects none', async () => {
    const api = mountHls();
    await flush();
    expect(api.videoSubsReady).toBe(false);
    act(() => {
      made.last.subtitleTracks = [{ name: 'English', lang: 'en', trackNode: node('English') }];
      made.last.emit('stu', {});
      made.last.emit('ll', {});
    });
    expect(api.videoSubs).toEqual([{ key: 'en|English', name: 'English', lang: 'en' }]);
    expect(api.videoSubsReady).toBe(true);
    expect(made.last.subtitleTrack).toBe(-1);
    expect(api.videoSubTrack).toBe(null);
  });

  it('a track with no name is called by its language', async () => {
    const api = mountHls();
    await flush();
    act(() => { made.last.subtitleTracks = [{ name: '', lang: 'te', trackNode: node('') }]; made.last.emit('ll', {}); });
    expect(api.videoSubs[0].name).toBe('Telugu');
  });

  it('a pick loads that rendition and hands its TextTrack to the overlay; none stops it', async () => {
    const api = mountHls();
    await flush();
    const en = node('English');
    act(() => { made.last.subtitleTracks = [{ name: 'English', lang: 'en', trackNode: en }]; made.last.emit('ll', {}); });
    act(() => api.pickVideoSub('en|English'));
    expect(made.last.subtitleTrack).toBe(0);
    expect(api.videoSubTrack).toBe(en.track);
    act(() => api.pickVideoSub(null));
    expect(made.last.subtitleTrack).toBe(-1);
    expect(api.videoSubTrack).toBe(null);
  });

  it('the picked track is not undone by the guard, any other one is', async () => {
    const api = mountHls();
    await flush();
    act(() => {
      made.last.subtitleTracks = [{ name: 'English', lang: 'en', trackNode: node('English') },
                                  { name: 'Hindi', lang: 'hi', trackNode: node('Hindi') }];
      made.last.emit('ll', {});
    });
    act(() => api.pickVideoSub('hi|Hindi'));
    expect(made.last.subtitleTrack).toBe(1);
    act(() => { made.last._sub = 0; made.last.emit('sts', { id: 0 }); });
    expect(made.last.subtitleTrack).toBe(1);
  });

  it('a new level list keeps the picked track by name, even at a new index', async () => {
    const api = mountHls();
    await flush();
    act(() => { made.last.subtitleTracks = [{ name: 'English', lang: 'en', trackNode: node('English') }]; made.last.emit('ll', {}); });
    act(() => api.pickVideoSub('en|English'));
    const en2 = node('English');
    act(() => {
      made.last._sub = -1;
      made.last.subtitleTracks = [{ name: 'Hindi', lang: 'hi', trackNode: node('Hindi') }, { name: 'English', lang: 'en', trackNode: en2 }];
      made.last.emit('stu', {});
    });
    expect(made.last.subtitleTrack).toBe(1);
    expect(api.videoSubTrack).toBe(en2.track);
  });
});

class FakeTrackList extends EventTarget {
  constructor() { super(); this.items = []; }
  [Symbol.iterator]() { return this.items[Symbol.iterator](); }
  get length() { return this.items.length; }
  add(t) { this.items.push(t); this.dispatchEvent(Object.assign(new Event('addtrack'), { track: t })); }
}
const tt = (kind, label, mode) => Object.assign(new EventTarget(), { kind, label, mode, activeCues: [] });

function overlay({ videoTrack, enabled = true }) {
  const list = new FakeTrackList();
  const video = document.createElement('video');
  Object.defineProperty(video, 'textTracks', { value: list });
  list.items.push(videoTrack);
  const api = {};
  function Probe() { Object.assign(api, useCueOverlay({ videoRef: { current: video }, subUrl: null, videoTrack, enabled })); return null; }
  render(<Probe />);
  return { api, list, video };
}

describe('useCueOverlay: a picked video track uses our overlay', () => {
  it('keeps it hidden (overlay paints), reads its cues, and disables the rest', async () => {
    const vt = tt('subtitles', 'English', 'disabled');
    const { api, list, video } = overlay({ videoTrack: vt });
    expect(vt.mode).toBe('hidden');
    const cea = tt('captions', 'CC1', 'hidden');
    await act(async () => { list.add(cea); });
    expect(cea.mode).toBe('disabled');
    expect(vt.mode).toBe('hidden');
    vt.activeCues = [{ text: 'The warrior who never falls' }];
    await act(async () => { video.dispatchEvent(new Event('timeupdate')); });
    expect(api.text).toBe('The warrior who never falls');
  });

  it('native controls path (TV): the UA paints it, so it is showing', () => {
    const vt = tt('subtitles', 'English', 'disabled');
    overlay({ videoTrack: vt, enabled: false });
    expect(vt.mode).toBe('showing');
  });
});
