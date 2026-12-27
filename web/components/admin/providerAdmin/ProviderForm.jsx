'use client';
import { useEffect, useId, useState } from 'react';
import AdminIcon from '../AdminIcon';
import TestView, { TitleFields } from './TestView';
import { jsonSourceFields } from './JsonSourceFields';
import HostRoutes from './HostRoutes';
import {
  commonToForm, DEFAULT_TEST_TITLE, diffChanges, errorText, errorWords, formToRoutes, routesToForm, exampleSource, formToCommon, formToJsonRecord, formToSource, jsonRecordToForm,
  limitKeys, limitsExample, PROXY_REASON_WORDS, SOURCE_FIELDS, sourceToForm, titleForApi, TYPE_INFO,
} from '../../../lib/adminProviders';

// Placeholders for "More source fields": a field each type accepts beyond the form.
const EXTRA_EXAMPLE = { 'embed-hls': '{"notListedStatus": [404]}', 'catalogue-hls': '{"primaryFolder": "hls"}', linked: '{"budgetMs": 16000}' };
const JS = 'json-source';

/** The form state of a type's source: json-source carries its host routes and checks too. */
function sourceState(type, record, example) {
  if (type === JS) return jsonRecordToForm(example ? { source: exampleSource(JS) } : record);
  return sourceToForm(type, example ? exampleSource(type) : record?.source);
}

/** Limits as an object from the form's text, for the json-source number fields. */
function limitsObject(text) {
  try { const v = JSON.parse(text || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

const COMMON = ['label', 'group', 'order', 'favourite', 'needsProxy', 'proxyReason', 'surfaces', 'limits'];

/**
 * Create a provider (data types only) or edit one.
 *   <ProviderForm mode="create" types={[…]} reasons={[…]} api={providerApi} onSave={(payload) => …} />
 *   <ProviderForm mode="edit" provider={p} … />
 * A shipped provider shows only its editable fields (p.editable); its code
 * and source stay as shipped. "Test" runs the draft without saving. "Save"
 * hands the payload to the page, which asks for the reason.
 * `fieldErrors` are the server's { field, error } list from the last save.
 */
export default function ProviderForm({ mode, provider, types = [], reasons = [], api, onSave, fieldErrors = [], jsonSource: jsonSourceProp = null }) {
  const uid = useId();
  const create = mode === 'create';
  const record = provider?.record || {};
  const editable = create ? [...COMMON, 'source', 'checks', 'hostRoutes'] : (provider?.editable || COMMON);
  const custom = create || provider?.custom;
  const [type, setType] = useState(create ? (types[0] || 'embed-hls') : record.type);
  const [id, setId] = useState('');
  const [f, setF] = useState(() => commonToForm(create ? {} : record));
  const [src, setSrc] = useState(() => sourceState(create ? (types[0] || 'embed-hls') : record.type, record, create));
  const [jsonSource, setJsonSource] = useState(jsonSourceProp);
  // Host routes of every data type, direct unless the owner picks the proxy (HostRoutes).
  const [routes, setRoutes] = useState(() => routesToForm(create ? [] : record.hostRoutes));
  const [title, setTitle] = useState(DEFAULT_TEST_TITLE);
  const [test, setTest] = useState(null);
  const [testing, setTesting] = useState(false);
  const [localErr, setLocalErr] = useState(null);
  const [testErr, setTestErr] = useState(null);

  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const setS = (k) => (e) => setSrc((x) => ({ ...x, [k]: e.target.value }));
  const pickType = (t) => { setType(t); setSrc(sourceState(t, null, true)); setTest(null); };
  const isJs = type === JS;

  // Hook names and placeholders come from GET /providers `jsonSource` (docs/provider-engine-spec.md section 7).
  useEffect(() => {
    if (!isJs || jsonSource || !api?.list) return undefined;
    let live = true;
    api.list().then((j) => { if (live && j?.jsonSource) setJsonSource(j.jsonSource); }).catch(() => {});
    return () => { live = false; };
  }, [isJs, jsonSource, api]);

  const errs = [...fieldErrors, ...(localErr ? [localErr] : [])];
  const errFor = (field) => errs.filter((e) => e.field === field || String(e.field).startsWith(`${field}.`));
  const shown = new Set();
  // Called inline while rendering, in order, so the list below shows only the errors no field showed.
  // Each error shows once, at the first field whose path holds it. `exact`: only errors named for this path.
  const fieldErr = (field, exact = false) => {
    const list = (exact ? errs.filter((e) => e.field === field) : errFor(field)).filter((e) => !shown.has(e));
    list.forEach((e) => shown.add(e));
    return list.length ? <span className="con-pa-ferr" role="alert">{list.map((e) => errorWords(e, { at: field, type })).join(' ')}</span> : null;
  };

  /** The payload: a create body, or the edit's changes. Throws a FormError. */
  function payload() {
    const common = formToCommon(f);
    const allowed = Object.fromEntries(Object.entries(common).filter(([k]) => editable.includes(k)));
    const jr = isJs ? formToJsonRecord({ ...src, hostRoutes: routes }) : null;
    const routesOut = formToRoutes(routes);
    if (create) {
      if (!isJs) return { id: id.trim(), type, ...allowed, source: formToSource(type, src), ...(routesOut.length ? { hostRoutes: routesOut } : {}) };
      return {
        id: id.trim(), type, ...allowed, source: jr.source,
        ...(jr.hostRoutes?.length ? { hostRoutes: jr.hostRoutes } : {}),
        ...(jr.checks ? { checks: { runtime: jr.checks.runtime } } : {}),
      };
    }
    const changes = diffChanges(record, allowed);
    if (isJs && custom) {
      const runtime = src.checks.runtime !== false;
      if (editable.includes('checks') && runtime !== (record.checks?.runtime !== false)) changes.checks = { runtime };
    }
    if (custom && editable.includes('hostRoutes') && JSON.stringify(routesOut) !== JSON.stringify(record.hostRoutes || [])) changes.hostRoutes = routesOut;
    if (custom && editable.includes('source')) {
      const next = isJs ? jr.source : formToSource(type, src);
      const cur = record.source || {};
      const delta = {};
      for (const k of new Set([...Object.keys(cur), ...Object.keys(next)])) {
        if (JSON.stringify(cur[k] ?? null) !== JSON.stringify(next[k] ?? null)) delta[k] = next[k] === undefined ? null : next[k];
      }
      if (Object.keys(delta).length) changes.source = delta;
    }
    return changes;
  }

  function build() {
    setLocalErr(null);
    try { return payload(); } catch (e) {
      if (e && e.field) { setLocalErr({ field: e.field, error: e.error }); return null; }
      throw e;
    }
  }

  async function runTest() {
    const body = build();
    if (!body) return;
    setTesting(true); setTestErr(null); setTest(null);
    try {
      const t = titleForApi(title);
      const r = create ? await api.testDraft(body, t)
        : Object.keys(body).length ? await api.testChanges(provider.id, body, t) : await api.testSaved(provider.id, t);
      setTest(r.test);
    } catch (e) {
      setTestErr({ text: errorText(e), errors: e.errors || [] });
    } finally { setTesting(false); }
  }

  function save() {
    const body = build();
    if (!body) return;
    if (!create && !Object.keys(body).length) { setLocalErr({ field: '', error: 'Nothing changed.' }); return; }
    onSave?.(body);
  }

  const unshown = () => errs.filter((e) => !shown.has(e));
  const proxied = f.proxyWeb || f.proxyApk;
  const can = (k) => editable.includes(k);

  return (
    <div className="con-pa-form">
      {create ? (
        <fieldset className="con-pa-types">
          <legend className="con-field-label">Data type</legend>
          {types.map((t) => (
            <label key={t} className={`con-pa-type ${type === t ? 'con-pa-type-on' : ''}`}>
              <input type="radio" name={`${uid}-type`} value={t} checked={type === t} onChange={() => pickType(t)} />
              <span><b className="con-mono">{t}</b><span className="con-muted">{TYPE_INFO[t] || ''}</span></span>
            </label>
          ))}
          <p className="con-muted">The source fields below hold a filled example. Replace them with the provider&apos;s own values.</p>
        </fieldset>
      ) : (
        <p className="con-pa-note">
          {provider.custom
            ? <>Custom provider, type <b className="con-mono">{record.type}</b>. The id and the type are fixed.</>
            : <>Shipped provider: its code and source stay as shipped. You can change only these fields.</>}
        </p>
      )}

      <div className="con-pa-grid">
        {create && (
          <label className="con-field">
            <span className="con-field-label">Id</span>
            <input className="con-input con-mono" value={id} onChange={(e) => setId(e.target.value)} placeholder="myembed" autoComplete="off" />
            <span className="con-pa-hint">2 to 30 of a-z and 0-9. Fixed after create.</span>
            {fieldErr('id')}
          </label>
        )}
        {can('label') && (
          <label className="con-field">
            <span className="con-field-label">Label</span>
            <input className="con-input" value={f.label} onChange={set('label')} placeholder="My Embed" maxLength={40} />
            {fieldErr('label')}
          </label>
        )}
        {can('group') && (
          <label className="con-field">
            <span className="con-field-label">Group</span>
            <input className="con-input" value={f.group} onChange={set('group')} placeholder="Optional" maxLength={40} />
            {fieldErr('group')}
          </label>
        )}
        {can('order') && (
          <label className="con-field">
            <span className="con-field-label">Order</span>
            <input className="con-input" inputMode="numeric" value={f.order} onChange={set('order')} placeholder="Auto" />
            <span className="con-pa-hint">1 to 999. Lower plays first. Empty: the learned order.</span>
            {fieldErr('order')}
          </label>
        )}
      </div>

      {can('favourite') && (
        <label className="con-pa-check">
          <input type="checkbox" checked={f.favourite} onChange={set('favourite')} />
          <span>Favourite <span className="con-muted">(admin setting: viewers never see it)</span></span>
        </label>
      )}

      {can('surfaces') && (
        <fieldset className="con-pa-row">
          <legend className="con-field-label">Runs on</legend>
          <label className="con-pa-check"><input type="checkbox" checked={f.surfServer} onChange={set('surfServer')} /> Server</label>
          <label className="con-pa-check"><input type="checkbox" checked={f.surfWeb} onChange={set('surfWeb')} /> Web</label>
          <label className="con-pa-check"><input type="checkbox" checked={f.surfApk} onChange={set('surfApk')} /> APK</label>
          {fieldErr('surfaces')}
        </fieldset>
      )}

      {can('needsProxy') && (
        <fieldset className="con-pa-row">
          <legend className="con-field-label">Needs the proxy</legend>
          <label className="con-pa-check"><input type="checkbox" checked={f.proxyWeb} onChange={set('proxyWeb')} /> Web</label>
          <label className="con-pa-check"><input type="checkbox" checked={f.proxyApk} onChange={set('proxyApk')} /> APK</label>
          {proxied && can('proxyReason') && (
            <div className="con-pa-grid">
              <label className="con-field">
                <span className="con-field-label">Reason</span>
                <select className="con-select" value={f.proxyCode} onChange={set('proxyCode')}>
                  <option value="">Pick a reason</option>
                  {reasons.map((r) => <option key={r} value={r}>{PROXY_REASON_WORDS[r] || r}</option>)}
                </select>
              </label>
              <label className="con-field">
                <span className="con-field-label">Note</span>
                <input className="con-input" value={f.proxyNote} onChange={set('proxyNote')} placeholder="What you saw" maxLength={300} />
              </label>
            </div>
          )}
          {fieldErr('needsProxy')}
          {fieldErr('proxyReason')}
        </fieldset>
      )}

      {custom && can('source') && isJs && (
        <fieldset className="con-pa-source">
          <legend className="con-field-label">Source <span className="con-muted">(server only, never sent to apps)</span></legend>
          {jsonSourceFields({ form: src, setForm: setSrc, jsonSource, fieldErr, showRoutes: false, canChecks: can('checks'), uid })}
        </fieldset>
      )}

      {custom && can('source') && !isJs && (
        <fieldset className="con-pa-source">
          <legend className="con-field-label">Source <span className="con-muted">(server only, never sent to apps)</span></legend>
          {(SOURCE_FIELDS[type] || []).map((fd) => (
            <SourceField key={fd.key} fd={fd} src={src} setS={setS} err={fieldErr(`source.${fd.key}`)} />
          ))}
          <details className="con-pa-more">
            <summary>More source fields (JSON)</summary>
            <textarea className="con-input con-pa-textarea con-mono" rows={4} value={src.extra} onChange={setS('extra')} placeholder={EXTRA_EXAMPLE[type] || '{}'} />
            {fieldErr('source.extra')}
          </details>
        </fieldset>
      )}

      {custom && can('hostRoutes') && (
        <fieldset className="con-pa-source" aria-label="Host routes">
          <legend className="con-field-label">Where the video plays from</legend>
          <HostRoutes rows={routes} onChange={setRoutes} err={fieldErr} />
        </fieldset>
      )}

      {can('limits') && isJs && (
        <fieldset className="con-pa-sec" aria-label="Time limits">
          <legend className="con-field-label">Time limits</legend>
          <div className="con-pa-grid">
            {[['budgetMs', 'Whole search (ms)', '1000 to 20000'], ['stepTimeoutMs', 'Each request (ms)', '500 to 15000'], ['segmentTimeoutMs', 'Each video segment (ms)', '']].map(([k, label, hint]) => (
              <label key={k} className="con-field">
                <span className="con-field-label">{label}</span>
                <input className="con-input" inputMode="numeric" value={limitsObject(f.limits)[k] ?? ''} placeholder="Default" aria-label={label}
                       onChange={(e) => setF((x) => {
                         const o = limitsObject(x.limits);
                         const v = e.target.value.trim();
                         if (v === '') delete o[k]; else o[k] = /^\d+$/.test(v) ? Number(v) : v;
                         return { ...x, limits: Object.keys(o).length ? JSON.stringify(o) : '' };
                       })} />
                {hint && <span className="con-pa-hint">{hint}</span>}
              </label>
            ))}
            <label className="con-field">
              <span className="con-field-label">Why</span>
              <input className="con-input" value={limitsObject(f.limits).why ?? ''} placeholder="slow host" aria-label="Why these limits"
                     onChange={(e) => setF((x) => {
                       const o = limitsObject(x.limits);
                       if (e.target.value === '') delete o.why; else o.why = e.target.value;
                       return { ...x, limits: Object.keys(o).length ? JSON.stringify(o) : '' };
                     })} />
            </label>
          </div>
          {fieldErr('limits')}
        </fieldset>
      )}

      {can('limits') && !isJs && (
        <details className="con-pa-more">
          <summary>Limits (JSON)</summary>
          <textarea className="con-input con-pa-textarea con-mono" rows={2} value={f.limits} onChange={set('limits')} placeholder={limitsExample(type)} />
          <span className="con-pa-hint">This provider reads {limitKeys(type).join(', ')} (milliseconds), plus why as free text.</span>
          {fieldErr('limits')}
        </details>
      )}

      {unshown().length > 0 && (
        <ul className="con-pa-errs" role="alert">
          {unshown().map((e, i) => <li key={i}>{errorWords(e, { type })}</li>)}
        </ul>
      )}

      <div className="con-pa-testbox">
        <TitleFields value={title} onChange={setTitle} disabled={testing} />
        {isJs && <p className="con-pa-hint">Leave the title as it is to test the film (RRR) and, when it serves series, the series test title. Another title tests only that title.</p>}
        <div className="con-pa-actions">
          <button type="button" className="con-btn" onClick={runTest} disabled={testing} aria-busy={testing || undefined}>
            <AdminIcon name="plays" size={14} /> {testing ? 'Testing…' : create ? 'Test before save' : 'Test these values'}
          </button>
          <button type="button" className="con-btn con-btn-primary" onClick={save} disabled={testing}>
            {create ? 'Create (starts off)' : 'Save changes'}
          </button>
        </div>
        {testErr && (
          <div className="con-dialog-error" role="alert">
            <AdminIcon name="bad" size={14} /> {testErr.text}
            {testErr.errors.length > 0 && <ul className="con-pa-errs">{testErr.errors.map((e, i) => <li key={i}>{errorWords(e, { type })}</li>)}</ul>}
          </div>
        )}
        <TestView test={test} acceptsTv={isJs ? src.accepts.tv : undefined} />
      </div>
    </div>
  );
}

function SourceField({ fd, src, setS, err }) {
  const label = <span className="con-field-label">{fd.label}{fd.required ? '' : ' (optional)'} <span className="con-mono con-muted">{fd.key}</span></span>;
  if (fd.kind === 'templates') {
    return (
      <div className="con-pa-grid">
        <label className="con-field">{label}
          <input className="con-input con-mono" value={src[`${fd.key}.movie`] || ''} onChange={setS(`${fd.key}.movie`)} aria-label={`${fd.label}, movie`} placeholder="Movie" />
        </label>
        <label className="con-field"><span className="con-field-label">Series</span>
          <input className="con-input con-mono" value={src[`${fd.key}.tv`] || ''} onChange={setS(`${fd.key}.tv`)} aria-label={`${fd.label}, series`} placeholder="Series (optional)" />
        </label>
        <span className="con-pa-hint con-pa-span">{fd.hint}</span>
        {err}
      </div>
    );
  }
  if (fd.kind === 'choice') {
    const v = src[fd.key] || '';
    // A stored value the page does not know stays shown, so a save never changes it silently.
    const opts = v && !fd.options.some((o) => o.value === v) ? [...fd.options, { value: v, label: v }] : fd.options;
    return (
      <label className="con-field">{label}
        <select className="con-select" value={v} onChange={setS(fd.key)} aria-label={fd.label}>
          {!v && <option value="">Pick one</option>}
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {fd.hint && <span className="con-pa-hint">{fd.hint}</span>}
        {err}
      </label>
    );
  }
  const multi = fd.kind === 'patterns' || fd.kind === 'headers';
  return (
    <label className="con-field">{label}
      {multi
        ? <textarea className="con-input con-pa-textarea con-mono" rows={2} value={src[fd.key] || ''} onChange={setS(fd.key)} />
        : <input className="con-input con-mono" value={src[fd.key] || ''} onChange={setS(fd.key)} />}
      {fd.hint && <span className="con-pa-hint">{fd.hint}</span>}
      {err}
    </label>
  );
}
