'use client';
import { useMemo, useState } from 'react';
import AdminIcon from '../AdminIcon';
import TestView, { TitleFields } from './TestView';
import { fmtRelative } from '../../../lib/adminFormat';
import {
  changesContent, DEFAULT_TEST_TITLE, errorText, healthLines, inUseOf, limitKeys, PROXY_REASON_WORDS, settingToForm, shippedChanges,
  shippedToForm, titleForApi,
} from '../../../lib/adminProviders';

const LIMIT_WORDS = {
  budgetMs: ['Total time limit', 'Longest wait for links, all steps together.'],
  stepTimeoutMs: ['Step time limit', 'Longest wait for one page or playlist.'],
  segmentTimeoutMs: ['Video segment time limit', 'How long web and app wait for one video segment before they try the next server.'],
};

/**
 * Edit a shipped provider in plain fields: addresses and paths, routes, time
 * limits, name and order. Each address shows where its value comes from
 * (shipped, edited, self-heal) and can go back to shipped. "Test this draft"
 * runs the unsaved values without changing the live provider; "Save" hands the
 * changes to the page, which asks for the reason. A running provider needs a
 * passing test of the draft before an address, route or limit change is saved.
 */
export default function SettingsEditor({ provider: p, reasons = [], api, onSave, fieldErrors = [], now = Date.now() }) {
  const [f, setF] = useState(() => shippedToForm(p));
  const [title, setTitle] = useState(DEFAULT_TEST_TITLE);
  const [test, setTest] = useState(null);
  const [testedFor, setTestedFor] = useState(null);
  const [testing, setTesting] = useState(false);
  const [testErr, setTestErr] = useState(null);
  const r = p.record || {};
  const changes = useMemo(() => shippedChanges(p, f), [p, f]);
  const key = JSON.stringify(changes);
  const content = changesContent(changes);
  const needsPass = content && p.state === 'on';
  const passed = test && test.passed && test.videoBytes && testedFor === key;
  const errs = [...fieldErrors, ...((testErr && testErr.errors) || [])];
  const errFor = (prefix) => errs.filter((e) => e.field === prefix || e.field.startsWith(`${prefix}.`));
  const ErrList = ({ prefix }) => errFor(prefix).map((e) => <p key={`${e.field}:${e.error}`} className="con-pa-err" role="alert">{e.field}: {e.error}</p>);

  const setSetting = (k, patch) => setF((x) => ({ ...x, settings: { ...x.settings, [k]: { ...x.settings[k], ...patch } } }));
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function runTest() {
    setTesting(true); setTestErr(null); setTest(null);
    try {
      const t = titleForApi(title);
      const res = Object.keys(changes).length ? await api.testChanges(p.id, changes, t) : await api.testSaved(p.id, t);
      setTest(res.test); setTestedFor(key);
    } catch (e) { setTestErr({ text: errorText(e), errors: e.errors || [] }); } finally { setTesting(false); }
  }

  const use = inUseOf(p);
  const lines = healthLines(p, now, fmtRelative);

  return (
    <div className="con-pa-form con-pa-set">
      <section className="con-pa-sec" aria-label="Now">
        <h3 className="con-pa-sec-title">Now</h3>
        <ul className="con-pa-lines">
          <li>{p.state === 'on' ? 'On for viewers.' : 'Off for viewers.'} {use ? <>In use: <span className="con-mono">{use.host}</span>{use.healed ? ' (set by self-heal)' : ''}.</> : null}</li>
          {lines.map((l) => <li key={l}>{l}</li>)}
        </ul>
      </section>

      <section className="con-pa-sec" aria-labelledby={`${p.id}-addr`}>
        <h3 className="con-pa-sec-title" id={`${p.id}-addr`}>Addresses and paths</h3>
        {p.settingsLocked ? <p className="con-pa-note">{p.settingsLocked}</p> : null}
        {!p.settingsLocked && !(p.settings || []).length ? <p className="con-pa-note">This provider has no address the server reads from its record.</p> : null}
        {(p.settings || []).length ? (
          <p className="con-pa-hint">A saved value wins over an older self-heal. If self-heal later proves a newer address works, it takes over and this page says so; undo it under Overview, repairs.</p>
        ) : null}
        {(p.settings || []).map((s) => (
          <SettingField key={s.key} s={s} st={f.settings[s.key]} now={now}
                        onChange={(value) => setSetting(s.key, { value, reset: false })}
                        onReset={() => setSetting(s.key, { value: settingToForm(s, s.shipped), reset: true })}>
            <ErrList prefix={`${s.in}.${s.key}`} />
          </SettingField>
        ))}
      </section>

      <section className="con-pa-sec" aria-labelledby={`${p.id}-routes`}>
        <h3 className="con-pa-sec-title" id={`${p.id}-routes`}>Routes</h3>
        <p className="con-pa-hint">Direct: the device fetches the video itself. Through the VM: our server fetches it for the device, slower, only when the site refuses direct.</p>
        <div className="con-pa-grid">
          <label className="con-pa-check"><input type="checkbox" checked={f.needsProxy.web} onChange={(e) => setF((x) => ({ ...x, needsProxy: { ...x.needsProxy, web: e.target.checked } }))} /> Web plays through the VM</label>
          <label className="con-pa-check"><input type="checkbox" checked={f.needsProxy.apk} onChange={(e) => setF((x) => ({ ...x, needsProxy: { ...x.needsProxy, apk: e.target.checked } }))} /> App plays through the VM</label>
        </div>
        {(f.needsProxy.web || f.needsProxy.apk) && (
          <div className="con-pa-grid">
            <label className="con-field">
              <span className="con-field-label">Why the VM</span>
              <select className="con-input" value={f.proxyCode} onChange={set('proxyCode')}>
                {!reasons.includes(f.proxyCode) && <option value={f.proxyCode}>{f.proxyCode ? `${f.proxyCode} (as shipped)` : 'Pick a reason'}</option>}
                {reasons.map((c) => <option key={c} value={c}>{PROXY_REASON_WORDS[c] || c}</option>)}
              </select>
            </label>
            <label className="con-field">
              <span className="con-field-label">Note (admin only)</span>
              <input className="con-input" value={f.proxyNote} onChange={set('proxyNote')} maxLength={300} />
            </label>
            <ErrList prefix="proxyReason" />
          </div>
        )}
        <div className="con-pa-routes">
          <span className="con-field-label">Per host</span>
          {f.hostRoutes.map((e, i) => (e.fixed ? (
            <p key={`fixed-${i}`} className="con-pa-route-fixed">
              <span className="con-mono">{e.fixed.hostPattern ? `host pattern ${e.fixed.hostPattern}` : e.fixed.pathPattern ? 'path pattern' : e.fixed.host}</span>
              {' '}web {e.fixed.needsProxy?.web ? 'through the VM' : 'direct'}, app {e.fixed.needsProxy?.apk ? 'through the VM' : 'direct'}. Pattern routes stay as shipped.
            </p>
          ) : (
            <div key={`route-${i}`} className="con-pa-route">
              <input className="con-input con-mono" aria-label={`Host ${i + 1}`} placeholder="cdn.example.com" value={e.host}
                     onChange={(ev) => setF((x) => ({ ...x, hostRoutes: x.hostRoutes.map((y, j) => (j === i ? { ...y, host: ev.target.value } : y)) }))} />
              <label className="con-pa-check"><input type="checkbox" checked={e.web} onChange={(ev) => setF((x) => ({ ...x, hostRoutes: x.hostRoutes.map((y, j) => (j === i ? { ...y, web: ev.target.checked } : y)) }))} /> Web via VM</label>
              <label className="con-pa-check"><input type="checkbox" checked={e.apk} onChange={(ev) => setF((x) => ({ ...x, hostRoutes: x.hostRoutes.map((y, j) => (j === i ? { ...y, apk: ev.target.checked } : y)) }))} /> App via VM</label>
              <input className="con-input" aria-label={`Reason for host ${i + 1}`} placeholder="Why, as measured" value={e.why} maxLength={300}
                     onChange={(ev) => setF((x) => ({ ...x, hostRoutes: x.hostRoutes.map((y, j) => (j === i ? { ...y, why: ev.target.value } : y)) }))} />
              <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={() => setF((x) => ({ ...x, hostRoutes: x.hostRoutes.filter((_, j) => j !== i) }))}>Remove</button>
            </div>
          )))}
          <button type="button" className="con-btn con-btn-sm" disabled={f.hostRoutes.length >= 20}
                  onClick={() => setF((x) => ({ ...x, hostRoutes: [...x.hostRoutes, { host: '', web: false, apk: false, why: '', webReferrer: '', fixed: null }] }))}>Add host route</button>
          <ErrList prefix="hostRoutes" />
        </div>
      </section>

      <section className="con-pa-sec" aria-labelledby={`${p.id}-time`}>
        <h3 className="con-pa-sec-title" id={`${p.id}-time`}>Time limits</h3>
        <div className="con-pa-grid">
          {limitKeys(r.type).map((k) => (
            <label key={k} className="con-field">
              <span className="con-field-label">{LIMIT_WORDS[k][0]} (ms)</span>
              <input className="con-input" inputMode="numeric" value={f.limits[k]} placeholder="As shipped"
                     onChange={(e) => setF((x) => ({ ...x, limits: { ...x.limits, [k]: e.target.value } }))} />
              <span className="con-pa-hint">{LIMIT_WORDS[k][1]}</span>
            </label>
          ))}
          <label className="con-field">
            <span className="con-field-label">Why</span>
            <input className="con-input" value={f.limitsWhy} onChange={set('limitsWhy')} maxLength={300} placeholder="slow host" />
          </label>
          <ErrList prefix="limits" />
        </div>
      </section>

      <section className="con-pa-sec" aria-labelledby={`${p.id}-name`}>
        <h3 className="con-pa-sec-title" id={`${p.id}-name`}>Name and order</h3>
        <div className="con-pa-grid">
          <label className="con-field"><span className="con-field-label">Label</span><input className="con-input" value={f.label} onChange={set('label')} maxLength={40} /></label>
          <label className="con-field"><span className="con-field-label">Group</span><input className="con-input" value={f.group} onChange={set('group')} maxLength={40} /></label>
          <label className="con-field">
            <span className="con-field-label">Order</span>
            <input className="con-input" inputMode="numeric" value={f.order} onChange={set('order')} placeholder="Auto" />
            <span className="con-pa-hint">1 runs first. Empty: the server decides.</span>
          </label>
          <label className="con-pa-check"><input type="checkbox" checked={f.favourite} onChange={set('favourite')} /> Favourite (lifts its links for every viewer)</label>
          <ErrList prefix="label" /><ErrList prefix="group" /><ErrList prefix="order" />
        </div>
      </section>

      <details className="con-pa-adv">
        <summary>Advanced: the live record as JSON</summary>
        <pre className="con-pa-json">{JSON.stringify(r, null, 2)}</pre>
      </details>

      <section className="con-pa-sec con-pa-foot" aria-label="Test and save">
        <TitleFields value={title} onChange={setTitle} disabled={testing} />
        <div className="con-pa-actions">
          <button type="button" className="con-btn" onClick={runTest} disabled={testing} aria-busy={testing || undefined}>{testing ? 'Testing…' : Object.keys(changes).length ? 'Test this draft' : 'Test as saved'}</button>
          <button type="button" className="con-btn con-btn-primary" disabled={!Object.keys(changes).length || (needsPass && !passed)}
                  onClick={() => onSave?.(changes)}>Save changes</button>
        </div>
        {!Object.keys(changes).length && <p className="con-pa-why">Nothing changed yet.</p>}
        {Object.keys(changes).length > 0 && needsPass && !passed && <p className="con-pa-why">It is on: test this draft and see it pass before you save.</p>}
        {testing && <p className="con-muted" role="status">Testing the draft. The live provider is not changed. This takes up to a minute.</p>}
        {testErr && <p className="con-dialog-error" role="alert"><AdminIcon name="bad" size={14} /> {testErr.text}</p>}
        <TestView test={test} />
      </section>
    </div>
  );
}

const SOURCE_WORDS = { shipped: 'As shipped', edited: 'Edited', reset: 'Back to shipped on save' };

function SettingField({ s, st, now, onChange, onReset, children }) {
  const v = st.value;
  const changed = JSON.stringify(v) !== JSON.stringify(settingToForm(s));
  const tag = st.reset ? 'reset' : s.edited ? 'edited' : 'shipped';
  const list = s.kind === 'mirrors' || (s.kind === 'origins' && !s.single);
  const move = (i, d) => { const n = [...v]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); onChange(n); };
  return (
    <fieldset className="con-pa-setting" data-setting={s.key}>
      <legend className="con-field-label">
        {s.label} <span className={`con-chip con-pa-src-${tag}`}>{SOURCE_WORDS[tag]}</span>
        {changed && !st.reset ? <span className="con-chip con-pa-src-draft">Unsaved</span> : null}
      </legend>
      <span className="con-pa-hint">{s.help}</span>
      {s.healed && (
        <p className="con-pa-heal" role="note">
          <AdminIcon name="warn" size={14} /> Self-heal set <span className="con-mono">{fmt(s.healed.value)}</span>
          {s.healed.at ? ` ${fmtRelative(s.healed.at, now)}` : ''}. It is in use now, over the value below.
        </p>
      )}
      {list ? (
        <ol className="con-pa-list">
          {v.map((item, i) => (
            <li key={i} className="con-pa-list-row">
              {s.kind === 'mirrors' ? (<>
                <input className="con-input con-mono" aria-label={`${s.label} ${i + 1} API`} placeholder="https://api.example.com" value={item.api}
                       onChange={(e) => onChange(v.map((m, j) => (j === i ? { ...m, api: e.target.value } : m)))} />
                <input className="con-input con-mono" aria-label={`${s.label} ${i + 1} player`} placeholder="https://player.example.com" value={item.player}
                       onChange={(e) => onChange(v.map((m, j) => (j === i ? { ...m, player: e.target.value } : m)))} />
              </>) : (
                <input className="con-input con-mono" aria-label={`${s.label} ${i + 1}`} placeholder="https://example.com" value={item}
                       onChange={(e) => onChange(v.map((x, j) => (j === i ? e.target.value : x)))} />
              )}
              <span className="con-pa-list-acts">
                <button type="button" className="con-btn con-btn-sm con-btn-ghost" aria-label={`Move ${s.label} ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>Up</button>
                <button type="button" className="con-btn con-btn-sm con-btn-ghost" aria-label={`Move ${s.label} ${i + 1} down`} disabled={i === v.length - 1} onClick={() => move(i, 1)}>Down</button>
                <button type="button" className="con-btn con-btn-sm con-btn-ghost" aria-label={`Remove ${s.label} ${i + 1}`} disabled={v.length <= 1} onClick={() => onChange(v.filter((_, j) => j !== i))}>Remove</button>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <input className="con-input con-mono" aria-label={s.label} value={v} inputMode={s.kind === 'ms' ? 'numeric' : undefined}
               onChange={(e) => onChange(e.target.value)} />
      )}
      <span className="con-pa-list-foot">
        {list && <button type="button" className="con-btn con-btn-sm" disabled={v.length >= (s.max || 10)}
                         onClick={() => onChange([...v, s.kind === 'mirrors' ? { api: '', player: '' } : ''])}>Add {s.kind === 'mirrors' ? 'mirror' : 'address'}</button>}
        {(s.edited || changed) && !st.reset && (
          <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={onReset}>Reset to shipped</button>
        )}
        {(s.edited || st.reset) && <span className="con-pa-hint">Shipped: <span className="con-mono">{fmt(s.shipped)}</span></span>}
      </span>
      {children}
    </fieldset>
  );
}

function fmt(v) {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : `${x.api} + ${x.player}`)).join(', ');
  return String(v ?? '');
}
