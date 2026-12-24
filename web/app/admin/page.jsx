'use client';
import '../../components/admin/overview/overview.css';
import { staleText } from '../../lib/adminFormat';
import { useAdminHeader } from '../../components/admin/ShellContext';
import { StaleNote } from '../../components/admin/States';
import TimeChart, { OUTCOME_SERIES } from '../../components/admin/TimeChart';
import AttentionPanel from '../../components/admin/overview/AttentionPanel';
import LiveCalls from '../../components/admin/overview/LiveCalls';
import OverviewTiles from '../../components/admin/overview/OverviewTiles';
import ProvidersPanel from '../../components/admin/overview/ProvidersPanel';
import SystemPanel from '../../components/admin/overview/SystemPanel';
import VerdictBanner from '../../components/admin/overview/VerdictBanner';
import { STALE_MS, isPending, toHourly, verdict } from '../../components/admin/overview/model';
import { useNow, useOverviewSources } from '../../components/admin/overview/useOverview';


/**
 * Overview (docs/admin-redesign.md section 2): is anything broken for viewers
 * now, and what needs a decision. Problems first, then the 24 h numbers, then
 * calls, providers, live calls and the system.
 */
export default function AdminOverviewPage() {
  const now = useNow(5000);
  const src = useOverviewSources();
  const { live, heals, system, plays, ts24 } = src;
  const overview = live.overview;

  useAdminHeader({
    title: 'Overview', updatedAt: live.updatedAt, error: live.error, mode: live.mode === 'polling' ? 'polling' : null,
    loading: src.refreshing, onRefresh: src.refresh,
  });

  // Wait for both answers the line rests on, so it never flips from "Nothing needs you" a moment later.
  const verdictLoading = isPending(heals) || isPending(plays) || (!overview && !live.error);
  const sourceErrors = [
    !heals.data && heals.error ? 'problems' : null,
    !plays.data && plays.error ? 'plays' : null,
    !overview && live.error ? 'providers' : null,
  ].filter(Boolean);
  const stale = overview && now != null ? staleText({ error: live.error, updatedAt: live.updatedAt, now, staleAfterMs: STALE_MS }) : null;
  const hourly = toHourly(ts24.data);

  return (
    <div className="con-ov">
      {stale && <StaleNote>{stale}</StaleNote>}

      <VerdictBanner loading={verdictLoading} sourceErrors={sourceErrors}
                     v={verdict({ heals: heals.data, plays: plays.data, providers: overview?.providers })} />
      <AttentionPanel heals={heals} now={now} />
      <OverviewTiles overview={overview} overviewError={live.error} plays={plays} ts7d={src.ts7d} now={now} />

      <div className="con-ov-flow">
        <div className="con-ov-chart" id="ov-calls">
          <TimeChart title="Provider calls, last 24 hours" description="One bar per hour, all providers, by outcome." variant="bar" height={240}
                     points={hourly} series={OUTCOME_SERIES} loading={isPending(ts24)} error={!ts24.data ? ts24.error : null}
                     onRetry={ts24.reload} emptyText="No provider calls in the last 24 hours." />
        </div>
        <LiveCalls live={live} now={now} />
        <ProvidersPanel overview={overview} error={live.error} onRetry={live.reload} now={now} />
      </div>

      <SystemPanel overview={overview} system={system} now={now} />
    </div>
  );
}
