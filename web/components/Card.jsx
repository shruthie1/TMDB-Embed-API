'use client';
import Link from 'next/link';
import { useState } from 'react';
import { poster, posterSrcSet, CARD_SIZES } from '../lib/api';
import { intentProps } from '../lib/prefetch';
import { seedOnClick } from '../lib/titleSeed';
import { languageName } from '../lib/subtitles';

/**
 * Skeleton is the SAME shape as the card, so nothing shifts when data lands.
 *
 * It uses the card's OWN classes for the text block rather than free-standing
 * bars. Hand-matched heights drifted: measured before this, the skeleton was
 * 12px shorter than the card on a phone, 16px on a laptop and 24px on a TV, so
 * every grid jumped as the data arrived. .card-title reserves two clamped
 * lines and .card-meta reserves one; borrowing them means the two cannot
 * diverge again when either is restyled.
 */
export function CardSkeleton({ i = 0 }) {
  return (
    <div className="card" style={{ '--i': i }} aria-hidden="true">
      <div className="skel skel-poster" />
      {/* ONE bar: .card-title is white-space:nowrap with a single clamped
          line, so a second bar was clipped rather than measured. */}
      <div className="card-title">
        <span className="skel skel-line" style={{ width: '84%' }} />
      </div>
      <div className="card-meta">
        <span className="skel skel-line" style={{ width: '40%' }} />
      </div>
      {/* The real card always ends with .prog or .rule; without one here the
          skeleton stayed 4-5px short and the grid still nudged on load. */}
      <div className="rule" />
    </div>
  );
}

/**
 * Top 10 rank badges: only the home row of kind `top10`, positions 1 to 10.
 * The APK uses the same rule (Rank.of in android ui/common/Common.kt).
 */
export const RANK_KIND = 'top10';
export const RANK_MAX = 10;
export const rankFor = (kind, i) => (kind === RANK_KIND && i >= 0 && i < RANK_MAX ? i + 1 : null);
export const rankLabel = (rank) => `Rank ${rank}`;

export function Card({ title, i = 0, progressPct, showType = false, rank = null }) {
  const epTag = title.mediaType === 'tv' && title.episode
    ? `S${title.season}E${title.episode}` : null;
  // Browse and search mix films and series in one grid; without this a series
  // is indistinguishable from a film until you open it.
  const typeTag = showType && title.mediaType === 'tv' ? 'Series' : null;
  const src = poster(title.poster, 'w342');
  const srcSet = posterSrcSet(title.poster);
  const [imageFailed, setImageFailed] = useState(false);
  // Grids mix languages, films and series (search, browse). Show the title's
  // ORIGINAL language and year: a plain metadata fact, not a claim that the
  // stream carries that audio. Home rows keep year · runtime.
  const origLang = showType && title.originalLang ? languageName(title.originalLang) : null;
  const meta = showType
    ? [origLang, title.year].filter(Boolean).join(' · ')
    : [title.year, title.runtimeMin ? `${title.runtimeMin} min` : null]
        .filter(Boolean).join(' · ');

  return (
    <Link
      href={`/title/${title.mediaType}/${title.tmdbId}`}
      className="card focusable enter"
      data-focus=""
      style={{ '--i': i }}
      aria-label={`${rank ? `${rankLabel(rank)}, ` : ''}${title.title}${typeTag ? ', series' : ''}${epTag ? `, ${epTag}` : ''}${title.year ? `, ${title.year}` : ''}`}
      // Resolve in the background once intent is sustained, so the click
      // usually lands on a warm cache instead of a 6-37s cold resolve.
      {...intentProps(title.mediaType, title.tmdbId,
                      { season: title.season, episode: title.episode })}
      // The title page paints this card's name and poster at once.
      onClick={seedOnClick(title)}
    >
      <div className="poster">
        {src && !imageFailed
          ? <img src={src} srcSet={srcSet || undefined} sizes={srcSet ? CARD_SIZES : undefined}
              alt="" loading="lazy" decoding="async" width="342" height="513"
              onError={() => setImageFailed(true)} />
          : <span className="poster-fallback">{title.title}</span>}
        {typeTag && <span className="card-type">{typeTag}</span>}
        {/* Top 10 rank: a small "#" beside a large numeral, bottom-left over
            its own scrim (cards.css). The link's aria-label says "Rank N". */}
        {rank && (
          <span aria-hidden="true" className="card-rank" data-rank={rank}>
            <span className="card-rank-in">
              <span className="card-rank-hash">#</span>
              <span className="card-rank-num">{rank}</span>
            </span>
          </span>
        )}
      </div>
      <div className="card-title">{title.title}</div>
      {/* Always rendered, even when empty: a card WITHOUT a meta line (a film
          with no year) sat shorter than one with an episode tag beside it, so
          the progress bars in a row landed at different heights. Reserving the
          slot keeps every card in a row the same shape. */}
      <div className="card-meta">
        {epTag
          ? <><b>{epTag}</b>{title.epTitle ? ` · ${title.epTitle}` : ''}</>
          : meta}
      </div>
      {progressPct > 0
        ? <div className="prog" aria-label={`${Math.round(progressPct)}% watched`}>
            <i style={{ width: `${progressPct}%` }} />
          </div>
        : <div className="rule" />}
    </Link>
  );
}
