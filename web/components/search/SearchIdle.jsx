'use client';
import { Card, CardSkeleton } from '../Card';
import Icon from '../Icon';
import { trendingTerms } from './searchModel';

export const BROWSE_SUGGEST = [
  { label: 'Telugu', href: '/browse?lang=te' },
  { label: 'Tamil', href: '/browse?lang=ta' },
  { label: 'Kannada', href: '/browse?lang=kn' },
  { label: 'Action', href: '/browse?genre=28' },
  { label: 'Top rated', href: '/browse?sort=vote_average.desc' },
];

/** Before typing: recent searches (this device only), trending searches and titles. */
export function SearchIdle({ recent, onPick, onRemove, onClearAll, trending, trendingLabel }) {
  const terms = trendingTerms(trending.titles, 8);
  const titles = trending.titles.slice(0, 12);
  return (
    <div className="search-idle">
      {recent.length > 0 && (
        <section className="search-block" aria-labelledby="search-recent">
          <div className="row-head">
            <h2 className="row-label" id="search-recent">Recent searches</h2>
            <button type="button" className="clear-all focusable" data-focus="" onClick={onClearAll}>Clear all</button>
          </div>
          <ul className="search-recent" data-focus-group="">
            {recent.map(term => (
              <li key={term} className="search-recent-item">
                <button type="button" className="chip focusable" data-focus="" onClick={() => onPick(term)}>
                  <Icon name="clock" size={14} />{term}
                </button>
                <button type="button" className="icon-btn focusable" data-focus=""
                  aria-label={`Remove ${term} from recent searches`} onClick={() => onRemove(term)}>
                  <Icon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="search-block" aria-labelledby="search-trending-terms">
        <div className="row-head"><h2 className="row-label" id="search-trending-terms">
          {terms.length ? 'Trending searches' : 'Browse instead'}
        </h2></div>
        <div className="chips" data-focus-group="">
          {terms.length
            ? terms.map(term => (
                <button key={term} type="button" className="chip focusable" data-focus="" onClick={() => onPick(term)}>
                  <Icon name="search" size={14} />{term}
                </button>))
            : trending.loading
              ? Array.from({ length: 5 }, (_, i) => <span key={i} className="skel search-skel-chip" aria-hidden="true" />)
              : BROWSE_SUGGEST.map(s => <a key={s.href} href={s.href} className="chip focusable" data-focus="">{s.label}</a>)}
        </div>
      </section>

      {(trending.loading || titles.length > 0) && (
        <section className="search-block" aria-labelledby="search-trending-titles" aria-busy={trending.loading || undefined}>
          <div className="row-head"><h2 className="row-label" id="search-trending-titles">{trendingLabel}</h2></div>
          <div className="grid-titles" data-focus-group="">
            {trending.loading && !titles.length
              ? Array.from({ length: 6 }, (_, i) => <CardSkeleton key={i} i={i} />)
              : titles.map((t, i) => <Card key={`${t.mediaType}-${t.tmdbId}`} title={t} i={i} showType />)}
          </div>
        </section>
      )}
    </div>
  );
}
