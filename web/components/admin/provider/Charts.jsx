'use client';
import { fmtDuration } from '../../../lib/adminFormat';
import { rangeLabel } from '../RangeControl';
import TimeChart, { OUTCOME_SERIES } from '../TimeChart';

const LATENCY = [{ key: 'p50Ms', label: 'p50', tone: 'accent' }, { key: 'p95Ms', label: 'p95', tone: 'violet' }];
const ROWS = [{ key: 'streams', label: 'All rows', tone: 'accent' }, { key: 'teluguRows', label: 'Telugu rows', tone: 'ok' }];
const STEP = { '1h': 'per minute', '24h': 'per 5 minutes', '7d': 'per hour', '30d': 'per 6 hours' };
const fmtLatency = (v) => fmtDuration(v) || '0';

/** Calls by outcome, latency and rows over the range in the header. */
export default function Charts({ range, points, loading, error, onRetry, emptyText }) {
  const desc = `${rangeLabel(range)}, ${STEP[range] || ''}`.replace(/, $/, '');
  const common = { points: points || [], loading, error, onRetry, ...(emptyText ? { emptyText } : {}) };
  return (
    <div className="con-pv-charts">
      <div className="con-pv-wide">
        <TimeChart title="Calls by outcome" description={desc} variant="bar" series={OUTCOME_SERIES} {...common} />
      </div>
      <TimeChart title="Latency" description={`${desc}. Empty spans had no calls.`} series={LATENCY} format={fmtLatency} {...common} />
      <TimeChart title="Rows found" description={desc} variant="area" series={ROWS} {...common} />
    </div>
  );
}
