'use client';
import { useState } from 'react';
import { fmtIST, fmtRelative } from '../../../lib/adminFormat';
import { poster } from '../../../lib/api';
import AdminIcon from '../AdminIcon';
import { TELUGU, titleMeta, titleName } from './playsModel';
import s from './plays.module.css';

/** Poster thumbnail; a framed icon when TMDB has none or the image fails. Decorative: the name is text. */
export function Poster({ path, className = s.poster, size = 'w92', width = 32, height = 48 }) {
  const [broken, setBroken] = useState(false);
  if (!path || broken) return <span className={`${className} ${s.posterNone}`} aria-hidden="true"><AdminIcon name="plays" size={14} /></span>;
  return <img className={className} src={poster(path, size)} alt="" width={width} height={height} loading="lazy" decoding="async" onError={() => setBroken(true)} />;
}

/** Audio languages as chips, most played first. Telugu carries the accent. */
export function Languages({ list, label = 'Audio languages', empty = 'Unknown' }) {
  if (!list.length) return <span className="con-muted">{empty}</span>;
  return (
    <ul className={s.chips} aria-label={label}>
      {list.map((l) => <li key={l} className={`${s.chip} ${l === TELUGU ? s.chipTelugu : ''}`}>{l}</li>)}
    </ul>
  );
}

/** "2m ago" over "24 Dec, 14:05 IST". */
export function When({ at, now }) {
  if (!at) return <span className="con-muted">No data</span>;
  return (
    <time className={s.when} dateTime={new Date(at).toISOString()} title={fmtIST(at, { date: true })}>
      <span>{fmtRelative(at, now)}</span>
      <span className={s.whenAbs}>{fmtIST(at, { date: true })}</span>
    </time>
  );
}

/** The title cell: poster, name (or the TMDB id when the name is missing), meta. */
export function TitleCell({ t, now, pending }) {
  return (
    <span className={s.titleCell}>
      <Poster path={t.posterPath} />
      <span className={s.titleText}>
        <span className={`${s.titleName} ${t.title ? '' : s.titleNameMissing}`}>{titleName(t)}</span>
        <span className={s.titleMeta}>
          {titleMeta(t)}
          {!t.title && <> · {pending ? 'Name loading' : 'No TMDB name'}</>}
          {t.lastAt ? <span className={s.phoneOnly}> · {fmtRelative(t.lastAt, now)}</span> : null}
        </span>
      </span>
    </span>
  );
}
