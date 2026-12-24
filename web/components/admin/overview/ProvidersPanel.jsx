'use client';
import { fmtCount, fmtDuration, fmtIST, fmtPctValue, fmtRelative } from '../../../lib/adminFormat';
import { filterRows, searchRows } from '../../../lib/adminTable';
import DataTable from '../DataTable';
import FilterBar, { useFilterState } from '../FilterBar';
import { Panel } from '../States';
import StatusBadge from '../StatusBadge';
import { providerRows } from './model';

const FILTERS = [
  { key: 'tone', label: 'Status', options: [{ value: 'bad', label: 'Failing' }, { value: 'warn', label: 'Warning' }, { value: 'ok', label: 'Healthy' }, { value: 'off', label: 'Off or not checked' }] },
  { key: 'enabled', label: 'Enabled', options: [{ value: 'yes', label: 'Enabled' }, { value: 'no', label: 'Disabled' }] },
];
const SEARCH = ['name', 'label', 'lastError'];
const DEFAULT_SORT = { key: 'status', dir: 'asc' };
const None = ({ children = 'No data' }) => <span className="con-muted">{children}</span>;

function columns(now) {
  return [
    { key: 'name', label: 'Provider', phone: 'title', render: (r) => <span className="con-ov-pname">{r.name}</span> },
    { key: 'status', label: 'Status', sortValue: (r) => r.rank * 1e9 - (r.calls ?? 0),
      render: (r) => <StatusBadge tone={r.tone} label={r.label} title={r.reasons.length ? r.reasons.join(', ') : undefined} size="sm" /> },
    { key: 'calls', label: 'Calls', align: 'num', render: (r) => (r.calls == null ? <None /> : fmtCount(r.calls)) },
    { key: 'rate', label: 'Success', align: 'num', sortValue: (r) => r.rate,
      render: (r) => (r.rate == null ? <None>{r.calls === 0 ? 'No calls' : 'No data'}</None> : (
        <span className="con-ov-rate"><b>{fmtPctValue(r.rate)}</b><span className="con-muted">{fmtCount(r.ok)} of {fmtCount(r.calls)}</span>
          {r.calls - r.ok - r.failed > 0 && <span className="con-muted">{fmtCount(r.calls - r.ok - r.failed)} no match</span>}</span>
      )) },
    { key: 'p50', label: 'p50', align: 'num', phone: 'hide', render: (r) => fmtDuration(r.p50) ?? <None /> },
    { key: 'p95', label: 'p95', align: 'num', render: (r) => fmtDuration(r.p95) ?? <None /> },
    { key: 'telugu', label: 'Telugu rows', align: 'num', render: (r) => (r.telugu == null ? <None /> : fmtCount(r.telugu)) },
    { key: 'lastError', label: 'Last error', sortable: false, width: '30%',
      render: (r) => (r.lastError ? (
        <span className="con-ov-err">
          <span className="con-ov-err-text con-mono" title={r.lastError}>{r.lastError}</span>
          {r.lastErrorAt != null && <span className="con-muted" title={fmtIST(r.lastErrorAt, { date: true }) || undefined}>Canary run {now != null ? fmtRelative(r.lastErrorAt, now) : fmtIST(r.lastErrorAt)}</span>}
        </span>
      ) : <None>{r.failed > 0 ? `${fmtCount(r.failed)} failed calls, no text kept` : r.lastError === undefined ? 'No data' : 'None'}</None>) },
  ];
}

/** Every provider, worst first, filtered and sorted through the URL. */
export default function ProvidersPanel({ overview, error, onRetry, now }) {
  const fs = useFilterState(FILTERS);
  const all = providerRows(overview?.providers);
  const rows = filterRows(searchRows(all, fs.q, SEARCH), fs.values);
  const failing = all.filter((r) => r.tone === 'bad').length;
  return (
    <Panel id="ov-providers" title="Providers" flush className="con-ov-providers"
           description={overview ? `Last 24 hours. ${fmtCount(all.length)} providers${failing ? `, ${fmtCount(failing)} failing` : ''}. Select a row for detail.` : 'Last 24 hours.'}>
      <div className="con-ov-filters">
        <FilterBar state={fs} filters={FILTERS} searchLabel="Search providers" searchPlaceholder="Search name or error" shown={overview ? rows.length : null} total={overview ? all.length : null} />
      </div>
      <DataTable label="Providers" columns={columns(now)} rows={rows} rowKey={(r) => r.name} rowHref={(r) => r.href}
                 sortParam="sort" defaultSort={DEFAULT_SORT} loading={!overview && !error} skeletonRows={8}
                 error={!overview ? error : null} onRetry={onRetry}
                 empty={all.length ? { title: 'No provider matches these filters.', hint: 'Clear the filters to see every provider.' }
                   : { title: 'No providers reported.', hint: 'The API sent an empty provider list.' }} />
    </Panel>
  );
}
