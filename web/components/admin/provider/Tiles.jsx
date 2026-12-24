'use client';
import { fmtCount, fmtPctValue } from '../../../lib/adminFormat';
import StatTile from '../StatTile';
import { hourly, ms, num, previousDay, successPct, successTone } from './model';

const LABELS = ['Calls', 'Success', 'Call p50', 'Call p95', 'Telugu rows', 'Breaker misses'];
const CMP = 'previous 24h';

/**
 * Six numbers for the last 24 hours (window24h). The change against the 24
 * hours before comes from the hourly 7d series, and only when that day had
 * calls; p50 and p95 cannot be summed across hours, so they show none.
 */
export default function Tiles({ d, points7d, step7d, loading }) {
  if (loading) {
    return (
      <div className="con-tiles con-pv-tiles" aria-busy="true">
        {LABELS.map((l) => <StatTile key={l} label={l} loading />)}
      </div>
    );
  }
  const w = d.window24h;
  const pts = d.timeseries;
  const cmp = previousDay(points7d, step7d);
  const pct = successPct(w);
  const tone = successTone(pct, w);
  const b = d.breaker;
  const calls = w ? w.calls : null;
  // No change line under a missing value: "No data" alone says it.
  const delta = (value, cur, prev, opts) => (points7d === undefined || value == null ? undefined : { current: cur, previous: cmp ? prev : null, ...opts });
  const pctOf = (s) => (s && s.calls ? (100 * s.ok) / s.calls : null);
  const breakerHint = b
    ? [b.open === true ? 'Breaker open' : b.open === false ? 'Breaker closed' : null,
       num(b.trips) != null ? `${fmtCount(num(b.trips))} trips` : null,
       num(b.throttles) != null ? `${fmtCount(num(b.throttles))} throttles` : null].filter(Boolean).join(' · ')
    : null;
  const outcomeHint = w && w.calls
    ? `${fmtCount(w.ok ?? 0)} ok · ${fmtCount(w.empty ?? 0)} empty · ${fmtCount(w.error ?? 0)} error · ${fmtCount(w.timeout ?? 0)} timeout`
    : null;

  return (
    <div className="con-tiles con-pv-tiles">
      <StatTile label="Calls" value={fmtCount(calls)} hint={outcomeHint}
                spark={hourly(pts, 'calls')} compareLabel={CMP}
                delta={delta(calls, cmp?.cur.calls, cmp?.prev.calls, { kind: 'count', better: 'none' })} />
      <StatTile label="Success" value={fmtPctValue(pct)} tone={tone?.tone} toneLabel={tone?.label}
                hint={calls === 0 ? 'No calls in 24h' : w ? `${fmtCount(w.ok ?? 0)} of ${fmtCount(calls)} calls ok` : null}
                spark={hourly(pts, 'ok', { rate: true })} compareLabel={CMP}
                delta={delta(pct, pctOf(cmp?.cur), pctOf(cmp?.prev), { kind: 'rate', better: 'up' })} />
      <StatTile label="Call p50" value={ms(w?.p50Ms)} hint={w?.p50Ms != null ? 'Half of calls answer faster' : null} />
      <StatTile label="Call p95" value={ms(w?.p95Ms)} hint={w?.p95Ms != null ? '95 of 100 calls answer faster' : null} />
      <StatTile label="Telugu rows" value={fmtCount(w?.teluguRows)}
                hint={w && w.streams != null ? `of ${fmtCount(w.streams)} rows found` : null}
                spark={hourly(pts, 'teluguRows')} compareLabel={CMP}
                delta={delta(w?.teluguRows, cmp?.cur.teluguRows, cmp?.prev.teluguRows, { kind: 'count', better: 'up' })} />
      <StatTile label="Breaker misses" value={b ? fmtCount(num(b.misses)) : null}
                tone={b && b.open === true ? 'bad' : undefined} toneLabel={b && b.open === true ? 'Open' : undefined}
                hint={breakerHint || null} />
    </div>
  );
}
