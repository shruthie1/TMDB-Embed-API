import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

/**
 * Owner 2026-12-26: never lose a subtitle. The video's own subtitle tracks
 * (O.M 1384528 on HubCloud: one English rendition, nothing in the catalogue)
 * are listed right after Off, as the APK lists them. Off stays the default and
 * a video track is never switched on by itself.
 */
const byTitle = {};
const loads = [];
vi.mock('../../lib/subtitles', () => ({
  listSubtitles: async ({ imdbId }) => byTitle[imdbId] || [],
  loadTrack: async (url) => { loads.push(url); return `blob:${url}`; },
  getSubPrefs: () => ({ scale: 1, offsetMs: 0 }),
  setSubPrefs: (p) => ({ scale: 1, offsetMs: 0, ...p }),
}));
URL.revokeObjectURL = () => {};

const { useSubtitles } = await import('../../lib/player/useSubtitles');

function mount(props) {
  let latest = {};
  function Probe(p) { latest = useSubtitles(p); return null; }
  const r = render(<Probe {...props} />);
  const api = new Proxy({}, { get: (_t, k) => latest[k] });
  return { api, rerender: (p) => r.rerender(<Probe {...p} />) };
}
const tick = () => new Promise(r => setTimeout(r, 30));
const EN_VIDEO = [{ key: 'en|English', name: 'English', lang: 'en' }];

beforeEach(() => {
  localStorage.clear();
  loads.length = 0;
  for (const k of Object.keys(byTitle)) delete byTitle[k];
  byTitle.ttRRR = [{ id: 'eng:w', lang: 'eng', name: 'English (WEB-DL)', url: 'uW' },
                   { id: 'tel:t', lang: 'tel', name: 'Telugu', url: 'uT' }];
});

describe('the video\'s own subtitle tracks in the menu', () => {
  it('O.M: the English video track is listed (no "No subtitles"), and Off stays chosen', async () => {
    localStorage.setItem('chitram:subs:off:v1', '1');
    const { api } = mount({ imdbId: 'ttOM', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(api.listStatus).toBe('empty'));
    await tick();
    expect(api.subs.map(t => t.name)).toEqual(['English']);
    expect(api.subs[0].fromVideo).toBe(true);
    expect(api.currentSub).toBe(null);
    expect(api.videoSub).toBe(null);
  });

  it('a fresh client (no saved Off) never auto-picks a video track', async () => {
    const { api } = mount({ imdbId: 'ttOM', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(api.listStatus).toBe('empty'));
    await tick();
    expect(api.currentSub).toBe(null);
    expect(api.videoSub).toBe(null);
  });

  it('video tracks come right after Off, before the catalogue, and auto-pick still takes the catalogue', async () => {
    const { api } = mount({ imdbId: 'ttRRR', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(api.currentSub).toBe('tel:t'));
    expect(api.subs[0].name).toBe('English');
    expect(api.subs[0].fromVideo).toBe(true);
    expect(api.subs.slice(1).some(t => t.fromVideo)).toBe(false);
  });

  it('picking the video track loads no file and names it; Off stops it', async () => {
    localStorage.setItem('chitram:subs:off:v1', '1');
    const { api } = mount({ imdbId: 'ttOM', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(api.listStatus).toBe('empty'));
    act(() => api.setCurrentSub(api.subs[0].id));
    await tick();
    expect(api.videoSub).toBe('en|English');
    expect(api.subUrl).toBe(null);
    expect(loads).toEqual([]);
    expect(localStorage.getItem('chitram:subs:off:v1')).toBe('0');
    act(() => api.setCurrentSub(null));
    await tick();
    expect(api.videoSub).toBe(null);
  });

  it('picking a catalogue track stops the video track', async () => {
    localStorage.setItem('chitram:subs:off:v1', '1');
    const { api } = mount({ imdbId: 'ttRRR', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(api.listStatus).toBe('ok'));
    act(() => api.setCurrentSub('video:en|English'));
    await tick();
    expect(api.videoSub).toBe('en|English');
    act(() => api.setCurrentSub('eng:w'));
    await waitFor(() => expect(api.subUrl).toBe('blob:uW'));
    expect(api.videoSub).toBe(null);
  });

  it('a source without that track: the closest catalogue track in the same language', async () => {
    localStorage.setItem('chitram:subs:off:v1', '1');
    const m = mount({ imdbId: 'ttRRR', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(m.api.listStatus).toBe('ok'));
    act(() => m.api.setCurrentSub('video:en|English'));
    await tick();
    // Source switch: the list is unknown at first, then known and without it.
    m.rerender({ imdbId: 'ttRRR', videoSubs: [], videoSubsReady: false });
    await tick();
    expect(m.api.currentSub).toBe('video:en|English');
    m.rerender({ imdbId: 'ttRRR', videoSubs: [], videoSubsReady: true });
    await waitFor(() => expect(m.api.currentSub).toBe('eng:w'));
  });

  it('a source without that track and no catalogue match: Off, and it stays Off', async () => {
    localStorage.setItem('chitram:subs:off:v1', '1');
    const m = mount({ imdbId: 'ttOM', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(m.api.listStatus).toBe('empty'));
    act(() => m.api.setCurrentSub('video:en|English'));
    await tick();
    m.rerender({ imdbId: 'ttOM', videoSubs: [], videoSubsReady: true });
    await waitFor(() => expect(m.api.currentSub).toBe(null));
    // The track comes back on a later source: it is not switched on by itself.
    m.rerender({ imdbId: 'ttOM', videoSubs: EN_VIDEO, videoSubsReady: true });
    await tick();
    expect(m.api.currentSub).toBe(null);
  });

  it('a source that keeps the track keeps it on', async () => {
    const m = mount({ imdbId: 'ttOM', videoSubs: EN_VIDEO, videoSubsReady: true });
    await waitFor(() => expect(m.api.listStatus).toBe('empty'));
    act(() => m.api.setCurrentSub('video:en|English'));
    m.rerender({ imdbId: 'ttOM', videoSubs: [...EN_VIDEO], videoSubsReady: true });
    await tick();
    expect(m.api.currentSub).toBe('video:en|English');
  });
});
