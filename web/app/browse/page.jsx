'use client';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, CardSkeleton } from '../../components/Card';
import { FilterBar, FilterPanel } from '../../components/Filters';
import { Button, EmptyState, ErrorState, Skeleton } from '../../components/ui';
import { isTv } from '../../lib/dpad';

const nums = (v) => (v || '').split(',').filter(Boolean).map(Number);
const boundedPage = value => Math.min(5, Math.max(1, Math.floor(Number(value) || 1)));
const strs = (v) => (v || '').split(',').filter(Boolean);

/** URL is the source of truth, so a filtered view is shareable and Back works. */
function readFilters(sp) {
  return {
    type: sp.get('type') === 'tv' ? 'tv' : 'movie',
    langs: strs(sp.get('lang') || sp.get('langs')),
    row: sp.get('row') || null,
    genres: nums(sp.get('genre')),
    decade: sp.get('decade') || null,
    minRating: sp.get('min') ? Number(sp.get('min')) : null,
    sort: sp.get('sort') || 'popularity.desc',
  };
}

function toQuery(f, page) {
  const q = new URLSearchParams();
  if (f.row) q.set('row', f.row);
  if (f.type !== 'movie') q.set('type', f.type);
  if (f.langs.length) q.set('lang', f.langs.join(','));
  if (f.genres.length) q.set('genre', f.genres.join(','));
  if (f.decade) q.set('decade', f.decade);
  if (f.minRating) q.set('min', String(f.minRating));
  if (f.sort !== 'popularity.desc') q.set('sort', f.sort);
  if (page && page > 1) q.set('page', String(page));
  return q;
}

function Browse() {
  const router = useRouter();
  const sp = useSearchParams();
  const f = readFilters(sp);

  const [state, setState] = useState({ loading: true, titles: [], total: 0, totalPages: 1, error: null });
  const [page, setPage] = useState(boundedPage(sp.get('page')));
  const [panel, setPanel] = useState(false);
  const [retry, setRetry] = useState(0);

  const setFilters = useCallback((next) => {
    setPage(1);
    router.replace(`/browse?${toQuery({ ...next, row: null }, 1)}`, { scroll: false });
  }, [router]);

  // Paging is part of the view: reloading or sharing a url must land where you
  // were, not back at page 1. `replace` rather than `push` so Back leaves
  // /browse instead of walking every page you loaded.
  const loadMore = useCallback(() => {
    const next = Math.min(500, page + 1);
    setPage(next);
    router.replace(`/browse?${toQuery(f, next)}`, { scroll: false });
  }, [router, f, page]);

  const pagesRef = useRef(new Map());
  const urlPage = sp.get('page');
  const lastUrlPage = useRef(urlPage);
  useEffect(() => {
    if (lastUrlPage.current === urlPage) return;
    lastUrlPage.current = urlPage;
    const numeric = Math.max(1, Math.min(500, Math.floor(Number(urlPage) || 1)));
    setPage(old => numeric === old ? old : (pagesRef.current.has(numeric) ? numeric : boundedPage(numeric)));
  }, [urlPage]);
  const key = toQuery(f, page).toString();

  // Keep successful pages separate from an attempted/degraded page. A retry
  // replaces only that page and never drops already loaded siblings.
  const handledRetry = useRef(0);
  const scopeRef = useRef('');
  const fRef = useRef(f);
  fRef.current = f;

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    const scope = toQuery(fRef.current, 1).toString();
    if (scopeRef.current !== scope) {
      pagesRef.current = new Map(); scopeRef.current = scope;
      setState({ loading: true, titles: [], total: 0, totalPages: 1, error: null });
      // A new filter scope is a cold restoration even if the previous scope
      // had already loaded more pages. Never inherit its larger request budget.
      if (page > 5) {
        setPage(5);
        return () => { alive = false; ctrl.abort(); };
      }
    } else setState(s => ({ ...s, loading: true, error: null }));
    const records = pagesRef.current;
    const reload = retry !== handledRetry.current;
    handledRetry.current = retry;
    const cur = fRef.current;
    const apiFor = pg => {
      const api = new URLSearchParams(toQuery(cur, pg).toString());
      if (cur.decade) {
        const [from, to] = cur.decade.split('-');
        api.delete('decade'); api.set('from', from); api.set('to', to);
      }
      api.set('type', cur.type);
      api.set('page', String(pg));
      return api;
    };
    const publish = error => {
      if (!alive) return;
      const available = [...records.entries()].filter(([pg]) => pg <= page).sort(([a], [b]) => a - b);
      const seen = new Set();
      const titles = available.flatMap(([, record]) => record.body.titles).filter(t => {
        const key = `${t.mediaType}-${t.tmdbId}`;
        if (seen.has(key)) return false;
        seen.add(key); return true;
      });
      const last = available[available.length - 1]?.[1]?.body;
      setState({ loading: false, titles, error,
        total: Math.max(0, Number(last?.totalResults) || 0),
        totalPages: Math.min(500, Math.max(1, Math.floor(Number(last?.totalPages) || 1))) });
    };
    (async () => {
      // Cold/URL restoration is capped at five pages. Later Load more requests
      // add one page; cached healthy pages are not re-fetched on Retry/Back.
      for (let pg = 1; pg <= page; pg++) {
        if (records.get(pg)?.healthy) continue;
        const timer = setTimeout(() => ctrl.abort(), 10000);
        let body;
        try {
          const response = await fetch(`/api/discover?${apiFor(pg)}`, {
            signal: ctrl.signal, ...(reload ? { cache: 'reload' } : {}),
          });
          body = await response.json();
          if (!response.ok || body.status === 'error' || !Array.isArray(body.titles)) throw new Error('Could not load titles.');
        } finally { clearTimeout(timer); }
        if (!alive) return;
        const healthy = body.status !== 'degraded' && !body.stale;
        // A degraded empty refresh must not replace usable prior page data.
        if (healthy || body.titles.length || !records.has(pg)) records.set(pg, { body, healthy });
        else records.set(pg, { ...records.get(pg), healthy: false });
        if (!healthy) {
          publish('Some titles could not be refreshed. Showing available results.');
          return; // retry this page before fetching/advancing to the next
        }
      }
      publish(null);
    })().catch(() => publish('Could not load titles.'));
    return () => { alive = false; ctrl.abort(); };
  }, [key, page, retry]);

  // TV: opening Browse focused nothing, so the first key press landed on the
  // Filters button. Start on the first result card instead, once, when the
  // first results arrive. Skip it if the viewer already moved into the page.
  const tvFocusDone = useRef(false);
  useEffect(() => {
    if (tvFocusDone.current || state.loading || !state.titles.length || !isTv()) return;
    tvFocusDone.current = true;
    const a = document.activeElement;
    if (a && a !== document.body && a.closest('.browse')) return;
    document.querySelector('.browse .grid-titles [data-focus]')?.focus();
  }, [state.loading, state.titles.length]);

  const hasMore = !state.error && !state.loading && page < state.totalPages;
  const retryPage = () => setRetry(n => n + 1);

  return (
    <div className="browse">
      <div className="browse-head">
        <h1 className="page-title">{f.row ? 'More picks' : 'Browse'}</h1>
        <Button icon="filters" onClick={() => setPanel(true)} className="filter-trigger">Filters</Button>
      </div>

      {!f.row && <FilterBar f={f} set={setFilters} count={state.loading && page === 1 ? null : state.total} />}

      {state.error ? (
        <ErrorState hint={state.error} onRetry={retryPage} />
      ) : null}
      {(!state.error || state.titles.length > 0) && (
        <>
          <div className="grid-titles" data-focus-group="">
            {state.titles.map((t, i) => (
              <Card key={`${t.mediaType}-${t.tmdbId}`} title={t} i={i % 20} showType />
            ))}
            {state.loading && Array.from({ length: page > 1 ? 6 : 18 }, (_, i) => (
              <CardSkeleton key={`s${i}`} i={i} />
            ))}
          </div>

          {!state.loading && !state.error && state.titles.length === 0 && (
            <EmptyState
              icon="search"
              title="No titles match those filters"
              hint="Try removing a filter, or widen the decade."
              action={<Button onClick={() => setFilters({ ...f, langs: [], genres: [], decade: null, minRating: null })}>Clear filters</Button>}
            />
          )}

          {hasMore && !state.loading && (
            <div className="load-more">
              <Button onClick={loadMore} icon="chevron">Load more</Button>
            </div>
          )}
        </>
      )}

      <FilterPanel f={f} set={setFilters} open={panel} onClose={() => setPanel(false)} count={state.total} />
    </div>
  );
}

function BrowseSkeleton() {
  return (
    <div className="browse" aria-busy="true" aria-label="Loading browse">
      <div className="browse-head">
        <Skeleton variant="text" width={126} height="2.2em" />
        <Skeleton width={94} height={40} />
      </div>
      <div className="filterbar browse-skel-filters">
        <div className="chips">
          <Skeleton width={74} height={32} /><Skeleton width={70} height={32} />
          <Skeleton width={106} height={32} /><Skeleton width={86} height={32} />
        </div>
        <Skeleton width={116} height={34} />
      </div>
      <div className="grid-titles" data-focus-group="">
        {Array.from({ length: 18 }, (_, i) => <CardSkeleton key={i} i={i} />)}
      </div>
    </div>
  );
}

export default function BrowsePage() {
  return (
    <Suspense fallback={<BrowseSkeleton />}>
      <Browse />
    </Suspense>
  );
}
