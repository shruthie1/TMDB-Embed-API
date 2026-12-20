'use client';
import { useEffect, useState } from 'react';
import { parseVtt, sheetSizes, thumbsVttUrl, withSheetSize } from './seekThumbs';

// A title has one sprite today (HubCloud O.M: 2400x2412, 1.57 MB). A provider
// with one sprite per hundred tiles stays bounded.
const MAX_SPRITES = 24;

/**
 * The playing row's seek thumbnails: { cues, sheets, loaded } or null.
 *
 * Lazy on purpose: nothing is requested until `enabled` (playback has started),
 * because the sprite can take ~17 s and must never compete with the first
 * frame. Each sprite is preloaded once into an Image kept alive here, so a
 * hover never waits on the network; until its sprite has loaded a cue shows
 * the time only. Any failure (403 after a server restart, upstream 302,
 * timeout) also leaves the time only: the preview is an extra, never a gate.
 */
export function useSeekThumbnails(source, enabled) {
  const url = thumbsVttUrl(source);
  const [track, setTrack] = useState(null);
  useEffect(() => {
    setTrack(null);
    if (!url || !enabled) return undefined;
    const ctl = new AbortController();
    const images = [];
    let live = true;
    (async () => {
      let res;
      try { res = await fetch(url, { signal: ctl.signal }); } catch { return; }
      if (!live || !res?.ok) return;
      const base = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
      const cues = parseVtt(await res.text(), new URL(url, base).href);
      if (!live || !cues.length) return;
      const sheets = sheetSizes(cues);
      setTrack({ cues, sheets, loaded: new Set() });
      for (const sprite of [...sheets.keys()].slice(0, MAX_SPRITES)) {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          if (live) setTrack((t) => (t ? { ...t, sheets: withSheetSize(t.sheets, sprite, img.naturalWidth, img.naturalHeight), loaded: new Set([...t.loaded, sprite]) } : t));
        };
        img.src = sprite;
        images.push(img);
      }
    })();
    return () => { live = false; ctl.abort(); images.length = 0; };
  }, [url, enabled]);
  return track;
}
