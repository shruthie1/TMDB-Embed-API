'use client';
import { fmtRelative } from '../../lib/adminFormat';
import AdminIcon from './AdminIcon';
import { EmptyState, ErrorState, Skel } from './States';

/**
 * Severity from /api/admin/heals (lib/selfheal/needs.js), in words the owner
 * reads at a glance: does this need me, or is the system fixing it?
 */
export const SEVERITY = {
  act: { tone: 'bad', icon: 'bad', label: 'Needs you' },
  watch: { tone: 'warn', icon: 'refresh', label: 'Self-heal working' },
  wait: { tone: 'info', icon: 'wait', label: 'Waiting' },
  ok: { tone: 'ok', icon: 'ok', label: 'Healthy' },
  off: { tone: 'off', icon: 'off', label: 'Off' },
  unchecked: { tone: 'off', icon: 'wait', label: 'Not checked' },
};

/**
 * One problem: who must act, what broke (cause), the facts, and the next step.
 *   severity act|watch|wait   title (provider name)   href (detail page)
 *   state    the server's state word ("quarantined")
 *   cause    the last error text, shown in mono
 *   facts    short strings ("6 failed heals in a row")
 *   action   the next step, from the server (never written here)
 *   since    when it started failing   lastChange { text, at }
 *   label    the severity word, when the default (SEVERITY[severity].label) does not fit
 *   icon     the mark icon, same rule
 *   children buttons (Undo, Open) at the end of the row
 */
export function AttentionItem({ severity = 'watch', label, icon, title, href, state, cause, facts = [], action, since, now = Date.now(), lastChange, children }) {
  const base = SEVERITY[severity] || SEVERITY.watch;
  const s = { ...base, label: label || base.label, icon: icon || base.icon };
  const sinceRel = since ? fmtRelative(since, now) : null;
  return (
    <li className={`con-att con-att-${s.tone}`} data-severity={severity}>
      <span className={`con-att-mark con-text-${s.tone}`} aria-hidden="true"><AdminIcon name={s.icon} size={18} /></span>
      <div className="con-att-main">
        <div className="con-att-head">
          {href ? <a className="con-att-title con-link" href={href}>{title}</a> : <span className="con-att-title">{title}</span>}
          <span className={`con-att-sev con-text-${s.tone}`}>{s.label}</span>
          {state && <span className="con-chip">{state}</span>}
          {sinceRel && <span className="con-muted con-att-since">since {sinceRel}</span>}
        </div>
        {action && <p className="con-att-action"><span className="con-att-next">Next:</span> {action}</p>}
        {cause && <p className="con-att-cause con-mono">{cause}</p>}
        {(facts.length > 0 || lastChange) && (
          <p className="con-att-facts con-muted">
            {facts.join(' · ')}
            {lastChange && <>{facts.length ? ' · ' : ''}Last change: {lastChange.text}{lastChange.at ? `, ${fmtRelative(lastChange.at, now)}` : ''}</>}
          </p>
        )}
      </div>
      {children && <div className="con-att-actions">{children}</div>}
    </li>
  );
}

/** The list around AttentionItems, with its loading, error and all-clear states. */
export function AttentionList({ label, children, loading = false, error = null, onRetry, emptyText = 'Nothing needs you.' }) {
  const items = [children].flat(Infinity).filter(Boolean);
  if (loading) {
    return (
      <div className="con-att-list" aria-busy="true" aria-label={`${label}: loading`}>
        {[0, 1].map((i) => <div key={i} className="con-att con-att-skel"><Skel w={18} h={18} r={9} /><div className="con-att-main"><Skel w="40%" h={14} /><Skel w="80%" h={12} /></div></div>)}
      </div>
    );
  }
  if (error) return <ErrorState title={`Cannot load ${label.toLowerCase()}.`} message={error} onRetry={onRetry} />;
  if (!items.length) {
    return (
      <div className="con-state con-state-clear">
        <AdminIcon name="ok" size={18} className="con-text-ok" />
        <p className="con-state-title">{emptyText}</p>
      </div>
    );
  }
  return <ul className="con-att-list" aria-label={label}>{items}</ul>;
}

export { EmptyState };
