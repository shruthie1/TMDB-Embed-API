'use client';
import Link from 'next/link';
import { useState } from 'react';
import { poster } from '../../lib/api';
import { intentProps } from '../../lib/prefetch';
import { seedOnClick } from '../../lib/titleSeed';
import { languageName } from '../../lib/subtitles';

/**
 * The best match as a wide card: backdrop, title, language chip, year, kind
 * and a short synopsis. One focus stop (the whole card), so the remote goes
 * field, Down, top result, Down, first poster.
 */
// Down from the wide card lands on the first poster under it. Plain geometry
// picked the poster nearest the card's centre, mid-row on a wide screen.
const downToFirstPoster = (e) => {
  if (e.key !== 'ArrowDown' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const next = e.currentTarget.parentElement?.querySelector('.search-group [data-focus]');
  if (!next) return;
  e.preventDefault();
  next.focus();
};

export function TopResult({ title }) {
  const [failed, setFailed] = useState(false);
  const art = !failed && (poster(title.backdrop, 'w780') || poster(title.poster, 'w500'));
  const wide = !!title.backdrop && !failed;
  const lang = title.originalLang ? languageName(title.originalLang) : null;
  const kind = title.mediaType === 'tv' ? 'Series' : 'Movie';
  return (
    <Link
      href={`/title/${title.mediaType}/${title.tmdbId}`}
      className="search-top focusable"
      data-focus=""
      data-result=""
      aria-label={`${title.title}${title.year ? `, ${title.year}` : ''}`}
      {...intentProps(title.mediaType, title.tmdbId)}
      onClick={seedOnClick(title)}
      onKeyDown={downToFirstPoster}
    >
      <div className={`search-top-art${wide ? '' : ' is-poster'}`}>
        {/* No art: the plain tile. The title already sits beside it. */}
        {art && <img src={art} alt="" decoding="async" onError={() => setFailed(true)} />}
      </div>
      <div className="search-top-body">
        <p className="search-eyebrow">Top result</p>
        <h2 className="search-top-title">{title.title}</h2>
        <p className="search-top-meta">
          {lang && <span className="lang-chip">{lang}</span>}
          {title.year && <span>{title.year}</span>}
          <span>{kind}</span>
          {title.rating > 0 && <span>{title.rating.toFixed(1)} rating</span>}
        </p>
        {title.overview && <p className="search-top-overview">{title.overview}</p>}
      </div>
    </Link>
  );
}

export function TopResultSkeleton() {
  return (
    <div className="search-top is-skel" aria-hidden="true">
      <div className="search-top-art skel" />
      <div className="search-top-body">
        <span className="skel skel-line" style={{ width: '22%' }} />
        <span className="skel skel-line search-skel-title" style={{ width: '58%' }} />
        <span className="skel skel-line" style={{ width: '36%' }} />
        <span className="skel skel-line" style={{ width: '88%' }} />
        <span className="skel skel-line" style={{ width: '72%' }} />
      </div>
    </div>
  );
}
