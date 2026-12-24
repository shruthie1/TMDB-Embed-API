'use client';
import { fmtIST, fmtRelative, istDayKey, istDayLabel } from '../../lib/adminFormat';
import { toMs } from '../../lib/adminStatus';
import AdminIcon, { TONE_ICON } from './AdminIcon';
import { EmptyState, ErrorState, Skel } from './States';

/**
 * Events newest first, grouped by IST day ("Today", "Yesterday", "Sun 20 Dec").
 *   events [{ id, at, tone: ok|warn|bad|off|info, title, detail?, meta?: [string], action? }]
 *   detail is shown in mono (error text, values); action is a node (a button).
 */
export default function Timeline({ label, events = [], now = Date.now(), loading = false, error = null, onRetry, emptyText = 'Nothing happened in this range.', limit }) {
  if (loading) {
    return (
      <div className="con-tl" aria-busy="true" aria-label={`${label}: loading`}>
        {[0, 1, 2].map((i) => <div key={i} className="con-tl-skel"><Skel w={56} h={12} /><Skel w="60%" h={12} /></div>)}
      </div>
    );
  }
  if (error) return <ErrorState title={`Cannot load ${String(label).toLowerCase()}.`} message={error} onRetry={onRetry} compact />;
  if (!events.length) return <EmptyState title={emptyText} compact />;

  const sorted = [...events].sort((a, b) => (toMs(b.at) ?? 0) - (toMs(a.at) ?? 0)).slice(0, limit || undefined);
  const groups = [];
  for (const e of sorted) {
    const key = istDayKey(e.at) || 'unknown';
    if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, items: [] });
    groups[groups.length - 1].items.push(e);
  }
  return (
    <div className="con-tl" aria-label={label} role="group">
      {groups.map((g) => (
        <section key={g.key} className="con-tl-day">
          <h4 className="con-tl-dayname">{g.key === 'unknown' ? 'Unknown time' : istDayLabel(g.key, now)}</h4>
          <ol className="con-tl-list">
            {g.items.map((e, i) => (
              <li key={e.id ?? `${e.at}-${i}`} className={`con-tl-item con-tone-${e.tone || 'off'}`}>
                <span className={`con-tl-dot con-text-${e.tone || 'off'}`} aria-hidden="true"><AdminIcon name={TONE_ICON[e.tone] || 'off'} size={14} strokeWidth={2} /></span>
                <div className="con-tl-body">
                  <p className="con-tl-line">
                    <time className="con-tl-time" dateTime={new Date(toMs(e.at) || 0).toISOString()} title={fmtRelative(e.at, now) || undefined}>{fmtIST(e.at)}</time>
                    <span className="con-tl-title">{e.title}</span>
                  </p>
                  {e.detail && <p className="con-tl-detail con-mono">{e.detail}</p>}
                  {e.meta && e.meta.length > 0 && <p className="con-tl-meta con-muted">{e.meta.join(' · ')}</p>}
                </div>
                {e.action && <div className="con-tl-action">{e.action}</div>}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
