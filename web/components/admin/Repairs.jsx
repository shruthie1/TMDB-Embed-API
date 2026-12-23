'use client';
// Provider problems and repair history (2026-12-23). No alerts or messages
// (owner rule): this is where a provider's trouble shows. Data comes from
// /api/admin/heals and /api/admin/providers/:name (routes/admin.js,
// lib/selfheal/needs.js, lib/selfheal/history.js). Secret values arrive from
// the server as sha256:<12 hex> and are shown as they are.
import { useState } from 'react';
import { adminPost, AdminAuthError } from '../../lib/adminApi';
import { fmtAgo, fmtInt, toMs } from '../../lib/adminStatus';

const TONE = { act: 'bad', watch: 'warn', wait: 'off', ok: 'ok', off: 'off' };
const STATUS_TONE = { applied: 'ok', replaced: 'off', expired: 'off', undone: 'warn' };

const when = (ts) => {
  const t = toMs(ts);
  return t == null ? null : `${new Date(t).toLocaleString('en-IN', { hour12: false })} (${fmtAgo(ts)})`;
};

/** "683 of 700 canary runs failed · 6 failed heals in a row · failing since 3d ago" */
function factsLine(p, now) {
  const out = [];
  if (p.failingSince) out.push(`failing since ${fmtAgo(p.failingSince, now) || 'now'}`);
  if (p.consecutiveFails) out.push(`${fmtInt(p.consecutiveFails)} failed heal${p.consecutiveFails === 1 ? '' : 's'} in a row`);
  if (p.canaryRuns) out.push(`${fmtInt(p.canaryFails || 0)} of ${fmtInt(p.canaryRuns)} canary runs failed`);
  if (p.requestMisses) out.push(`${fmtInt(p.requestMisses)} request misses in a row`);
  return out.join(' · ');
}

function healLine(h) {
  if (!h) return null;
  return `${h.status} ${h.field}${h.new ? ` → ${h.new}` : ''}${h.how ? ` (${h.how})` : ''}, ${fmtAgo(h.at) || ''}`;
}

/** Overview: every provider that is not ok, the act ones first (server order). */
export function NeedsAttention({ data, error, now }) {
  const list = (data?.providers || []).filter((p) => p.severity && p.severity !== 'ok' && p.severity !== 'off');
  return (
    <section className="ops-panel ops-needs" aria-label="Needs attention">
      <h2 className="ops-h2">Needs attention</h2>
      {error && !data && <p className="st-err" role="alert">Cannot load provider problems: {error}</p>}
      {data && !list.length && <p className="st-none">Nothing needs a human.</p>}
      <ul className="ops-needs-list">
        {list.map((p) => (
          <li key={p.name} className="ops-needs-row" data-problem={p.name} data-severity={p.severity}>
            <div className="ops-needs-head">
              <a className="st-name ops-link" href={`/admin/providers/${encodeURIComponent(p.name)}`}>{p.name}</a>
              <span className={`ops-badge ops-${TONE[p.severity] || 'off'}`}>{p.state}</span>
              <span className="st-sub">{factsLine(p, now)}</span>
            </div>
            {p.action && <p className={`ops-needs-action ops-${TONE[p.severity] || 'off'}`}>{p.action}</p>}
            {p.lastError && <span className="ops-err-text ops-err-wide">{p.lastError}</span>}
            {p.lastHeal && <span className="st-sub">Last heal: {healLine(p.lastHeal)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function KV({ rows }) {
  return (
    <dl className="ops-kv">
      {rows.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v ?? <span className="st-none">-</span>}</dd></div>
      ))}
    </dl>
  );
}

/** Provider page: the problem, the live heals with Undo, and the history. */
export function RepairsPanel({ name, problem, repairs, onChanged }) {
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  const p = problem || {};
  const current = repairs?.current || [];
  const history = repairs?.history || [];

  async function undo(field, value) {
    // One confirm: an undo restores the earlier value at once on the server.
    if (!window.confirm(`Undo the ${name} ${field} heal (${value})? The earlier value comes back and this value is refused for 30 days.`)) return;
    setBusy(field);
    setNote(null);
    try {
      const r = await adminPost('/api/admin/heals/undo', { provider: name, field });
      setNote({ ok: true, text: `Restored ${r?.restored ?? 'the earlier value'} for ${field}.` });
      onChanged?.();
    } catch (e) {
      if (!(e instanceof AdminAuthError)) setNote({ ok: false, text: `Undo failed: ${e.message}` });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="ops-panel" aria-label="Repairs">
      <h3 className="ops-h3">Repairs</h3>
      {p.action && <p className={`ops-needs-action ops-${TONE[p.severity] || 'off'}`}>{p.action}</p>}
      <KV rows={[['State', p.state ? <span className={`ops-badge ops-${TONE[p.severity] || 'off'}`}>{p.state}</span> : null],
                 ['Failing since', p.failingSince ? when(p.failingSince) : null],
                 ['Failed heals in a row', p.consecutiveFails == null ? null : fmtInt(p.consecutiveFails)],
                 ['Canary fails / runs', p.canaryRuns ? `${fmtInt(p.canaryFails || 0)} / ${fmtInt(p.canaryRuns)}` : null],
                 ['Last error', p.lastError ? <span className="ops-err-text ops-err-wide">{p.lastError}</span> : null],
                 ['Last heal', p.lastHeal ? healLine(p.lastHeal) : null]]} />
      {note && <p className={note.ok ? 'st-note' : 'st-err'} role="status">{note.text}</p>}
      <h3 className="ops-h3 ops-sub-h">Live heals</h3>
      <ul className="ops-heal-list">
        {current.map((h) => (
          <li key={h.field} className="ops-heal-row" data-heal={h.field}>
            <span className="st-name">{h.field}</span>
            <span className="ops-heal-value">{h.value}</span>
            <span className="st-sub">{[h.how, h.at ? fmtAgo(h.at) : null, h.previous ? `was ${h.previous}` : null, h.live === false ? 'not served' : null].filter(Boolean).join(' · ')}</span>
            <button type="button" className="st-mini" data-undo={h.field} disabled={busy !== null}
                    onClick={() => undo(h.field, h.value)}>{busy === h.field ? 'Undoing…' : 'Undo'}</button>
          </li>
        ))}
        {!current.length && <li className="st-none">No live heals.</li>}
      </ul>
      <h3 className="ops-h3 ops-sub-h">History</h3>
      <ol className="ops-feed ops-history">
        {history.map((h) => (
          <li key={h.id} className="ops-feed-row ops-history-row">
            <span className="st-sub">{fmtAgo(h.at) || ''}</span>
            <span className={`ops-badge ops-${STATUS_TONE[h.status] || 'off'}`}>{h.status}</span>
            <span className="st-name">{h.field}</span>
            <span className="ops-heal-value">{h.old ?? '-'} → {h.new ?? '-'}</span>
            <span className="st-sub">{[h.how, h.proof, h.revision ? `rev ${h.revision}` : null].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
        {!history.length && <li className="st-none">No repairs recorded.</li>}
      </ol>
    </section>
  );
}
