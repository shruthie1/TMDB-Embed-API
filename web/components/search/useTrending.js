'use client';
import { useEffect, useState } from 'react';
import { fetchRow } from '../../lib/api';
import { prefsQuery } from '../../lib/prefs';
import { abortReason } from '../../lib/abortReason';

/**
 * Trending titles for the languages search ranks first (Telugu first when
 * none is chosen). Loaded once per language set; a failure leaves an empty
 * list and the page falls back to the browse chips.
 */
export function useTrending(langs) {
  const key = (langs || []).join(',');
  const [state, setState] = useState({ key: null, titles: [], loading: true });
  useEffect(() => {
    let live = true;
    const ctrl = new AbortController();
    setState(s => ({ ...s, loading: true }));
    Promise.resolve(fetchRow('trending', { query: prefsQuery({ langs }), signal: ctrl.signal }))
      .then(res => {
        if (!live) return;
        const titles = res?.ok && Array.isArray(res.body?.titles) ? res.body.titles : [];
        setState({ key, titles, loading: false });
      })
      .catch(() => { if (live) setState({ key, titles: [], loading: false }); });
    return () => { live = false; ctrl.abort(abortReason('trending superseded')); };
  // langs is represented by key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}
