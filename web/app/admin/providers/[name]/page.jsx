'use client';
import { useState } from 'react';
import { Skeleton } from '../../../../components/ui';
import StatusBadge from '../../../../components/admin/StatusBadge';
import LineChart from '../../../../components/admin/LineChart';
import { useAdminData } from '../../../../lib/adminHooks';
import { RepairsPanel } from '../../../../components/admin/Repairs';
import { fmtAgo, fmtInt, fmtMs, providerStatus, rateTone, successRate, toMs } from '../../../../lib/adminStatus';

const RANGES = ['1h', '24h', '7d', '30d'];
const C = { calls: 'var(--paper-2)', ok: 'var(--color-success)', error: 'var(--color-danger)', timeout: 'var(--color-warn)', p50: 'var(--paper-2)', p95: 'var(--color-warn)' };

/** The detail payload may carry the series as { step, points } or as a bare array. */
const pointsOf = (ts) => (Array.isArray(ts) ? ts : ts?.points || []);

function KV({ rows }) {
  return (
    <dl className="ops-kv">
      {rows.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v ?? <span className="st-none">-</span>}</dd></div>
      ))}
    </dl>
  );
}

const when = (ts) => {
  const t = toMs(ts);
  return t == null ? null : `${new Date(t).toLocaleString('en-IN', { hour12: false })} (${fmtAgo(ts)})`;
};

// Selfheal (2026-12-19): one drop account as a line. dropped-all means the
// upstream listed rows and our filter kept nothing usable: not a dead provider.
const dropLine = (a) => {
  const why = Object.entries(a.drops || {}).map(([k, n]) => `${k} ${n}`).join(', ');
  return `${a.state}: found ${a.found}, kept ${a.kept}, usable ${a.usable}${why ? ` (${why})` : ''}${a.droppedAllCount ? `, ${a.droppedAllCount} times` : ''}`;
};
const variantLine = (v) => `${v.variant}${v.promoted_at ? ' (promoted)' : ''}${v.demoted_until ? ' (demoted)' : ''} ok ${v.ok ?? 0} / fail ${v.fail ?? 0}`;

export default function AdminProviderPage({ params }) {
  const name = decodeURIComponent(params?.name || '');
  const [range, setRange] = useState('24h');
  const detail = useAdminData(`/api/admin/providers/${encodeURIComponent(name)}`, { refreshMs: 30000 });
  const series = useAdminData(range === '24h' ? null : `/api/admin/timeseries?provider=${encodeURIComponent(name)}&range=${range}`);

  if (detail.error && !detail.data) return <p className="st-err" role="alert">Cannot load {name}: {detail.error}</p>;
  const p = detail.data;
  if (!p) return <div aria-busy="true"><Skeleton width="40%" height={28} /><Skeleton width="100%" height={200} style={{ marginTop: 16 }} /></div>;

  const points = range === '24h' ? pointsOf(p.timeseries) : pointsOf(series.data);
  const w = p.window24h || {};
  const rate = successRate(w);
  const s = providerStatus(p);
  const c = p.canary || {};
  const h = p.heal || {};
  const b = p.breaker || {};
  const d = p.device || {};
  const r = p.route || {};
  const sh = p.selfheal || {};
  const acct = (src) => (sh.drops || []).find((a) => a.source === src);
  const showSelfheal = (sh.drops || []).length > 0 || (sh.variants || []).length > 0;

  return (
    <>
      <p className="ops-crumb"><a className="ops-link" href="/admin">Overview</a> / {name}</p>
      <header className="ops-detail-head">
        <h2 className="ops-h2 ops-h2-lg">{name}</h2>
        <StatusBadge provider={p} />
        {s.reasons.length > 0 && <span className="st-sub">{s.reasons.join(', ')}</span>}
      </header>

      <section className="st-summary" aria-label="Last 24 hours">
        {[['Calls 24h', fmtInt(w.calls ?? 0)],
          ['Success 24h', rate == null ? '-' : <b className={`st-${rateTone(rate)}`}>{rate}%</b>],
          ['p50 / p95', `${fmtMs(w.p50Ms) ?? '-'} / ${fmtMs(w.p95Ms) ?? '-'}`],
          ['Telugu rows 24h', fmtInt(w.teluguRows ?? 0)],
          ['Streams 24h', fmtInt(w.streams ?? 0)],
          ['Empty / error / timeout', `${w.empty ?? 0} / ${w.error ?? 0} / ${w.timeout ?? 0}`]].map(([k, v]) => (
          <div key={k} className="st-stat"><span className="st-stat-v ops-stat-sm">{v}</span><span className="st-stat-k">{k}</span></div>
        ))}
      </section>

      <div className="ops-controls">
        <div className="st-sorts" role="group" aria-label="Range">
          {RANGES.map(r => (
            <button key={r} type="button" className={`st-sortbtn ${range === r ? 'on' : ''}`}
                    aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>
          ))}
        </div>
        {series.loading && range !== '24h' && <span className="st-hint">loading…</span>}
        {series.error && range !== '24h' && <span className="st-bad">{series.error}</span>}
      </div>
      <div className="ops-charts">
        <LineChart title="Calls" points={points}
                   series={[{ key: 'calls', label: 'calls', color: C.calls }, { key: 'ok', label: 'ok', color: C.ok },
                            { key: 'error', label: 'error', color: C.error }, { key: 'timeout', label: 'timeout', color: C.timeout }]} />
        <LineChart title="Latency" points={points} format={(v) => fmtMs(v) || '0'}
                   series={[{ key: 'p50Ms', label: 'p50', color: C.p50 }, { key: 'p95Ms', label: 'p95', color: C.p95 }]} />
      </div>

      <div className="ops-grid2">
        <section className="ops-panel">
          <h3 className="ops-h3">Canary</h3>
          <KV rows={[['State', c.state], ['Telugu found', c.teluguOk == null ? null : c.teluguOk ? 'yes' : 'no'],
                     ['Last run', when(c.lastRun)], ['Last ok', when(c.lastOk)],
                     ['Runs / fails', c.runs == null ? null : `${c.runs} / ${c.fails ?? 0}`], ['Last error', c.lastError]]} />
        </section>
        <section className="ops-panel">
          <h3 className="ops-h3">Heal and breaker</h3>
          <KV rows={[['Heal state', h.state], ['Attempts / failed', h.attempts == null ? null : `${h.attempts} / ${h.failed ?? 0}`],
                     ['Next attempt', when(h.nextAllowedAt)], ['Quarantined at', when(h.quarantinedAt)],
                     ['Breaker', b.open ? 'open' : 'closed'],
                     ['Misses / trips / throttles', `${b.misses ?? 0} / ${b.trips ?? 0} / ${b.throttles ?? 0}`]]} />
        </section>
        <section className="ops-panel">
          <h3 className="ops-h3">Route</h3>
          <KV rows={[['Web / APK', r.web ? `${r.web} / ${r.apk}` : null],
                     ['Hosts', Object.entries(r.hosts || {}).map(([k, v]) => `${k}: ${v.web} / ${v.apk}`).join(', ') || null],
                     ['Proxy reason', r.proxyReason],
                     ['Checked', r.checkedAt ? <span className={r.stale ? 'st-bad' : undefined}>{r.checkedAt}{r.stale ? ` (over ${r.staleAfterDays} days, recheck)` : ''}</span> : <span className="st-bad">never</span>]]} />
        </section>
        <section className="ops-panel">
          <h3 className="ops-h3">Device reports</h3>
          <KV rows={[['ok / empty', `${d.ok ?? 0} / ${d.empty ?? 0}`], ['error / timeout', `${d.error ?? 0} / ${d.timeout ?? 0}`],
                     ['Last report', when(d.lastAt)]]} />
        </section>
        {showSelfheal && (
          <section className="ops-panel">
            <h3 className="ops-h3">Self-heal</h3>
            <KV rows={[['Server drops', acct('server') ? dropLine(acct('server')) : null],
                       ['Server title', acct('server') ? `${acct('server').tmdbId || '-'}, ${when(acct('server').at) || '-'}` : null],
                       ['APK drops', acct('apk') ? dropLine(acct('apk')) : null],
                       ['APK title', acct('apk') ? `${acct('apk').tmdbId || '-'}, ${when(acct('apk').at) || '-'}` : null],
                       ['Variants', (sh.variants || []).length ? (sh.variants || []).map((v) => <div key={v.variant}>{variantLine(v)}</div>) : null]]} />
          </section>
        )}
      </div>

      <RepairsPanel name={name} problem={p.problem} repairs={p.repairs} onChanged={detail.reload} />

      <section className="ops-panel">
        <h3 className="ops-h3">Recent errors</h3>
        <ol className="ops-feed">
          {(p.recentErrors || []).map((e, i) => (
            <li key={`${e.ts}-${i}`} className="ops-feed-row">
              <span className="st-sub">{fmtAgo(e.ts) || ''}</span>
              <span className="ops-err-text ops-err-wide">{e.message}</span>
              {e.origin && <span className="st-tag">{e.origin}</span>}
            </li>
          ))}
          {!(p.recentErrors || []).length && <li className="st-none">No recent errors.</li>}
        </ol>
      </section>
    </>
  );
}
