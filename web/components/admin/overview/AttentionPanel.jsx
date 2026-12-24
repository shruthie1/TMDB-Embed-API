'use client';
import { AttentionItem, AttentionList } from '../Attention';
import { Panel } from '../States';
import { attentionFacts, attentionItems, isPending, lastChangeOf } from './model';

/** heals.providers that need a look, worst first. Cause, next step and facts come from the server. */
export default function AttentionPanel({ heals, now }) {
  const items = attentionItems(heals.data);
  const failed = heals.error && !heals.data;
  return (
    <Panel id="ov-attention" title="Needs attention" flush className="con-ov-attention"
           description={heals.data ? (items.length ? 'Worst first. Open a provider for its repairs and errors.' : 'Every enabled provider is healthy.') : null}>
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
      </AttentionList>
    </Panel>
  );
}
