'use client';
import { useMemo } from 'react';
import { useAdminData } from '../../../lib/adminHooks';
import { normalizePlays } from './playsModel';

export const POLL_MS = 60000;

/**
 * GET /api/admin/plays for a range, polled every minute, through the shared
 * useAdminData (a failed refresh keeps the last good data; an answer for an
 * older range is never shown as the current one), made safe by normalizePlays.
 */
export default function usePlaysData(range, { pollMs = POLL_MS } = {}) {
  const r = useAdminData(`/api/admin/plays?range=${encodeURIComponent(range)}`, { refreshMs: pollMs });
  const data = useMemo(() => {
    const d = r.data == null ? null : normalizePlays(r.data);
    return d ? { ...d, range: d.range || range } : null;
  }, [r.data, range]);
  const bad = r.data != null && !data;
  return {
    data,
    error: bad ? 'The server answer is not a plays report.' : r.error,
    updatedAt: r.updatedAt,
    loading: r.loading || r.refreshing,
    reload: r.reload,
  };
}
