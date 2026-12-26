'use client';
import { blankRoute } from '../../../lib/adminProviders';

const WAYS = [['direct', 'Direct'], ['proxy', 'Through the VM proxy']];

/**
 * Host routes, one row per host: web and app each play direct or through the
 * VM proxy. A new host starts direct on both; the proxy is only ever a choice
 * the owner makes. Pattern routes (shipped) are shown, never edited.
 *   <HostRoutes rows={rows} onChange={setRows} err={(path, exact) => node} />
 * `rows` are form rows (lib/adminProviders routesToForm). `err(path, exact)`
 * renders the errors of a path next to it, or null.
 */
export default function HostRoutes({ rows, onChange, err = () => null, addLabel = 'Add host' }) {
  const put = (i, k, v) => onChange(rows.map((y, j) => (j === i ? { ...y, [k]: v } : y)));
  return (
    <div className="con-pa-routes">
      <span className="con-field-label">Host routes</span>
      <span className="con-pa-hint">Hosts the video plays from. Direct is the default: the device fetches the video itself. Pick the VM proxy only for a host a test showed refuses direct play.</span>
      {rows.map((e, i) => (e.fixed ? (
        <p key={`fixed-${i}`} className="con-pa-route-fixed">
          <span className="con-mono">{e.fixed.hostPattern ? `host pattern ${e.fixed.hostPattern}` : e.fixed.pathPattern ? 'path pattern' : e.fixed.host}</span>
          {' '}web {e.fixed.needsProxy?.web ? 'through the VM' : 'direct'}, app {e.fixed.needsProxy?.apk ? 'through the VM' : 'direct'}. Pattern routes stay as shipped.
        </p>
      ) : (
        <div key={`route-${i}`} className="con-pa-route-box">
          <div className="con-pa-route">
            <input className="con-input con-mono" aria-label={`Host ${i + 1}`} placeholder="cdn.example.com" value={e.host} onChange={(ev) => put(i, 'host', ev.target.value)} />
            {[['web', 'Web'], ['apk', 'App']].map(([k, word]) => (
              <label key={k} className="con-pa-route-way">
                <span>{word}</span>
                <select className="con-select" aria-label={`Host ${i + 1}, ${word.toLowerCase()}`} value={e[k] ? 'proxy' : 'direct'} onChange={(ev) => put(i, k, ev.target.value === 'proxy')}>
                  {WAYS.map(([v, w]) => <option key={v} value={v}>{w}</option>)}
                </select>
              </label>
            ))}
            <button type="button" className="con-btn con-btn-sm con-btn-ghost" aria-label={`Remove host ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</button>
          </div>
          {(e.web || e.apk || e.why) && (
            <input className="con-input" aria-label={`Host ${i + 1}, why`} placeholder="Why the proxy: what the test showed" value={e.why} maxLength={300} onChange={(ev) => put(i, 'why', ev.target.value)} />
          )}
          {err(`hostRoutes.${i}`)}
        </div>
      )))}
      <div className="con-pa-list-foot">
        <button type="button" className="con-btn con-btn-sm" disabled={rows.length >= 20} onClick={() => onChange([...rows, blankRoute()])}>{addLabel}</button>
        <span className="con-pa-hint">Up to 20 hosts.</span>
      </div>
      {err('hostRoutes')}
    </div>
  );
}
