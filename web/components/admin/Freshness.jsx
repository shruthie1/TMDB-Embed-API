'use client';
import { useEffect, useState } from 'react';
import { freshness } from '../../lib/adminFormat';
import AdminIcon from './AdminIcon';

const WORDS = {
  live: { dot: 'ok', label: 'Live' },
  stale: { dot: 'warn', label: 'Stale' },
  error: { dot: 'bad', label: 'Refresh failed' },
  never: { dot: 'off', label: 'Loading' },
};

/**
 * "Live · Updated just now · 14:05 IST". The word and the icon carry the
 * state; the dot colour only repeats it. Re-renders itself every 5 s so the
 * relative time stays true without re-rendering the page. Fixed width, so a
 * refresh never moves the header.
 */
export default function Freshness({ updatedAt, error = null, staleAfterMs = 60000, mode = null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { setNow(Date.now()); }, [updatedAt, error]);
  const f = freshness(updatedAt, now, { staleAfterMs, error });
  const w = WORDS[f.state];
  const label = f.state === 'live' && mode === 'polling' ? 'Polling' : w.label;
  return (
    <p className={`con-fresh con-fresh-${f.state}`} data-state={f.state} title={error || undefined}>
      <span className={`con-fresh-dot con-bg-${w.dot}`} aria-hidden="true" />
      <span className="con-fresh-label">{label}</span>
      {f.rel && (
        <span className="con-fresh-time">
          <AdminIcon name="clock" size={12} />
          <span><span className="con-fresh-word">Updated </span>{f.rel}</span>
          <span className="con-fresh-abs"> · {f.abs}</span>
        </span>
      )}
    </p>
  );
}
