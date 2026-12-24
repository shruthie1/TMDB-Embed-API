'use client';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { adminFetch, AdminAuthError } from '../../../lib/adminApi';
import { normAnalytics, normSeries, pathsFor } from './model';

const NORM = { analytics: normAnalytics, baseline: normAnalytics, chart: normSeries, trend: normSeries };
export const POLL_MS = 45000;

/**
 * The four loads behind the page, cached per path so a range comes back at
 * once. Each part keeps its last good copy when a refresh fails, and data is
 * never shown under the wrong range. Polls every 45 s while the tab is visible.
 * Returns { analytics, baseline, chart, trend } of { data, error, at, pending },
 * plus reload() and loading (a load is running).
 */
export function useAnalyticsData(range) {
  const paths = useMemo(() => pathsFor(range), [range]);
  const cache = useRef(new Map());
  const [, bump] = useReducer((x) => x + 1, 0);
  const [running, setRunning] = useState(0);
  const ctl = useRef(null);

  const load = useCallback(async () => {
    if (ctl.current) ctl.current.abort();
    const ac = new AbortController();
    ctl.current = ac;
    setRunning((n) => n + 1);
    const jobs = Object.entries(paths).filter(([, p]) => p).map(async ([key, path]) => {
      const prev = cache.current.get(path) || { data: null, error: null, at: null };
      cache.current.set(path, { ...prev, pending: true });
      bump();
      try {
        const raw = await adminFetch(path, { signal: ac.signal });
        cache.current.set(path, { data: NORM[key](raw), error: null, at: Date.now(), pending: false });
      } catch (e) {
        if (e?.name === 'AbortError' || e instanceof AdminAuthError) {
          cache.current.set(path, { ...prev, pending: false });
          return;
        }
        cache.current.set(path, { ...prev, error: e?.message || 'Request failed', pending: false });
      }
      bump();
    });
    try { await Promise.all(jobs); } finally { setRunning((n) => n - 1); bump(); }
  }, [paths]);

  useEffect(() => {
    load();
    const t = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) load(); }, POLL_MS);
    return () => { clearInterval(t); if (ctl.current) ctl.current.abort(); };
  }, [load]);

  const part = (key) => {
    const path = paths[key];
    if (!path) return { data: null, error: null, at: null, pending: false, none: true };
    return { data: null, error: null, at: null, pending: true, ...cache.current.get(path) };
  };
  return {
    analytics: part('analytics'), baseline: part('baseline'), chart: part('chart'), trend: part('trend'),
    loading: running > 0, reload: load,
  };
}
