'use client';
import { fmtCount, fmtDuration, fmtPctValue } from '../../../lib/adminFormat';
import { failTone, successTone } from '../../../lib/adminStatus';
import StatTile from '../StatTile';
import { isPending, latencyCompare, playFacts, successCompare, totals24h } from './model';

const CMP = 'previous 24h';

/**
 * Six 24 h numbers. Plays come from /plays (UTC days), provider numbers from
 * window24h and the 7 d series. A change is shown only when the earlier day
 * exists in kept history.
 */
export default function OverviewTiles({ overview, overviewError, plays, ts7d, now }) {
  const pf = playFacts(plays.data);
  const playsLoading = isPending(plays);
  const playsError = !plays.data && plays.error ? plays.error : null;
  const playsKept = pf ? pf.persistent : true;
  const playsHint = (text) => (playsKept ? text : 'Play counts are not kept on this store.');

  const tot = totals24h(overview?.providers);
  const provLoading = !overview && !overviewError;
  const provError = !overview && overviewError ? overviewError : null;
  const kept = overview?.history?.persistent !== false;
  const sc = kept ? successCompare(ts7d.data, now) : null;
  const lc = kept ? latencyCompare(ts7d.data, now) : null;
  const tsLoading = isPending(ts7d);

  const rate = tot?.rate ?? null;
  const rTone = successTone(rate, tot);
  const fTone = failTone(pf?.failRate ?? null);
  const p95Hint = lc && lc.current != null ? 'Median hour, all providers' : 'No calls in the last 24 hours';

  return (
    <section className="con-tiles con-ov-tiles" aria-label="Last 24 hours">
      <StatTile label="Plays" testId="ov-plays" href="/admin/plays" loading={playsLoading} error={playsError}
                value={pf && playsKept ? fmtCount(pf.plays) : null}
                hint={playsHint(pf && pf.plays != null ? `${fmtCount(pf.ok ?? 0)} played, ${fmtCount(pf.fails ?? 0)} failed. UTC today and yesterday.` : 'UTC today and yesterday.')} />
      <StatTile label="Play fail rate" testId="ov-fail" href="/admin/plays" loading={playsLoading} error={playsError}
                value={pf && playsKept ? fmtPctValue(pf.failPct) : null}
                tone={fTone && fTone.tone !== 'ok' ? fTone.tone : undefined} toneLabel={fTone && fTone.tone !== 'ok' ? fTone.label : undefined}
                hint={playsHint(pf && pf.failPct != null ? `${fmtCount(pf.fails)} of ${fmtCount(pf.plays)} plays failed.` : 'No plays yet.')} />
      <StatTile label="Provider success" testId="ov-success" href="#ov-providers" loading={provLoading} error={provError}
                value={fmtPctValue(rate)} tone={rTone && rTone.tone !== 'ok' ? rTone.tone : undefined} toneLabel={rTone && rTone.tone !== 'ok' ? rTone.label : undefined}
                delta={tsLoading || !sc ? undefined : { current: rate, previous: sc.previous, kind: 'rate', better: 'up' }} compareLabel={CMP}
                spark={sc?.spark} hint={tot ? (tot.calls ? `${fmtCount(tot.ok)} of ${fmtCount(tot.calls)} calls found streams.` : 'No provider calls.') : null} />
      <StatTile label="Provider calls" testId="ov-calls" href="#ov-calls" loading={provLoading} error={provError}
                value={tot ? fmtCount(tot.calls) : null}
                delta={tsLoading || !sc ? undefined : { current: tot?.calls ?? null, previous: sc.callsPrevious, kind: 'count', better: 'none' }} compareLabel={CMP}
                spark={sc?.callSpark} hint={tot ? `${fmtCount(tot.error)} errors, ${fmtCount(tot.timeout)} timeouts.` : null} />
      <StatTile label="Call p95" testId="ov-p95" href="#ov-calls" loading={tsLoading} error={!ts7d.data && ts7d.error ? ts7d.error : null}
                value={lc ? fmtDuration(lc.current) : null}
                delta={lc ? { current: lc.current, previous: lc.previous, kind: 'ms', better: 'down' } : undefined} compareLabel={CMP}
                spark={lc?.spark} hint={kept ? p95Hint : 'History is not kept, so no p95.'} />
      <StatTile label="Telugu share" testId="ov-telugu" href="/admin/plays" loading={playsLoading} error={playsError}
                value={pf && playsKept ? fmtPctValue(pf.teluguPct) : null}
                hint={playsHint(pf && pf.knownLangPlays ? `${fmtCount(pf.teluguPlays ?? 0)} of ${fmtCount(pf.knownLangPlays)} plays with a known language.` : 'No plays with a known audio language.')} />
    </section>
  );
}
