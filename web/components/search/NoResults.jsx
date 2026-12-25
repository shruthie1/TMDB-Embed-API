'use client';
import { EmptyState } from '../ui';
import { TrendingGrid } from './SearchIdle';
import { COPY } from './searchModel';

/** The answer is in and empty: say so, then show what is trending. */
export function NoResults({ query, trending }) {
  return (
    <div className="search-none">
      <EmptyState icon="search" title={COPY.noResults(query)} hint={COPY.noResultsHint} />
      <TrendingGrid trending={trending} />
    </div>
  );
}
