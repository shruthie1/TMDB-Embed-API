'use client';
import { useEffect, useState } from 'react';
import { fmtIST, staleText } from '../../../lib/adminFormat';
import { useAdminHeader, useAdminRange } from '../../../components/admin/ShellContext';
import { ErrorState, Panel, StaleNote } from '../../../components/admin/States';
import { PlaysBars, PlaysProviders } from '../../../components/admin/plays/PlaysBreakdowns';
import PlaysProblems from '../../../components/admin/plays/PlaysProblems';
import PlaysTiles from '../../../components/admin/plays/PlaysTiles';
import TitleList from '../../../components/admin/plays/TitleList';
import usePlaysData, { POLL_MS } from '../../../components/admin/plays/usePlaysData';
import { RANGES, utcDay } from '../../../components/admin/plays/playsModel';
import s from '../../../components/admin/plays/plays.module.css';

/** The clock, read after mount only (server and client HTML match), every 15 s. */
function useNow(stepMs = 15000) {
  const [now, setNow] = useState(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), stepMs);
    return () => clearInterval(t);
  }, [stepMs]);
  return now;
}

/**
 * Plays (docs/admin-redesign.md section 2): what viewers played, in which
 * language, on which client, and which plays failed. Problems first, then
 * totals and breakdowns, then the titles.
 */
export default function AdminPlaysPage() {
  const range = useAdminRange(RANGES, '24h');
  const { data, error, updatedAt, loading, reload } = usePlaysData(range);
  const now = useNow();
  useAdminHeader({ title: 'Plays', ranges: RANGES, updatedAt: data ? updatedAt : null, error, loading, onRefresh: reload });

  if (!data && error && !loading) {
    return (
      <div>
        <ErrorState title="Cannot load plays." message={error} onRetry={reload} />
      </div>
    );
  }
  const busy = !data;
  const stale = data && now ? staleText({ error, updatedAt, now, staleAfterMs: POLL_MS + 15000 }) : null;
  return (
    <div className="con-stack">
      {stale && <StaleNote>{stale}</StaleNote>}
      <p className={s.lead}>
        {data?.since != null
          ? <span>Counting from <b>{utcDay(data.since)}, 00:00 UTC</b> ({fmtIST(data.since, { date: true })}). Times show in IST.</span>
          : <span>{busy ? 'Loading plays.' : 'The server did not say when counting starts.'} Times show in IST.</span>}
      </p>
      <PlaysProblems data={data} loading={busy} />
      <PlaysTiles data={data} loading={busy} />
      <PlaysBars data={data} loading={busy} />
      <TitleList data={data} loading={busy} range={range} now={now ?? Date.now()} />
      <PlaysProviders data={data} loading={busy} />
      <Panel title="How to read these numbers">
        {data ? (
          <ul className={s.notes}>
            {data.notes.map((n) => <li key={n}>{n}</li>)}
            <li>Days are UTC on the server. Times show in IST.</li>
            {data.retentionDays != null && <li>Play counts are kept for {data.retentionDays} days.</li>}
            <li>No change against an earlier period: the server does not send earlier numbers yet.</li>
          </ul>
        ) : <p className="con-muted">Loading notes</p>}
      </Panel>
    </div>
  );
}
