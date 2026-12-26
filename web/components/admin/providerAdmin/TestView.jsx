'use client';
import { useId } from 'react';
import AdminIcon from '../AdminIcon';
import StatusBadge from '../StatusBadge';
import { fmtIST } from '../../../lib/adminFormat';
import { adviceText, audioLanguages, isTelugu, PROOF_WORDS, stepName, stepText, testGate } from '../../../lib/adminProviders';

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

/**
 * A test result, step by step in plain words.
 *   <TestView test={r.test} />                 one title
 *   <TestView test={{ passed, film, series }} acceptsTv />   json-source: film and series side by side
 * With film and series it also says whether "Turn on" will be allowed (docs/provider-engine-spec.md section 7).
 */
export default function TestView({ test, acceptsTv }) {
  if (!test) return null;
  if (test.film === undefined) return <OneResult test={test} />;
  const gate = testGate(test, { acceptsTv });
  return (
    <section className="con-pa-test con-pa-test-pair" aria-label="Test result" data-passed={test.passed ? 'yes' : 'no'}>
      <div className="con-pa-test-head">
        <StatusBadge tone={test.passed ? 'ok' : 'bad'} label={test.passed ? 'Film and series passed' : 'Test failed'} />
        {test.at ? <span className="con-muted">{fmtIST(test.at, { date: true })}</span> : null}
      </div>
      <div className="con-pa-pair">
        {test.film ? <OneResult test={test.film} part="Film" /> : <MissingPart part="Film" />}
        {test.series ? <OneResult test={test.series} part="Series" />
          : <MissingPart part="Series" note={acceptsTv === false ? 'This provider serves films only.' : null} />}
      </div>
      <p className={`con-pa-gate ${gate ? 'con-pa-gate-no' : 'con-pa-gate-ok'}`} role="status">
        <AdminIcon name={gate ? 'warn' : 'ok'} size={14} /> {gate ? `Turn on stays off: ${gate}` : 'Turn on is allowed after save: both tests passed and read real video.'}
      </p>
    </section>
  );
}

function MissingPart({ part, note }) {
  return (
    <section className="con-pa-test con-pa-test-part" aria-label={`${part} test`}>
      <div className="con-pa-test-head"><StatusBadge tone="off" label={`${part}: not run`} /></div>
      <p className="con-muted">{note || 'No result for this part.'}</p>
    </section>
  );
}

function OneResult({ test, part }) {
  const steps = test.steps || [];
  const done = new Set(steps.map((s) => s.step));
  const stopped = steps.some((s) => !s.ok);
  const t = test.title || {};
  const advice = adviceText(test.advice);
  const langs = audioLanguages(test.languages);
  const kind = t.type === 'tv' || part === 'Series' ? 'tv' : 'movie';
  return (
    <section className={`con-pa-test${part ? ' con-pa-test-part' : ''}`} aria-label={part ? `${part} test` : 'Test result'} data-passed={test.passed ? 'yes' : 'no'}>
      <div className="con-pa-test-head">
        <StatusBadge tone={test.passed ? 'ok' : 'bad'} label={`${part ? `${part}: ` : 'Test '}${test.passed ? 'passed' : 'failed'}`} />
        <span className="con-muted">
          {t.tmdbId ? `TMDB ${t.tmdbId}${t.type === 'tv' ? ` S${t.season}E${t.episode}` : ''}` : ''}
          {!part && test.at ? ` · ${fmtIST(test.at, { date: true })}` : ''}
        </span>
      </div>
      <ol className="con-pa-steps">
        {steps.map((s, i) => (
          <li key={`${s.step}-${i}`} className={s.ok ? 'con-pa-step-ok' : 'con-pa-step-bad'}>
            <AdminIcon name={s.ok ? 'ok' : 'bad'} size={16} className={s.ok ? 'con-text-ok' : 'con-text-bad'} />
            <span><b>{stepName(s.step, kind)}.</b> {stepText(s, { kind })}</span>
          </li>
        ))}
        {stopped && STEPS.filter((x) => !done.has(x)).map((x) => (
          <li key={x} className="con-pa-step-skip">
            <AdminIcon name="off" size={16} />
            <span><b>{stepName(x, kind)}.</b> Not run: an earlier step failed.</span>
          </li>
        ))}
      </ol>
      {(langs.length > 0 || test.qualities?.length > 0) && (
        <p className="con-muted">
          {langs.length ? <>Audio: {langs.map((l, i) => (
            <span key={`${l}-${i}`}>{i ? ', ' : ''}{isTelugu(l) ? <mark className="con-pa-te">{l}</mark> : l}</span>
          ))}. </> : ''}
          {test.qualities?.length ? `Qualities: ${test.qualities.join(', ')}.` : ''}
        </p>
      )}
      {part && langs.length > 0 && !langs.some(isTelugu) && <p className="con-pa-warnline">No Telugu audio in this answer.</p>}
      {test.proof && <p className="con-pa-proof" data-proof={test.proof}>{PROOF_WORDS[test.proof] || `Proof: ${test.proof}`}.</p>}
      {part && <p className="con-muted">{test.videoBytes ? 'Read real video bytes.' : 'Read no real video.'}</p>}
      {advice && <p className="con-pa-advice"><AdminIcon name="info" size={14} /> {advice} The test changes nothing.</p>}
      {!part && test.passed && !test.videoBytes && <p className="con-dialog-error">No real video was read: this test does not allow turning on.</p>}
    </section>
  );
}
