'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminFetch, AdminAuthError } from './adminApi';

const EMPTY = { path: null, data: null, error: null, updatedAt: null };

/**
 * Fetch one admin JSON resource, optionally polled.
 *
 * - Data belongs to its path: when the path changes (a new range), data is
 *   null until the new path answers. An old answer never shows as the new one.
 * - A failed refresh keeps the last good data for the same path and sets error.
 * - An aborted request (unmount, React dev double mount, a newer request) does
 *   not end loading: the request that replaced it does.
 * - A 401 has already redirected (adminFetch), so it is not shown as an error.
 *
 * Returns { data, error, loading, refreshing, updatedAt, reload }. loading:
 * no answer yet for this path. refreshing: a request is out. updatedAt: the
 * time of the last good answer for this path. reload() returns a promise.
 */
export function useAdminData(path, { refreshMs = 0 } = {}) {
  const [state, setState] = useState(EMPTY);
  const [inFlight, setInFlight] = useState(0);
  const seq = useRef(0);
  const live = useRef(null);

  const load = useCallback(async () => {
    if (!path) return;
    if (live.current) live.current.abort();
    const ac = new AbortController();
    live.current = ac;
    const id = ++seq.current;
    setInFlight((n) => n + 1);
    try {
      const d = await adminFetch(path, { signal: ac.signal });
      if (id !== seq.current) return;
      setState({ path, data: d, error: null, updatedAt: Date.now() });
    } catch (e) {
      if (id !== seq.current || e?.name === 'AbortError' || e instanceof AdminAuthError) return;
      setState((s) => (s.path === path
        ? { ...s, error: e?.message || 'Request failed' }
        : { path, data: null, error: e?.message || 'Request failed', updatedAt: null }));
    } finally {
      setInFlight((n) => n - 1);
    }
  }, [path]);

  useEffect(() => {
    if (!path) return undefined;
    load();
    const t = refreshMs ? setInterval(load, refreshMs) : null;
    return () => {
      seq.current += 1;
      if (live.current) live.current.abort();
      if (t) clearInterval(t);
    };
  }, [load, path, refreshMs]);

  const mine = path && state.path === path ? state : EMPTY;
  const loading = Boolean(path) && mine.data == null && mine.error == null;
  return { data: mine.data, error: mine.error, loading, refreshing: inFlight > 0, updatedAt: mine.updatedAt, reload: load };
}
