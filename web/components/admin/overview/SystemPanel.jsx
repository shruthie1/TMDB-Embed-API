'use client';
import { useEffect, useState } from 'react';
import { fmtCount } from '../../../lib/adminFormat';
import { fmtUptime } from '../../../lib/adminStatus';
import AdminIcon from '../AdminIcon';
import { ErrorState, Skel, StaleNote } from '../States';
import { isPending, sinceRestart, systemFacts } from './model';

const Val = ({ v, tone }) => (v == null
  ? <span className="con-muted">No data</span>
  : <span className={tone ? `con-text-${tone}` : undefined}>{tone && <AdminIcon name={tone} size={12} strokeWidth={2} className="con-ov-inline-icon" />}{v}</span>);

/**
 * Uptime, memory, load, store and history, plus the counters since the last
 * restart. Open from 720 px; on a phone it starts closed with the key facts
 * in its summary line.
 */
export default function SystemPanel({ overview, system, now }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia) setOpen(!window.matchMedia('(max-width: 719px)').matches);
  }, []);
  const f = systemFacts(overview, system.data, now);
  const since = sinceRestart(overview);
  const rss = f.rows.find((r) => r.key === 'rss').value;
  const store = f.rows.find((r) => r.key === 'store').value;
  const summary = [f.uptime != null ? `Up ${fmtUptime(f.uptime)}` : null, rss, store].filter(Boolean).join(' · ');
  const loading = !overview && isPending(system);

  return (
    <details className="con-panel con-ov-system" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="con-ov-summary">
        <span className="con-ov-summary-title"><h2 className="con-panel-title">System</h2>
          <span className="con-muted con-ov-summary-facts">{loading ? 'Loading' : summary || 'No data'}</span></span>
        <AdminIcon name="chevron" size={16} className="con-ov-chev" />
      </summary>
      <div className="con-ov-system-body">
        {f.warning && <StaleNote>{f.warning}</StaleNote>}
        {system.error && !system.data && <ErrorState compact title="Cannot load system details." message={system.error} onRetry={system.reload} />}
        {!(system.error && !system.data && !overview) && (
        <div className="con-ov-system-grid">
          <section aria-labelledby="ov-proc-h">
            <h3 id="ov-proc-h" className="con-ov-h3">Process</h3>
            <dl className="con-kv con-ov-kv">
              <div className="con-ov-kv-row"><dt>Uptime</dt><dd>{loading ? <Skel w={60} h={12} /> : <Val v={f.uptime != null ? fmtUptime(f.uptime) : null} />}</dd></div>
              {f.rows.map((r) => (
                <div key={r.key} className="con-ov-kv-row"><dt>{r.label}</dt><dd>{loading ? <Skel w={60} h={12} /> : <Val v={r.value} tone={r.tone} />}</dd></div>
              ))}
            </dl>
          </section>
          <section aria-labelledby="ov-since-h">
            <h3 id="ov-since-h" className="con-ov-h3">Since restart</h3>
            <p className="con-muted con-ov-small">These counters reset when the API restarts.</p>
            <dl className="con-kv con-ov-kv">
              {since.map((r) => (
                <div key={r.key} className="con-ov-kv-row"><dt>{r.label}</dt><dd>{loading ? <Skel w={60} h={12} /> : <Val v={r.value == null ? null : fmtCount(r.value)} />}</dd></div>
              ))}
            </dl>
          </section>
        </div>
        )}
      </div>
    </details>
  );
}
