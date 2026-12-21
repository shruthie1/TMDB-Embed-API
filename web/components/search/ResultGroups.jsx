'use client';
import Link from 'next/link';
import { Card, CardSkeleton } from '../Card';
import { poster } from '../../lib/api';

/** A person result: a round photo and the name. Opens the person page. */
function PersonCard({ person }) {
  const src = poster(person.poster || person.profile, 'w185');
  return (
    <Link href={`/person/${person.tmdbId}`} className="search-person focusable" data-focus="" aria-label={person.title}>
      <span className="search-person-photo">{src ? <img src={src} alt="" loading="lazy" /> : null}</span>
      <span className="search-person-name">{person.title}</span>
      {person.knownFor && <span className="search-person-role">{person.knownFor}</span>}
    </Link>
  );
}

/** Movies, Shows, People: each a labelled poster grid, in rank order. */
export function ResultGroups({ groups, offset = 1 }) {
  let i = offset;
  return groups.map(g => (
    <div key={g.key} className="search-group" role="group" aria-labelledby={`search-group-${g.key}`}>
      <h2 className="row-label search-group-label" id={`search-group-${g.key}`}>
        {g.label} <span className="search-group-count">{g.items.length}</span>
      </h2>
      <div className={g.key === 'person' ? 'search-people' : 'grid-titles'} data-focus-group="">
        {g.items.map(t => (g.key === 'person'
          ? <PersonCard key={`p-${t.tmdbId}`} person={t} />
          : <Card key={`${t.mediaType}-${t.tmdbId}`} title={t} i={i++} showType />))}
      </div>
    </div>
  ));
}

export function GroupSkeleton({ count = 6 }) {
  return (
    <div className="search-group" aria-hidden="true">
      <span className="skel skel-line search-skel-label" />
      <div className="grid-titles">
        {Array.from({ length: count }, (_, i) => <CardSkeleton key={i} i={i} />)}
      </div>
    </div>
  );
}
