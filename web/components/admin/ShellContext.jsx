'use client';
import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { useUrlState } from '../../lib/adminUrlState';

/**
 * How a page talks to the shell header. A page that never calls
 * useAdminHeader gets its tab name as the title and no range or refresh
 * (the four pages from before the redesign work that way).
 *
 *   const range = useAdminRange(['24h', '7d', '30d'], '24h');   // from ?range=
 *   useAdminHeader({
 *     title: 'Plays',
 *     crumb: [{ href: '/admin', label: 'Overview' }],   // optional
 *     ranges: ['24h', '7d', '30d'], defaultRange: '24h',
 *     updatedAt,          // epoch ms of the last good data
 *     error,              // last refresh failed: shown as "Refresh failed"
 *     staleAfterMs,       // default 60000
 *     mode,               // 'live' | 'polling' | undefined (the Overview feed)
 *     loading,            // a refresh is running: the button spins
 *     onRefresh,          // shows the Refresh button
 *   });
 */
export const ShellCtx = createContext({ setHeader: () => {} });

export function useAdminHeader(h) {
  const { setHeader } = useContext(ShellCtx);
  const refresh = useRef(h.onRefresh);
  refresh.current = h.onRefresh;
  const hasRefresh = typeof h.onRefresh === 'function';
  const rangesKey = (h.ranges || []).join(',');
  const crumbKey = JSON.stringify(h.crumb || null);
  useEffect(() => {
    setHeader({
      title: h.title,
      crumb: h.crumb || null,
      ranges: h.ranges || null,
      defaultRange: h.defaultRange || (h.ranges ? h.ranges[0] : null),
      updatedAt: h.updatedAt ?? null,
      error: h.error || null,
      staleAfterMs: h.staleAfterMs || 60000,
      mode: h.mode || null,
      loading: Boolean(h.loading),
      onRefresh: hasRefresh ? () => refresh.current && refresh.current() : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setHeader, h.title, crumbKey, rangesKey, h.defaultRange, h.updatedAt, h.error, h.staleAfterMs, h.mode, h.loading, hasRefresh]);
  useEffect(() => () => setHeader(null), [setHeader]);
}

/** The page's range, read from ?range=; the shell's control writes it. */
export function useAdminRange(ranges, defaultRange = ranges[0]) {
  const key = ranges.join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const schema = useMemo(() => ({ range: { type: 'enum', values: ranges, default: defaultRange } }), [key, defaultRange]);
  const [state] = useUrlState(schema);
  return state.range;
}
