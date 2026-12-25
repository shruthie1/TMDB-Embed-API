'use client';
import { useEffect, useRef, useState } from 'react';
import { captureFrame, createFrameGrabber } from './frameGrab';
import { directReferrerPolicy } from './directRoute';
import {
  PREVIEW_CACHE, bucketOf, bucketSize, bufferAhead, canGrab, createFrameCache, grabAllowed, grabWaitMs,
} from './seekPreviewRules';

const GATE_RETRY_MS = 500;
const FREE_WINDOW_S = 2;

/**
 * Seek preview frames for the playing row (seekPreviewRules source 3).
 *
 * - Grabbed: direct rows only (canGrab), through a hidden hls.js on the row's
 *   lowest rendition (frameGrab.js), only while `want` is set (the bar is
 *   engaged), after the pointer rests PREVIEW_REST_MS (a TV step: at once),
 *   and only when grabAllowed says the main video can spare it.
 * - Free: while the main video plays, one picture per bucket is copied from
 *   it (no bytes), so rewinds have frames on every row.
 *
 * - At most one grab in flight and one grab start per GRAB_GAP_MS; the newest
 *   wanted position wins. Never in a hidden page.
 * - `allowHidden` false (a small TV): no hidden player; free frames still work.
 *
 * Off (`enabled` false: the row has its own thumbnails, or nothing started):
 * nothing loads. Row change and unmount destroy the hidden player and revoke
 * every blob URL.
 *
 * @returns {{ frameFor: (t: number) => string|null, bucket: (t: number) => number,
 *             lastFrame: string|null, pending: boolean, capable: boolean }}
 */
export function useFrameGrab({ row, videoRef, started, enabled = true, want = null, immediate = false, allowHidden = true }) {
  const [, setVersion] = useState(0);
  const bump = () => setVersion((n) => n + 1);
  const cacheRef = useRef(null);
  const grabberRef = useRef(null);      // Promise<grabber|null>
  const sizeRef = useRef(bucketSize(0));
  const waitingRef = useRef(false);
  const lastRef = useRef(null);
  const lastStartRef = useRef(null);   // when the last grab started (GRAB_GAP_MS)
  const inflightRef = useRef(null);    // Promise of the grab in flight
  const [pending, setPending] = useState(false);
  const [broken, setBroken] = useState(false);
  const capable = Boolean(enabled && allowHidden && canGrab(row) && !broken);
  const rowKey = row ? `${row.id}|${row.webDirectUrl || row.masterUrl || ''}` : '';

  // One cache and one hidden player per row; both go when the row changes.
  useEffect(() => {
    cacheRef.current = createFrameCache(PREVIEW_CACHE, (u) => { try { URL.revokeObjectURL(u); } catch { /* jsdom */ } });
    sizeRef.current = bucketSize(0);
    lastRef.current = null;
    setBroken(false);
    return () => {
      const g = grabberRef.current;
      grabberRef.current = null;
      g?.then((x) => x?.destroy());
      cacheRef.current?.clear();
      cacheRef.current = null;
      lastRef.current = null;
      inflightRef.current = null;
      lastStartRef.current = null;
    };
  }, [rowKey]);

  // The main video's state: waiting stops any grab at once.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return undefined;
    const onWait = () => { waitingRef.current = true; grabberRef.current?.then((g) => g?.stop()); };
    const onPlay = () => { waitingRef.current = false; };
    v.addEventListener('waiting', onWait);
    v.addEventListener('playing', onPlay);
    v.addEventListener('seeking', onWait);
    v.addEventListener('canplay', onPlay);
    return () => {
      v.removeEventListener('waiting', onWait);
      v.removeEventListener('playing', onPlay);
      v.removeEventListener('seeking', onWait);
      v.removeEventListener('canplay', onPlay);
    };
  }, [videoRef, rowKey]);

  // Free frames from the main video, one per bucket, while it plays.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !enabled || !started) return undefined;
    let busy = false;
    const onTime = () => {
      const cache = cacheRef.current;
      if (busy || !cache || v.paused || waitingRef.current) return;
      const b = bucketOf(v.currentTime, sizeRef.current);
      if (cache.has(b) || v.currentTime - b > FREE_WINDOW_S) return;
      busy = true;
      captureFrame(v).then((u) => {
        busy = false;
        if (!u) return;
        if (cacheRef.current !== cache) { URL.revokeObjectURL(u); return; }
        if (cache.has(b)) URL.revokeObjectURL(u); else { cache.set(b, u); bump(); }
      });
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [videoRef, enabled, started, rowKey]);

  // Grabs for the wanted position.
  const wantBucket = want == null ? null : bucketOf(want, sizeRef.current);
  useEffect(() => {
    if (!capable || !started || wantBucket == null) {
      setPending(false);
      if (wantBucket == null) grabberRef.current?.then((g) => g?.stop());
      return undefined;
    }
    const cache = cacheRef.current;
    if (!cache || cache.has(wantBucket)) { setPending(false); return undefined; }
    let live = true;
    let timer = null;
    let running = null;     // this effect's grabber while its grab is in flight
    setPending(true);
    const grabOne = async () => {
      if (!grabberRef.current) {
        grabberRef.current = createFrameGrabber({
          url: row.webDirectUrl,
          referrerPolicy: directReferrerPolicy(row, 'direct'),
          onSegment: (s) => { const n = bucketSize(s); if (n !== sizeRef.current) { sizeRef.current = n; cacheRef.current?.clear(); bump(); } },
        });
      }
      const g = await grabberRef.current;
      if (!live) return;
      if (!g) { setBroken(true); setPending(false); return; }
      running = g;
      const u = await g.grab(wantBucket);
      running = null;
      if (!u) {
        if (g.broken) { setBroken(true); }
        if (live) setPending(false);
        return;
      }
      if (cacheRef.current !== cache) { URL.revokeObjectURL(u); return; }
      cache.set(wantBucket, u);
      if (live) { setPending(false); bump(); }
    };
    const go = async () => {
      if (!live) return;
      // One grab in flight. A newer position stops the old grab (cleanup
      // below), so this wait is short and the newest wanted position goes.
      if (inflightRef.current) { await inflightRef.current; if (!live) return; }
      if (cache.has(wantBucket)) { setPending(false); bump(); return; }
      const wait = grabWaitMs(true, Date.now(), lastStartRef.current);
      if (wait > 0) { timer = setTimeout(go, wait); return; }
      const v = videoRef.current;
      const pageHidden = typeof document !== 'undefined' && document.hidden === true;
      const ok = v && grabAllowed({ started, pageHidden, waiting: waitingRef.current, aheadS: bufferAhead(v), remainingS: (v.duration || Infinity) - v.currentTime });
      if (!ok) { timer = setTimeout(go, GATE_RETRY_MS); return; }
      lastStartRef.current = Date.now();
      let done;
      const flight = new Promise((r) => { done = r; });
      inflightRef.current = flight;
      try { await grabOne(); } finally { if (inflightRef.current === flight) inflightRef.current = null; done(); }
    };
    timer = setTimeout(go, grabWaitMs(immediate, Date.now(), lastStartRef.current));
    return () => { live = false; clearTimeout(timer); running?.stop(); };
  }, [capable, started, wantBucket, rowKey, immediate]); // eslint-disable-line react-hooks/exhaustive-deps

  const frameFor = (t) => {
    const cache = cacheRef.current;
    if (!enabled || !cache || t == null) return null;
    const k = bucketOf(t, sizeRef.current);
    const u = cache.peek(k) || null;
    if (u) lastRef.current = k;
    return u;
  };
  return {
    frameFor,
    bucket: (t) => bucketOf(t, sizeRef.current),
    // The last frame shown, while it is still cached (an evicted blob is revoked).
    get lastFrame() { return lastRef.current == null ? null : cacheRef.current?.peek(lastRef.current) || null; },
    pending: capable && pending,
    capable,
  };
}
