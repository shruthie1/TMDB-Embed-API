'use client';
import { fmtCount, fmtPctValue } from '../../../lib/adminFormat';
import BarChart from '../BarChart';
import DataTable from '../DataTable';
import StatusBadge from '../StatusBadge';
import { Panel } from '../States';
import { TELUGU, bars, clientLabel, failTone, keyLabel, toPct } from './playsModel';
import s from './plays.module.css';

const NONE = 'No plays in this range.';
const MISSING = 'No data. The server sent no list for this.';
// Long lists (language, version) share a row, short ones (client, resolve path) the next: no empty holes.
const CHARTS = [
  { field: 'byLanguage', title: 'Audio language', description: 'Played or failed sessions per audio track. Telugu is marked.', accent: TELUGU },
  { field: 'byAppVersion', title: 'App version', description: 'Unknown: web, and APKs older than in-app updates' },
  { field: 'byClient', title: 'Client', description: 'The app that started the session', label: clientLabel },
  { field: 'byResolvePath', title: 'Resolve path', description: 'Where the stream link was found. Unknown: web.' },
];

/** Plays per language, client, app version and resolve path. "-" reads Unknown. */
export function PlaysBars({ data, loading }) {
  return (
    <div className={s.bars}>
      {CHARTS.map((c) => (
        <BarChart key={c.field} title={c.title} description={c.description} loading={loading && !data} rows={3}
                  data={data ? bars(data[c.field], { label: c.label || keyLabel, accent: c.accent }) : []}
                  total={data?.totals.plays ?? undefined} format={fmtCount} emptyText={data && !data.sent[c.field] ? MISSING : NONE} />
      ))}
    </div>
  );
}

const rate = (r) => {
  const t = failTone(r.failRate);
  if (!t) return <span className="con-muted">No data</span>;
  return <StatusBadge tone={t.tone} label={fmtPctValue(toPct(r.failRate))} size="sm" title={`${t.label} fail rate`} />;
};
const n = (v) => fmtCount(v) ?? <span className="con-muted">No data</span>;
const COLUMNS = [
  { key: 'key', label: 'Provider', phone: 'title', render: (r) => keyLabel(r.key) },
  { key: 'plays', label: 'Plays', align: 'num', render: (r) => n(r.plays) },
  { key: 'ok', label: 'Played', align: 'num', render: (r) => n(r.ok) },
  { key: 'fails', label: 'Failed', align: 'num', render: (r) => n(r.fails) },
  { key: 'failRate', label: 'Fail rate', align: 'num', render: rate },
];

/** Each provider's share of plays and how often it was the last source of a failed play. */
export function PlaysProviders({ data, loading }) {
  return (
    <Panel title="By provider" description="The source that played, or the last one tried when none did" flush>
      <DataTable label="Plays by provider" columns={COLUMNS} rows={data ? data.byProvider : []} rowKey={(r) => r.key}
                 rowHref={(r) => (r.key === '-' ? null : `/admin/providers/${encodeURIComponent(r.key)}`)}
                 sortParam="psort" loading={loading && !data} skeletonRows={4}
                 empty={{ title: data && !data.sent.byProvider ? MISSING : NONE }} />
    </Panel>
  );
}
