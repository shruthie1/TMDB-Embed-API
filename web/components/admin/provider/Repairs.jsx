'use client';
// Live heals with Undo, and the repair history. Undo changes live self-heal
// state on the server (POST /api/admin/heals/undo, routes/admin.js): the
// earlier value comes back and the undone value is refused for 30 days.
// Values arrive redacted for secret fields (sha256:<12 hex>) and show as sent.
import { useRef, useState } from 'react';
import { adminPost, AdminAuthError } from '../../../lib/adminApi';
import AdminIcon from '../AdminIcon';
import ConfirmDialog from '../ConfirmDialog';
import { EmptyState, Panel } from '../States';
import Timeline from '../Timeline';
import { useToast } from '../Toast';
import AppRepairs from './AppRepairs';
import { liveHealMeta, repairEvents, undoText } from './model';

const SHOW = 8;

/** The same request the old Repairs.jsx sent. */
export const undoHeal = (provider, field) => adminPost('/api/admin/heals/undo', { provider, field });

export default function Repairs({ name, repairs, now, onChanged }) {
  const toast = useToast();
  const [target, setTarget] = useState(null);   // the live heal being undone
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [note, setNote] = useState(null);
  const [all, setAll] = useState(false);
  const inFlight = useRef(false);

  const open = (h) => { if (inFlight.current) return; setErr(null); setTarget(h); };
  const cancel = () => { if (!inFlight.current) { setTarget(null); setErr(null); } };

  async function confirm() {
    // A ref, not state: a second click in the same tick must not send again.
    if (inFlight.current || !target) return;
    inFlight.current = true;
    setBusy(true);
    setErr(null);
    const field = target.field;
    try {
      const r = await undoHeal(name, field);
      const text = `Restored ${r?.restored ?? 'the earlier value'} for ${field}.`;
      setNote(text);
      toast.show(text, { tone: 'ok' });
      setTarget(null);
      onChanged?.();
    } catch (e) {
      if (e instanceof AdminAuthError) setTarget(null);
      else setErr(`Undo failed: ${e?.message || 'request failed'}`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const missing = repairs == null;
  // An accepted app repair shows once, in App repairs with its own Undo:
  // its fields leave the live heals list here.
  const appShared = new Set((repairs?.app?.shared || []).flatMap((r) => Object.entries(r.paths || {})
    .map(([f, v]) => `${f}\u0000${v}`)));
  const current = (repairs?.current || []).filter((h) => !appShared.has(`${h.field}\u0000${h.value}`));
  const events = repairEvents(repairs?.history);
  const t = target ? undoText(name, target) : null;

  return (
    <Panel title="Repairs" description="Live heals first, then the history" className="con-pv-repairs" id="repairs">
      {note && <p className="con-pv-status con-text-ok" role="status"><AdminIcon name="ok" size={14} />{note}</p>}
      {missing ? (
        <EmptyState title="The server sent no repair data." hint="No data on live heals or past repairs." compact />
      ) : (
        <div className="con-pv-rep">
          <div>
          <h3 className="con-pv-sub">Live heals</h3>
          {current.length ? (
            <ul className="con-pv-heals">
              {current.map((h) => {
                const meta = liveHealMeta(h, now);
                return (
                  <li key={h.field} className="con-pv-heal" data-heal={h.field}>
                    <div className="con-pv-heal-main">
                      <div className="con-pv-heal-top">
                        <span className="con-pv-heal-field">{h.field}</span>
                        {h.live === false && <span className="con-badge con-badge-sm con-tone-warn"><AdminIcon name="warn" size={12} strokeWidth={2} />Not served</span>}
                      </div>
                      <span className="con-pv-mono">{h.value ?? 'No data'}</span>
                      {h.previous != null && <span className="con-pv-heal-meta">Replaced <span className="con-pv-mono">{h.previous}</span></span>}
                      {meta.length > 0 && <span className="con-pv-heal-meta">{meta.join(' · ')}</span>}
                    </div>
                    <button type="button" className="con-btn con-btn-sm" data-undo={h.field} aria-label={`Undo the ${h.field} heal`}
                            disabled={busy} onClick={() => open(h)}>
                      <AdminIcon name="refresh" size={14} />Undo
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : <EmptyState title="No live heals." hint="Self-heal has no value in force for this provider." compact />}
          </div>
          <div>

          <h3 className="con-pv-sub">History</h3>
          <Timeline label="Repair history" events={events} now={now ?? undefined} emptyText="No repairs recorded." limit={all ? undefined : SHOW} />
          {events.length > SHOW && (
            <button type="button" className="con-btn con-btn-ghost con-btn-sm con-pv-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? `Show the latest ${SHOW}` : `Show all ${events.length}`}
            </button>
          )}
          </div>
        </div>
      )}
      {repairs?.app && <AppRepairs name={name} app={repairs.app} now={now} onChanged={onChanged} />}

      <ConfirmDialog open={Boolean(target)} tone="danger" title={t?.title}
                     body={t && (
                       <div className="con-pv-dlg">
                         <dl className="con-pv-kv">
                           <dt>Provider</dt><dd>{name}</dd>
                           <dt>Field</dt><dd>{target.field}</dd>
                           <dt>Value now</dt><dd>{t.now ? <span className="con-pv-mono">{t.now}</span> : <span className="con-pv-none">No data</span>}</dd>
                           <dt>After undo</dt><dd>{t.after ? <span className="con-pv-mono">{t.after}</span> : <span className="con-pv-none">The server did not send the earlier value.</span>}</dd>
                         </dl>
                         <p>This changes live self-heal state now. The value now is refused for 30 days.</p>
                       </div>
                     )}
                     confirmLabel="Undo heal" busy={busy} error={err} onConfirm={confirm} onCancel={cancel} />
    </Panel>
  );
}
