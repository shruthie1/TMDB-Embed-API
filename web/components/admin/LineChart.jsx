import { toMs } from '../../lib/adminStatus';

/**
 * A small inline-SVG line chart. No chart library is in the web deps, and
 * these charts are a few hundred points at most, so SVG paths are enough.
 *
 * series: [{ key, label, color }]; points: [{ ts, [key]: number }].
 */
const W = 640;
const H = 160;
const PAD = { l: 44, r: 8, t: 8, b: 20 };

function clock(ms, spanMs) {
  const d = new Date(ms);
  if (spanMs > 2 * 86400000) return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export default function LineChart({ title, series, points = [], format = (v) => String(Math.round(v)) }) {
  const pts = points
    .map(p => ({ ...p, _t: toMs(p.ts) }))
    .filter(p => p._t != null)
    .sort((a, b) => a._t - b._t);
  const t0 = pts[0]?._t ?? 0;
  const t1 = pts[pts.length - 1]?._t ?? 1;
  const span = Math.max(1, t1 - t0);
  const max = Math.max(1, ...pts.flatMap(p => series.map(s => Number(p[s.key]) || 0)));
  const x = (t) => PAD.l + ((t - t0) / span) * (W - PAD.l - PAD.r);
  const y = (v) => H - PAD.b - ((Number(v) || 0) / max) * (H - PAD.t - PAD.b);

  return (
    <figure className="ops-chart">
      <figcaption className="ops-chart-head">
        <span className="ops-chart-title">{title}</span>
        <span className="ops-legend">
          {series.map(s => (
            <span key={s.key} className="ops-legend-item">
              <i style={{ background: s.color }} aria-hidden="true" />{s.label}
            </span>
          ))}
        </span>
      </figcaption>
      {pts.length < 2 ? (
        <p className="st-none ops-chart-empty">Not enough data in this range.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="ops-svg" role="img"
             aria-label={`${title}: ${series.map(s => s.label).join(', ')}`}>
          {[0, 0.5, 1].map(f => (
            <g key={f}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(max * f)} y2={y(max * f)} className="ops-grid" />
              <text x={PAD.l - 6} y={y(max * f) + 3} className="ops-axis" textAnchor="end">{format(max * f)}</text>
            </g>
          ))}
          <text x={PAD.l} y={H - 4} className="ops-axis">{clock(t0, span)}</text>
          <text x={W - PAD.r} y={H - 4} className="ops-axis" textAnchor="end">{clock(t1, span)}</text>
          {series.map(s => (
            <polyline key={s.key} fill="none" stroke={s.color} strokeWidth="1.5"
                      strokeLinejoin="round" vectorEffect="non-scaling-stroke"
                      points={pts.map(p => `${x(p._t).toFixed(1)},${y(p[s.key]).toFixed(1)}`).join(' ')} />
          ))}
        </svg>
      )}
    </figure>
  );
}
