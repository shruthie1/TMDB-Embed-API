'use client';
import { useEffect, useRef, useState } from 'react';
import { AUTOFIT, BarMemory, BarTracker, NO_BARS, fitBox, lumaFromRgba, memoryKey, resolveFit, scanFrame, shouldSample, videoStyle } from './autoFit';

/**
 * Sure results per file (title, provider, row, frame size), so the next play
 * or a resume of the SAME file starts at full size. Still checked from the
 * first frame: a lit pixel inside the bar removes it and forgets it.
 */
const MEMORY_KEY = 'chitram.autofit.v1';
let memory = null;
function barMemory() {
  if (memory) return memory;
  let saved = [];
  try { saved = JSON.parse(window.localStorage.getItem(MEMORY_KEY) || '[]'); } catch { saved = []; }
  memory = new BarMemory(AUTOFIT.MEMORY_MAX, saved);
  return memory;
}
function saveMemory() {
  try { window.localStorage.setItem(MEMORY_KEY, JSON.stringify(memory.entries())); } catch { /* storage full or blocked: memory stays in this tab */ }
}
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Cost of each sample, for measuring (read in devtools as window.__autoFitStats
 * on localhost only). One sample = drawImage of the frame into a 64x64 canvas,
 * getImageData and scanFrame.
 */
const stats = { samples: 0, totalMs: 0, maxMs: 0, tainted: false, bars: NO_BARS };

/**
 * Sizes the <video> from the real picture for the chosen fit (autoFit.js).
 *
 * Watches the stage (the player box) and the frame size, so window resize,
 * rotation, fullscreen and a quality change recompute at once; samples the
 * frames for baked bars, and starts over on a new source. A tainted canvas
 * (cross-origin frames) stops sampling and keeps the plain frame fit.
 *
 * Returns { layout, style }: the fitBox result in stage pixels (null before
 * the frame size is known; the CSS fallback then shows the whole frame) and
 * the <video> inline style.
 */
export function useAutoFit({ videoRef, stageRef, fit, native = false, file = null }) {
  const [stage, setStage] = useState(null);
  const [frame, setFrame] = useState(null);
  const [bars, setBars] = useState(NO_BARS);
  const [grow, setGrow] = useState(false);
  const trackerRef = useRef(null);
  const lastBarsRef = useRef(NO_BARS);

  // Stage size and frame size.
  useEffect(() => {
    const video = videoRef.current, host = stageRef.current;
    if (!video || !host) return undefined;
    const readStage = () => {
      const w = host.clientWidth, h = host.clientHeight;
      setStage((s) => (s && s.w === w && s.h === h ? s : (w && h ? { w, h } : null)));
    };
    const readFrame = () => {
      const w = video.videoWidth, h = video.videoHeight;
      setFrame((f) => (f && f.w === w && f.h === h ? f : (w && h ? { w, h } : null)));
    };
    readStage(); readFrame();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(readStage) : null;
    ro?.observe(host);
    window.addEventListener('resize', readStage);
    document.addEventListener('fullscreenchange', readStage);
    const fevts = ['loadedmetadata', 'resize', 'emptied'];
    fevts.forEach((e) => video.addEventListener(e, readFrame));
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', readStage);
      document.removeEventListener('fullscreenchange', readStage);
      fevts.forEach((e) => video.removeEventListener(e, readFrame));
    };
  }, [videoRef, stageRef]);

  // Sample only when removing bars could change the size in this mode, on
  // this screen, for this frame shape (shouldSample).
  const active = Boolean(stage && frame) && shouldSample({ mode: fit, stageW: stage.w, stageH: stage.h, videoW: frame.w, videoH: frame.h });
  const [sourceGen, setSourceGen] = useState(0);
  // file = [title, provider, row]; the frame size completes the key.
  const fileKey = file && frame ? memoryKey(file[0], file[1], file[2], frame.w, frame.h) : null;

  // Growing to a crop is short and smooth (no motion when the viewer asks
  // for reduced motion); releasing a crop is instant.
  useEffect(() => {
    const prev = lastBarsRef.current;
    lastBarsRef.current = bars;
    if (bars.top + bars.left <= prev.top + prev.left || reducedMotion()) { setGrow(false); return undefined; }
    setGrow(true);
    const t = setTimeout(() => setGrow(false), AUTOFIT.GROW_MS + 50);
    return () => clearTimeout(t);
  }, [bars]);
  if (!trackerRef.current) trackerRef.current = new BarTracker();

  // A new source may be a different master: start over.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const restart = () => {
      trackerRef.current.reset(); stats.tainted = false; stats.bars = NO_BARS;
      setBars(NO_BARS); setSourceGen((g) => g + 1);
    };
    video.addEventListener('loadstart', restart);
    video.addEventListener('emptied', restart);
    return () => { video.removeEventListener('loadstart', restart); video.removeEventListener('emptied', restart); };
  }, [videoRef]);

  // Baked-bar sampling, while active.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || typeof document === 'undefined' || stats.tainted) return undefined;
    const tracker = trackerRef.current;
    let canvas = null, ctx = null, timer = null, dead = false;
    const G = AUTOFIT.GRID;
    const publish = () => {
      const b = tracker.bars;
      stats.bars = b;
      setBars((p) => (p.top === b.top && p.left === b.left ? p : b));
    };
    // Same file seen before: start from its sure result, checked from now on.
    if (fileKey && tracker.samples === 0 && !tracker.sure && !tracker.vetoed) {
      const m = barMemory().get(fileKey);
      if (m) { tracker.prime(m[0], m[1]); publish(); }
    }
    let remembered = false, forgotten = false;
    const remember = () => {
      if (!fileKey) return;
      if (tracker.vetoed && !forgotten) { forgotten = true; barMemory().drop(fileKey); saveMemory(); return; }
      const [pv, ph] = tracker.proven;
      if (!remembered && (pv || ph)) { remembered = true; barMemory().put(fileKey, [pv, ph]); saveMemory(); }
    };
    const onSeek = () => tracker.seek();
    video.addEventListener('seeking', onSeek);
    const sample = () => {
      if (dead || video.paused || document.hidden || video.readyState < 2 || !video.videoWidth) return;
      const t0 = performance.now();
      try {
        if (!canvas) {
          canvas = document.createElement('canvas');
          canvas.width = G; canvas.height = G;
          ctx = canvas.getContext('2d', { willReadFrequently: true });
        }
        if (!ctx) { dead = true; return; }
        ctx.drawImage(video, 0, 0, G, G);
        const rgba = ctx.getImageData(0, 0, G, G).data;
        tracker.push(scanFrame(lumaFromRgba(rgba, G * G)), video.currentTime, video.videoWidth / video.videoHeight);
      } catch {
        // Tainted canvas: frames are cross-origin. Keep the plain frame fit.
        dead = true; stats.tainted = true;
        return;
      }
      const ms = performance.now() - t0;
      stats.samples++; stats.totalMs += ms; stats.maxMs = Math.max(stats.maxMs, ms);
      publish();
      remember();
      if (stats.trace) {
        const a = tracker.vAxis, good = a.votes.filter((w) => w.k === a.minSeen);
        stats.trace.push([+video.currentTime.toFixed(1), a.minSeen, good.length, good.length ? +(good[good.length - 1].t - good[0].t).toFixed(1) : 0, tracker.sure ? 1 : 0]);
        if (stats.trace.length > 300) stats.trace.shift();
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      if (dead) return;
      const fast = !tracker.sure && tracker.samples < AUTOFIT.FAST_SAMPLES;
      timer = setTimeout(() => { sample(); schedule(); }, fast ? AUTOFIT.FAST_MS : AUTOFIT.SLOW_MS);
    };
    if (typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location?.hostname || '')) {
      window.__autoFitStats = stats;
      stats.trace = stats.trace || [];   // localhost only: [t, minSeen, votes, span, sure] per sample
    }
    stats.active = true;
    schedule();
    return () => { dead = true; stats.active = false; clearTimeout(timer); video.removeEventListener('seeking', onSeek); };
  }, [videoRef, active, sourceGen, fileKey]);

  if (!stage || !frame) return { layout: null, style: undefined, resolved: null, autoAs: null };
  // Native controls can crop the bars only with object-view-box; without it
  // the frame is fitted as it is, and the maths must say so.
  const canCrop = !native || (typeof CSS !== 'undefined' && CSS.supports?.('object-view-box', 'inset(0%)'));
  // Bars count only while they are being checked: with sampling off nothing would release a
  // crop, so bars found in Fill would keep cutting a full-frame scene after going back to Auto.
  const used = canCrop && active ? bars : NO_BARS;
  // 'auto' becomes 'width' or 'contain' here, re-decided on every resize,
  // rotation, frame or bars change (MAX_CROP rule).
  const size = { stageW: stage.w, stageH: stage.h, videoW: frame.w, videoH: frame.h, bars: used };
  const resolved = resolveFit({ mode: fit, ...size });
  // What Auto would do here, for its menu label, whatever fit is chosen now (as on the APK).
  const autoAs = resolveFit({ mode: 'auto', ...size });
  const layout = { bars: used, ...fitBox({ mode: resolved, ...size }) };
  const style = videoStyle(layout, { mode: resolved, native, stageH: stage.h });
  if (grow && !native && style) {
    const ms = `${AUTOFIT.GROW_MS}ms ease-out`;
    style.transition = `left ${ms}, top ${ms}, width ${ms}, height ${ms}`;
  }
  return { layout, style, resolved, autoAs };
}
