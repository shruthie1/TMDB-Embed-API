import { audioLanguageKey, sourceAudioLanguages, languageFromTrackName } from './languageSources';
import { heightOf } from './trackChoices';
import { liftOrder } from './weightedOrder';
import { rankExtraCost } from '../backend';

const telugu = value => audioLanguageKey(languageFromTrackName(value) || value) === 'telugu';
export const menuLanguages = sources => [...new Set(sources.flatMap(sourceAudioLanguages))]
  .sort((a,b) => Number(telugu(b)) - Number(telugu(a)));
// The menu sort's own keys before height: a row never crosses them.
const menuGroup = s => [s.lengthSuspect ? 1 : 0, s.unsupported ? 1 : 0, menuLanguages([s]).some(telugu) ? 'te' : 'other'].join('|');
// A lengthSuspect row (server) is listed last, still pickable (APK Ranking.menuOrder).
// Then the same lift as playback (rankSources): favourites and direct rows
// move up inside their group, so the menu and the play order agree.
export const orderMenuChoices = choices => liftOrder([...choices].sort((a,b) =>
  Number(Boolean(a.source?.lengthSuspect)) - Number(Boolean(b.source?.lengthSuspect))
  || Number(Boolean(a.unsupported)) - Number(Boolean(b.unsupported))
  || Number(menuLanguages([b.source]).some(telugu)) - Number(menuLanguages([a.source]).some(telugu))
  || (heightOf(b.source) || b.height || 0) - (heightOf(a.source) || a.height || 0)
  || Number(Boolean(a.source?.progressive)) - Number(Boolean(b.source?.progressive))),
{ sourceOf: c => c.source || {}, group: menuGroup, extra: rankExtraCost });

/** Keep truthful section headers; put the section containing Telugu first. */
export function orderAudioGroups(tracks,currentAudio) {
  const inside = t => t.kind === 'muxed' || t.kind === 'in-file' || t.id === currentAudio;
  const groups = [tracks.filter(inside),tracks.filter(t => !inside(t))]
    .sort((a,b) => Number(b.some(t => telugu(t.language || t.name))) - Number(a.some(t => telugu(t.language || t.name))));
  return groups.flatMap(rows => [...rows].sort((a,b) => Number(telugu(b.language || b.name)) - Number(telugu(a.language || a.name))));
}
