/**
 * Subtitles come from our menu only. No other text track may load or paint.
 *
 * Owner report 2026-12-26: "I see subtitle being loaded from video even when
 * it is turned off in controls". Measured in headless Chrome on O.M 1384528,
 * HubCloud, subtitles Off: the master lists
 * `#EXT-X-MEDIA:TYPE=SUBTITLES,NAME="English",DEFAULT=YES,AUTOSELECT=YES`.
 * hls.js picks a DEFAULT=YES rendition by itself, fetches it and sets its track
 * to 'showing': textTracks = [subtitles:showing:English:cues=3284]. Our overlay
 * only silenced foreign tracks while one of OUR tracks was on, so with Off
 * nothing stopped it. Safari without MSE (native HLS) auto-selects the same
 * rendition.
 *
 * The master's renditions are never offered in our menu, so turning them off
 * loses no choice the viewer had.
 */

// A subtitle group no master uses: hls.js then selects no rendition at all.
export const NO_SUBTITLE_GROUP = 'chitram-no-hls-subtitles';

/**
 * hls.js config that selects no subtitle rendition on load.
 *
 * With a `subtitlePreference` set, hls.js stops auto-selecting DEFAULT=YES
 * tracks and picks only a match; a group id no master has matches nothing.
 * A `lang` preference would not do: hls.js prefix-matches languages, so an
 * empty LANGUAGE attribute matches any preference.
 */
export function withoutHlsSubtitles(config = {}) {
  return { ...config, subtitlePreference: { groupId: NO_SUBTITLE_GROUP } };
}

/**
 * Keep hls.js from showing or loading a rendition after start too: a level or
 * audio switch can re-select one. A selected track is switched straight back
 * off, and `subtitleDisplay` false means it never paints in the meantime.
 */
export function muteHlsSubtitles(hls, Events, wanted = () => -1) {
  try { hls.subtitleDisplay = false; } catch { /* older hls.js */ }
  // `wanted` is the index the viewer picked (videoSubs.js), -1 for none: the
  // only rendition allowed to stay selected. It is still not displayed by the
  // browser; our overlay paints it.
  const off = (_e, data) => {
    if (!data || data.id === -1) return;
    const keep = wanted();
    if (data.id !== keep && hls.subtitleTrack !== keep) hls.subtitleTrack = keep;
  };
  if (Events?.SUBTITLE_TRACK_SWITCH) hls.on(Events.SUBTITLE_TRACK_SWITCH, off);
}

/** Disable every text track except `keep` (our own <track>, or none). */
export function disableStrayTracks(textTracks, keep = null) {
  let n = 0;
  for (const t of textTracks || []) {
    if (t === keep || t.mode === 'disabled') continue;
    t.mode = 'disabled';
    n += 1;
  }
  return n;
}

/**
 * Our <track> element's TextTrack. hls.js and Safari add <track> elements of
 * their own, so ours is found by its marker, never as "the first track".
 */
export const OUR_TRACK_ATTR = 'data-chitram-sub';
export function ourTrack(video) {
  return video?.querySelector?.(`track[${OUR_TRACK_ATTR}]`)?.track || null;
}
