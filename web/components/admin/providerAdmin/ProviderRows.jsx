'use client';
import { fmtRelative } from '../../../lib/adminFormat';
import { brokenRows, healthLines, healthOf, inUseOf, isBroken, lastTestOf, noAddressText, stateOf, turnOnBlock } from '../../../lib/adminProviders';
import StatusBadge from '../StatusBadge';

/**
 * The providers table: label, id, state, favourite switch, order, health,
 * last test and the actions. Cards on a phone (con-table-cards).
 * Every action goes through `on.*`; the page asks for the reason.
 * `broken`: GET /providers `broken` rows. They are stored, never served, and
 * listed here with their error (docs/provider-engine-spec.md section 1).
 */
export default function ProviderRows({ providers, now, on, broken = [] }) {
  // A broken record shows once, as a broken row, even when the server also lists it among the providers.
  const bad = brokenRows(broken, providers);
  const good = providers.filter((p) => !isBroken(p) && !bad.some((b) => b.id === p.id));
  return (
    <div className="con-table-wrap">
      <table className="con-table con-table-cards con-pa-table">
        <caption className="con-sr">Providers, by order then label</caption>
        <thead>
          <tr>
            <th scope="col">Provider</th>
            <th scope="col">State</th>
            <th scope="col">In use</th>
            <th scope="col">Favourite</th>
            <th scope="col" className="con-num">Order</th>
            <th scope="col">Health</th>
            <th scope="col">Last test</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {good.map((p) => <Row key={p.id} p={p} now={now} on={on} />)}
          {bad.map((b) => (
            <tr key={`broken-${b.id}`} data-provider={b.id} data-state="broken">
              <td className="con-td-title" data-label="Provider">
                <span className="con-pa-name"><span>{b.p?.record?.label || b.id}</span><span className="con-chip">Broken</span></span>
                <span className="con-muted con-pa-sub"><span className="con-mono">{b.id}</span> · stored but not served. Undo the last change, or fix it in the database.</span>
              </td>
              <td data-label="State"><StatusBadge tone="bad" label="Broken" size="sm" /></td>
              <td data-label="Why" colSpan={5} className="con-pa-broken"><span className="con-pa-err">{b.text}</span></td>
              <td data-label="Actions" className="con-pa-actcell">
                <div className="con-pa-acts">
                  {b.p && b.p.revision > 0 && on.undo && <button type="button" className="con-btn con-btn-sm con-btn-primary" onClick={() => on.undo(b.p)}>Undo last change</button>}
                  {b.p && b.p.custom && on.remove && <button type="button" className="con-btn con-btn-sm con-btn-danger" onClick={() => on.remove(b.p)}>Delete</button>}
                  {b.p && on.history && <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={() => on.history(b.p)}>History</button>}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ p, now, on }) {
  const r = p.record || {};
  const label = r.label || p.id;
  const st = stateOf(p);
  const health = healthOf(p);
  const lt = lastTestOf(p, now, fmtRelative);
  const block = turnOnBlock(p);
  const fav = Boolean(r.favourite);
  const whyId = `pa-why-${p.id}`;
  const use = inUseOf(p);
  const lines = healthLines(p, now, fmtRelative);
  return (
    <tr data-provider={p.id} data-state={p.deleted ? 'deleted' : p.state}>
      <td className="con-td-title" data-label="Provider">
        <span className="con-pa-name">
          {!p.custom && !p.deleted ? <a className="con-link" href={`/admin/providers/${encodeURIComponent(p.id)}`}>{label}</a> : <span>{label}</span>}
          <span className="con-chip">{p.custom ? 'Custom' : 'Shipped'}</span>
        </span>
        <span className="con-muted con-pa-sub"><span className="con-mono">{p.id}</span>{[r.group, p.type].filter(Boolean).map((x) => ` · ${x}`).join('')}</span>
      </td>
      <td data-label="State"><StatusBadge tone={st.tone} label={st.label} size="sm" /></td>
      <td data-label="In use" className="con-pa-inuse">
        {use ? <><span className="con-mono">{use.host}</span>{use.healed && <span className="con-muted con-pa-sub">set by self-heal</span>}</> : <span className="con-muted">{noAddressText(p)}</span>}
      </td>
      <td data-label="Favourite">
        <button type="button" role="switch" aria-checked={fav} className={`con-pa-switch ${fav ? 'con-pa-switch-on' : ''}`}
                aria-label={`Favourite, ${label}`} disabled={p.deleted} onClick={() => on.favourite(p, !fav)}>
          <span className="con-pa-knob" aria-hidden="true" />
          <span className="con-pa-switch-text">{fav ? 'Yes' : 'No'}</span>
        </button>
      </td>
      <td data-label="Order" className="con-num">{r.order ?? <span className="con-muted">Auto</span>}</td>
      <td data-label="Health" className="con-pa-health">
        <StatusBadge tone={health.tone} label={health.label} size="sm" />
        {lines.map((l) => <span key={l} className="con-muted con-pa-sub">{l}</span>)}
      </td>
      <td data-label="Last test"><StatusBadge tone={lt.tone} label={lt.label} size="sm" /></td>
      <td data-label="Actions" className="con-pa-actcell">
        <div className="con-pa-acts">
          {p.deleted ? (
            <button type="button" className="con-btn con-btn-sm con-btn-primary" onClick={() => on.undo(p)}>Undo delete</button>
          ) : (<>
            <button type="button" className="con-btn con-btn-sm" onClick={() => on.test(p)}>Test</button>
            {p.state === 'on'
              ? <button type="button" className="con-btn con-btn-sm" onClick={() => on.setState(p, 'off')}>Turn off</button>
              : <button type="button" className="con-btn con-btn-sm con-btn-primary" disabled={Boolean(block)} aria-describedby={block ? whyId : undefined}
                        onClick={() => on.setState(p, 'on')}>Turn on</button>}
            <button type="button" className="con-btn con-btn-sm" onClick={() => on.edit(p)}>Edit</button>
            {p.revision > 0 && <button type="button" className="con-btn con-btn-sm" onClick={() => on.undo(p)}>Undo last change</button>}
            {p.custom && <button type="button" className="con-btn con-btn-sm con-btn-danger" onClick={() => on.remove(p)}>Delete</button>}
          </>)}
          <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={() => on.history(p)}>History</button>
        </div>
        {!p.deleted && p.state !== 'on' && block && <p className="con-pa-why" id={whyId}>{block}</p>}
      </td>
    </tr>
  );
}
