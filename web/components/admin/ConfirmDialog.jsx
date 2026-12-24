'use client';
import { useId, useRef } from 'react';
import AdminIcon from './AdminIcon';
import useModal from './useModal';

/**
 * Confirm an action in the page (never window.confirm).
 *   <ConfirmDialog open title="Undo the base heal?" body="…" confirmLabel="Undo heal"
 *                  tone="danger" busy={busy} error={err} onConfirm={…} onCancel={…} />
 * Focus starts on Cancel, the safe choice. Escape and the backdrop cancel,
 * unless busy. The caller closes it after a successful action and keeps it
 * open with `error` after a failed one.
 */
export default function ConfirmDialog(props) {
  if (!props.open) return null;
  return <DialogBody {...props} />;
}

function DialogBody({ title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'default', busy = false, error = null, onConfirm, onCancel }) {
  const ref = useRef(null);
  const cancel = useRef(null);
  const uid = useId();
  useModal(ref, cancel);
  const close = () => { if (!busy) onCancel?.(); };
  return (
    <div className="con-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div ref={ref} className="con-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`${uid}-t`} aria-describedby={`${uid}-b`}
           onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
        <h2 className="con-dialog-title" id={`${uid}-t`}>
          {tone === 'danger' && <AdminIcon name="warn" size={18} className="con-text-warn" />}
          {title}
        </h2>
        <div className="con-dialog-body" id={`${uid}-b`}>{body}</div>
        {error && <p className="con-dialog-error" role="alert"><AdminIcon name="bad" size={14} /> {error}</p>}
        <div className="con-dialog-actions">
          <button ref={cancel} type="button" className="con-btn" onClick={close} disabled={busy}>{cancelLabel}</button>
          <button type="button" className={`con-btn ${tone === 'danger' ? 'con-btn-danger' : 'con-btn-primary'}`} onClick={() => onConfirm?.()} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
