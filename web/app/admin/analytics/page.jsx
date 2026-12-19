'use client';
import { useState } from 'react';
import { Skeleton } from '../../../components/ui';
import { useAdminData } from '../../../lib/adminHooks';
import { asPct, fmtInt, fmtMs, fmtPct, normaliseShare, rateTone } from '../../../lib/adminStatus';

const RANGES = ['24h', '7d', '30d'];

const Bar = ({ pct, tone = 'mid' }) => (
  <span className="ad-hbar" aria-hidden="true"><span className={`ad-hbar-fill ad-fill-${tone}`} style={{ width: `${Math.max(0, Math.min(100, pct || 0))}%` }} /></span>
);

export default function AdminAnalyticsPage() {
  const [range, setRange] = useState('24h');
  const { data, error, loading } = useAdminData(`/api/admin/analytics?range=${range}`);
  const telugu = asPct(data?.teluguHitRate);
  const cache = asPct(data?.cacheHitRate);
  const pb = data?.playback || {};
  const fail = asPct(pb.failRate);
  const share = normaliseShare(data?.providerShare);

  return (
    <>
      <div className="ad-controls">
        <div className="st-sorts" role="group" aria-label="Range">
          {RANGES.map(r => (
            <button key={r} type="button" className={`st-sortbtn ${range === r ? 'on' : ''}`}
                    aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>
          ))}
        </div>
        {loading && data && <span className="st-hint">loading…</span>}
      </div>

      {error && <p className="st-err" role="alert">Cannot load analytics: {error}</p>}
      {!data && !error && <div aria-busy="true"><Skeleton width="100%" height={140} /></div>}

      {data && (
        <>
          <section className="ad-hero" aria-label="Telugu hit rate">
            <span className={`ad-hero-v st-${rateTone(telugu)}`} data-testid="telugu-hit-rate">{fmtPct(telugu) ?? '-'}</span>
            <span className="ad-hero-k">Telugu hit rate, last {range}</span>
            <span className="st-sub">Share of stream answers with at least one Telugu row.</span>
          </section>

          <section className="st-summary" aria-label="Volume">
            {[['Requests', fmtInt(data.requests ?? 0)], ['Stream requests', fmtInt(data.streamRequests ?? 0)],
              ['Titles', fmtInt(data.titles ?? 0)], ['Cache hit rate', cache == null ? 'not measured' : fmtPct(cache)]].map(([k, v]) => (
              <div key={k} className="st-stat"><span className="st-stat-v ad-stat-sm">{v}</span><span className="st-stat-k">{k}</span>
                {k === 'Cache hit rate' && cache == null && data.cacheHitRateReason && <span className="st-sub">{data.cacheHitRateReason}</span>}
              </div>
            ))}
          </section>

          <div className="ad-grid2">
            <section className="ad-panel">
              <h3 className="ad-h3">Provider share</h3>
              <table className="st-table">
                <tbody>
                  {share.map(r => (
                    <tr key={r.provider}><td className="st-name">{r.provider}</td>
                      <td className="st-num ad-w-num">{fmtPct(r.pct)}<span className="st-sub"> {fmtInt(r.rows)} rows</span></td><td className="ad-w-bar"><Bar pct={r.pct} /></td></tr>
                  ))}
                  {!share.length && <tr><td className="st-none">No stream rows in this range.</td></tr>}
                </tbody>
              </table>
            </section>
            <section className="ad-panel">
              <h3 className="ad-h3">Playback</h3>
              <dl className="ad-kv">
                <div><dt>Reports</dt><dd>{fmtInt(pb.reports ?? 0)}</dd></div>
                <div><dt>Startup p50 / p95</dt><dd>{fmtMs(pb.startupP50Ms) ?? '-'} / {fmtMs(pb.startupP95Ms) ?? '-'}</dd></div>
                <div><dt>Fail rate</dt><dd className={fail == null ? '' : `st-${fail <= 5 ? 'ok' : fail <= 20 ? 'warn' : 'bad'}`}>{fmtPct(fail) ?? '-'}</dd></div>
                <div><dt>Stalls</dt><dd>{fmtInt(pb.stalls ?? 0)}</dd></div>
              </dl>
            </section>
          </div>

          <section className="ad-panel">
            <h3 className="ad-h3">Device vs server success</h3>
            <div className="st-wrap">
              <table className="st-table">
                <thead><tr><th>Provider</th><th className="st-num">Device ok</th><th className="st-num">Server ok</th><th className="st-num">Gap</th></tr></thead>
                <tbody>
                  {(data.deviceVsServer || []).map(r => {
                    const dv = asPct(r.deviceOkRate);
                    const sv = asPct(r.serverOkRate);
                    const gap = dv != null && sv != null ? dv - sv : null;
                    return (
                      <tr key={r.provider}>
                        <td className="st-name">{r.provider}</td>
                        <td className="st-num">{fmtPct(dv) ?? '-'}</td>
                        <td className="st-num">{fmtPct(sv) ?? '-'}</td>
                        <td className={`st-num ${gap == null ? '' : Math.abs(gap) >= 20 ? 'st-warn' : ''}`}>{gap == null ? '-' : `${gap > 0 ? '+' : ''}${Math.round(gap)} pts`}</td>
                      </tr>
                    );
                  })}
                  {!(data.deviceVsServer || []).length && <tr><td colSpan={4} className="st-none">No device reports in this range.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          {(data.history?.persistent === false || (data.notes || []).length > 0) && (
            <section className="ad-panel" aria-label="Notes">
              <h3 className="ad-h3">How to read these numbers</h3>
              <ul className="ad-notes">
                {data.history?.persistent === false && <li className="st-warn">{data.history.note || 'Metrics history is not persistent.'}</li>}
                {(data.notes || []).map(n => <li key={n}>{n}</li>)}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
