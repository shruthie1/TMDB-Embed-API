'use client';
import { fmtCount, fmtPctValue } from '../../../lib/adminFormat';
import { toMs } from '../../../lib/adminStatus';
import DataTable from '../DataTable';
import StatusBadge from '../StatusBadge';
import { EmptyState, Panel, StaleNote } from '../States';
import { dropCounts, dropReasons, ms, num, successPct, whenText } from './model';

const NONE = <span className="con-pv-none">No data</span>;
const v = (x) => (x == null || x === '' ? NONE : x);

function KV({ rows }) {
  return (
    <dl className="con-pv-kv">
      {rows.map(([k, val]) => [<dt key={`${k}-k`}>{k}</dt>, <dd key={`${k}-v`}>{v(val)}</dd>])}
    </dl>
  );
}

const yesNo = (b) => (b === true ? 'Yes' : b === false ? 'No' : null);
const count = (x) => fmtCount(num(x));

/** Route: how web and the APK reach this provider, and when it was checked. */
export function Route({ route }) {
  if (!route) {
    return <Panel title="Route" headingLevel={3}><EmptyState title="The server sent no route." compact /></Panel>;
  }
  const hostCols = [
    { key: 'host', label: 'Host', phone: 'title', render: (r) => <span className="con-pv-mono">{r.host}</span> },
    { key: 'web', label: 'Web' },
    { key: 'apk', label: 'APK' },
    { key: 'proxyReason', label: 'Why proxy', sortable: false, render: (r) => r.proxyReason || (r.webReferrer ? `Referer: ${r.webReferrer}` : NONE) },
  ];
  const patCols = [
    { key: 're', label: 'Pattern', phone: 'title', render: (r) => <span className="con-pv-mono">{r.re}</span> },
    { key: 'web', label: 'Web' },
    { key: 'apk', label: 'APK' },
  ];
  const checked = route.checkedAt;
  return (
    <Panel title="Route" description="How web and the APK reach this provider" headingLevel={3}>
      {(route.stale || !checked) && (
        <StaleNote>
          {checked ? `Checked ${checked}, over ${route.staleAfterDays ?? 14} days ago. Check the route again.` : 'Never checked. Check the route.'}
        </StaleNote>
      )}
      <KV rows={[
        ['Web', route.web], ['APK', route.apk], ['Why proxy', route.proxyReason],
        ['Checked', checked], ['Segment timeout', route.segmentTimeoutMs != null ? ms(route.segmentTimeoutMs) : null],
      ]} />
      {route.hosts.length > 0 && (
        <>
          <h4 className="con-pv-sub">Hosts</h4>
          <DataTable label="Route hosts" columns={hostCols} rows={route.hosts} rowKey={(r) => r.host} />
        </>
      )}
      {route.hostPatterns.length > 0 && (
        <>
          <h4 className="con-pv-sub">Host patterns</h4>
          <DataTable label="Route host patterns" columns={patCols} rows={route.hostPatterns} rowKey={(r, i) => `${r.re}-${i}`} />
        </>
      )}
    </Panel>
  );
}

/** Canary: the scheduled test play, with Telugu. */
export function Canary({ canary, now }) {
  const c = canary || {};
  const state = c.state == null ? null : String(c.state);
  return (
    <Panel title="Canary" description="Scheduled test resolve" headingLevel={3}>
      <KV rows={[
        ['State', canary ? (state == null ? <StatusBadge tone="off" label="Not run yet" size="sm" /> : <StatusBadge tone={state === 'ok' ? 'ok' : 'warn'} label={state} size="sm" />) : null],
        ['Telugu found', yesNo(c.teluguOk)],
        ['Last run', whenText(c.lastRun, now)],
        ['Last pass', whenText(c.lastOk, now)],
        ['Runs, failed', num(c.runs) != null ? `${count(c.runs)}, ${count(c.fails) ?? 0} failed` : null],
        ['Last error', c.lastError ? <span className="con-pv-errmsg">{String(c.lastError)}</span> : null],
      ]} />
    </Panel>
  );
}

/** Heal ledger and breaker. */
export function HealBreaker({ heal, breaker, now }) {
  const h = heal || {};
  const b = breaker || {};
  const next = toMs(h.nextAllowedAt);
  return (
    <Panel title="Heal and breaker" description="Self-heal attempts and the request breaker" headingLevel={3}>
      <KV rows={[
        ['Heal state', heal ? (h.state == null ? 'No ledger row' : String(h.state)) : null],
        ['Attempts', num(h.attempts) != null ? `${count(h.attempts)}, ${count(h.failed) ?? 0} failed` : null],
        ['Next attempt', next == null ? null : whenText(next, now)],
        ['Quarantined', whenText(h.quarantinedAt, now)],
        ['Breaker', breaker ? (b.open === true ? <StatusBadge tone="bad" label="Open" size="sm" /> : b.open === false ? <StatusBadge tone="ok" label="Closed" size="sm" /> : null) : null],
        ['Misses in a row', count(b.misses)],
        ['Trips', count(b.trips)],
        ['Throttles', count(b.throttles)],
      ]} />
    </Panel>
  );
}

/** What phones and TVs reported (lifetime counts), next to the server's 24h rate. */
export function Device({ device, window24h, now }) {
  const d = device || {};
  const total = ['ok', 'empty', 'error', 'timeout'].reduce((s, k) => s + (num(d[k]) || 0), 0);
  const devPct = total ? (100 * (num(d.ok) || 0)) / total : null;
  const srvPct = successPct(window24h);
  return (
    <Panel title="Device reports" description="What phones and TVs saw, all time" headingLevel={3}>
      {!device ? <EmptyState title="The server sent no device reports." compact /> : (
        <KV rows={[
          ['Ok', count(d.ok)], ['Empty', count(d.empty)], ['Error', count(d.error)], ['Timeout', count(d.timeout)],
          ['Device success', devPct == null ? (total === 0 ? 'No reports' : null) : `${fmtPctValue(devPct)} of ${fmtCount(total)}`],
          ['Server success', srvPct == null ? null : `${fmtPctValue(srvPct)} in 24h`],
          ['Last report', whenText(d.lastAt, now)],
        ]} />
      )}
    </Panel>
  );
}

/** Self-heal: drop accounts from the server and the APK, and learned variants. */
export function Selfheal({ selfheal, now }) {
  if (!selfheal) {
    return <Panel title="Self-heal" headingLevel={3}><EmptyState title="The server sent no self-heal data." compact /></Panel>;
  }
  const { drops, variants } = selfheal;
  const varCols = [
    { key: 'variant', label: 'Variant', phone: 'title', render: (r) => <span className="con-pv-mono">{String(r.variant)}</span> },
    {
      key: 'rank', label: 'Rank', sortable: false,
      render: (r) => (r.demoted_until && toMs(r.demoted_until) > (now ?? 0) ? <StatusBadge tone="warn" label="Demoted" size="sm" />
        : r.promoted_at ? <StatusBadge tone="ok" label="Promoted" size="sm" /> : <span className="con-muted">Normal</span>),
    },
    { key: 'ok', label: 'Ok', align: 'num', render: (r) => v(count(r.ok)) },
    { key: 'fail', label: 'Fail', align: 'num', render: (r) => v(count(r.fail)) },
    { key: 'streak_fail', label: 'Fails in a row', align: 'num', phone: 'hide', render: (r) => v(count(r.streak_fail)) },
    { key: 'last_reason', label: 'Last reason', sortable: false, render: (r) => (r.last_reason ? <span className="con-pv-mono">{String(r.last_reason)}</span> : NONE) },
  ];
  return (
    <Panel title="Self-heal" description="What our filter kept, and the learned variant order" headingLevel={3}>
      {!drops.length && !variants.length && <EmptyState title="No self-heal data yet." compact />}
      {drops.length > 0 && (
        <>
          <h4 className="con-pv-sub">Drop accounts</h4>
          <p className="con-pv-note">Dropped all means our filter kept nothing usable. That is not a dead provider.</p>
          <div className="con-pv-drops" style={{ marginTop: 8 }}>
            {drops.map((a, i) => {
              const reasons = dropReasons(a);
              const all = a.state === 'dropped-all';
              return (
                <div key={`${a.source}-${i}`} className="con-pv-drop" data-drop={a.source}>
                  <div className="con-pv-drop-head">
                    <b>{a.source === 'apk' ? 'APK' : a.source === 'server' ? 'Server' : String(a.source || 'Unknown')}</b>
                    <StatusBadge tone={all ? 'warn' : a.state === 'ok' ? 'ok' : 'info'} label={a.state ? String(a.state) : 'No state'} size="sm" />
                  </div>
                  <span className="con-pv-note">{dropCounts(a) || 'No counts'}</span>
                  {reasons.length > 0 && <div className="con-pv-chips">{reasons.map((r) => <span key={r} className="con-chip">{r}</span>)}</div>}
                  <span className="con-pv-heal-meta">
                    {[num(a.droppedAllCount) ? `Dropped all ${fmtCount(num(a.droppedAllCount))} times` : null,
                      a.tmdbId ? `Title ${a.tmdbId}` : null, whenText(a.at, now)].filter(Boolean).join(' · ') || 'No data'}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
      {variants.length > 0 && (
        <>
          <h4 className="con-pv-sub">Variants</h4>
          <DataTable label="Learned variants" columns={varCols} rows={variants} rowKey={(r) => String(r.variant)} defaultSort={{ key: 'ok', dir: 'desc' }} />
        </>
      )}
    </Panel>
  );
}
