'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminFetch, AdminAuthError } from '../../../lib/adminApi';
import { useAdminData } from '../../../lib/adminHooks';
import { startLive } from '../../../lib/adminLive';
import { mergeLiveOverview } from '../../../lib/adminStatus';
import { addCall, LIVE_MAX } from './model';

/** The clock, read after mount only (server and client HTML match), ticking every `ms`. */
export function useNow(ms = 5000) {
  const [now, setNow] = useState(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * The overview feed: one full GET for the first paint, then SSE (compact
 * events merged into the full shape) or polling when SSE does not deliver.
 * Calls are kept newest first; while `paused`, new calls wait in `pending`.
 */
export function useLiveOverview() {
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [calls, setCalls] = useState([]);
  const [pending, setPending] = useState(0);
  const waiting = useRef([]);
  const [mode, setMode] = useState('connecting');
  const [why, setWhy] = useState('');
  const paused = useRef(false);
  const alive = useRef(true);

  const take = useCallback((d) => {
    if (!alive.current || !d || typeof d !== 'object') return;
    // mergeLiveOverview reads p.name on every entry: a null entry would throw.
    const clean = Array.isArray(d.providers) ? { ...d, providers: d.providers.filter((p) => p && typeof p === 'object') } : d;
    setOverview((prev) => mergeLiveOverview(prev, clean));
    setError(null);
    setUpdatedAt(Date.now());
  }, []);

  const load = useCallback(() => adminFetch('/api/admin/overview')
    .then(take)
    .catch((e) => { if (alive.current && !(e instanceof AdminAuthError)) setError(e?.message || 'Request failed'); }), [take]);

  useEffect(() => {
    alive.current = true;
    load();
    const feed = startLive({
      onOverview: take,
      onCall: (c) => {
        if (!alive.current) return;
        if (paused.current) {
          waiting.current = addCall(waiting.current, c);
          setPending(waiting.current.length);
        } else setCalls((xs) => addCall(xs, c));
      },
      onMode: (m, reason) => { if (alive.current) { setMode(m); setWhy(reason || ''); } },
      onError: (e) => { if (alive.current) setError(e?.message || 'Request failed'); },
    });
    return () => { alive.current = false; feed.stop(); };
  }, [load, take]);

  const setPaused = useCallback((p) => {
    paused.current = p;
    if (!p && waiting.current.length) {
      const held = waiting.current;
      waiting.current = [];
      setPending(0);
      setCalls((xs) => [...held, ...xs].slice(0, LIVE_MAX));
    }
  }, []);

  return { overview, error, updatedAt, calls, pending, mode, why, reload: load, setPaused };
}

/** Every source the page reads, with its own refresh interval. */
export function useOverviewSources() {
  const live = useLiveOverview();
  const heals = useAdminData('/api/admin/heals', { refreshMs: 30000 });
  const system = useAdminData('/api/admin/system', { refreshMs: 30000 });
  const plays = useAdminData('/api/admin/plays?range=24h', { refreshMs: 60000 });
  const ts24 = useAdminData('/api/admin/timeseries?provider=all&range=24h', { refreshMs: 60000 });
  const ts7d = useAdminData('/api/admin/timeseries?provider=all&range=7d', { refreshMs: 300000 });
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(() => {
    setRefreshing(true);
    Promise.allSettled([live.reload(), heals.reload(), system.reload(), plays.reload(), ts24.reload(), ts7d.reload()])
      .finally(() => setRefreshing(false));
  }, [live, heals, system, plays, ts24, ts7d]);
  return { live, heals, system, plays, ts24, ts7d, refresh, refreshing };
}
