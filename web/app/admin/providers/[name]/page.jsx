'use client';
// One provider: does it work, why not, is it fixing itself, what can I do.
// Data: GET /api/admin/providers/:name (routes/admin.js provider()), and
// /api/admin/timeseries for the chart range and the previous-day change.
// Spec: docs/admin-redesign.md section 2, "Provider detail".
import { useCallback, useEffect, useMemo, useState } from 'react';
import '../../../../components/admin/provider/provider.css';
import { useAdminData } from '../../../../lib/adminHooks';
import { staleText } from '../../../../lib/adminFormat';
import { useAdminHeader, useAdminRange } from '../../../../components/admin/ShellContext';
import { EmptyState, ErrorState, Skel, StaleNote } from '../../../../components/admin/States';
import Summary from '../../../../components/admin/provider/Summary';
import Tiles from '../../../../components/admin/provider/Tiles';
import Charts from '../../../../components/admin/provider/Charts';
import Errors from '../../../../components/admin/provider/Errors';
import Repairs from '../../../../components/admin/provider/Repairs';
import { Canary, Device, HealBreaker, Route, Selfheal } from '../../../../components/admin/provider/Details';
import { normalizeDetail, pointsOf } from '../../../../components/admin/provider/model';

const RANGES = ['1h', '24h', '7d', '30d'];
const CRUMB = [{ href: '/admin', label: 'Overview' }];
const REFRESH_MS = 30000;
const STALE_MS = 60000;

const decode = (s) => { try { return decodeURIComponent(s || ''); } catch { return String(s || ''); } };
const seriesPath = (name, range) => `/api/admin/timeseries?provider=${encodeURIComponent(name)}&range=${range}`;

/** The clock, read after mount only (server and client HTML must match), ticking every 15 s. */
function useNow() {
  const [now, setNow] = useState(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export default function AdminProviderPage({ params }) {
  const name = decode(params?.name);
  const range = useAdminRange(RANGES, '24h');
  const now = useNow();
  const detail = useAdminData(`/api/admin/providers/${encodeURIComponent(name)}`, { refreshMs: REFRESH_MS });
  const s7 = useAdminData(seriesPath(name, '7d'));
  const other = range === '1h' || range === '30d';
  const sx = useAdminData(other ? seriesPath(name, range) : null);
  const { updatedAt } = detail;
  const [refreshing, setRefreshing] = useState(false);

  const { reload: reloadDetail } = detail;
  const { reload: reload7 } = s7;
  const { reload: reloadX } = sx;
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try { await Promise.all([reloadDetail(), reload7(), other ? reloadX() : null]); } finally { setRefreshing(false); }
  }, [reloadDetail, reload7, reloadX, other]);

  const notFound = Boolean(detail.error && /^PROVIDER_NOT_FOUND\b|^HTTP 404$/.test(detail.error) && !detail.data);
  useAdminHeader({
    title: name || 'Provider', crumb: CRUMB, ranges: notFound ? null : RANGES, defaultRange: '24h',
    updatedAt, error: notFound ? null : detail.error, loading: refreshing, onRefresh: notFound ? undefined : refresh,
  });

  const d = useMemo(() => (detail.data ? normalizeDetail(detail.data, name) : null), [detail.data, name]);
  const points7d = s7.data ? pointsOf(s7.data) : s7.error ? null : undefined;

  if (notFound) {
    return (
      <div className="con-pv">
        <EmptyState title={`No provider named ${name}.`} hint="Check the name, or pick a provider on the overview."
                    action={<a className="con-btn" href="/admin">Back to overview</a>} />
      </div>
    );
  }
  if (!d && detail.error) {
    return (
      <div className="con-pv">
        <ErrorState title={`Cannot load ${name}.`} message={detail.error} onRetry={() => detail.reload()} />
      </div>
    );
  }
  if (!d) return <Loading />;

  let chart;
  if (range === '24h') chart = { points: d.timeseries, loading: false, error: null, onRetry: undefined };
  else if (range === '7d') chart = { points: points7d || null, loading: s7.loading && !s7.data, error: s7.data ? null : s7.error, onRetry: () => s7.reload() };
  else chart = { points: sx.data ? pointsOf(sx.data) : null, loading: sx.loading && !sx.data, error: sx.data ? null : sx.error, onRetry: () => sx.reload() };
  if (!chart.loading && !chart.error && chart.points == null) { chart.points = []; chart.emptyText = 'The server sent no series for this range.'; }

  const stale = now != null ? staleText({ error: detail.error, updatedAt, now, staleAfterMs: STALE_MS }) : null;
  const liveHeals = d.repairs ? d.repairs.current.length : 0;

  return (
    <div className="con-pv">
      {stale && <StaleNote>{stale}</StaleNote>}

      <Summary d={d} now={now} liveHeals={liveHeals} />

      <section className="con-pv-section" aria-labelledby="pv-24h">
        <h2 className="con-pv-h" id="pv-24h">Last 24 hours</h2>
        <Tiles d={d} points7d={points7d} step7d={s7.data?.step} />
      </section>

      <section className="con-pv-section" aria-labelledby="pv-trend">
        <h2 className="con-pv-h" id="pv-trend">Trend</h2>
        <Charts range={range} {...chart} />
      </section>

      <Repairs name={d.name} repairs={d.repairs} now={now} onChanged={refresh} />
      <Errors list={d.recentErrors} now={now} />

      <section className="con-pv-section" aria-labelledby="pv-detail">
        <h2 className="con-pv-h" id="pv-detail">Detail</h2>
        <div className="con-pv-cols3">
          <Canary canary={d.canary} now={now} />
          <HealBreaker heal={d.heal} breaker={d.breaker} now={now} />
          <Device device={d.device} window24h={d.window24h} now={now} />
        </div>
        <div className="con-pv-cols">
          <Route route={d.route} />
          <Selfheal selfheal={d.selfheal} now={now} />
        </div>
      </section>
    </div>
  );
}

/** Skeleton of the final layout, so nothing jumps when the data lands. */
function Loading() {
  return (
    <div className="con-pv" aria-busy="true" aria-label="Loading provider">
      <div className="con-pv-now"><Skel w={120} h={22} r={11} /><Skel w="60%" h={14} /></div>
      <section className="con-pv-section">
        <Skel w={110} h={12} />
        <Tiles loading />
      </section>
      <section className="con-pv-section">
        <Skel w={60} h={12} />
        <div className="con-pv-charts">
          <div className="con-pv-wide"><Skel h={260} /></div>
          <Skel h={260} /><Skel h={260} />
        </div>
      </section>
      <div className="con-pv-cols"><Skel h={240} /><Skel h={240} /></div>
    </div>
  );
}
