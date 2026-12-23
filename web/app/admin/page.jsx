'use client';
import { useEffect, useState } from 'react';
import { Skeleton } from '../../components/ui';
import StatusBadge from '../../components/admin/StatusBadge';
import { adminFetch, AdminAuthError } from '../../lib/adminApi';
import { startLive } from '../../lib/adminLive';
import { useAdminData } from '../../lib/adminHooks';
import { NeedsAttention } from '../../components/admin/Repairs';
import {
  fmtAgo, fmtInt, fmtMB, fmtMs, fmtUptime, lastError, mergeLiveOverview, rateTone, successRate,
} from '../../lib/adminStatus';

const Dash = () => <span className="st-none">-</span>;
const MAX_CALLS = 60;

function SystemStrip({ overview, system }) {
  const m = overview?.memory || system?.memory || {};
  const items = [
    ['Uptime', fmtUptime(overview?.uptimeSec)],
    ['RSS', fmtMB(m.rssMB)],
    ['Heap used', fmtMB(m.heapUsedMB)],
    ['External', fmtMB(m.externalMB)],
    ['Load (1 m)', system?.loadavg ? `${Number(system.loadavg[0]).toFixed(2)} / ${system.cpuCount ?? '?'} cpu` : null],
    ['Process errors', system ? fmtInt(system.processErrors ?? 0) : null],
    ['Store', overview?.store ? `${overview.store.mode} v${overview.store.schemaVersion}` : null],
    ['API', system?.versions?.api ? `v${system.versions.api}` : null],
    ['Node', system?.nodeVersion || null],
  ];
  const h = overview?.history || system?.history;
  return (
    <>
    <section className="st-summary ops-strip" aria-label="System">
      {items.map(([k, v]) => (
        <div key={k} className="st-stat">
          <span className="st-stat-v ops-stat-sm">{v ?? '-'}</span>
          <span className="st-stat-k">{k}</span>
        </div>
      ))}
    </section>
    {h && (h.persistent === false || h.lastFlushError) && (
      <p className="st-note ops-warn-note" role="status">
        {h.persistent === false ? (h.note || 'Metrics history is not persistent.') : `History flush failed: ${h.lastFlushError}`}
      </p>
    )}
    </>
  );
}

function ProviderTable({ providers, now }) {
  return (
    <div className="st-wrap">
      <table className="st-table ops-providers">
        <thead>
          <tr>
            <th>Provider</th><th>Status</th>
            <th className="st-num">Calls 24h</th><th className="st-num">Success 24h</th>
            <th className="st-num">p50</th><th className="st-num">p95</th>
            <th className="st-num">Telugu rows</th><th>Last error</th>
          </tr>
        </thead>
        <tbody>
          {providers.map(p => {
            const w = p.window24h || {};
            const rate = successRate(w);
            const err = lastError(p);
            return (
              <tr key={p.name} data-provider={p.name} className={p.enabled === false ? 'st-off' : ''}>
                <td><a className="st-name ops-link" href={`/admin/providers/${encodeURIComponent(p.name)}`}>{p.name}</a></td>
                <td><StatusBadge provider={p} /></td>
                <td className="st-num">{fmtInt(w.calls ?? 0)}</td>
                <td className="st-num">
                  {rate == null ? <Dash /> : (
                    <span className="st-rate">
                      <b className={`st-${rateTone(rate)}`}>{rate}%</b>
                      <span className="st-sub">{w.ok ?? 0}/{w.calls}</span>
                    </span>
                  )}
                </td>
                <td className="st-num">{fmtMs(w.p50Ms) ?? <Dash />}</td>
                <td className="st-num">{fmtMs(w.p95Ms) ?? <Dash />}</td>
                <td className="st-num">{fmtInt(w.teluguRows ?? 0)}</td>
                <td className="ops-err-cell">
                  {err ? (
                    <span className="st-rate">
                      <span className="ops-err-text" title={err}>{err}</span>
                      <span className="st-sub">{fmtAgo(p.canary?.lastRun, now) || ''}</span>
                    </span>
                  ) : <Dash />}
                </td>
              </tr>
            );
          })}
          {!providers.length && <tr><td colSpan={8} className="st-none">No providers reported.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function CallFeed({ calls, mode, why }) {
  return (
    <section className="ops-panel" aria-label="Live calls">
      <h2 className="ops-h2">
        Live calls
        <span className={`ops-mode ops-mode-${mode}`} data-mode={mode}>
          {mode === 'live' ? 'live (SSE)' : mode === 'polling' ? 'polling every 5 s' : 'connecting'}
        </span>
      </h2>
      {mode === 'polling' && (
        <p className="st-note">The live stream is not reaching this page ({why}). Totals refresh every 5 s; per-call events need the stream.</p>
      )}
      <ol className="ops-feed">
        {calls.map((c, i) => (
          <li key={`${c.ts}-${c.provider}-${i}`} className="ops-feed-row">
            <span className="st-sub">{fmtAgo(c.ts) || ''}</span>
            <span className="st-name">{c.provider}</span>
            <span className={`ops-badge ops-${c.outcome === 'ok' ? 'ok' : c.outcome === 'empty' ? 'off' : 'bad'}`}>{c.outcome}</span>
            <span className="st-sub">{fmtMs(c.ms) || ''}</span>
            <span className="st-sub">{c.streams ?? 0} streams{c.telugu > 0 ? ` · ${c.telugu} Telugu` : ''}</span>
            {c.origin === 'canary' && <span className="st-tag">canary</span>}
          </li>
        ))}
        {!calls.length && <li className="st-none">{mode === 'live' ? 'Waiting for calls.' : 'No call events in this mode.'}</li>}
      </ol>
    </section>
  );
}

export default function AdminOverviewPage() {
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState(null);
  const [calls, setCalls] = useState([]);
  const [mode, setMode] = useState('connecting');
  const [why, setWhy] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const system = useAdminData('/api/admin/system', { refreshMs: 30000 });
  const heals = useAdminData('/api/admin/heals', { refreshMs: 30000 });

  useEffect(() => {
    let live = true;
    // First paint does not wait for the stream's first 5 s tick.
    adminFetch('/api/admin/overview')
      .then(d => { if (live) { setOverview(prev => mergeLiveOverview(prev, d)); setError(null); } })
      .catch(e => { if (live && !(e instanceof AdminAuthError)) setError(e.message); });
    const feed = startLive({
      // SSE overview events are compact; merge so detail fields survive.
      onOverview: (d) => { if (live) { setOverview(prev => mergeLiveOverview(prev, d)); setError(null); setNow(Date.now()); } },
      onCall: (c) => { if (live) setCalls(cs => [c, ...cs].slice(0, MAX_CALLS)); },
      onMode: (m, reason) => { if (live) { setMode(m); setWhy(reason || ''); } },
      onError: (e) => { if (live) setError(e.message); },
    });
    return () => { live = false; feed.stop(); };
  }, []);

  if (!overview && error) return <p className="st-err" role="alert">Cannot load the overview: {error}</p>;
  if (!overview) {
    return (
      <div aria-busy="true" aria-label="Loading overview">
        <section className="st-summary">{Array.from({ length: 4 }, (_, i) => <div className="st-stat" key={i}><Skeleton variant="text" width="60%" /></div>)}</section>
        <Skeleton width="100%" height={240} />
      </div>
    );
  }

  const t = overview.totals || {};
  return (
    <>
      <section className="st-summary" aria-label="Totals">
        {[['Requests', t.requests], ['Stream requests', t.streamRequests], ['Provider calls', t.providerCalls],
          ['Providers', overview.providers?.length ?? 0]].map(([k, v]) => (
          <div key={k} className="st-stat"><span className="st-stat-v">{fmtInt(v ?? 0)}</span><span className="st-stat-k">{k}</span></div>
        ))}
      </section>
      {error && <p className="st-err" role="alert">Last refresh failed: {error}</p>}
      <SystemStrip overview={overview} system={system.data} />
      <NeedsAttention data={heals.data} error={heals.error} now={now} />
      <h2 className="ops-h2">Providers</h2>
      <ProviderTable providers={overview.providers || []} now={now} />
      <CallFeed calls={calls} mode={mode} why={why} />
    </>
  );
}
