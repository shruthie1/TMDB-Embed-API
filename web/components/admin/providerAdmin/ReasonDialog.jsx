'use client';
import { useId, useRef, useState } from 'react';
import AdminIcon from '../AdminIcon';
import useModal from '../useModal';

/**
 * Ask for the reason of a provider write, inside the page (never
 * window.confirm or prompt). Every write to /api/admin/providers needs one.
 *   <ReasonDialog open title="Turn off CastleTV?" body="…" confirmLabel="Turn off"
 *                 tone="danger" busy={busy} error={err} onConfirm={(reason) => …} onCancel={…} />
 * Focus starts in the reason box. Escape and the backdrop cancel, unless busy.
 * The caller closes it after success and keeps it open with `error` after a failure.
 */
export default function ReasonDialog(props) {
  if (!props.open) return null;
  return <Body {...props} />;
}

const MAX = 300;

function Body({ title, body, confirmLabel = 'Save', tone = 'default', busy = false, error = null, onConfirm, onCancel }) {
  const ref = useRef(null);
  const input = useRef(null);
  const uid = useId();
  const [reason, setReason] = useState('');
  useModal(ref, input);
  const close = () => { if (!busy) onCancel?.(); };
  const text = reason.trim();
  const ok = text.length > 0 && reason.length <= MAX;
  const submit = (e) => { e.preventDefault(); if (ok && !busy) onConfirm?.(text); };
  return (
    <div className="con-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <form ref={ref} className="con-dialog" role="dialog" aria-modal="true" aria-labelledby={`${uid}-t`} aria-describedby={`${uid}-b`}
            onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
        <h2 className="con-dialog-title" id={`${uid}-t`}>
          {tone === 'danger' && <AdminIcon name="warn" size={18} className="con-text-warn" />}
          {title}
        </h2>
        {body && <div className="con-dialog-body" id={`${uid}-b`}>{body}</div>}
        <label className="con-field">
          <span className="con-field-label">Reason (kept in the history)</span>
          <textarea ref={input} className="con-input con-pa-textarea" rows={2} maxLength={MAX} value={reason}
                    onChange={(e) => setReason(e.target.value)} placeholder="Why you make this change" required aria-required="true" />
        </label>
        {error && <p className="con-dialog-error" role="alert"><AdminIcon name="bad" size={14} /> {error}</p>}
        <div className="con-dialog-actions">
          <button type="button" className="con-btn" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className={`con-btn ${tone === 'danger' ? 'con-btn-danger' : 'con-btn-primary'}`} disabled={busy || !ok}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
