'use client';
import { useEffect, useState, useRef, useCallback } from 'react';
import { Card, CardSkeleton } from '../../components/Card';
import { EmptyState, ErrorState, Button, Skeleton } from '../../components/ui';
import Icon from '../../components/Icon';
import { searchTitles } from '../../lib/api';
import { getRecent, addRecent, removeRecent, clearRecent } from '../../lib/recent';
import { abortReason } from '../../lib/abortReason';
import { getPrefs, effectiveLangs, PREFS_EVENT } from '../../lib/prefs';

const SUGGEST = [
  { label: 'Telugu', href: '/browse?lang=te' },
  { label: 'Tamil', href: '/browse?lang=ta' },
  { label: 'Kannada', href: '/browse?lang=kn' },
  { label: 'Action', href: '/browse?genre=28' },
  { label: 'Top rated', href: '/browse?sort=vote_average.desc' },
];

// Keystrokes typed before hydration. React resets a controlled input to its
// state ('') when it hydrates, so on a slow phone or TV "Devara" typed early
// became "vara" (measured on chtrm2, 2026-11-20). This runs with the server
// HTML, records what the input holds, and the page adopts it on mount.
// In-tab navigation state; no persistent viewer identifier or third-party history.
let savedSearch = { q: '', href: null };

const EARLY_INPUT_KEY = '__chitramEarlySearch';
const EARLY_INPUT_SCRIPT = `(function(){var k='${EARLY_INPUT_KEY}';function r(e){var t=e.target;if(t&&t.classList&&t.classList.contains('search-input'))window[k]=t.value}document.addEventListener('input',r,true);window[k+'Off']=function(){document.removeEventListener('input',r,true)}})()`;

export default function Search() {
  const [q, setQ] = useState('');
  const [state, setState] = useState({ loading: false, titles: [], done: false, resultsFor: '', error: null });
  const [recent, setRecent] = useState([]);
  // Bumped when prefs change, so the current query re-ranks in place.
  const [prefsRev, setPrefsRev] = useState(0);
  const inputRef = useRef(null);
  const pageRef = useRef(null);
  const restoreHref = useRef(null);
  const request = useRef(0);
  const pendingFocus = useRef(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const w = window;
    w[`${EARLY_INPUT_KEY}Off`]?.();
    const early = w[EARLY_INPUT_KEY];
    delete w[EARLY_INPUT_KEY];
    const initial = typeof early === 'string' && early ? early : savedSearch.q;
    if (initial) setQ(initial);
    restoreHref.current = savedSearch.href;
    if (!restoreHref.current) inputRef.current?.focus();
    setRecent(getRecent());
    const onSave = () => setPrefsRev(n => n + 1);
    window.addEventListener(PREFS_EVENT, onSave);
    return () => window.removeEventListener(PREFS_EVENT, onSave);
  }, []);

  useEffect(() => {
    const version = ++request.current;
    const query = q.trim();
    savedSearch.q = q;
    if (!query) {
      savedSearch.href = null;
      setState({ loading: false, titles: [], done: false, resultsFor: '', error: null });
      return;
    }
    // Old-query cards are never actionable during the debounce interval.
    setState({ loading: true, titles: [], done: false, resultsFor: query, error: null });
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      const res = await searchTitles(query, { signal: ctrl.signal, langs: effectiveLangs(getPrefs()), force: retry > 0 });
      // Only this page's own cancel means "superseded". getJson also reports
      // aborted:true for a browser-level AbortError; returning then left
      // loading=true and the skeleton up for good.
      if (ctrl.signal.aborted || version !== request.current) return;
      const degraded = res.body?.status === 'degraded' || res.body?.stale;
      setState({ loading: false, titles: res.ok ? (res.body?.titles || []) : [], done: true, resultsFor: query,
        error: !res.ok ? 'Search is unavailable. Please try again.' : degraded ? 'Some results may be unavailable. Try again to refresh.' : null });
    }, 260);
    return () => { clearTimeout(t); ctrl.abort(abortReason('search superseded by newer query')); };
  }, [q, prefsRev, retry]);

  useEffect(() => {
    if (state.loading || !state.done || !restoreHref.current) return;
    const card = [...(pageRef.current?.querySelectorAll('a.card') || [])]
      .find(a => a.getAttribute('href') === restoreHref.current);
    const target = card || pageRef.current?.querySelector('a.card') || pageRef.current?.querySelector('.state .btn') || inputRef.current;
    restoreHref.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) target?.focus();
  }, [state]);

  useEffect(() => {
    if (state.loading || !state.done || pendingFocus.current !== state.resultsFor) return;
    pendingFocus.current = null;
    // Enter means open the result area after this exact query completes.
    if (document.activeElement === inputRef.current) {
      const target = pageRef.current?.querySelector('a.card') || pageRef.current?.querySelector('.state .btn');
      target?.focus();
    }
  }, [state]);

  const remember = () => {
    const term = q.trim();
    if (term) { addRecent(term); setRecent(getRecent()); }
  };
  const openResult = e => {
    const card = e.target.closest('a.card');
    if (card) { remember(); savedSearch.href = card.getAttribute('href'); }
  };

  const drop = useCallback((term) => { removeRecent(term); setRecent(getRecent()); }, []);

  const idle = !q.trim();
  const current = state.resultsFor === q.trim();
  const loading = !idle && (!current || state.loading);

  return (
    <div className="search-page" ref={pageRef} onClickCapture={openResult}>
      <div className="search-field">
        <Icon name="search" size={19} className="search-ico" />
        <input
          ref={inputRef}
          className="search-input" data-focus=""
          type="search"
          value={q}
          onChange={e => { savedSearch.href = null; restoreHref.current = null; pendingFocus.current = null; setQ(e.target.value); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); remember(); const target = pageRef.current?.querySelector('a.card') || (!state.loading && state.resultsFor === q.trim() && state.done ? pageRef.current?.querySelector('.state .btn') : null); if (target) target.focus(); else pendingFocus.current = q.trim(); } }}
          placeholder="Search films and series"
          aria-label="Search films and series"
        />
        <script dangerouslySetInnerHTML={{ __html: EARLY_INPUT_SCRIPT }} />
        {q && (
          <button className="icon-btn focusable" data-focus="" aria-label="Clear search" onClick={() => { pendingFocus.current = null; restoreHref.current = null; setQ(''); inputRef.current?.focus(); }}>
            <Icon name="close" size={15} />
          </button>
        )}
      </div>

      {!idle && !loading && current && state.done && !state.error && (
        <p className="search-summary" aria-live="polite">
          {state.titles.length} {state.titles.length === 1 ? 'result' : 'results'} for “{q}”
        </p>
      )}

      {idle && (
        <div className="search-idle">
          {recent.length > 0 && (
            <section className="row-sec">
              <div className="row-head">
                <h2 className="row-label">Recent</h2>
                <button className="clear-all focusable" data-focus="" onClick={() => { clearRecent(); setRecent([]); }}>Clear</button>
              </div>
              <div className="chips">
                {recent.map(term => (
                  <span key={term} className="chips">
                    <button type="button" className="chip focusable" data-focus="" onClick={() => setQ(term)}>{term}</button>
                    <button type="button" className="icon-btn focusable" data-focus="" aria-label={`Remove ${term} from recent searches`} onClick={() => drop(term)}><Icon name="close" size={11} /></button>
                  </span>
                ))}
              </div>
            </section>
          )}
          <section className="row-sec">
            <div className="row-head"><h2 className="row-label">Browse instead</h2></div>
            <div className="chips">
              {SUGGEST.map(s => (
                <a key={s.href} href={s.href} className="chip focusable" data-focus="">{s.label}</a>
              ))}
            </div>
          </section>
        </div>
      )}

      {loading && (
        <section className="row-sec search-results search-results-skel" aria-busy="true" aria-label="Loading search results">
          <div className="row-head">
            <Skeleton variant="text" width={92} height="1.2em" />
          </div>
          <div className="grid-titles" data-focus-group="">
            {Array.from({ length: 6 }, (_, i) => <CardSkeleton key={i} i={i} />)}
          </div>
        </section>
      )}

      {!loading && current && !idle && state.titles.length > 0 && (
        <>
          {/* ONE list in rank order. Splitting films from series hid the best
              match whenever it was a series, below a full grid of films. */}
          <section className="row-sec search-results">
            <div className="grid-titles" data-focus-group="">
              {state.titles.map((t, i) => (
                <Card key={`${t.mediaType}-${t.tmdbId}`} title={t} i={i} showType />
              ))}
            </div>
          </section>
        </>
      )}

      {!idle && !loading && current && state.error && (
        <ErrorState title={state.titles.length ? 'Partial search results' : 'Search unavailable'} hint={state.error} onRetry={() => setRetry(n => n + 1)} />
      )}

      {!idle && !loading && current && state.done && !state.error && state.titles.length === 0 && (
        <EmptyState
          icon="search"
          title={`Nothing found for “${q}”`}
          hint="Check the spelling, or browse by language and genre instead."
          action={<Button icon="filters" onClick={() => { window.location.href = '/browse'; }}>Browse</Button>}
        />
      )}
    </div>
  );
}
