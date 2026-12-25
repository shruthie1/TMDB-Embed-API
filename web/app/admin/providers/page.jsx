'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAdminHeader } from '../../../components/admin/ShellContext';
import { useToast } from '../../../components/admin/Toast';
import { EmptyState, ErrorState, Panel, Skel, StaleNote } from '../../../components/admin/States';
import AdminIcon from '../../../components/admin/AdminIcon';
import Drawer from '../../../components/admin/Drawer';
import ConfirmDialog from '../../../components/admin/ConfirmDialog';
import ReasonDialog from '../../../components/admin/providerAdmin/ReasonDialog';
import ProviderRows from '../../../components/admin/providerAdmin/ProviderRows';
import ProviderForm from '../../../components/admin/providerAdmin/ProviderForm';
import SettingsEditor from '../../../components/admin/providerAdmin/SettingsEditor';
import HistoryList from '../../../components/admin/providerAdmin/HistoryList';
import TestView, { TitleFields } from '../../../components/admin/providerAdmin/TestView';
import { DEFAULT_TEST_TITLE, errorText, ONE_TEST_ONLY, providerApi, sortProviders, storageWarning, titleForApi, turnOnBlock, undoNoticeText } from '../../../lib/adminProviders';
import '../../../components/admin/providerAdmin/providerAdmin.css';

/**
 * Providers (admin only): list, create, test, turn on and off, edit, mark as
 * favourite, order, delete, undo and the history of each provider.
 * Routes: routes/providerAdmin.js. Every write asks for a reason in the page.
 * A revision conflict reloads the list and says so. Server text is rendered
 * as text by React, never as HTML.
 */
export default function AdminProvidersPage({ api = providerApi }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [now, setNow] = useState(null);
  const [notice, setNotice] = useState(null);
  const [drawer, setDrawer] = useState(null);
  const [ask, setAsk] = useState(null);
  const [askBusy, setAskBusy] = useState(false);
  const [askErr, setAskErr] = useState(null);
  const [fieldErrors, setFieldErrors] = useState([]);
  const [version, setVersion] = useState(0);
  const [warnTest, setWarnTest] = useState(null);
  const noticeRef = useRef(null);
  const toast = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await api.list();
      setData(j);
      setError(null);
      setUpdatedAt(Date.now());
      setNow(Date.now());
    } catch (e) {
      setError(errorText(e));
    } finally { setLoading(false); }
  }, [api]);
  useEffect(() => { load(); }, [load]);
  // A notice sits above the table; the owner may be far down the list: bring it into view.
  useEffect(() => {
    const el = noticeRef.current;
    if (!notice || !el) return;
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
    el.focus({ preventScroll: true });
  }, [notice, drawer]);

  useAdminHeader({ title: 'Providers', updatedAt: data ? updatedAt : null, error, loading, onRefresh: load, staleAfterMs: 15 * 60000 });

  const list = sortProviders(data?.providers);
  const byId = (id) => list.find((p) => p.id === id) || null;
  const nameOf = (p) => p.record?.label || p.id;

  function open(next) { setAskErr(null); setAsk(next); }

  async function confirm(reason) {
    if (!ask) return;
    setAskBusy(true); setAskErr(null);
    try {
      const result = await ask.run(reason);
      const done = ask.done;
      const restoredOff = result?.notice?.code === 'RESTORED_OFF';
      setAsk(null);
      setFieldErrors([]);
      // Undo may restore the content with the provider off: say so, with Test as the next step.
      setNotice(result?.notice ? { tone: 'warn', text: undoNoticeText(result.notice), testId: restoredOff ? ask.id : null } : null);
      if (ask.closeDrawer) setDrawer(null);
      await load();
      setVersion((v) => v + 1);
      if (!result?.notice) toast.show(done, { tone: 'ok' });
    } catch (e) {
      if (e?.code === 'SAVE_UNKNOWN') {
        // Saved or not is unknown: no retry from here. Reload and let the owner look first.
        setAsk(null);
        if (ask.closeDrawer) setDrawer(null);
        await load();
        setVersion((v) => v + 1);
        setNotice({ tone: 'warn', text: errorText(e) });
      } else if (e?.code === 'REVISION_CONFLICT') {
        setAsk(null);
        await load();
        setNotice({ tone: 'warn', text: errorText(e) });
      } else if (e?.code === 'INVALID' && ask.form) {
        setAsk(null);
        setFieldErrors(e.errors || []);
        setNotice({ tone: 'bad', text: errorText(e) });
      } else {
        setAskErr(errorText(e));
      }
    } finally { setAskBusy(false); }
  }

  const on = {
    favourite: (p, value) => open({
      title: value ? `Mark ${nameOf(p)} as favourite?` : `Clear the favourite on ${nameOf(p)}?`,
      body: 'Favourites are an admin setting. Viewers never see them.',
      confirmLabel: value ? 'Mark favourite' : 'Clear favourite',
      done: value ? `${nameOf(p)} is a favourite.` : `${nameOf(p)} is no longer a favourite.`,
      run: (reason) => api.patch(p.id, p.revision, { favourite: value }, reason),
    }),
    setState: (p, state) => open({
      title: state === 'on' ? `Turn on ${nameOf(p)}?` : `Turn off ${nameOf(p)}?`,
      body: state === 'on'
        ? 'Viewers get its links from the next request.'
        : `Viewers stop getting its links at once.${p.custom ? '' : ' A shipped provider is turned off, never deleted.'}`,
      confirmLabel: state === 'on' ? 'Turn on' : 'Turn off',
      tone: state === 'on' ? 'default' : 'danger',
      done: `${nameOf(p)} is ${state}.`,
      run: (reason) => api.patch(p.id, p.revision, { state }, reason),
    }),
    remove: (p) => open({
      title: `Delete ${nameOf(p)}?`,
      body: 'It stops for viewers at once. "Undo delete" brings it back, off.',
      confirmLabel: 'Delete', tone: 'danger',
      done: `${nameOf(p)} is deleted.`,
      run: (reason) => api.remove(p.id, p.revision, reason),
    }),
    undo: (p) => open({
      title: p.deleted ? `Undo the delete of ${nameOf(p)}?` : `Undo the last change to ${nameOf(p)}?`,
      body: 'The value before the latest change comes back, as a new revision in the history.',
      confirmLabel: p.deleted ? 'Undo delete' : 'Undo change', id: p.id,
      done: p.deleted ? `${nameOf(p)} is back.` : `The last change to ${nameOf(p)} is undone.`,
      run: (reason) => api.undo(p.id, p.revision, reason),
    }),
    edit: (p) => { setFieldErrors([]); setNotice(null); setDrawer({ kind: 'edit', id: p.id }); },
    test: (p) => (ONE_TEST_ONLY[p.id] ? setWarnTest(p) : setDrawer({ kind: 'test', id: p.id })),
    history: (p) => setDrawer({ kind: 'history', id: p.id }),
  };

  function saveForm(body) {
    if (drawer?.kind === 'create') {
      open({
        title: `Create ${body.label || body.id}?`,
        body: 'It starts off. Test it, then turn it on.',
        confirmLabel: 'Create', form: true, closeDrawer: true,
        done: `${body.label || body.id} is created, off.`,
        run: (reason) => api.create(body, reason),
      });
      return;
    }
    const p = byId(drawer?.id);
    if (!p) return;
    open({
      title: `Save changes to ${nameOf(p)}?`,
      body: <>Changes: <span className="con-mono">{changeWords(body)}</span></>,
      confirmLabel: 'Save', form: true, closeDrawer: true,
      done: `${nameOf(p)} is saved.`,
      run: (reason) => api.patch(p.id, p.revision, body, reason),
    });
  }

  if (!data && error && !loading) {
    return <ErrorState title="Cannot load the providers." message={error} onRetry={load} />;
  }

  const warn = storageWarning(data?.storage);
  const current = drawer && drawer.kind !== 'create' ? byId(drawer.id) : null;
  const counts = data ? {
    on: list.filter((p) => !p.deleted && p.state === 'on').length,
    off: list.filter((p) => !p.deleted && p.state !== 'on').length,
    custom: list.filter((p) => p.custom && !p.deleted).length,
  } : null;
  const noticeTest = notice?.testId ? byId(notice.testId) : null;
  const noticeEl = notice && (
    <div ref={noticeRef} tabIndex={-1} className={`con-pa-notice con-tone-${notice.tone}`} role="alert">
      <AdminIcon name={notice.tone === 'bad' ? 'bad' : 'warn'} size={14} /> <span>{notice.text}</span>
      {noticeTest && !drawer && (
        <button type="button" className="con-btn con-btn-sm con-btn-primary con-pa-notice-act" onClick={() => on.test(noticeTest)}>Test {nameOf(noticeTest)}</button>
      )}
    </div>
  );

  return (
    <div className="con-stack">
      {warn && <StaleNote>{warn}</StaleNote>}
      {!drawer && noticeEl}
      <Panel
        title="Providers"
        description={counts ? `${counts.on} on, ${counts.off} off, ${counts.custom} custom. Edit opens addresses, routes and time limits.` : 'Loading providers'}
        actions={<button type="button" className="con-btn con-btn-primary con-btn-sm" onClick={() => { setFieldErrors([]); setNotice(null); setDrawer({ kind: 'create' }); }} disabled={!data}>New provider</button>}
        flush
      >
        {!data ? (
          <div className="con-pa-skel"><Skel h={40} /><Skel h={40} /><Skel h={40} /></div>
        ) : list.length ? (
          <ProviderRows providers={list} now={now ?? updatedAt} on={on} />
        ) : (
          <EmptyState title="No providers." hint="The server sent an empty list." />
        )}
      </Panel>

      <Drawer
        open={drawer?.kind === 'create' || Boolean(current)}
        title={drawer?.kind === 'create' ? 'New provider' : current ? `${{ edit: 'Edit', test: 'Test', history: 'History' }[drawer.kind]}: ${nameOf(current)}` : ''}
        subtitle={current ? `${current.id} · revision ${current.revision}` : 'Data types only. A new provider starts off.'}
        onClose={() => { setDrawer(null); setNotice(null); }}
      >
        {drawer && noticeEl}
        {drawer?.kind === 'create' && (
          <ProviderForm mode="create" types={data?.types || []} reasons={data?.reasons || []} api={api} onSave={saveForm} fieldErrors={fieldErrors} />
        )}
        {drawer?.kind === 'edit' && current && !current.custom && (
          <SettingsEditor key={`${current.id}:${current.revision}`} provider={current} reasons={data?.reasons || []} api={api}
                          onSave={saveForm} fieldErrors={fieldErrors} now={now ?? updatedAt ?? Date.now()} />
        )}
        {drawer?.kind === 'edit' && current && current.custom && (
          <ProviderForm key={`${current.id}:${current.revision}`} mode="edit" provider={current} reasons={data?.reasons || []} api={api}
                        onSave={saveForm} fieldErrors={fieldErrors} />
        )}
        {drawer?.kind === 'test' && current && (
          <TestPanel key={current.id} p={current} api={api} onTested={load} onTurnOn={() => on.setState(current, 'on')} />
        )}
        {drawer?.kind === 'history' && current && (
          <HistoryList id={current.id} api={api} version={`${version}:${current.revision}`} />
        )}
      </Drawer>

      <ConfirmDialog open={Boolean(warnTest)} title={warnTest ? `Test ${nameOf(warnTest)}?` : ''} body={warnTest ? ONE_TEST_ONLY[warnTest.id] : null}
                     confirmLabel="Open the test" onCancel={() => setWarnTest(null)}
                     onConfirm={() => { const p = warnTest; setWarnTest(null); setDrawer({ kind: 'test', id: p.id }); }} />

      <ReasonDialog open={Boolean(ask)} title={ask?.title} body={ask?.body} confirmLabel={ask?.confirmLabel} tone={ask?.tone}
                    busy={askBusy} error={askErr} onConfirm={confirm} onCancel={() => setAsk(null)} />
    </div>
  );
}

/** The fields of a save, settings named one by one ("config.base reset"). */
function changeWords(body) {
  return Object.entries(body).flatMap(([k, v]) => ((k === 'config' || k === 'source') && v && typeof v === 'object'
    ? Object.entries(v).map(([f, x]) => (x === null ? `${f} back to shipped` : f)) : [k])).join(', ');
}

/** Test the saved provider on a title, then offer "Turn on" once allowed. */
function TestPanel({ p, api, onTested, onTurnOn }) {
  const [title, setTitle] = useState(DEFAULT_TEST_TITLE);
  const [test, setTest] = useState(null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState(null);
  async function run() {
    setRunning(true); setErr(null); setTest(null);
    try {
      const r = await api.testSaved(p.id, titleForApi(title));
      setTest(r.test);
      await onTested();
    } catch (e) { setErr(errorText(e)); } finally { setRunning(false); }
  }
  const block = turnOnBlock(p);
  return (
    <div className="con-pa-form">
      {ONE_TEST_ONLY[p.id] && <p className="con-pa-notice con-tone-warn" role="note"><AdminIcon name="warn" size={14} /> <span>{ONE_TEST_ONLY[p.id]}</span></p>}
      <p className="con-pa-note">The test plays one title through this provider: it finds links, reads the playlists, checks the film length and reads one video segment. It saves nothing except the result.</p>
      <TitleFields value={title} onChange={setTitle} disabled={running} />
      <div className="con-pa-actions">
        <button type="button" className="con-btn con-btn-primary" onClick={run} disabled={running || Boolean(ONE_TEST_ONLY[p.id] && (test || err))} aria-busy={running || undefined}>
          {running ? 'Testing…' : 'Run test'}
        </button>
        {p.state !== 'on' && (
          <button type="button" className="con-btn" disabled={Boolean(block) || running} onClick={onTurnOn} aria-describedby={block ? 'pa-test-why' : undefined}>Turn on</button>
        )}
      </div>
      {p.state !== 'on' && block && <p className="con-pa-why" id="pa-test-why">{block}</p>}
      {err && <p className="con-dialog-error" role="alert"><AdminIcon name="bad" size={14} /> {err}</p>}
      {running && <p className="con-muted" role="status">Testing. This takes up to a minute.</p>}
      <TestView test={test} />
    </div>
  );
}
