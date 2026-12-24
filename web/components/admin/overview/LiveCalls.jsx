'use client';
import { useState } from 'react';
import { fmtCount, fmtDuration, fmtIST, fmtRelative } from '../../../lib/adminFormat';
import AdminIcon from '../AdminIcon';
import { EmptyState, Panel } from '../States';
import StatusBadge from '../StatusBadge';
import { callMix, LIVE_MAX, outcomeOf } from './model';

const MODE_TEXT = { live: 'Live stream', polling: 'Polling every 5 s', connecting: 'Connecting' };

/**
 * The last 20 SSE `call` events, newest first. Hover, focus or the Pause
 * button holds the list still; new calls wait and are counted.
 */
export default function LiveCalls({ live, now }) {
  const [held, setHeld] = useState(false);
  const [hover, setHover] = useState(false);
  const paused = held || hover;
  const onHover = (v) => { setHover(v); live.setPaused(held || v); };
  const toggle = () => { const v = !held; setHeld(v); live.setPaused(v || hover); };
  const mix = callMix(live.calls);
  const mode = live.mode;

  return (
    <Panel id="ov-live" title="Live calls" className="con-ov-live" flush
           description={<span className="con-ov-mode" data-mode={mode}><i className={`con-ov-dot con-bg-${mode === 'live' ? 'ok' : mode === 'polling' ? 'warn' : 'off'}`} aria-hidden="true" />{MODE_TEXT[mode] || mode}</span>}
           actions={mode === 'live' ? (
             <button type="button" className="con-btn con-btn-ghost" aria-pressed={held} onClick={toggle}>
               {held ? 'Resume' : 'Pause'}
             </button>
           ) : null}>
      {mode === 'polling' && (
        <p className="con-ov-live-note">Per-call events need the live stream ({live.why || 'not reaching this page'}). Totals still refresh every 5 s.</p>
      )}
      {live.calls.length > 0 && (
        <p className="con-ov-live-sum" aria-live="off">
          Last {fmtCount(live.calls.length)}: {fmtCount(mix.ok)} found, {fmtCount(mix.empty)} empty, {fmtCount(mix.error)} errors, {fmtCount(mix.timeout)} timeouts
          {paused && <span className="con-ov-paused"><AdminIcon name="wait" size={12} /> Paused{live.pending ? `, ${live.pending >= LIVE_MAX ? `${LIVE_MAX}+` : live.pending} new` : ''}</span>}
        </p>
      )}
      {live.calls.length ? (
        <ol className="con-ov-calls" aria-label="Recent provider calls" tabIndex={0}
            onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)}
            onFocus={() => onHover(true)} onBlur={() => onHover(false)}>
          {live.calls.map((c, i) => {
            const o = outcomeOf(c.outcome);
            return (
              <li key={`${c.ts}-${c.provider}-${i}`} className="con-ov-call">
                <time className="con-ov-call-time" dateTime={new Date(c.ts).toISOString()} title={fmtIST(c.ts, { date: true }) || undefined}>
                  {now != null ? fmtRelative(c.ts, now) : fmtIST(c.ts)}
                </time>
                <a className="con-ov-call-name con-link" href={`/admin/providers/${encodeURIComponent(c.provider)}`} tabIndex={-1}>{c.provider}</a>
                <StatusBadge tone={o.tone} label={o.label} size="sm" />
                <span className="con-ov-call-ms">{fmtDuration(c.ms) ?? 'No data'}</span>
                <span className="con-ov-call-rows">
                  {fmtCount(c.streams ?? 0)} streams{c.telugu > 0 ? `, ${fmtCount(c.telugu)} Telugu` : ''}
                  {c.origin === 'canary' && <span className="con-chip con-ov-chip">canary</span>}
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <EmptyState compact title={mode === 'live' ? 'Waiting for the next call.' : mode === 'polling' ? 'No call events while polling.' : 'Connecting to the live stream.'}
                    hint={mode === 'live' ? 'Calls show here as providers answer.' : null} />
      )}
    </Panel>
  );
}
