'use client';
import { useLayoutEffect, useRef } from 'react';
import { Card, CardSkeleton } from '../Card';
import Icon from '../Icon';
import { COPY, MAX_TRENDING, recentChips } from './searchModel';

/**
 * Hide the chips that would start a second line, and every chip after the
 * first one that does not fit. A hidden chip leaves the
 * layout, so the D-pad never lands on a chip nobody can see. Runs again when
 * the line changes width (rotation, window resize).
 */
function useOneLine(ref, key) {
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return undefined;
    const fit = () => {
      const items = [...list.children];
      items.forEach((li) => { li.hidden = false; });
      // Read every position first: hiding one chip lets a shorter later chip
      // move up, and the line must keep its order (newest first).
      const tops = items.map((li) => li.offsetTop);
      const cut = tops.findIndex((top) => top > tops[0]);
      if (cut > 0) items.slice(cut).forEach((li) => { li.hidden = true; });
    };
    fit();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    ro?.observe(list.parentElement || list);
    return () => ro?.disconnect();
  }, [ref, key]);
}

/** "Recent": one line of chips, newest first, then a plain Clear. Hidden when empty. */
export function RecentLine({ recent, onPick, onClear }) {
  const chips = recentChips(recent);
  const listRef = useRef(null);
  useOneLine(listRef, chips.join('\n'));
  if (!chips.length) return null;
  return (
    <section className="search-block" aria-labelledby="search-recent">
      <h2 className="row-label" id="search-recent">{COPY.recent}</h2>
      <div className="search-recent-line" data-focus-group="">
        <ul className="search-recent" ref={listRef}>
          {chips.map(term => (
            <li key={term}>
              <button type="button" className="chip focusable" data-focus="" onClick={() => onPick(term)}>
                <Icon name="clock" size={14} />{term}
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="clear-all focusable" data-focus="" onClick={onClear}>{COPY.clear}</button>
      </div>
    </section>
  );
}

/** "Trending now": a poster grid and nothing else. Hidden when it failed to load. */
export function TrendingGrid({ trending }) {
  const titles = trending.titles.slice(0, MAX_TRENDING);
  if (!trending.loading && !titles.length) return null;
  return (
    <section className="search-block" aria-labelledby="search-trending" aria-busy={trending.loading || undefined}>
      <h2 className="row-label" id="search-trending">{COPY.trending}</h2>
      <div className="grid-titles" data-focus-group="">
        {trending.loading && !titles.length
          ? Array.from({ length: 6 }, (_, i) => <CardSkeleton key={i} i={i} />)
          : titles.map((t, i) => <Card key={`${t.mediaType}-${t.tmdbId}`} title={t} i={i} showType />)}
      </div>
    </section>
  );
}

/** Before typing: recent searches (this device only), then trending titles. */
export function SearchIdle({ recent, onPick, onClear, trending }) {
  return (
    <div className="search-idle">
      <RecentLine recent={recent} onPick={onPick} onClear={onClear} />
      <TrendingGrid trending={trending} />
    </div>
  );
}
