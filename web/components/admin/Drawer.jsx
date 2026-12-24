'use client';
import { useId, useRef } from 'react';
import AdminIcon from './AdminIcon';
import useModal from './useModal';

/**
 * Detail on the side without leaving the page: a right sheet on a desktop, a
 * bottom sheet on a phone. A modal dialog: focus moves in, Tab stays in,
 * Escape or the backdrop closes it, focus returns to the row that opened it.
 *   <Drawer open={!!row} title={row?.title} subtitle="Movie · 2024" onClose={…} footer={…}>…</Drawer>
 * Keep the open row in the URL (useUrlState) so a link opens the same detail.
 */
export default function Drawer(props) {
  if (!props.open) return null;
  return <DrawerBody {...props} />;
}

function DrawerBody({ title, subtitle, onClose, children, footer }) {
  const ref = useRef(null);
  const closeRef = useRef(null);
  const uid = useId();
  useModal(ref, closeRef);
  return (
    <div className="con-scrim con-scrim-drawer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <aside ref={ref} className="con-drawer" role="dialog" aria-modal="true" aria-labelledby={`${uid}-t`}
             onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } }}>
        <header className="con-drawer-head">
          <div className="con-drawer-titles">
            <h2 className="con-drawer-title" id={`${uid}-t`}>{title}</h2>
            {subtitle && <p className="con-muted">{subtitle}</p>}
          </div>
          <button ref={closeRef} type="button" className="con-icon-btn" aria-label="Close" onClick={onClose}>
            <AdminIcon name="close" size={18} />
          </button>
        </header>
        <div className="con-drawer-body">{children}</div>
        {footer && <footer className="con-drawer-foot">{footer}</footer>}
      </aside>
    </div>
  );
}
