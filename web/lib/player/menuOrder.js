import { audioLanguageKey, sourceAudioLanguages, languageFromTrackName } from './languageSources';
import { heightOf } from './trackChoices';

const telugu = value => audioLanguageKey(languageFromTrackName(value) || value) === 'telugu';
export const menuLanguages = sources => [...new Set(sources.flatMap(sourceAudioLanguages))]
  .sort((a,b) => Number(telugu(b)) - Number(telugu(a)));
// A lengthSuspect row (server) is listed last, still pickable (APK Ranking.menuOrder).
export const orderMenuChoices = choices => [...choices].sort((a,b) =>
  Number(Boolean(a.source?.lengthSuspect)) - Number(Boolean(b.source?.lengthSuspect))
  || Number(Boolean(a.unsupported)) - Number(Boolean(b.unsupported))
  || Number(menuLanguages([b.source]).some(telugu)) - Number(menuLanguages([a.source]).some(telugu))
  || (heightOf(b.source) || b.height || 0) - (heightOf(a.source) || a.height || 0)
  || Number(Boolean(a.source?.progressive)) - Number(Boolean(b.source?.progressive)));

/** Keep truthful section headers; put the section containing Telugu first. */
export function orderAudioGroups(tracks,currentAudio) {
  const inside = t => t.kind === 'muxed' || t.kind === 'in-file' || t.id === currentAudio;
  const groups = [tracks.filter(inside),tracks.filter(t => !inside(t))]
    .sort((a,b) => Number(b.some(t => telugu(t.language || t.name))) - Number(a.some(t => telugu(t.language || t.name))));
  return groups.flatMap(rows => [...rows].sort((a,b) => Number(telugu(b.language || b.name)) - Number(telugu(a.language || a.name))));
}
