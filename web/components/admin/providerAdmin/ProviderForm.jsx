'use client';
import { useId, useState } from 'react';
import AdminIcon from '../AdminIcon';
import TestView, { TitleFields } from './TestView';
import {
  commonToForm, DEFAULT_TEST_TITLE, diffChanges, errorText, exampleSource, formToCommon, formToSource, limitKeys, limitsExample,
  PROXY_REASON_WORDS, SOURCE_FIELDS, sourceToForm, titleForApi, TYPE_INFO,
} from '../../../lib/adminProviders';

// Placeholders for "More source fields": a field each type accepts beyond the form.
const EXTRA_EXAMPLE = { 'embed-hls': '{"notListedStatus": [404]}', 'catalogue-hls': '{"primaryFolder": "hls"}', linked: '{"budgetMs": 16000}', 'json-source': '{"engine": 1, "output": "files"}' };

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
export default function ProviderForm({ mode, provider, types = [], reasons = [], api, onSave, fieldErrors = [] }) {
  const uid = useId();
  const create = mode === 'create';
  const record = provider?.record || {};
  const editable = create ? [...COMMON, 'source'] : (provider?.editable || COMMON);
  const custom = create || provider?.custom;
  const [type, setType] = useState(create ? (types[0] || 'embed-hls') : record.type);
  const [id, setId] = useState('');
  const [f, setF] = useState(() => commonToForm(create ? {} : record));
  const [src, setSrc] = useState(() => sourceToForm(create ? (types[0] || 'embed-hls') : record.type, create ? exampleSource(types[0] || 'embed-hls') : record.source));
  const [title, setTitle] = useState(DEFAULT_TEST_TITLE);
  const [test, setTest] = useState(null);
  const [testing, setTesting] = useState(false);
  const [localErr, setLocalErr] = useState(null);
  const [testErr, setTestErr] = useState(null);

  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const setS = (k) => (e) => setSrc((x) => ({ ...x, [k]: e.target.value }));
  const pickType = (t) => { setType(t); setSrc(sourceToForm(t, exampleSource(t))); setTest(null); };

  const errs = [...fieldErrors, ...(localErr ? [localErr] : [])];
  const errFor = (field) => errs.filter((e) => e.field === field || String(e.field).startsWith(`${field}.`));
  const shown = new Set();
  // Called inline while rendering, in order, so the list below shows only the errors no field showed.
  const fieldErr = (field) => {
    const list = errFor(field);
    list.forEach((e) => shown.add(e));
    return list.length ? <span className="con-pa-ferr" role="alert">{list.map((e) => `${e.field}: ${e.error}`).join('. ')}</span> : null;
  };

  /** The payload: a create body, or the edit's changes. Throws a FormError. */
  function payload() {
    const common = formToCommon(f);
    const allowed = Object.fromEntries(Object.entries(common).filter(([k]) => editable.includes(k)));
    if (create) {
      return { id: id.trim(), type, ...allowed, source: formToSource(type, src) };
    }
    const changes = diffChanges(record, allowed);
    if (custom && editable.includes('source')) {
      const next = formToSource(type, src);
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

      {custom && can('source') && (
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

      {can('limits') && (
        <details className="con-pa-more">
          <summary>Limits (JSON)</summary>
          <textarea className="con-input con-pa-textarea con-mono" rows={2} value={f.limits} onChange={set('limits')} placeholder={limitsExample(type)} />
          <span className="con-pa-hint">This provider reads {limitKeys(type).join(', ')} (milliseconds), plus why as free text.</span>
          {fieldErr('limits')}
        </details>
      )}

      {unshown().length > 0 && (
        <ul className="con-pa-errs" role="alert">
          {unshown().map((e, i) => <li key={i}>{e.field ? `${e.field}: ` : ''}{e.error}</li>)}
        </ul>
      )}

      <div className="con-pa-testbox">
        <TitleFields value={title} onChange={setTitle} disabled={testing} />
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
            {testErr.errors.length > 0 && <ul className="con-pa-errs">{testErr.errors.map((e, i) => <li key={i}>{e.field}: {e.error}</li>)}</ul>}
          </div>
        )}
        <TestView test={test} />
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
