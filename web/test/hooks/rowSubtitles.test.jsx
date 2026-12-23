import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';

// The playing row's own subtitles in the captions menu, beside the catalogue.
const listed = { tracks: [], wait: null };
const loaded = { calls: [], failUrls: [] };
vi.mock('../../lib/subtitles', () => ({
  listSubtitles: async () => { await listed.wait; return listed.tracks; },
  loadTrack: async (url, opts) => {
    loaded.calls.push({ url, ...opts });
    if (loaded.failUrls.includes(url)) throw new Error('subtitle has only 36 cues');
    return `blob:${url}`;
  },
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
const tick = () => new Promise((r) => setTimeout(r, 30));

const rowA = [
  { url: 'https://a/ar.vtt', lang: 'Arabic' },
  { url: 'https://a/en.vtt', lang: 'English' },
  { url: 'https://a/te.vtt', lang: 'Telugu' },
];
const rowB = [
  { url: 'https://b/te.vtt', lang: 'Telugu' },
  { url: 'https://b/en.vtt', lang: 'English' },
];

beforeEach(() => {
  localStorage.clear();
  listed.tracks = [{ id: 'eng:0', lang: 'eng', name: 'English', url: 'os-en' }];
  listed.wait = null;
  loaded.calls = []; loaded.failUrls = [];
});

describe('row subtitles in the captions menu', () => {
  it('lists the row tracks with the catalogue: Telugu first, other languages left out', async () => {
    const { api } = mount({ imdbId: 'tt1', rowSubtitles: rowA });
    await waitFor(() => expect(api.subs.map((t) => t.id)).toEqual(['row:te:0', 'eng:0', 'row:en:0']));
    expect(api.subs.map((t) => t.name)).toEqual(['Telugu · server', 'English', 'English · server']);
  });

  it('row tracks show even when the catalogue has nothing', async () => {
    listed.tracks = [];
    const { api } = mount({ imdbId: 'tt1', rowSubtitles: rowA });
    await waitFor(() => expect(api.subs).toHaveLength(2));
  });

  it('a row track loads with the proxy fallback on, a catalogue track without', async () => {
    const { api } = mount({ imdbId: 'tt1', rowSubtitles: rowA });
    await waitFor(() => expect(api.subUrl).toBe('blob:https://a/te.vtt'));
    expect(loaded.calls[0].proxy).toBe(true);
    act(() => api.setCurrentSub('eng:0'));
    await waitFor(() => expect(api.subUrl).toBe('blob:os-en'));
    expect(loaded.calls.at(-1).proxy).toBeFalsy();
  });

  it('source switch: the pick follows to the new row\'s track of the same slot', async () => {
    const { api, rerender } = mount({ imdbId: 'tt1', rowSubtitles: rowA });
    await waitFor(() => expect(api.subs).toHaveLength(3));
    act(() => api.setCurrentSub('row:en:0'));
    await waitFor(() => expect(api.subUrl).toBe('blob:https://a/en.vtt'));
    rerender({ imdbId: 'tt1', rowSubtitles: rowB });
    await waitFor(() => expect(api.subUrl).toBe('blob:https://b/en.vtt'));
    expect(api.currentSub).toBe('row:en:0');
  });

  it('source switch to a row without that track keeps the language from another track', async () => {
    const { api, rerender } = mount({ imdbId: 'tt1', rowSubtitles: rowA });
    await waitFor(() => expect(api.subs).toHaveLength(3));
    act(() => api.setCurrentSub('row:en:0'));
    await waitFor(() => expect(api.subUrl).toBe('blob:https://a/en.vtt'));
    rerender({ imdbId: 'tt1', rowSubtitles: [{ url: 'https://c/te.vtt', lang: 'Telugu' }] });
    await waitFor(() => expect(api.currentSub).toBe('eng:0'));
    expect(api.subUrl).toBe('blob:os-en');
  });

  it('source switch keeps a catalogue pick and does not reload it', async () => {
    const { api, rerender } = mount({ imdbId: 'tt1', rowSubtitles: rowA });
    await waitFor(() => expect(api.subs).toHaveLength(3));
    act(() => api.setCurrentSub('eng:0'));
    await waitFor(() => expect(api.subUrl).toBe('blob:os-en'));
    const n = loaded.calls.length;
    rerender({ imdbId: 'tt1', rowSubtitles: rowB });
    await tick();
    expect(api.currentSub).toBe('eng:0');
    expect(api.subUrl).toBe('blob:os-en');
    expect(loaded.calls.length).toBe(n);
  });

  it('captions off: a new source with its own tracks does not turn them on', async () => {
    const { api, rerender } = mount({ imdbId: 'tt1', rowSubtitles: [] });
    await waitFor(() => expect(api.currentSub).toBe('eng:0'));
    act(() => api.setCurrentSub(null));
    await waitFor(() => expect(api.subUrl).toBeNull());
    rerender({ imdbId: 'tt1', rowSubtitles: rowB });
    await waitFor(() => expect(api.subs).toHaveLength(3));
    await tick();
    expect(api.currentSub).toBeNull();
    expect(api.subUrl).toBeNull();
    expect(loaded.calls.every((c) => c.url === 'os-en')).toBe(true);
  });

  it('an automatic pick that fails moves on quietly to the next track', async () => {
    // RRR: vidrock's only Telugu file is a song (36 cues, ends at 3 min).
    loaded.failUrls = ['https://a/te.vtt'];
    const errors = [];
    const { api } = mount({ imdbId: 'tt1', rowSubtitles: rowA, onError: (m) => errors.push(m) });
    await waitFor(() => expect(api.subUrl).toBe('blob:os-en'));
    expect(api.currentSub).toBe('eng:0');
    expect(errors).toEqual([]);
  });

  it('a viewer pick that fails says so, and stays the pick', async () => {
    loaded.failUrls = ['https://a/en.vtt'];
    const errors = [];
    const { api } = mount({ imdbId: 'tt1', rowSubtitles: rowA, onError: (m) => errors.push(m) });
    await waitFor(() => expect(api.subs).toHaveLength(3));
    act(() => api.setCurrentSub('row:en:0'));
    await waitFor(() => expect(errors).toHaveLength(1));
    expect(api.currentSub).toBe('row:en:0');
    expect(api.subUrl).toBeNull();
  });

  it('waits for the catalogue, so its Telugu is not kept out by the row\'s English', async () => {
    let land; listed.wait = new Promise((r) => { land = r; });
    listed.tracks = [{ id: 'tel:0', lang: 'tel', name: 'Telugu', url: 'os-te' }];
    const { api } = mount({ imdbId: 'tt1', rowSubtitles: [{ url: 'https://a/en.vtt', lang: 'English' }] });
    await act(tick);
    expect(loaded.calls).toHaveLength(0);
    await act(async () => { land(); await tick(); });
    expect(api.currentSub).toBe('tel:0');
  });

  it('a failed automatic pick does not block the next source\'s file in the same slot', async () => {
    listed.tracks = [];
    loaded.failUrls = ['https://a/te.vtt', 'https://a/en.vtt'];
    const { api, rerender } = mount({ imdbId: 'tt1', rowSubtitles: rowA });
    await waitFor(() => expect(loaded.calls).toHaveLength(2));
    await act(tick);
    rerender({ imdbId: 'tt1', rowSubtitles: rowB });
    await waitFor(() => expect(api.subUrl).toBe('blob:https://b/te.vtt'));
  });
});
