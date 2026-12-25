'use client';
import { useId } from 'react';
import AdminIcon from '../AdminIcon';
import StatusBadge from '../StatusBadge';
import { fmtIST } from '../../../lib/adminFormat';
import { adviceText, STEP_NAME, stepText } from '../../../lib/adminProviders';

const STEPS = ['resolve', 'master', 'variant', 'title', 'segment'];

/** The title a test plays: TMDB id, movie or series, season and episode. */
export function TitleFields({ value, onChange, disabled }) {
  const uid = useId();
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <fieldset className="con-pa-title" disabled={disabled}>
      <legend className="con-field-label">Test title</legend>
      <label className="con-field" htmlFor={`${uid}-id`}>
        <span>TMDB id</span>
        <input id={`${uid}-id`} className="con-input" inputMode="numeric" value={value.tmdbId} onChange={set('tmdbId')} />
      </label>
      <label className="con-field" htmlFor={`${uid}-type`}>
        <span>Kind</span>
        <select id={`${uid}-type`} className="con-select" value={value.type} onChange={set('type')}>
          <option value="movie">Movie</option>
          <option value="tv">Series</option>
        </select>
      </label>
      {value.type === 'tv' && (<>
        <label className="con-field" htmlFor={`${uid}-s`}>
          <span>Season</span>
          <input id={`${uid}-s`} className="con-input" inputMode="numeric" value={value.season} onChange={set('season')} />
        </label>
        <label className="con-field" htmlFor={`${uid}-e`}>
          <span>Episode</span>
          <input id={`${uid}-e`} className="con-input" inputMode="numeric" value={value.episode} onChange={set('episode')} />
        </label>
      </>)}
    </fieldset>
  );
}

/** A test result, step by step in plain words. */
export default function TestView({ test }) {
  if (!test) return null;
  const steps = test.steps || [];
  const done = new Set(steps.map((s) => s.step));
  const stopped = steps.some((s) => !s.ok);
  const t = test.title || {};
  const advice = adviceText(test.advice);
  return (
    <section className="con-pa-test" aria-label="Test result" data-passed={test.passed ? 'yes' : 'no'}>
      <div className="con-pa-test-head">
        <StatusBadge tone={test.passed ? 'ok' : 'bad'} label={test.passed ? 'Test passed' : 'Test failed'} />
        <span className="con-muted">
          {t.tmdbId ? `TMDB ${t.tmdbId}${t.type === 'tv' ? ` S${t.season}E${t.episode}` : ''}` : ''}
          {test.at ? ` · ${fmtIST(test.at, { date: true })}` : ''}
        </span>
      </div>
      <ol className="con-pa-steps">
        {steps.map((s) => (
          <li key={s.step} className={s.ok ? 'con-pa-step-ok' : 'con-pa-step-bad'}>
            <AdminIcon name={s.ok ? 'ok' : 'bad'} size={16} className={s.ok ? 'con-text-ok' : 'con-text-bad'} />
            <span><b>{STEP_NAME[s.step] || s.step}.</b> {stepText(s)}</span>
          </li>
        ))}
        {stopped && STEPS.filter((x) => !done.has(x)).map((x) => (
          <li key={x} className="con-pa-step-skip">
            <AdminIcon name="off" size={16} />
            <span><b>{STEP_NAME[x]}.</b> Not run: an earlier step failed.</span>
          </li>
        ))}
      </ol>
      {(test.languages?.length > 0 || test.qualities?.length > 0) && (
        <p className="con-muted">
          {test.languages?.length ? `Audio: ${test.languages.join(', ')}. ` : ''}
          {test.qualities?.length ? `Qualities: ${test.qualities.join(', ')}.` : ''}
        </p>
      )}
      {advice && <p className="con-pa-advice"><AdminIcon name="info" size={14} /> {advice} The test changes nothing.</p>}
      {test.passed && !test.videoBytes && <p className="con-dialog-error">No real video was read: this test does not allow turning on.</p>}
    </section>
  );
}
