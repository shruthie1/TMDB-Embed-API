'use client';
import { useMemo, useRef } from 'react';
import { useUrlState } from '../../lib/adminUrlState';

const LONG = { '1h': 'Last hour', '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days' };
export const rangeLabel = (r) => LONG[r] || r;
export const previousLabel = (r) => `previous ${r}`;

/**
 * Segmented time range, stored in ?range=. A radio group: Tab lands on the
 * chosen range, Left/Right move and choose (the WAI-ARIA radio pattern).
 */
export default function RangeControl({ ranges, defaultRange = ranges[0] }) {
  const key = ranges.join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const schema = useMemo(() => ({ range: { type: 'enum', values: ranges, default: defaultRange } }), [key, defaultRange]);
  const [state, set] = useUrlState(schema);
  const refs = useRef([]);
  const pick = (i) => { set({ range: ranges[i] }); refs.current[i]?.focus(); };
  const onKey = (e, i) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    pick((i + d + ranges.length) % ranges.length);
  };
  return (
    <div className="con-seg" role="radiogroup" aria-label="Time range">
      {ranges.map((r, i) => {
        const on = state.range === r;
        return (
          <button key={r} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={on}
                  tabIndex={on ? 0 : -1} className={`con-seg-btn ${on ? 'con-seg-on' : ''}`} title={rangeLabel(r)}
                  onClick={() => pick(i)} onKeyDown={(e) => onKey(e, i)}>{r}</button>
        );
      })}
    </div>
  );
}
