'use client';
import { fmtCount } from '../../../lib/adminFormat';
import AdminIcon, { TONE_ICON } from '../AdminIcon';
import { SEVERITY } from '../Attention';
import { Skel } from '../States';

const CHIPS = ['act', 'watch', 'wait', 'ok', 'unchecked', 'off'];

/**
 * The first thing on the page: one line that says whether viewers have a
 * problem now and what needs a decision, the severity counts, and the facts
 * the line rests on. `v` comes from model.verdict().
 */
export default function VerdictBanner({ v, loading, sourceErrors = [] }) {
  if (loading) {
    return (
      <section className="con-ov-verdict" aria-busy="true" aria-label="Health: loading">
        <Skel w={40} h={40} r={20} />
        <div className="con-ov-verdict-main"><Skel w="45%" h={24} /><Skel w="70%" h={14} /></div>
      </section>
    );
  }
  const c = v.counts;
  const jump = c && (c.act || c.watch || c.wait);
  return (
    <section className={`con-ov-verdict con-ov-verdict-${v.tone}`} aria-labelledby="ov-verdict-h" data-tone={v.tone}>
      <span className={`con-ov-verdict-icon con-text-${v.tone}`} aria-hidden="true"><AdminIcon name={TONE_ICON[v.tone] || 'off'} size={22} strokeWidth={2} /></span>
      <div className="con-ov-verdict-main">
        <h2 id="ov-verdict-h" className="con-ov-verdict-title">{v.title}</h2>
        {c && (
          <ul className="con-ov-counts" aria-label="Providers by state">
            {CHIPS.map((k) => (c[k] ? (
              <li key={k} className={`con-ov-count con-text-${SEVERITY[k].tone}`} data-severity={k}>
                <AdminIcon name={SEVERITY[k].icon} size={14} strokeWidth={2} />
                <b>{fmtCount(c[k])}</b><span>{SEVERITY[k].label}</span>
              </li>
            ) : null))}
          </ul>
        )}
        {v.facts.length > 0 && (
          <ul className="con-ov-facts" aria-label="Why">
            {v.facts.map((f) => (
              <li key={f.key} className={`con-ov-fact con-text-${f.tone || 'off'}`}>
                <AdminIcon name={TONE_ICON[f.tone] || 'info'} size={12} strokeWidth={2} /><span>{f.text}</span>
              </li>
            ))}
          </ul>
        )}
        {sourceErrors.length > 0 && (
          <p className="con-ov-verdict-note"><AdminIcon name="warn" size={12} /> Not loaded: {sourceErrors.join(', ')}. This line uses what did load.</p>
        )}
      </div>
      {jump ? <a className="con-btn con-ov-verdict-go" href="#ov-attention">See the list</a> : null}
    </section>
  );
}
