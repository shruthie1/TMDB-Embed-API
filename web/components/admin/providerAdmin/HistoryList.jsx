'use client';
import { useEffect, useState } from 'react';
import { ErrorState, Skel } from '../States';
import { fmtIST } from '../../../lib/adminFormat';
import { ACTION_WORDS, changedFields, errorText } from '../../../lib/adminProviders';

/** A provider's change history, newest first: who, when, why, what changed. */
export default function HistoryList({ id, api, version }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    api.history(id)
      .then((r) => { if (live) setRows(r.history || []); })
      .catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [id, api, version, tick]);

  if (error) return <ErrorState compact title="Cannot load the history." message={error} onRetry={() => setTick((n) => n + 1)} />;
  if (!rows) return <div className="con-pa-hist"><Skel h={48} /><Skel h={48} /></div>;
  if (!rows.length) return <p className="con-muted">No changes yet: this provider runs as shipped.</p>;
  return (
    <ol className="con-pa-hist" aria-label="Change history">
      {rows.map((h) => {
        const fields = changedFields(h);
        return (
          <li key={`${h.revision}-${h.at}`} className="con-pa-hist-item">
            <div className="con-pa-hist-head">
              <b>{ACTION_WORDS[h.action] || h.action}</b>
              <span className="con-muted">revision {h.revision} · {fmtIST(h.at, { date: true })} · {h.actor}</span>
            </div>
            <p className="con-pa-hist-reason">{h.reason}</p>
            {fields.length > 0 && <p className="con-muted">Fields: <span className="con-mono">{fields.join(', ')}</span></p>}
            {h.test && <p className="con-muted">Test with it: {h.test.passed ? 'passed' : 'failed'}{h.test.videoBytes ? ', real video read' : ''}.</p>}
            {h.pushed === false && <p className="con-muted">Saved on this server only, not yet in the database.</p>}
          </li>
        );
      })}
    </ol>
  );
}
