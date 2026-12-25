// Seek preview frames made on the device (seekPreviewRules.js, source 3).
//
// A hidden, muted <video> with its own hls.js on the playing row's DIRECT url
// and lowest rendition. It loads nothing until asked: grab(t) loads the one
// segment holding t, seeks there, draws the frame into a small canvas and
// stops loading again. The frame becomes a JPEG blob URL the caller owns.
//
// MSE video is never tainted, so drawImage + toBlob work for any CDN the
// player can fetch. Native HLS (Safari without MSE) would taint the canvas,
// so this needs hls.js and returns null without it.

import { withoutHlsSubtitles } from './strayTracks';

/** Frame width in px: sharp for the 240 px TV box at DPR 1 and 160 px at DPR 2. */
export const FRAME_W = 320;
const GRAB_TIMEOUT_MS = 8000;

/** Draw `video`'s current picture `w` px wide; resolves a blob URL or null (tainted, empty, no canvas). */
export function captureFrame(video, w = FRAME_W) {
  return new Promise((resolve) => {
    try {
      const vw = video?.videoWidth, vh = video?.videoHeight;
      if (!(vw > 0 && vh > 0) || typeof document === 'undefined') { resolve(null); return; }
      const c = document.createElement('canvas');
      c.width = w; c.height = Math.max(1, Math.round(w * (vh / vw)));
      const ctx = c.getContext('2d');
      if (!ctx) { resolve(null); return; }
      ctx.drawImage(video, 0, 0, c.width, c.height);
      c.toBlob((b) => resolve(b ? URL.createObjectURL(b) : null), 'image/jpeg', 0.72);
    } catch { resolve(null); }   // SecurityError: a tainted (cross-origin) picture
  });
}

function once(target, names, ms, aborted = null) {
  return new Promise((resolve) => {
    let timer = null;
    let over = false;
    function on(e) { done(e.type); }
    function done(v) { if (over) return; over = true; clearTimeout(timer); for (const n of names) target.removeEventListener(n, on); resolve(v); }
    timer = setTimeout(() => done('timeout'), ms);
    for (const n of names) target.addEventListener(n, on);
    aborted?.then(() => done('stopped'));
  });
}

/**
 * @param {{ url: string, referrerPolicy?: string|null, onSegment?: (seconds: number) => void }} opts
 * @returns {Promise<null | { grab: (t: number) => Promise<string|null>, stop: () => void, destroy: () => void, readonly broken: boolean }>}
 */
export async function createFrameGrabber({ url, referrerPolicy = null, onSegment } = {}) {
  if (!url || typeof document === 'undefined') return null;
  let mod;
  try { mod = await import('hls.js'); } catch { return null; }
  const Hls = mod.default || mod;
  if (!Hls?.isSupported?.()) return null;
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const fetchCfg = referrerPolicy && Hls.FetchLoader ? {
    loader: Hls.FetchLoader,
    fetchSetup: (context, init) => new self.Request(context.url, { ...init, referrerPolicy }),
  } : {};
  // A preview never needs the master's subtitles: do not fetch them.
  const hls = new Hls(withoutHlsSubtitles({
    autoStartLoad: false, startLevel: 0, capLevelToPlayerSize: false,
    // About one segment: enough to decode one picture, never a second stream.
    maxBufferLength: 2, maxMaxBufferLength: 4, maxBufferSize: 4 * 1024 * 1024, backBufferLength: 0,
    startFragPrefetch: false, testBandwidth: false, enableWorker: false,
    fragLoadingMaxRetry: 1, manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 1,
    ...fetchCfg,
  }));
  let broken = false;
  let destroyed = false;
  let token = 0;
  let cancelWait = null;   // ends the grab in flight (newer grab, stop, destroy)
  const ready = new Promise((resolve) => {
    hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
      // The lowest rendition: fewest bytes for a 320 px picture.
      const levels = data?.levels || hls.levels || [];
      let low = 0;
      levels.forEach((l, i) => { if ((l.bitrate || 0) < (levels[low].bitrate || 0)) low = i; });
      // Setting the level also turns ABR off (autoLevelEnabled is read-only).
      try { if (levels.length > 1) hls.currentLevel = low; } catch { /* one level */ }
      resolve(true);
    });
    hls.on(Hls.Events.ERROR, (_e, data) => { if (data?.fatal) { broken = true; resolve(false); } });
  });
  hls.on(Hls.Events.LEVEL_LOADED, (_e, data) => {
    const frags = data?.details?.fragments || [];
    if (frags.length) onSegment?.((data.details.totalduration || 0) / frags.length);
  });
  hls.attachMedia(video);
  hls.loadSource(url);

  const api = {
    get broken() { return broken; },
    async grab(t) {
      const my = ++token;
      // A newer grab, stop() or destroy() ends this one now, not at its timeout.
      cancelWait?.();
      let abort;
      const aborted = new Promise((r) => { abort = r; });
      cancelWait = abort;
      if (broken || destroyed) return null;
      if (!(await Promise.race([ready, aborted.then(() => false)])) || my !== token || destroyed) return null;
      hls.startLoad(t);
      video.currentTime = t;
      const ev = await once(video, ['seeked', 'error'], GRAB_TIMEOUT_MS, aborted);
      if (my !== token || destroyed) return null;
      if (ev !== 'seeked') { hls.stopLoad(); if (ev === 'error') broken = true; return null; }
      if (video.readyState < 2) {
        const r = await once(video, ['loadeddata', 'canplay'], GRAB_TIMEOUT_MS, aborted);
        if (my !== token || destroyed || r === 'timeout') return null;
      }
      hls.stopLoad();
      const frame = await captureFrame(video);
      if (!frame) broken = true;            // a tainted picture will not untaint
      if (my !== token || destroyed) { if (frame) URL.revokeObjectURL(frame); return null; }
      return frame;
    },
    /** Supersede any grab in flight and stop loading. */
    stop() { token++; cancelWait?.(); try { hls.stopLoad(); } catch { /* destroyed */ } },
    destroy() {
      if (destroyed) return;
      destroyed = true; token++; cancelWait?.();
      try { hls.destroy(); } catch { /* already gone */ }
      video.removeAttribute('src');
      try { video.load(); } catch { /* jsdom */ }
    },
  };
  return api;
}
