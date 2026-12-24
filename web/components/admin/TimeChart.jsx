'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { areaPath, axisTicks, chartModel, linePath, lonePoints, nearestIndex, niceMax, timeTicks } from '../../lib/adminChart';
import { fmtCount, fmtIST } from '../../lib/adminFormat';
import AdminIcon from './AdminIcon';
import { ErrorState, Skel } from './States';


/** Provider calls by outcome, the same order, words and colours on every page. */
export const OUTCOME_SERIES = [
  { key: 'ok', label: 'Found', tone: 'ok' },
  { key: 'empty', label: 'Empty', tone: 'muted' },
  { key: 'timeout', label: 'Timeout', tone: 'warn' },
  { key: 'error', label: 'Error', tone: 'bad' },
];
const PAD = { l: 44, r: 12, t: 10, b: 24 };
const TONES = ['accent', 'violet', 'ok', 'warn', 'bad', 'muted'];

/** Measure the container so the SVG draws at its real width (text never stretches). */
function useWidth(ref, fallback = 640) {
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => { const cw = Math.round(e.contentRect.width); if (cw > 0) setW(cw); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/**
 * Time series as a line, area or stacked bar chart. Hand-made SVG.
 *   points  [{ ts, [key]: number|null }]   null breaks the line, never zero
 *   series  [{ key, label, tone }]         tone: accent|violet|ok|warn|bad|muted
 *   variant 'line' | 'area' | 'bar' (bars stack the series)
 *   format  (v) => string for the axis, tooltip and table
 * Keyboard: Tab to the plot, Left/Right step, Home/End jump; the values are
 * announced. "Show table" gives the same numbers as a table.
 */
export default function TimeChart({
  title, description, points = [], series = [], variant = 'line', format = fmtCount, height = 200,
  loading = false, error = null, onRetry, emptyText = 'Not enough data in this range.', yMax,
}) {
  const wrap = useRef(null);
  const width = useWidth(wrap);
  const uid = useId();
  const [active, setActive] = useState(-1);
  const [asTable, setAsTable] = useState(false);
  const stacked = variant === 'bar';
  const m = useMemo(() => chartModel(points, series, { stacked }), [points, series, stacked]);
  const toned = series.map((s, i) => ({ ...s, tone: s.tone || TONES[i % TONES.length] }));

  const n = m.ts.length;
  const top = yMax ?? niceMax(m.max);
  const iw = Math.max(10, width - PAD.l - PAD.r);
  const ih = height - PAD.t - PAD.b;
  const t0 = m.ts[0] ?? 0;
  const t1 = m.ts[n - 1] ?? 1;
  const span = Math.max(1, t1 - t0);
  const slot = n > 0 ? iw / n : iw;
  const xi = (i) => (stacked ? PAD.l + slot * (i + 0.5) : PAD.l + (n > 1 ? ((m.ts[i] - t0) / span) * iw : iw / 2));
  const y = (v) => PAD.t + ih - (Math.max(0, v) / top) * ih;
  const base = PAD.t + ih;

  const fmtVal = (v) => (v == null ? 'no data' : format(v));
  const announce = active >= 0 && active < n
    ? `${fmtIST(m.ts[active])}: ${toned.map((s) => `${s.label} ${fmtVal(m.values[s.key][active])}`).join(', ')}`
    : '';

  const onKey = (e) => {
    if (!n) return;
    let i = active;
    if (e.key === 'ArrowRight') i = active < 0 ? 0 : Math.min(n - 1, active + 1);
    else if (e.key === 'ArrowLeft') i = active < 0 ? n - 1 : Math.max(0, active - 1);
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = n - 1;
    else if (e.key === 'Escape') i = -1;
    else return;
    e.preventDefault();
    setActive(i);
  };
  const onMove = (e) => {
    const svg = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - svg.left;
    if (stacked) setActive(Math.max(0, Math.min(n - 1, Math.floor((px - PAD.l) / slot))));
    else setActive(nearestIndex(m.ts, t0 + ((px - PAD.l) / iw) * span));
  };

  const head = (
    <header className="con-chart-head">
      <div>
        <h3 className="con-chart-title" id={`${uid}-t`}>{title}</h3>
        {description && <p className="con-chart-desc">{description}</p>}
      </div>
      <div className="con-chart-tools">
        <ul className="con-legend" aria-label="Series">
          {toned.map((s) => <li key={s.key}><i className={`con-swatch con-bg-${s.tone}`} aria-hidden="true" />{s.label}</li>)}
        </ul>
        {n > 1 && !loading && !error && (
          <button type="button" className="con-btn con-btn-ghost con-btn-sm" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
            <AdminIcon name={asTable ? 'analytics' : 'table'} size={14} />{asTable ? 'Show chart' : 'Show table'}
          </button>
        )}
      </div>
    </header>
  );

  let body;
  if (loading) {
    body = <div className="con-chart-box" style={{ height }} aria-busy="true" aria-label={`${title}: loading`}><Skel h={height - 8} /></div>;
  } else if (error) {
    body = <div className="con-chart-box con-chart-center" style={{ height }}><ErrorState title="Cannot load this chart." message={error} onRetry={onRetry} compact /></div>;
  } else if (n < 2 || !(m.max > 0)) {
    body = <div className="con-chart-box con-chart-center" style={{ height }}><p className="con-muted">{emptyText}</p></div>;
  } else if (asTable) {
    body = (
      <div className="con-chart-table" style={{ maxHeight: height + 40 }}>
        <table className="con-table con-table-compact" aria-label={title}>
          <thead><tr><th scope="col">Time</th>{toned.map((s) => <th scope="col" key={s.key} className="con-num">{s.label}</th>)}</tr></thead>
          <tbody>
            {m.ts.map((t, i) => (
              <tr key={t}><td>{fmtIST(t, { date: span > 86400000 })}</td>
                {toned.map((s) => <td key={s.key} className="con-num">{fmtVal(m.values[s.key][i])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  } else {
    const ticks = timeTicks(t0, t1, width < 480 ? 3 : 5);
    const tipLeft = active >= 0 ? xi(active) : 0;
    let acc = new Array(n).fill(0);
    body = (
      <div className="con-chart-box" style={{ height }}>
        <div className="con-plot" role="group" tabIndex={0} aria-roledescription="chart"
             aria-label={`${title}. Use the arrow keys to read each point.`} onKeyDown={onKey} onBlur={() => setActive(-1)}>
          <svg width={width} height={height} className="con-svg" onPointerMove={onMove} onPointerLeave={() => setActive(-1)} aria-hidden="true" focusable="false">
            {axisTicks(top, format, 4).map((v) => (
              <g key={v}>
                <line x1={PAD.l} x2={width - PAD.r} y1={y(v)} y2={y(v)} className="con-gridline" />
                <text x={PAD.l - 8} y={y(v) + 3.5} className="con-axis" textAnchor="end">{format(v)}</text>
              </g>
            ))}
            {ticks.map((tk, i) => (
              <text key={tk.t} x={stacked ? PAD.l + ((tk.t - t0) / span) * iw : PAD.l + ((tk.t - t0) / span) * iw} y={height - 6} className="con-axis"
                    textAnchor={i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}>{tk.label}</text>
            ))}
            {stacked ? toned.map((s) => {
              const rects = m.ts.map((t, i) => {
                const v = m.values[s.key][i] || 0;
                const y0 = acc[i];
                acc[i] += v;
                if (!v) return null;
                const bw = Math.max(1, slot * 0.72);
                return <rect key={t} className={`con-bar con-fill-${s.tone}`} x={xi(i) - bw / 2} width={bw} y={y(y0 + v)} height={Math.max(0.5, y(y0) - y(y0 + v))} rx={Math.min(2, bw / 4)} />;
              });
              return <g key={s.key}>{rects}</g>;
            }) : toned.map((s) => (
              <g key={s.key}>
                {variant === 'area' && <path d={areaPath(m.values[s.key], xi, y, base)} className={`con-area con-fill-${s.tone}`} />}
                <path d={linePath(m.values[s.key], xi, y)} className={`con-line con-stroke-${s.tone}`} fill="none" />
                {lonePoints(m.values[s.key]).map(([i, v]) => <circle key={i} cx={xi(i)} cy={y(v)} r={2.5} className={`con-fill-${s.tone}`} />)}
              </g>
            ))}
            {active >= 0 && (
              <g>
                <line x1={xi(active)} x2={xi(active)} y1={PAD.t} y2={base} className="con-cursor" />
                {!stacked && toned.map((s) => (m.values[s.key][active] == null ? null
                  : <circle key={s.key} cx={xi(active)} cy={y(m.values[s.key][active])} r="3.5" className={`con-dot con-fill-${s.tone}`} />))}
              </g>
            )}
          </svg>
          {active >= 0 && (
            <div className={`con-tip ${tipLeft > width * 0.6 ? 'con-tip-left' : ''}`} style={{ left: tipLeft }} aria-hidden="true">
              <p className="con-tip-time">{fmtIST(m.ts[active], { date: span > 86400000 })}</p>
              {toned.map((s) => (
                <p key={s.key} className="con-tip-row"><i className={`con-swatch con-bg-${s.tone}`} />{s.label}<b>{fmtVal(m.values[s.key][active])}</b></p>
              ))}
            </div>
          )}
          <p className="con-sr" aria-live="polite">{announce}</p>
        </div>
      </div>
    );
  }

  return (
    <figure className="con-chart" ref={wrap} aria-labelledby={`${uid}-t`}>
      {head}
      {body}
    </figure>
  );
}
