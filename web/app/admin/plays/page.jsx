'use client';
import { useState } from 'react';
import { Skeleton } from '../../../components/ui';
import { useAdminData } from '../../../lib/adminHooks';
import { poster } from '../../../lib/api';
import { asPct, fmtAgo, fmtInt, fmtPct, rateTone } from '../../../lib/adminStatus';

const RANGES = ['24h', '7d', '30d'];
const NONE = 'No plays in this range.';

const Bar = ({ pct, tone = 'mid' }) => (
  <span className="ops-hbar" aria-hidden="true"><span className={`ops-hbar-fill ops-fill-${tone}`} style={{ width: `${Math.max(0, Math.min(100, pct || 0))}%` }} /></span>
);

const titleName = (t) => t.title || `${t.type === 'tv' ? 'TV' : 'Movie'} ${t.tmdbId}`;
const failTone = (pct) => (pct == null ? '' : `st-${pct <= 5 ? 'ok' : pct <= 20 ? 'warn' : 'bad'}`);

function TitleTable({ label, rows, now }) {
  return (
    <section className="ops-panel">
      <h3 className="ops-h3">{label}</h3>
      <div className="st-wrap">
        <table className="st-table" aria-label={label}>
          <thead><tr><th>Title</th><th className="st-num">Plays</th><th className="st-num">Fails</th><th>Audio</th><th>Client</th><th className="st-num">Last</th></tr></thead>
          <tbody>
            {rows.map(t => (
              <tr key={`${t.type}:${t.tmdbId}`}>
                <td className="st-name">
                  {t.posterPath && <img src={poster(t.posterPath, 'w92')} alt="" width={23} height={34} loading="lazy" style={{ verticalAlign: 'middle', marginRight: 8 }} />}
                  {titleName(t)}
                  {t.year && <span className="st-sub"> {t.year}</span>}
                  {t.episodes ? <span className="st-sub"> {t.episodes} ep</span> : null}
                </td>
                <td className="st-num">{fmtInt(t.plays)}</td>
                <td className={`st-num ${t.fails ? 'st-warn' : ''}`}>{fmtInt(t.fails)}</td>
                <td className={t.languages?.[0] === 'Telugu' ? 'st-ok' : ''}>{(t.languages || []).join(', ') || '-'}</td>
                <td>{(t.clients || []).join(', ')}</td>
                <td className="st-num">{fmtAgo(t.lastAt, now) ?? '-'}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="st-none">{NONE}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Breakdown({ label, rows, total, withFailRate = false }) {
  return (
    <section className="ops-panel">
      <h3 className="ops-h3">{label}</h3>
      <table className="st-table" aria-label={label}>
        <tbody>
          {rows.map(r => {
            const share = total ? (r.plays / total) * 100 : 0;
            const fail = withFailRate ? asPct(r.failRate) : null;
            return (
              <tr key={r.key}>
                <td className={`st-name ${r.key === 'Telugu' ? 'st-ok' : ''}`}>{r.key === '-' ? 'unknown' : r.key}</td>
                <td className="st-num ops-w-num">{fmtInt(r.plays)}<span className="st-sub"> {fmtPct(share)}</span></td>
                {withFailRate && <td className={`st-num ${failTone(fail)}`}>{fmtPct(fail) ?? '-'}</td>}
                <td className="ops-w-bar"><Bar pct={share} tone={r.key === 'Telugu' ? 'ok' : 'mid'} /></td>
              </tr>
            );
          })}
          {!rows.length && <tr><td className="st-none">{NONE}</td></tr>}
        </tbody>
      </table>
    </section>
  );
}

export default function AdminPlaysPage() {
  const [range, setRange] = useState('24h');
  const { data, error, loading } = useAdminData(`/api/admin/plays?range=${range}`);
  const t = data?.totals || {};
  const telugu = asPct(t.teluguShare);
  const fail = asPct(t.failRate);
  const now = Date.now();

  return (
    <>
      <div className="ops-controls">
        <div className="st-sorts" role="group" aria-label="Range">
          {RANGES.map(r => (
            <button key={r} type="button" className={`st-sortbtn ${range === r ? 'on' : ''}`}
                    aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>
          ))}
        </div>
        {loading && data && <span className="st-hint">loading…</span>}
      </div>

      {error && <p className="st-err" role="alert">Cannot load plays: {error}</p>}
      {!data && !error && <div aria-busy="true"><Skeleton width="100%" height={140} /></div>}

      {data && (
        <>
          <section className="ops-hero" aria-label="Telugu share">
            <span className={`ops-hero-v st-${rateTone(telugu)}`} data-testid="telugu-share">{fmtPct(telugu) ?? '-'}</span>
            {/* Rows are per UTC day: the range starts at the first day it reads (review 2026-12-19 L3). */}
            <span className="ops-hero-k">{Number.isFinite(data.since)
              ? `Telugu share of plays since ${new Date(data.since).toISOString().slice(0, 10)} (UTC)`
              : `Telugu share of plays, last ${range}`}</span>
            <span className="st-sub">{fmtInt(t.teluguPlays ?? 0)} of {fmtInt(t.knownLangPlays ?? t.ok ?? 0)} played sessions with a known audio language had Telugu audio.</span>
          </section>

          <section className="st-summary" aria-label="Plays">
            <div className="st-stat"><span className="st-stat-v ops-stat-sm" data-testid="plays-total">{fmtInt(t.plays ?? 0)}</span><span className="st-stat-k">Plays</span></div>
            <div className="st-stat"><span className="st-stat-v ops-stat-sm">{fmtInt(t.ok ?? 0)}</span><span className="st-stat-k">Played</span></div>
            <div className="st-stat"><span className="st-stat-v ops-stat-sm">{fmtInt(t.fails ?? 0)}</span><span className="st-stat-k">Failed</span></div>
            <div className="st-stat"><span className={`st-stat-v ops-stat-sm ${failTone(fail)}`} data-testid="plays-fail-rate">{fmtPct(fail) ?? '-'}</span><span className="st-stat-k">Failure rate</span></div>
          </section>

          {data.titlesPending > 0 && (
            <p className="st-hint">{data.titlesPending} title name{data.titlesPending === 1 ? '' : 's'} still loading from TMDB.</p>
          )}

          <TitleTable label="Most played" rows={data.top || []} now={now} />
          <TitleTable label="Recently played" rows={data.recent || []} now={now} />

          <div className="ops-grid2">
            <Breakdown label="By language" rows={data.byLanguage || []} total={t.plays} />
            <Breakdown label="By client" rows={data.byClient || []} total={t.plays} />
            <Breakdown label="By provider" rows={data.byProvider || []} total={t.plays} withFailRate />
            <Breakdown label="By app version" rows={data.byAppVersion || []} total={t.plays} />
            <Breakdown label="By resolve path" rows={data.byResolvePath || []} total={t.plays} />
          </div>

          {(data.persistent === false || (data.notes || []).length > 0) && (
            <section className="ops-panel" aria-label="Notes">
              <h3 className="ops-h3">How to read these numbers</h3>
              <ul className="ops-notes">
                {(data.notes || []).map(n => <li key={n}>{n}</li>)}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
