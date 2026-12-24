'use client';
import { useState } from 'react';
import { fmtIST, fmtRelative } from '../../../lib/adminFormat';
import DataTable from '../DataTable';
import { EmptyState, Panel } from '../States';
import { errorSummary } from './model';

const SHOW = 6;

/** Recent errors (kept in memory, the last 20, so they reset on restart). */
export default function Errors({ list, now }) {
  const [all, setAll] = useState(false);
  const s = errorSummary(list);
  const rows = s ? (all ? s.rows : [...s.rows].sort((a, b) => (b.ts ?? -1) - (a.ts ?? -1)).slice(0, SHOW)) : [];
  const columns = [
    {
      key: 'ts', label: 'Time', defaultDir: 'desc', sortValue: (r) => r.ts ?? -1, width: '9.5rem',
      render: (r) => (r.ts == null ? <span className="con-muted">No data</span> : (
        <span className="con-pv-time"><time dateTime={new Date(r.ts).toISOString()}>{fmtIST(r.ts, { date: true })}</time>
          {now != null && <small>{fmtRelative(r.ts, now)}</small>}</span>
      )),
    },
    { key: 'origin', label: 'Origin', width: '7rem', render: (r) => (r.origin ? <span className="con-chip">{r.origin}</span> : <span className="con-muted">No data</span>) },
    { key: 'message', label: 'Message', sortable: false, phone: 'title', render: (r) => (r.message ? <span className="con-pv-errmsg">{r.message}</span> : <span className="con-muted">No data</span>) },
  ];
  const desc = s
    ? `${s.total} kept since the last restart${s.origins.length ? ` · from ${s.origins.join(', ')}` : ''}`
    : null;
  return (
    <Panel title="Recent errors" description={desc} flush>
      {!s && <div style={{ padding: '0 16px 16px' }}><EmptyState title="The server sent no recent errors." compact /></div>}
      {s && s.top && (
        <p className="con-pv-note" style={{ padding: '0 16px 12px' }}>
          Most repeated, {s.top.n} of {s.total}: <span className="con-pv-errmsg">{s.top.message}</span>
        </p>
      )}
      {s && (
        <DataTable label="Recent errors" columns={columns} rows={rows} rowKey={(r) => r.id}
                   defaultSort={{ key: 'ts', dir: 'desc' }}
                   empty={{ title: 'No errors since the last restart.', hint: 'The server keeps the last 20 errors in memory.' }} />
      )}
      {s && s.total > SHOW && (
        <div style={{ padding: '4px 16px 16px' }}>
          <button type="button" className="con-btn con-btn-ghost con-btn-sm" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all ? `Show the latest ${SHOW}` : `Show all ${s.total}`}
          </button>
        </div>
      )}
    </Panel>
  );
}
