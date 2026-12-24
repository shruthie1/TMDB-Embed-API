'use client';
import { fmtCount, fmtPctValue } from '../../../lib/adminFormat';
import StatTile from '../StatTile';
import { LIST_MAX, failTone, toPct } from './playsModel';

const LABELS = ['Telugu share', 'Plays', 'Played', 'Failed', 'Play fail rate', 'Titles'];

/**
 * Six tiles. No change arrows: the server has no previous-period numbers for
 * plays (docs/admin-redesign.md, wished fields), so none are made up.
 */
export default function PlaysTiles({ data, loading }) {
  if (loading || !data) {
    return <div className="con-tiles">{LABELS.map((l) => <StatTile key={l} label={l} loading />)}</div>;
  }
  const t = data.totals;
  const tone = failTone(t.failRate);
  const known = t.teluguPlays != null && t.knownLangPlays != null;
  const teluguHint = !known ? 'Played sessions with Telugu audio'
    : t.knownLangPlays === 0 ? 'No played session with a known language'
      : `${fmtCount(t.teluguPlays)} of ${fmtCount(t.knownLangPlays)} played with a known language`;
  // Distinct titles: exact while both lists are under their cap, else a floor.
  const keys = new Set([...data.top, ...data.recent].map((x) => x.key));
  const capped = data.top.length >= LIST_MAX || data.recent.length >= LIST_MAX;
  return (
    <div className="con-tiles">
      <StatTile label="Telugu share" testId="plays-telugu-share" value={fmtPctValue(toPct(t.teluguShare))}
                hint={teluguHint} />
      <StatTile label="Plays" testId="plays-total" value={fmtCount(t.plays)} hint="Sessions started" />
      <StatTile label="Played" testId="plays-ok" value={fmtCount(t.ok)} hint="A source played" />
      <StatTile label="Failed" testId="plays-fails" value={fmtCount(t.fails)} hint="No source played" />
      <StatTile label="Play fail rate" testId="plays-fail-rate" value={fmtPctValue(toPct(t.failRate))}
                tone={tone && tone.tone !== 'ok' ? tone.tone : undefined} toneLabel={tone && tone.tone !== 'ok' ? tone.label : undefined} hint="Raised over 5%, high over 20%" />
      <StatTile label="Titles" testId="plays-titles" value={!data.listsKnown ? null : capped ? `${keys.size}+` : fmtCount(keys.size)}
                hint={capped ? `At least. Each list keeps ${LIST_MAX}.` : 'Different titles played'} />
    </div>
  );
}
