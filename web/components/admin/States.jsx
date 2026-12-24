'use client';
import { useId } from 'react';
import AdminIcon from './AdminIcon';

/**
 * Panel: a titled section, the page's building block. A labelled region, so
 * screen readers can jump between sections.
 *   <Panel title="Providers" description="Last 24 hours" actions={<button/>}>…</Panel>
 * `flush` drops the inner padding (tables fill the panel edge to edge).
 */
export function Panel({ title, description, actions, children, flush = false, id, className = '', headingLevel = 2 }) {
  const auto = useId();
  const hid = `${id || auto}-h`;
  const H = `h${headingLevel}`;
  return (
    <section className={`con-panel ${flush ? 'con-panel-flush' : ''} ${className}`} aria-labelledby={title ? hid : undefined} id={id}>
      {(title || actions) && (
        <header className="con-panel-head">
          <div className="con-panel-titles">
            {title && <H id={hid} className="con-panel-title">{title}</H>}
            {description && <p className="con-panel-desc">{description}</p>}
          </div>
          {actions && <div className="con-panel-actions">{actions}</div>}
        </header>
      )}
      <div className="con-panel-body">{children}</div>
    </section>
  );
}

/** Nothing to show, and why. `action` is an optional button or link. */
export function EmptyState({ title, hint, action, compact = false }) {
  return (
    <div className={`con-state con-state-empty ${compact ? 'con-state-compact' : ''}`}>
      <AdminIcon name="info" size={18} />
      <div>
        <p className="con-state-title">{title}</p>
        {hint && <p className="con-state-hint">{hint}</p>}
        {action && <div className="con-state-action">{action}</div>}
      </div>
    </div>
  );
}

/** A failed load: what failed, the server's words, and a retry. */
export function ErrorState({ title = 'Cannot load this.', message, onRetry, compact = false }) {
  return (
    <div className={`con-state con-state-error ${compact ? 'con-state-compact' : ''}`} role="alert">
      <AdminIcon name="bad" size={18} />
      <div>
        <p className="con-state-title">{title}</p>
        {message && <p className="con-state-hint con-mono">{message}</p>}
        {onRetry && <button type="button" className="con-btn con-btn-sm" onClick={onRetry}>Try again</button>}
      </div>
    </div>
  );
}

/** A shimmer block of a fixed size, so the real content lands without a jump. */
export function Skel({ w = '100%', h = 14, r, className = '' }) {
  return <span className={`skel con-skel ${className}`} style={{ width: w, height: h, borderRadius: r }} aria-hidden="true" />;
}

/** Shown above stale data: the last good copy stays, the problem is named. */
export function StaleNote({ children }) {
  return (
    <p className="con-stale-note" role="status">
      <AdminIcon name="warn" size={14} />
      <span>{children}</span>
    </p>
  );
}
