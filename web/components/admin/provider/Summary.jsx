'use client';
import { AttentionItem, AttentionList, SEVERITY } from '../Attention';
import StatusBadge from '../StatusBadge';
import { healthyLine, lastHealText, problemFacts, statusOf } from './model';

/**
 * The top of the page: does it work, why not, is it fixing itself, what can
 * I do. A problem shows as the shared attention item; a healthy or disabled
 * provider shows one plain line.
 */
export default function Summary({ d, now, liveHeals = 0 }) {
  const { badge, severity } = statusOf(d);
  const p = d.problem || {};
  const failing = severity === 'act' || severity === 'watch' || severity === 'wait';

  if (failing) {
    const last = p.lastHeal && typeof p.lastHeal === 'object' ? { text: lastHealText(p.lastHeal), at: p.lastHeal.at } : null;
    return (
      <section className="con-pv-section" aria-label="Status">
        <div className="con-pv-now-head">
          <StatusBadge tone={badge.tone} label={badge.label} title={badge.reasons.join(', ') || undefined} />
          {badge.reasons.length > 0 && <span className="con-pv-now-reasons">{badge.reasons.join(' · ')}</span>}
        </div>
        <div className="con-pv-att">
          <AttentionList label="Needs attention">
            <AttentionItem severity={severity} title={d.name} state={p.state || null} now={now}
                           since={p.failingSince ?? null}
                           cause={p.lastError || d.canary?.lastError || null}
                           facts={problemFacts(d, now)}
                           action={p.action || null}
                           lastChange={last && last.text ? last : null}>
              {liveHeals > 0 ? <a className="con-btn con-btn-sm" href="#repairs">{liveHeals === 1 ? 'Review 1 live heal' : `Review ${liveHeals} live heals`}</a> : null}
            </AttentionItem>
          </AttentionList>
        </div>
      </section>
    );
  }

  let line;
  if (!d.enabled) line = 'Turned off in config. The canary skips it.';
  else line = healthyLine(d, now) || 'No status from the server yet.';
  const sev = SEVERITY[severity] || null;
  return (
    <section className="con-pv-now" aria-label="Status">
      <div className="con-pv-now-head">
        <StatusBadge tone={badge.tone} label={badge.label} title={badge.reasons.join(', ') || undefined} />
        {sev && severity !== 'off' && severity !== 'ok' && badge.tone !== 'ok' && <span className={`con-text-${sev.tone} con-pv-now-reasons`}>{sev.label}</span>}
        {badge.reasons.length > 0 && <span className="con-pv-now-reasons">{badge.reasons.join(' · ')}</span>}
      </div>
      <p className="con-pv-now-line">{line}</p>
    </section>
  );
}
