'use client';
import { useEffect, useState } from 'react';
import AnalyticsView, { STALE_MS } from '../../../components/admin/analytics/AnalyticsView';
import { RANGES } from '../../../components/admin/analytics/model';
import { useAnalyticsData } from '../../../components/admin/analytics/useAnalyticsData';
import { useAdminHeader, useAdminRange } from '../../../components/admin/ShellContext';

/**
 * Analytics: trends per range, Telugu first (docs/admin-redesign.md).
 * Problems, then what changed, then Telugu, traffic, trends and providers.
 */
export default function AdminAnalyticsPage() {
  const range = useAdminRange(RANGES, '24h');
  const loads = useAnalyticsData(range);
  // The clock is read after mount only, so server and client HTML match.
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { setNow(Date.now()); }, [loads.analytics.at]);

  useAdminHeader({
    title: 'Analytics', ranges: RANGES, defaultRange: '24h', staleAfterMs: STALE_MS,
    updatedAt: loads.analytics.at, error: loads.analytics.error, loading: loads.loading, onRefresh: loads.reload,
  });

  return <AnalyticsView range={range} loads={loads} now={now} onRetry={loads.reload} />;
}
