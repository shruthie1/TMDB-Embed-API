'use client';
import { EmptyState, Button } from '../ui';
import Icon from '../Icon';

/** The answer is in and empty: say so, then offer a way forward. */
export function NoResults({ query, suggestions, onPick, browseHref, langLabel }) {
  return (
    <div className="search-none">
      <EmptyState
        icon="search"
        title={`No results for “${query}”`}
        hint={`Check the spelling, try fewer words, or browse ${langLabel} titles.`}
        action={<Button icon="filters" onClick={() => { window.location.href = browseHref; }}>Browse</Button>}
      />
      {suggestions.length > 0 && (
        <section className="search-block search-none-try" aria-labelledby="search-try">
          <h2 className="row-label" id="search-try">Try one of these</h2>
          <div className="chips" data-focus-group="">
            {suggestions.map(term => (
              <button key={term} type="button" className="chip focusable" data-focus="" onClick={() => onPick(term)}>
                <Icon name="search" size={14} />{term}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
