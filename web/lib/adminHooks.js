'use client';
import { useCallback, useEffect, useState } from 'react';
import { adminFetch, AdminAuthError } from './adminApi';

/**
 * Fetch one admin JSON resource. A 401 has already redirected (adminFetch),
 * so it is not shown as an error; anything else is, with its status.
 */
export function useAdminData(path, { refreshMs = 0 } = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (signal) => {
    if (!path) return;
    try {
      const d = await adminFetch(path, { signal });
      setData(d);
      setError(null);
    } catch (e) {
      if (e?.name === 'AbortError' || e instanceof AdminAuthError) return;
      setError(e?.message || 'Request failed');
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    load(ac.signal);
    const t = refreshMs ? setInterval(() => load(ac.signal), refreshMs) : null;
    return () => { ac.abort(); if (t) clearInterval(t); };
  }, [load, refreshMs]);

  return { data, error, loading, reload: () => load() };
}
