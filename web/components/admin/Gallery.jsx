'use client';
import { useEffect, useMemo, useState } from 'react';
import { fmtCount, fmtDuration } from '../../lib/adminFormat';
import { filterRows, searchRows } from '../../lib/adminTable';
import AdminIcon from './AdminIcon';
import { AttentionItem, AttentionList } from './Attention';
import BarChart from './BarChart';
import ConfirmDialog from './ConfirmDialog';
import DataTable from './DataTable';
import Drawer from './Drawer';
import FilterBar, { useFilterState } from './FilterBar';
import { previousLabel } from './RangeControl';
import { useAdminHeader, useAdminRange } from './ShellContext';
import StatTile from './StatTile';
import StatusBadge from './StatusBadge';
import { EmptyState, ErrorState, Panel, Skel, StaleNote } from './States';
import TimeChart from './TimeChart';
import Timeline from './Timeline';
import { useToast } from './Toast';
import { SAMPLE_LANGS, SAMPLE_ROWS, sampleEvents, samplePoints, sampleSpark } from './gallerySamples';

const RANGES = ['24h', '7d', '30d'];
const FILTERS = [
  { key: 'client', label: 'Client', options: [{ value: 'web', label: 'Web' }, { value: 'apk', label: 'APK' }] },
  { key: 'status', label: 'Status', options: [{ value: 'ok', label: 'Healthy' }, { value: 'warn', label: 'Warning' }, { value: 'bad', label: 'Failing' }, { value: 'off', label: 'Off' }] },
];
const COLUMNS = [
  { key: 'name', label: 'Provider', phone: 'title' },
  { key: 'status', label: 'Status', sortValue: (r) => ['bad', 'warn', 'ok', 'off'].indexOf(r.status), render: (r) => <StatusBadge tone={r.status} label={r.label} size="sm" /> },
  { key: 'calls', label: 'Calls', align: 'num', render: (r) => fmtCount(r.calls) },
  { key: 'rate', label: 'Success', align: 'num', render: (r) => (r.rate == null ? <span className="con-muted">No calls</span> : `${r.rate}%`) },
  { key: 'p95', label: 'p95', align: 'num', render: (r) => fmtDuration(r.p95) ?? <span className="con-muted">No data</span> },
  { key: 'client', label: 'Client', phone: 'hide' },
];
const SECTIONS = ['Shell', 'Status badge', 'Stat tile', 'Charts', 'Table and filters', 'Attention', 'Timeline', 'Dialog, drawer, toast', 'States'];
const sid = (s) => `g-${s.toLowerCase().replace(/[^a-z]+/g, '-')}`;

function Section({ title, children }) {
  return (
    <section className="con-gal-section" id={sid(title)} aria-labelledby={`${sid(title)}-h`}>
      <h2 className="con-gal-h" id={`${sid(title)}-h`}>{title} <span className="con-gal-label">Sample data</span></h2>
      {children}
    </section>
  );
}

/** Every admin component in every state, with labelled sample data. Development only. */
export default function Gallery() {
  // The clock is read after mount only, so server and client HTML match.
  const [now, setNow] = useState(null);
  useEffect(() => { setNow(Date.now()); }, []);
  if (now == null) {
    return (
      <div className="con-stack" aria-busy="true">
        <Skel w="60%" h={14} /><Skel w="100%" h={120} /><Skel w="100%" h={240} />
      </div>
    );
  }
  return <GalleryBody now={now} />;
}

function GalleryBody({ now }) {
  const range = useAdminRange(RANGES, '24h');
  const [updatedAt, setUpdatedAt] = useState(now);
  const [refreshing, setRefreshing] = useState(false);
  useAdminHeader({
    title: 'Component gallery', crumb: [{ href: '/admin', label: 'Admin' }], ranges: RANGES, updatedAt, loading: refreshing,
    onRefresh: () => { setRefreshing(true); setTimeout(() => { setUpdatedAt(Date.now()); setRefreshing(false); }, 600); },
  });
  const toast = useToast();
  const points = useMemo(() => samplePoints(now), [now]);
  const events = useMemo(() => sampleEvents(now), [now]);
  const fs = useFilterState(FILTERS);
  const rows = filterRows(searchRows(SAMPLE_ROWS, fs.q, ['name', 'label']), fs.values);
  const [drawer, setDrawer] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dlgErr, setDlgErr] = useState(null);
  const cmp = previousLabel(range);

  const doConfirm = () => {
    setBusy(true);
    setDlgErr(null);
    setTimeout(() => {
      setBusy(false);
      if (!dlgErr) { setDlgErr('Sample failure: NO_HEAL (HTTP 404). Press again to succeed.'); return; }
      setConfirm(false);
      setDlgErr(null);
      toast.show('Sample: restored the earlier value.', { tone: 'ok' });
    }, 500);
  };

  return (
    <div className="con-stack" style={{ gap: 40 }}>
      <p className="con-gal-sample"><AdminIcon name="info" size={14} />Development only. Every number on this page is made up sample data.</p>
      <nav className="con-gal-toc" aria-label="Gallery sections">
        {SECTIONS.map((s) => <a key={s} className="con-link" href={`#${sid(s)}`}>{s}</a>)}
      </nav>

      <Section title="Shell">
        <p className="con-muted">The header above shows the page title, crumb, freshness, the range (now {range}, kept in the URL) and Refresh. Resize to 375, 768 and 1440 px.</p>
      </Section>

      <Section title="Status badge">
        <div className="con-gal-row">
          <StatusBadge tone="ok" label="Healthy" /><StatusBadge tone="warn" label="Healing" /><StatusBadge tone="bad" label="Breaker open" />
          <StatusBadge tone="info" label="Waiting" /><StatusBadge tone="off" label="Disabled" /><StatusBadge tone="ok" label="Small" size="sm" />
        </div>
      </Section>

      <Section title="Stat tile">
        <div className="con-tiles">
          <StatTile label="Plays" value="1,284" delta={{ current: 1284, previous: 1090, better: 'up' }} compareLabel={cmp} spark={sampleSpark(14, 1)} href="#g-stat-tile" />
          <StatTile label="Failure rate" value="9.4%" delta={{ current: 9.4, previous: 6.1, kind: 'rate', better: 'down' }} compareLabel={cmp} spark={sampleSpark(14, 2)} tone="warn" />
          <StatTile label="Startup p95" value="3.1 s" delta={{ current: 3100, previous: 3100, kind: 'ms', better: 'down' }} compareLabel={cmp} />
          <StatTile label="Telugu share" value="75%" delta={{ current: 75, previous: null, kind: 'rate' }} compareLabel={cmp} hint="27 of 36 played with a known language" />
          <StatTile label="Cache hit rate" value={null} hint="No memo lookups in range" />
          <StatTile label="Loading" loading />
          <StatTile label="Error" error="HTTP 502" />
        </div>
      </Section>

      <Section title="Charts">
        <div className="con-grid">
          <TimeChart title="Provider calls" description="Sample: hourly, one empty hour breaks the line" points={points}
                     series={[{ key: 'calls', label: 'Calls' }, { key: 'ok', label: 'Played', tone: 'ok' }]} />
          <TimeChart title="Latency" variant="area" format={(v) => fmtDuration(v) || '0'} points={points}
                     series={[{ key: 'p50Ms', label: 'p50', tone: 'accent' }, { key: 'p95Ms', label: 'p95', tone: 'violet' }]} />
          <TimeChart title="Outcomes" variant="bar" points={points}
                     series={[{ key: 'ok', label: 'Played', tone: 'ok' }, { key: 'error', label: 'Failed', tone: 'bad' }]} />
          <BarChart title="Plays by audio language" description="Sample" data={SAMPLE_LANGS} format={(v) => `${v}`} />
          <TimeChart title="Loading state" loading series={[{ key: 'calls', label: 'Calls' }]} />
          <TimeChart title="Empty state" points={[]} series={[{ key: 'calls', label: 'Calls' }]} />
          <TimeChart title="Error state" error="BAD_RANGE (HTTP 400)" onRetry={() => toast.show('Sample: retry pressed.', { tone: 'info' })} series={[{ key: 'calls', label: 'Calls' }]} />
          <BarChart title="Bar chart, empty" data={[]} emptyText="No plays in this range." />
        </div>
      </Section>

      <Section title="Table and filters">
        <Panel title="Providers" description="Sample rows. Sort, search and filter; the state is in the URL." flush>
          <div style={{ padding: '0 16px 12px' }}>
            <FilterBar state={fs} filters={FILTERS} searchLabel="Search providers" shown={rows.length} total={SAMPLE_ROWS.length} />
          </div>
          <DataTable label="Sample providers" columns={COLUMNS} rows={rows} rowKey={(r) => r.name} rowHref={() => '#g-table-and-filters'}
                     sortParam="gsort" defaultSort={{ key: 'status', dir: 'asc' }}
                     empty={{ title: 'No provider matches these filters.', hint: 'Clear the filters to see all providers.' }} />
        </Panel>
        <div className="con-grid">
          <Panel title="Table loading" flush><DataTable label="Loading" columns={COLUMNS.slice(0, 3)} rows={[]} loading skeletonRows={3} /></Panel>
          <Panel title="Table error" flush><DataTable label="Error" columns={COLUMNS.slice(0, 3)} rows={[]} error="INTERNAL_ERROR (HTTP 500)" onRetry={() => {}} /></Panel>
        </div>
      </Section>

      <Section title="Attention">
        <Panel title="Needs attention" description="Sample problems, worst first" flush>
          <AttentionList label="Needs attention">
            <AttentionItem severity="act" title="sample-nexus" href="#g-attention" state="quarantined" now={now} since={now - 3 * 86400000}
                           cause="getaddrinfo ENOTFOUND www.sample-host.example" facts={['683 of 700 canary runs failed', '6 failed heals in a row']}
                           action="quarantined: no candidate host passed. Add a host to the provider candidates in resolve-config, or disable it."
                           lastChange={{ text: 'applied base', at: now - 5 * 3600000 }}>
              <a className="con-btn con-btn-sm" href="#g-attention">Open</a>
            </AttentionItem>
            <AttentionItem severity="watch" title="sample-netmirror" href="#g-attention" state="healing" now={now} since={now - 40 * 60000}
                           action="healing: a heal was applied; the canary re-checks it." facts={['2 request misses in a row']} />
            <AttentionItem severity="wait" title="sample-vidrock" state="throttled" now={now} action="waiting: rate limited. Nothing to do." />
          </AttentionList>
        </Panel>
        <div className="con-grid">
          <Panel title="All clear" flush><AttentionList label="Needs attention" /></Panel>
          <Panel title="Loading" flush><AttentionList label="Needs attention" loading /></Panel>
          <Panel title="Error"><AttentionList label="Needs attention" error="HTTP 502" onRetry={() => {}} /></Panel>
        </div>
      </Section>

      <Section title="Timeline">
        <div className="con-grid">
          <Panel title="Repairs"><Timeline label="Repairs" events={events} now={now} /></Panel>
          <Panel title="Empty, loading, error">
            <div className="con-stack">
              <Timeline label="Repairs" events={[]} emptyText="No repairs recorded." />
              <Timeline label="Repairs" loading />
              <Timeline label="Repairs" error="HTTP 500" />
            </div>
          </Panel>
        </div>
      </Section>

      <Section title="Dialog, drawer, toast">
        <div className="con-gal-row">
          <button type="button" className="con-btn" onClick={() => setDrawer(true)}>Open drawer</button>
          <button type="button" className="con-btn con-btn-danger" onClick={() => { setDlgErr(null); setConfirm(true); }}>Undo heal</button>
          <button type="button" className="con-btn" onClick={() => toast.show('Sample: saved.', { tone: 'ok' })}>Show toast</button>
          <button type="button" className="con-btn" onClick={() => toast.show('Sample: the live stream stopped; polling every 5 s.', { tone: 'warn' })}>Warning toast</button>
        </div>
        <Drawer open={drawer} onClose={() => setDrawer(false)} title="Sample title: Pushpa 2" subtitle="Movie · 2024 · sample"
                footer={<button type="button" className="con-btn" onClick={() => setDrawer(false)}>Close</button>}>
          <dl className="con-kv">
            <dt>Plays</dt><dd>12</dd><dt>Failed</dt><dd>1</dd><dt>Audio</dt><dd>Telugu</dd><dt>Clients</dt><dd>web, apk</dd>
          </dl>
          <TimeChart title="Plays per hour" points={points.slice(-12)} series={[{ key: 'ok', label: 'Played', tone: 'ok' }]} height={140} />
        </Drawer>
        <ConfirmDialog open={confirm} tone="danger" title="Undo the sample-netmirror base heal?"
                       body={<>The earlier value comes back at once, and <span className="con-mono">https://sample-host2.example</span> is refused for 30 days. The first press fails on purpose to show the error state.</>}
                       confirmLabel="Undo heal" busy={busy} error={dlgErr} onConfirm={doConfirm} onCancel={() => setConfirm(false)} />
      </Section>

      <Section title="States">
        <div className="con-grid">
          <Panel title="Empty"><EmptyState title="No plays in this range." hint="Plays show here after the first playback report." /></Panel>
          <Panel title="Error"><ErrorState title="Cannot load plays." message="INTERNAL_ERROR (HTTP 500)" onRetry={() => {}} /></Panel>
          <Panel title="Stale"><StaleNote>The live stream stopped 2m ago. Showing the last good data.</StaleNote></Panel>
          <Panel title="Skeleton"><div className="con-stack"><Skel w="40%" h={18} /><Skel h={12} /><Skel w="80%" h={12} /></div></Panel>
        </div>
      </Section>
    </div>
  );
}
