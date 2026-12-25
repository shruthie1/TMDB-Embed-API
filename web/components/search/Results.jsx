'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Card, CardSkeleton } from '../Card';
import { poster } from '../../lib/api';

/** A person: a small round photo and the name, as a chip. Opens the person page. */
function PersonChip({ person }) {
  const [failed, setFailed] = useState(false);
  const src = !failed && poster(person.profile || person.poster, 'w185');
  return (
    <Link href={`/person/${person.tmdbId}`} className="chip search-person focusable" data-focus="" aria-label={person.title}>
      <span className="search-person-photo" aria-hidden="true">
        {src ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} /> : null}
      </span>
      <span className="search-person-name">{person.title}</span>
    </Link>
  );
}

/** One line of people above the grid, at most three (searchModel.peopleLine). */
export function PeopleLine({ people }) {
  if (!people.length) return null;
  return (
    <div className="search-people" role="group" aria-label="People" data-focus-group="">
      {people.map(p => <PersonChip key={`p-${p.tmdbId}`} person={p} />)}
    </div>
  );
}

/** One poster grid in the API's order. */
export function ResultGrid({ titles }) {
  return (
    <div className="grid-titles" data-focus-group="">
      {titles.map((t, i) => <Card key={`${t.mediaType}-${t.tmdbId}`} title={t} i={i} showType />)}
    </div>
  );
}

/** The same grid, as skeleton posters, while the answer is on its way. */
export function GridSkeleton({ count = 12 }) {
  return (
    <div className="grid-titles" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => <CardSkeleton key={i} i={i} />)}
    </div>
  );
}
