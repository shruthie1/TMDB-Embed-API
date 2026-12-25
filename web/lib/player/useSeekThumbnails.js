'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { parseVtt, sheetSizes, thumbsVttUrl, withSheetSize } from './seekThumbs';
import { thumbCandidates, vttMatches } from './seekPreviewRules';

// A title has one sprite today (HubCloud O.M: 2400x2412, 1.57 MB). A provider
// with one sprite per hundred tiles stays bounded.
const MAX_SPRITES = 24;

/**
 * The seek thumbnails for the playing row: { cues, sheets, loaded, own }, null
 * while loading or with none, or { failed: true, cues: [] } when every one failed.
 *
 * The row's own thumbnails win. A row without them borrows another row's of
 * the same title and episode (seekPreviewRules thumbCandidates), but only when
 * that VTT's length matches the film (vttMatches, THUMB_MATCH_S): another cut
 * is refused. A HubCloud row that arrives late is picked up then.
 *
 * Lazy on purpose: nothing is requested until `enabled` (playback has started),
 * because a sprite can take over 60 s and must never compete with the first
 * frame. Each sprite is preloaded once into an Image kept alive here, in the
 * background; until it has loaded, a cue shows a grabbed frame or the time.
 * Any failure (403, upstream 302, timeout) also leaves the time only: the
 * preview is an extra, never a gate.
 *
 * `durationS` is the player's own duration: rows often carry none. `request`
 * is the playing title/season/episode: only rows labelled with it lend theirs.
 */
export function useSeekThumbnails(source, enabled, rows = null, durationS = 0, request = null) {
  const candidates = useMemo(() => thumbCandidates(source, rows, request), [source, rows, request]);
  // Re-run only when the candidate VTTs change (a late row), not per render.
  const key = candidates.map((c) => `${c.own ? 'own' : 'b'}:${c.row.thumbnails.vtt}`).join('|');
  const ownUrl = candidates[0]?.own ? thumbsVttUrl(candidates[0].row) : null;
  // Own thumbnails need no length check, so they do not wait on (or re-run for) it.
  const durKey = !ownUrl && durationS > 0 ? Math.round(durationS) : 0;
  const hasDur = durKey > 0;
  // Parsed VTTs by URL for this hook's life: a new length (or a late row)
  // re-checks the 90 s rule on what was fetched; it never fetches again.
  const vttCache = useRef(new Map());
  const [fetched, setFetched] = useState(null);   // [{ c, url, cues }] in candidate order
  useEffect(() => {
    setFetched(null);
    if (!key || !enabled) return undefined;
    // A borrowed VTT is checked against the film's length, so wait for it.
    if (!ownUrl && !hasDur) return undefined;
    const ctl = new AbortController();
    let live = true;
    (async () => {
      const base = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
      const list = [];
      for (const c of candidates) {
        const url = thumbsVttUrl(c.row);
        let cues = vttCache.current.get(url);
        if (!cues) {
          let res;
          try { res = await fetch(url, { signal: ctl.signal }); } catch { if (!live) return; continue; }
          if (!live) return;
          if (!res?.ok) continue;
          cues = parseVtt(await res.text(), new URL(url, base).href);
          if (!live) return;
          vttCache.current.set(url, cues);
        }
        list.push({ c, url, cues });
        if (c.own) break;   // own thumbnails always win
      }
      if (live) setFetched(list);
    })();
    return () => { live = false; ctl.abort(); };
  }, [key, enabled, ownUrl, hasDur]); // eslint-disable-line react-hooks/exhaustive-deps

  // The first VTT that fits: own, or borrowed within THUMB_MATCH_S of the film.
  const pick = useMemo(() => {
    if (!fetched) return null;
    return fetched.find((x) => x.cues.length && (x.c.own || vttMatches(x.cues, durKey))) || 'failed';
  }, [fetched, durKey]);
  const pickKey = pick == null ? '' : pick === 'failed' ? 'failed' : `${pick.c.own ? 'own' : 'b'}:${pick.url}`;

  const [track, setTrack] = useState(null);
  useEffect(() => {
    setTrack(null);
    if (!pickKey) return undefined;
    // Every candidate failed or was refused: say so, so the box stops
    // holding room for a picture that will not come.
    if (pick === 'failed') { setTrack({ failed: true, cues: [], sheets: new Map(), loaded: new Set(), own: false }); return undefined; }
    let live = true;
    const images = [];
    const { cues } = pick;
    const sheets = sheetSizes(cues);
    setTrack({ cues, sheets, loaded: new Set(), own: pick.c.own });
    for (const sprite of [...sheets.keys()].slice(0, MAX_SPRITES)) {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (live) setTrack((t) => (t ? { ...t, sheets: withSheetSize(t.sheets, sprite, img.naturalWidth, img.naturalHeight), loaded: new Set([...t.loaded, sprite]) } : t));
      };
      img.src = sprite;
      images.push(img);
    }
    return () => {
      live = false;
      // Stop sprite downloads still in flight.
      for (const img of images) { img.onload = null; img.removeAttribute?.('src'); }
      images.length = 0;
    };
  }, [pickKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return track;
}
