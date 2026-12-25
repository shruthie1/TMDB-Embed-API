/**
 * The video's own subtitle tracks in the subtitle menu (owner 2026-12-26:
 * never lose a subtitle).
 *
 * O.M 1384528 on HubCloud carries an English SUBTITLES rendition and the
 * catalogue has nothing for it, so the web menu said "No subtitles for this
 * title" while the APK offered "English". The APK lists the stream's own text
 * tracks right after Off, named `label ?: language name ?: "Subtitles"`, then
 * the files from outside the stream (PlayerVm.subtitleMenu). The web does the
 * same.
 *
 * Off stays the default: a video track is never chosen by itself, only by the
 * viewer. Nothing is fetched until then (strayTracks.js).
 */

export const VIDEO_PREFIX = 'video:';

export const isVideoId = (id) => typeof id === 'string' && id.startsWith(VIDEO_PREFIX);

/** A stable key for a video track: language and name survive a level or source change. */
export const videoKey = (lang, name) => `${String(lang || '').toLowerCase()}|${String(name || '')}`;

/** Menu entries for the video's tracks, in the stream's order. */
export function videoEntries(videoSubs = []) {
  return (Array.isArray(videoSubs) ? videoSubs : []).map((t) => ({
    id: `${VIDEO_PREFIX}${t.key}`,
    name: t.name || 'Subtitles',
    lang: t.lang || '',
    fromVideo: true,
    videoKey: t.key,
  }));
}

// ISO 639-2 to 639-1 for the languages the catalogue and the masters carry.
const TWO = {
  eng: 'en', tel: 'te', hin: 'hi', tam: 'ta', kan: 'kn', mal: 'ml', ben: 'bn',
  mar: 'mr', guj: 'gu', pan: 'pa', urd: 'ur', spa: 'es', fre: 'fr', fra: 'fr',
  ger: 'de', deu: 'de', ita: 'it', por: 'pt', pob: 'pt', rus: 'ru', ara: 'ar',
  jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', tur: 'tr', ind: 'id', may: 'ms',
  msa: 'ms', tha: 'th', vie: 'vi', dut: 'nl', nld: 'nl', swe: 'sv', dan: 'da',
  nor: 'no', fin: 'fi', pol: 'pl', ces: 'cs', cze: 'cs', ell: 'el', gre: 'el',
  heb: 'he', hun: 'hu', ron: 'ro', rum: 'ro', ukr: 'uk', per: 'fa', fas: 'fa',
  sin: 'si', hrv: 'hr', srp: 'sr', bul: 'bg',
};

/** 'en', 'eng', 'en-US' and 'ENG' all give 'en'. Empty for no language. */
export function langKey(code) {
  const base = String(code || '').trim().toLowerCase().split(/[-_]/)[0];
  if (!base) return '';
  return TWO[base] || base;
}

export const sameLanguage = (a, b) => Boolean(langKey(a)) && langKey(a) === langKey(b);

/**
 * A picked video track the new source does not carry: the closest catalogue
 * track in the same language (the catalogue is already ranked best first),
 * else Off. Never another video track, which the viewer did not pick.
 */
export function fallbackFor(lang, catalogue = []) {
  const same = (catalogue || []).find((t) => !t.fromVideo && sameLanguage(t.lang, lang));
  return same ? same.id : null;
}
