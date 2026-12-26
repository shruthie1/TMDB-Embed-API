'use client';
// App repairs (client self-heal 2026-12-26, lib/selfheal/deviceRepair.js):
// paths an app found in the site's own scripts and proved with a play. The
// server shares a set only after Accept (mode review) or its own gates (mode
// auto). Accept, Reject and Undo change what every app is served now
// (POST /api/admin/repairs/<action>, routes/admin.js).
import { useRef, useState } from 'react';
import { AdminAuthError, appRepairAction } from '../../../lib/adminApi';
import { fmtRelative } from '../../../lib/adminFormat';
import AdminIcon from '../AdminIcon';
import ConfirmDialog from '../ConfirmDialog';
import { EmptyState } from '../States';
import { useToast } from '../Toast';

const MODE_TEXT = {
  off: 'Off: apps are told not to repair, and no repair is served.',
  review: 'Review: nothing is shared without Accept.',
  auto: 'Auto: a set from 2 networks, during an app failure alert, is shared on its own.',
};

const ACTIONS = {
  accept: { label: 'Accept', title: 'Share this repair with every app?', tone: 'default',
    note: 'Every app gets these paths with its next config refresh, within about 10 minutes.' },
  reject: { label: 'Reject', title: 'Reject this repair?', tone: 'danger',
    note: 'These values are refused for 30 days, from any app.' },
  undo: { label: 'Undo', title: 'Undo this repair?', tone: 'danger',
    note: 'Apps go back to the earlier paths. The repaired values are refused for 30 days.' },
};

/** "sessionPath /api/ui/session to /api/ui/bootstrap" per field. */
export function changeLines(r) {
  return Object.keys(r?.paths || {}).map((k) => ({ field: k, was: r.was?.[k] ?? null, now: r.paths[k] }));
}

function Change({ r }) {
  return (
    <ul className="con-pv-app-change">
      {changeLines(r).map((c) => (
        <li key={c.field}>
          <span className="con-pv-heal-field">{c.field}</span>{' '}
          <span className="con-pv-mono">{c.was ?? 'No data'}</span> to <span className="con-pv-mono">{c.now}</span>
        </li>
      ))}
    </ul>
  );
}

export default function AppRepairs({ name, app, now, onChanged }) {
  const toast = useToast();
  const [target, setTarget] = useState(null); // { action, row }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const inFlight = useRef(false);

  const open = (action, row) => { if (!inFlight.current) { setErr(null); setTarget({ action, row }); } };
  const cancel = () => { if (!inFlight.current) { setTarget(null); setErr(null); } };

  async function confirm() {
    if (inFlight.current || !target) return;
    inFlight.current = true;
    setBusy(true);
    setErr(null);
    try {
      await appRepairAction(target.action, target.row.id);
      toast.show(`${ACTIONS[target.action].label}: done for ${name}.`, { tone: 'ok' });
      setTarget(null);
      onChanged?.();
    } catch (e) {
      if (e instanceof AdminAuthError) setTarget(null);
      else setErr(`${ACTIONS[target.action].label} failed: ${e?.message || 'request failed'}`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const alerts = app?.alerts || [];
  const pending = app?.pending || [];
  const shared = app?.shared || [];
  const a = target ? ACTIONS[target.action] : null;
  const rel = (t) => (t && now != null ? fmtRelative(t, now) : null);

  return (
    <div className="con-pv-app" data-app-repairs={name}>
      <h3 className="con-pv-sub">App repairs</h3>
      {app?.mode && <p className="con-pv-heal-meta">{MODE_TEXT[app.mode] || app.mode}</p>}
      {alerts.length > 0 && (
        <ul className="con-pv-heals" aria-label="App failures">
          {alerts.map((x) => (
            <li key={`${x.repairId || 'app'}-${x.step}-${x.cls}`} className="con-pv-heal" data-app-alert={x.severity}>
              <div className="con-pv-heal-main">
                <span className={`con-text-${x.severity === 'act' ? 'bad' : 'warn'}`}>{x.text}</span>
                <span className="con-pv-heal-meta">{x.errors} failures{rel(x.since) ? `, since ${rel(x.since)}` : ''}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pending.length || shared.length ? (
        <ul className="con-pv-heals" aria-label="App repair sets">
          {shared.map((r) => (
            <li key={r.id} className="con-pv-heal" data-app-repair={r.id} data-state="shared">
              <div className="con-pv-heal-main">
                <div className="con-pv-heal-top">
                  <span className="con-badge con-badge-sm con-tone-ok"><AdminIcon name="ok" size={12} strokeWidth={2} />Shared</span>
                  {r.live === false && <span className="con-badge con-badge-sm con-tone-warn">Not served</span>}
                </div>
                <Change r={r} />
                <span className="con-pv-heal-meta">{r.decidedBy === 'auto' ? 'Shared on its own' : 'Accepted'}{rel(r.sharedAt) ? ` ${rel(r.sharedAt)}` : ''}</span>
              </div>
              <button type="button" className="con-btn con-btn-sm" data-app-undo={r.id} aria-label={`Undo the app repair ${r.id}`} disabled={busy} onClick={() => open('undo', r)}>
                <AdminIcon name="refresh" size={14} />Undo
              </button>
            </li>
          ))}
          {pending.map((r) => (
            <li key={r.id} className="con-pv-heal" data-app-repair={r.id} data-state={r.state}>
              <div className="con-pv-heal-main">
                <div className="con-pv-heal-top">
                  <span className="con-badge con-badge-sm con-tone-warn"><AdminIcon name="wait" size={12} strokeWidth={2} />Waiting for you</span>
                  {r.conflict && <span className="con-badge con-badge-sm con-tone-bad">Another set names the same field</span>}
                </div>
                <Change r={r} />
                <span className="con-pv-heal-meta">
                  {r.reporters} report{r.reporters === 1 ? '' : 's'}, not verified{r.proofTitle ? `, played title ${r.proofTitle}` : ''}{rel(r.lastAt) ? `, last ${rel(r.lastAt)}` : ''}
                </span>
              </div>
              <button type="button" className="con-btn con-btn-sm con-btn-primary" data-app-accept={r.id} aria-label={`Accept the app repair ${r.id}`} disabled={busy} onClick={() => open('accept', r)}>
                <AdminIcon name="ok" size={14} />Accept
              </button>
              <button type="button" className="con-btn con-btn-sm" data-app-reject={r.id} aria-label={`Reject the app repair ${r.id}`} disabled={busy} onClick={() => open('reject', r)}>
                <AdminIcon name="bad" size={14} />Reject
              </button>
            </li>
          ))}
        </ul>
      ) : <EmptyState title="No app repairs." hint="No app has reported a path set for this provider." compact />}

      <ConfirmDialog open={Boolean(target)} tone={a?.tone} title={a?.title}
                     body={target && (
                       <div className="con-pv-dlg">
                         <dl className="con-pv-kv">
                           <dt>Provider</dt><dd>{name}</dd>
                         </dl>
                         <Change r={target.row} />
                         <p>{a.note}</p>
                       </div>
                     )}
                     confirmLabel={a?.label} busy={busy} error={err} onConfirm={confirm} onCancel={cancel} />
    </div>
  );
}
