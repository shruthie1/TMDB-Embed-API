import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';

vi.mock('../../components/Icon', () => ({ default: () => null }));
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });

const { default: PlayerControls } = await import('../../components/PlayerControls');
const { useSeekThumbnails } = await import('../../lib/player/useSeekThumbnails');

const VTT_UP = 'https://neopulse.vip/range/tok.css';
const SPRITE = '/api/thumbs/sprite?u=https%3A%2F%2Fneopulse.vip%2Frange%2Ftok.html';
const VTT = ['WEBVTT', '',
  '00:00:00.000 --> 00:01:00.000', `${SPRITE}#xywh=1,1,238,132`, '',
  '00:01:00.000 --> 01:40:00.000', `${SPRITE}#xywh=241,135,238,132`, ''].join('\n');

let images = [];
class FakeImage {
  constructor() { images.push(this); }
  set src(v) { this._src = v; queueMicrotask(() => this.onload?.()); }
  get src() { return this._src; }
}

function setup({ thumbnails = { vtt: VTT_UP }, playing = true, reply = { ok: true, status: 200, text: async () => VTT } } = {}) {
  images = [];
  globalThis.Image = FakeImage;
  globalThis.fetch = vi.fn(async () => reply);
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 6000, configurable: true });
  let t = 30;
  Object.defineProperty(video, 'currentTime', { get: () => t, set: (x) => { t = x; }, configurable: true });
  Object.defineProperty(video, 'paused', { get: () => !playing, configurable: true });
  const src = { id: 'hubcloud-0', provider: 'hubcloud', label: 'HubCloud', thumbnails };
  const utils = render(<PlayerControls videoRef={{ current: video }} title="O.M" visible
    sources={[src]} currentSourceId="hubcloud-0" currentSource="hubcloud" />);
  const scrub = utils.container.querySelector('.pctl-scrub');
  scrub.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 28, right: 1000, bottom: 28 });
  scrub.setPointerCapture = () => {};
  scrub.releasePointerCapture = () => {};
  // jsdom has no PointerEvent (see syncBar.test.jsx): a plain Event with the
  // fields set by hand. React builds onPointerLeave from pointerout.
  const pointer = (type, clientX, pointerType = 'mouse') => {
    const ev = new Event(type, { bubbles: true });
    Object.assign(ev, { clientX, pointerId: 1, pointerType, button: 0, relatedTarget: type === 'pointerout' ? document.body : null });
    act(() => { scrub.dispatchEvent(ev); });
  };
  return { ...utils, video, scrub, pointer, time: () => t };
}

afterEach(() => { cleanup(); delete globalThis.fetch; });

describe('seek bar thumbnail preview', () => {
  it('fetches nothing before playback starts', async () => {
    setup({ playing: false });
    await act(async () => {});
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('after playback starts, hovering shows the sprite tile and the time', async () => {
    const { container, pointer } = setup();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(`/api/thumbs/vtt?u=${encodeURIComponent(VTT_UP)}`, expect.anything()));
    await waitFor(() => expect(images.length).toBe(1));
    await act(async () => {});
    pointer('pointermove', 500);                       // 3000 s
    const box = container.querySelector('.pctl-thumb');
    expect(box).toBeTruthy();
    expect(box.textContent).toBe('50:00');
    const tile = box.querySelector('.pctl-thumb-img');
    expect(tile).toBeTruthy();
    const k = 160 / 238;
    expect(tile.style.backgroundPosition).toBe(`-${(241 * k).toFixed(2)}px -${(135 * k).toFixed(2)}px`);
    expect(tile.style.backgroundImage).toContain('/api/thumbs/sprite?u=');
    pointer('pointerout', 500);
    expect(container.querySelector('.pctl-thumb')).toBeNull();
  });

  it('a row without thumbnails shows the time only and makes no request', async () => {
    const { container, pointer } = setup({ thumbnails: null });
    await act(async () => {});
    pointer('pointermove', 250);
    const box = container.querySelector('.pctl-thumb');
    expect(box.classList.contains('time-only')).toBe(true);
    expect(box.querySelector('.pctl-thumb-img')).toBeNull();
    expect(box.textContent).toBe('25:00');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('a failed VTT falls back to the time only', async () => {
    const { container, pointer } = setup({ reply: { ok: false, status: 403, text: async () => '' } });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(images.length).toBe(0);
    pointer('pointermove', 500);
    expect(container.querySelector('.pctl-thumb.time-only')).toBeTruthy();
  });

  it('touch: hover does nothing, a drag shows the preview and seeks once on release', async () => {
    const { container, pointer, time } = setup();
    await waitFor(() => expect(images.length).toBe(1));
    await act(async () => {});
    pointer('pointermove', 400, 'touch');
    expect(container.querySelector('.pctl-thumb')).toBeNull();
    pointer('pointerdown', 100, 'touch');
    pointer('pointermove', 200, 'touch');
    expect(container.querySelector('.pctl-thumb').textContent).toBe('20:00');
    expect(container.querySelector('.pctl-thumb-img')).toBeTruthy();
    expect(time()).toBe(30);
    pointer('pointerup', 200, 'touch');
    expect(time()).toBe(1200);
    expect(container.querySelector('.pctl-thumb')).toBeNull();
  });
});

// Borrowed thumbnails and a stable box (seekPreviewRules.js).
const REQ = 'movie/1322273/0/0';
function setupRows({ sources, currentSourceId = 'castletv-0', duration = 6000, image = FakeImage }) {
  images = [];
  globalThis.Image = image;
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, text: async () => VTT }));
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: duration, configurable: true });
  Object.defineProperty(video, 'currentTime', { get: () => 30, set: () => {}, configurable: true });
  Object.defineProperty(video, 'paused', { get: () => false, configurable: true });
  const props = { videoRef: { current: video }, title: 'O.M', visible: true, currentSourceId, currentSource: 'castletv', requestKey: REQ };
  const utils = render(<PlayerControls {...props} sources={sources} />);
  const scrub = utils.container.querySelector('.pctl-scrub');
  scrub.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 28, right: 1000, bottom: 28 });
  const hoverAt = (x) => {
    const ev = new Event('pointermove', { bubbles: true });
    Object.assign(ev, { clientX: x, pointerId: 1, pointerType: 'mouse', button: 0 });
    act(() => { scrub.dispatchEvent(ev); });
  };
  const rerender = (next) => utils.rerender(<PlayerControls {...props} sources={next} />);
  return { ...utils, hoverAt, rerender };
}
const castle = { id: 'castletv-0', provider: 'CastleTV', label: 'CastleTV', thumbnails: null, request: REQ };
const hub = { id: 'hubcloud-0', provider: 'hubcloud', label: 'HubCloud', thumbnails: { vtt: VTT_UP }, request: REQ };

describe('borrowed seek thumbnails', () => {
  it('a row loaded for another request (the last episode) is never borrowed', async () => {
    const { container, hoverAt } = setupRows({ sources: [castle, { ...hub, request: 'tv/1/1/1' }] });
    await act(async () => {});
    hoverAt(500);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(images.length).toBe(0);
    expect(container.querySelector('.pctl-thumb')?.dataset.picture).not.toBe('borrowed');
  });
  it('a row without thumbnails shows a same-title row\'s tile when the lengths match', async () => {
    const { container, hoverAt } = setupRows({ sources: [castle, hub] });
    await waitFor(() => expect(images.length).toBe(1));
    await act(async () => {});
    hoverAt(500);
    const box = container.querySelector('.pctl-thumb');
    expect(box.getAttribute('data-picture')).toBe('borrowed');
    expect(box.querySelector('.pctl-thumb-img').style.backgroundImage).toContain('/api/thumbs/sprite?u=');
  });

  it('a VTT more than 90 s off the film\'s length is refused: time only, no sprite', async () => {
    const { container, hoverAt } = setupRows({ sources: [castle, hub], duration: 6000 - 91 });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(images.length).toBe(0);
    hoverAt(500);
    expect(container.querySelector('.pctl-thumb.time-only')).toBeTruthy();
  });

  it('a late HubCloud row is picked up when it arrives', async () => {
    const { container, hoverAt, rerender } = setupRows({ sources: [castle] });
    await act(async () => {});
    expect(globalThis.fetch).not.toHaveBeenCalled();
    rerender([castle, hub]);
    await waitFor(() => expect(images.length).toBe(1));
    await act(async () => {});
    hoverAt(500);
    expect(container.querySelector('.pctl-thumb').getAttribute('data-picture')).toBe('borrowed');
  });

  it('the playing row\'s own thumbnails win over another row\'s', async () => {
    const own = { ...hub, id: 'hubcloud-1', thumbnails: { vtt: 'https://neopulse.vip/range/own.css' } };
    setupRows({ sources: [hub, own], currentSourceId: 'hubcloud-1' });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch.mock.calls[0][0]).toContain(encodeURIComponent('own.css'));
  });

  it('the box has its final size before the sprite lands (no 64 px to 160 px jump)', async () => {
    class SlowImage { set src(v) { this._src = v; images.push(this); } get src() { return this._src; } }
    const { container, hoverAt } = setupRows({ sources: [castle, hub], image: SlowImage });
    await waitFor(() => expect(images.length).toBe(1));
    await act(async () => {});
    hoverAt(500);
    const box = container.querySelector('.pctl-thumb');
    expect(box.classList.contains('time-only')).toBe(false);
    const ph = box.querySelector('.pctl-thumb-img.pending');
    expect(ph).toBeTruthy();
    expect(ph.style.width).toBe('160px');
    expect(ph.style.backgroundImage).toBe('');
  });
});

describe('a borrowed VTT is fetched once', () => {
  it('a new rounded film length re-checks the 90 s rule without fetching again', async () => {
    images = [];
    globalThis.Image = FakeImage;
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, text: async () => VTT }));
    const R = 'movie/1/0/0';
    const castle = { id: 'castletv-0', provider: 'CastleTV', thumbnails: null, request: R };
    const hub = { id: 'hubcloud-0', provider: 'hubcloud', thumbnails: { vtt: VTT_UP }, request: R };
    const rows = [castle, hub];
    const { result, rerender } = renderHook(({ d }) => useSeekThumbnails(castle, true, rows, d, R), { initialProps: { d: 6000 } });
    await waitFor(() => expect(result.current?.cues?.length).toBeGreaterThan(0));
    for (const d of [6001, 6030, 6089]) { rerender({ d }); await act(async () => {}); }
    expect(result.current?.cues?.length).toBeGreaterThan(0);
    rerender({ d: 6200 });                                 // more than 90 s off: refused
    await waitFor(() => expect(result.current?.failed).toBe(true));
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
