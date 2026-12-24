'use client';
import { useId, useState } from 'react';
import { fmtCount } from '../../lib/adminFormat';
import { EmptyState, ErrorState, Skel } from './States';

/**
 * Ranked horizontal bars for a breakdown (language, client, app version,
 * provider). Each row shows its label, value and share as text, so the bar
 * length is never the only signal.
 *   data   [{ key, label, value, tone?, href?, note? }]   largest first is best
 *   format (v) => string for the value
 *   total  share denominator; defaults to the sum of values
 * Keyboard: Tab to the chart, Up/Down step through bars, values announced.
 */
export default function BarChart({
  title, description, data = [], format = fmtCount, total, loading = false, error = null, onRetry,
  emptyText = 'No data in this range.', rows = 5, showShare = true,
}) {
  const uid = useId();
  const [active, setActive] = useState(-1);
  const sum = total ?? data.reduce((s, d) => s + (Number(d.value) || 0), 0);
  const max = Math.max(1, ...data.map((d) => Number(d.value) || 0));
  const share = (v) => (sum > 0 ? Math.round(((Number(v) || 0) / sum) * 100) : null);

  const onKey = (e) => {
    if (!data.length) return;
    let i = active;
    if (e.key === 'ArrowDown') i = Math.min(data.length - 1, active + 1);
    else if (e.key === 'ArrowUp') i = active < 0 ? 0 : Math.max(0, active - 1);
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = data.length - 1;
    else if (e.key === 'Escape') i = -1;
    else return;
    e.preventDefault();
    setActive(i);
  };
  const d = active >= 0 ? data[active] : null;
  const announce = d ? `${d.label}: ${format(d.value)}${showShare && share(d.value) != null ? `, ${share(d.value)}% of total` : ''}` : '';

  let body;
  if (loading) {
    body = (
      <div aria-busy="true" aria-label={`${title}: loading`} className="con-bars">
        {Array.from({ length: rows }, (_, i) => <div key={i} className="con-bar-row"><Skel w="30%" h={12} /><Skel h={8} /></div>)}
      </div>
    );
  } else if (error) {
    body = <ErrorState message={error} onRetry={onRetry} compact />;
  } else if (!data.length) {
    body = <EmptyState title={emptyText} compact />;
  } else {
    body = (
      <div className="con-bars con-plot" role="group" tabIndex={0} aria-roledescription="bar chart"
           aria-label={`${title}. Use the up and down arrow keys to read each bar.`} onKeyDown={onKey} onBlur={() => setActive(-1)}>
        {data.map((r, i) => {
          const pct = ((Number(r.value) || 0) / max) * 100;
          const s = share(r.value);
          const label = r.href ? <a className="con-link" href={r.href}>{r.label}</a> : r.label;
          return (
            <div key={r.key ?? r.label} className={`con-bar-row ${i === active ? 'con-bar-on' : ''}`}
                 onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(-1)}>
              <div className="con-bar-text">
                <span className="con-bar-name">
                  <span className="con-bar-label" title={typeof r.label === 'string' ? r.label : undefined}>{label}</span>
                  {r.note && <span className="con-bar-note">{r.note}</span>}
                </span>
                <span className="con-bar-value"><b>{format(r.value)}</b>{showShare && s != null && <span className="con-muted"> {s}%</span>}</span>
              </div>
              <span className="con-bar-track" aria-hidden="true"><span className={`con-bar-fill con-bg-${r.tone || 'muted'}`} style={{ width: `${pct}%` }} /></span>
            </div>
          );
        })}
        <p className="con-sr" aria-live="polite">{announce}</p>
      </div>
    );
  }

  return (
    <figure className="con-chart" aria-labelledby={`${uid}-t`}>
      <header className="con-chart-head">
        <div>
          <h3 className="con-chart-title" id={`${uid}-t`}>{title}</h3>
          {description && <p className="con-chart-desc">{description}</p>}
        </div>
      </header>
      {body}
    </figure>
  );
}
