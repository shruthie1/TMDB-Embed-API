'use client';
import { changeVs } from '../../lib/adminFormat';
import { sparkPath } from '../../lib/adminChart';
import AdminIcon from './AdminIcon';
import { Skel } from './States';

const SPARK_W = 96;
const SPARK_H = 28;

/** A small trend line. Decorative: the tile's numbers carry the meaning. */
export function Sparkline({ values = [], tone = 'accent' }) {
  const d = sparkPath(values, SPARK_W, SPARK_H);
  return (
    <svg className={`con-spark con-stroke-${tone}`} width={SPARK_W} height={SPARK_H} viewBox={`-1 -2 ${SPARK_W + 2} ${SPARK_H + 4}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {d && <path d={d} fill="none" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

/**
 * One number with its context.
 *   label        short, plain ("Plays", "Startup p95")
 *   value        the formatted string; null shows "No data"
 *   delta        { current, previous, kind: count|rate|ms, better: up|down|none }
 *                previous null shows "No earlier data", never a made-up change
 *   compareLabel "previous 24h": the period the change is against
 *   spark        numbers for the sparkline (oldest first)
 *   tone         ok|warn|bad on the value itself, with `toneLabel` text
 *   href         makes the tile a link to the detail
 * loading and error keep the tile's size.
 */
export default function StatTile({
  label, value, hint, delta, compareLabel = 'previous period', spark, tone, toneLabel, href,
  loading = false, error = null, testId,
}) {
  const body = (() => {
    if (loading) {
      return (
        <div className="con-tile-body" aria-busy="true" aria-label={`${label}: loading`}>
          <Skel w="55%" h={28} />
          <Skel w="70%" h={12} />
        </div>
      );
    }
    if (error) {
      return (
        <div className="con-tile-body">
          <p className="con-tile-error">
            <AdminIcon name="bad" size={14} />
            <span className="con-tile-error-text">
              <span>Cannot load.</span>
              {error && <span className="con-tile-error-code">{String(error)}</span>}
            </span>
          </p>
        </div>
      );
    }
    const ch = delta ? changeVs(delta.current, delta.previous, delta) : null;
    return (
      <div className="con-tile-body">
        <p className={`con-tile-value ${value == null ? 'con-tile-none' : ''} ${tone ? `con-text-${tone}` : ''}`} data-testid={testId}>
          {value == null ? 'No data' : value}
          {tone && toneLabel && <span className="con-tile-tonelabel"><AdminIcon name={tone} size={12} strokeWidth={2} />{toneLabel}</span>}
        </p>
        {delta && (
          ch ? (
            <p className="con-delta" data-tone={ch.tone} data-dir={ch.dir}>
              <AdminIcon name={ch.dir} size={12} strokeWidth={2.25} />
              <span className="con-delta-v">{ch.text}</span>
              <span className="con-delta-k">vs {compareLabel}</span>
            </p>
          ) : <p className="con-delta" data-tone="neutral">No earlier data</p>
        )}
        {hint && <p className="con-tile-hint">{hint}</p>}
      </div>
    );
  })();

  const inner = (
    <>
      <div className="con-tile-top">
        <span className="con-tile-label">{label}</span>
        {spark && spark.length > 1 && !loading && !error && <Sparkline values={spark} tone={tone || 'accent'} />}
      </div>
      {body}
    </>
  );
  return href
    ? <a className="con-tile con-tile-link" href={href}>{inner}</a>
    : <div className="con-tile">{inner}</div>;
}
