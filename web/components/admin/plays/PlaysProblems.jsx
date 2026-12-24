'use client';
import { AttentionItem, AttentionList } from '../Attention';
import { Panel } from '../States';
import { problemsOf } from './playsModel';
import s from './plays.module.css';

/** Problem tone to the shared attention row: bad needs you, warn and info are to check. */
const ROW = {
  bad: { severity: 'act' },
  warn: { severity: 'watch', label: 'Check', icon: 'warn' },
  info: { severity: 'wait', label: 'Note', icon: 'info' },
};

/** What needs a look first: the store is off, providers failing over 1 in 5, uncounted sessions. */
export default function PlaysProblems({ data, loading }) {
  const items = problemsOf(data);
  return (
    <Panel title="Needs attention" description="Providers that fail more than 1 play in 5, and gaps in the counts" flush className={s.problems}>
      <AttentionList label="Needs attention" loading={loading && !data}>
        {items.map((p) => (
          <AttentionItem key={p.id} {...(ROW[p.tone] || ROW.info)} title={p.title} href={p.href}
                         state={p.badge} facts={p.text ? [p.text] : []} />
        ))}
      </AttentionList>
    </Panel>
  );
}
