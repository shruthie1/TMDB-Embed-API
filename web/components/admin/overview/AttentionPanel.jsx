'use client';
import { AttentionItem, AttentionList } from '../Attention';
import { Panel } from '../States';
import { appAttentionItems, attentionFacts, attentionItems, isPending, lastChangeOf } from './model';

/** heals.providers that need a look, worst first. Cause, next step and facts come from the server. */
export default function AttentionPanel({ heals, now }) {
  const items = attentionItems(heals.data);
  // App failures and app path repairs (heals.apps.rows): after the providers, same row shape.
  const apps = appAttentionItems(heals.data);
  const page = (p, hash = '') => `/admin/providers/${encodeURIComponent(p)}${hash}`;
  const failed = heals.error && !heals.data;
  return (
    <Panel id="ov-attention" title="Needs attention" flush className="con-ov-attention"
           description={heals.data ? (items.length || apps.length ? 'Worst first. Open a provider for its repairs and errors.' : 'Every enabled provider is healthy.') : null}>
      <AttentionList label="Needs attention" loading={isPending(heals)} error={failed ? heals.error : null} onRetry={heals.reload}>
        {items.map((p) => (
          <AttentionItem key={p.name} severity={p.severity} title={p.name} href={`/admin/providers/${encodeURIComponent(p.name)}`}
                         state={p.state} cause={p.lastError} action={p.action} since={p.failingSince} now={now ?? undefined}
                         facts={attentionFacts(p, now)} lastChange={lastChangeOf(p)}>
            <a className="con-btn con-btn-ghost" href={`/admin/providers/${encodeURIComponent(p.name)}`} aria-label={`Open ${p.name}`} tabIndex={-1}>
              Open
            </a>
          </AttentionItem>
        ))}
        {apps.map((r) => (
          <AttentionItem key={`app-${r.kind}-${r.provider}-${r.id || `${r.step}-${r.cls}`}`} severity={r.severity}
                         label={r.kind === 'repair' ? 'Needs you: app repair' : r.severity === 'act' ? 'Needs you: apps failing' : 'Apps failing'}
                         title={r.provider} href={page(r.provider, '#repairs')} state={r.state} cause={r.text} action={r.action}
                         since={r.since} now={now ?? undefined}>
            <a className="con-btn con-btn-ghost" href={page(r.provider, '#repairs')} aria-label={`Open ${r.provider} repairs`} tabIndex={-1}>
              Open
            </a>
          </AttentionItem>
        ))}
      </AttentionList>
    </Panel>
  );
}
