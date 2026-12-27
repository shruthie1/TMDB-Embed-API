import { useCallback, useMemo, useRef } from 'react';
import { freshRowFor } from './staleRefresh';
import { sameUpstream, unchangedTarget } from './switchRules';

/**
 * A viewer's pick that went back (the switch guard reverted it) is not played
 * again on the same url. Picking it again
 * asks its provider for a fresh url first: a new url plays; the same url, or
 * no answer, says so and stays on the current row. The row stays in the menu.
 *
 * `fetchRows(src)`   the provider's fresh rows (refresh=1), or null.
 * `apply(src, fresh)` play the fresh url under the row's id.
 * `stay(src)`        say there is no new link and keep what plays.
 * `currentId()`      the row playing now: an answer after the viewer moved is dropped.
 */
export function useRepick({ fetchRows, apply, stay, currentId }) {
  const back = useRef([]);
  const cb = useRef({ fetchRows, apply, stay, currentId });
  cb.current = { fetchRows, apply, stay, currentId };

  const noteBack = useCallback((target) => {
    if (target?.masterUrl) back.current.push(target.masterUrl);
  }, []);

  // True when the pick waits for a fresh url, so the caller does not play it.
  const tryPick = useCallback((src) => {
    if (!src?.masterUrl || !back.current.some((u) => sameUpstream(u, src.masterUrl))) return false;
    const from = cb.current.currentId?.();
    Promise.resolve()
      .then(() => cb.current.fetchRows(src))
      .then((found) => freshRowFor(src, found || []))
      .catch(() => null)
      .then((fresh) => {
        if (cb.current.currentId?.() !== from) return;
        if (!fresh || unchangedTarget(src, fresh)) cb.current.stay(src);
        else cb.current.apply(src, fresh);
      });
    return true;
  }, []);

  const reset = useCallback(() => { back.current = []; }, []);

  return useMemo(() => ({ noteBack, tryPick, reset }), [noteBack, tryPick, reset]);
}

export default useRepick;
