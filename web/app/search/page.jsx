'use client';
import { useEffect, useState, useRef, useCallback } from 'react';
import { ErrorState } from '../../components/ui';
import Icon from '../../components/Icon';
import { TopResult, TopResultSkeleton } from '../../components/search/TopResult';
import { ResultGroups, GroupSkeleton } from '../../components/search/ResultGroups';
import { SearchIdle } from '../../components/search/SearchIdle';
import { NoResults } from '../../components/search/NoResults';
import { useTrending } from '../../components/search/useTrending';
import { searchPhase, groupResults, trendingTerms, firstLanguage, searchBack, mergeRanked } from '../../components/search/searchModel';
import { searchTitles } from '../../lib/api';
import { getRecent, addRecent, removeRecent, clearRecent } from '../../lib/recent';
import { abortReason } from '../../lib/abortReason';
import { getPrefs, effectiveLangs, PREFS_EVENT } from '../../lib/prefs';

// Every result link on the page: the top result, posters and people.
const RESULT = '.search-results a[href^="/title/"], .search-results a[href^="/person/"]';
const firstAction = (root) => root?.querySelector(RESULT) || root?.querySelector('.state .btn');

// Keystrokes typed before hydration. React resets a controlled input to its
// state ('') when it hydrates, so on a slow phone or TV "Devara" typed early
// became "vara" (measured on chtrm2, 2026-11-20). This runs with the server
// HTML, records what the input holds, and the page adopts it on mount.
// In-tab navigation state; no persistent viewer identifier or third-party history.
// browse: Browse all was opened from here, so Back lands on it again.
let savedSearch = { q: '', href: null, browse: false };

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
  // Languages search ranks first; Telugu leads when none is chosen.
  const [langs, setLangs] = useState(() => effectiveLangs(null));
  const trending = useTrending(langs);

  useEffect(() => {
    const w = window;
    w[`${EARLY_INPUT_KEY}Off`]?.();
    const early = w[EARLY_INPUT_KEY];
    delete w[EARLY_INPUT_KEY];
    const initial = typeof early === 'string' && early ? early : savedSearch.q;
    if (initial) setQ(initial);
    restoreHref.current = savedSearch.href;
    const browseAll = savedSearch.browse && !initial ? pageRef.current?.querySelector('.search-browse-all') : null;
    savedSearch.browse = false;
    if (browseAll) browseAll.focus({ focusVisible: true });
    else if (!restoreHref.current) inputRef.current?.focus();
    setRecent(getRecent());
    setLangs(effectiveLangs(getPrefs()));
    const onSave = () => { setPrefsRev(n => n + 1); setLangs(effectiveLangs(getPrefs())); };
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
      // People come ranked alongside titles (searchModel.mergeRanked).
      setState({ loading: false, titles: res.ok ? mergeRanked(res.body?.titles, res.body?.people) : [], done: true, resultsFor: query,
        error: !res.ok ? 'Search is unavailable. Please try again.' : degraded ? 'Some results may be unavailable. Try again to refresh.' : null });
    }, 260);
    return () => { clearTimeout(t); ctrl.abort(abortReason('search superseded by newer query')); };
  }, [q, prefsRev, retry]);

  useEffect(() => {
    if (state.loading || !state.done || !restoreHref.current) return;
    const card = [...(pageRef.current?.querySelectorAll(RESULT) || [])]
      .find(a => a.getAttribute('href') === restoreHref.current);
    const target = card || firstAction(pageRef.current) || inputRef.current;
    restoreHref.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) target?.focus();
  }, [state]);

  useEffect(() => {
    if (state.loading || !state.done || pendingFocus.current !== state.resultsFor) return;
    pendingFocus.current = null;
    // Enter means open the result area after this exact query completes.
    if (document.activeElement === inputRef.current) {
      firstAction(pageRef.current)?.focus();
    }
  }, [state]);

  const remember = () => {
    const term = q.trim();
    if (term) { addRecent(term); setRecent(getRecent()); }
  };
  const openResult = e => {
    const link = e.target.closest?.(RESULT);
    if (link) { remember(); savedSearch.href = link.getAttribute('href'); }
  };

  const drop = useCallback((term) => { removeRecent(term); setRecent(getRecent()); }, []);
  const pick = useCallback((term) => {
    savedSearch.href = null; restoreHref.current = null; pendingFocus.current = null;
    setQ(term); inputRef.current?.focus();
  }, []);
  const clear = () => {
    savedSearch.href = null; pendingFocus.current = null; restoreHref.current = null;
    setQ(''); inputRef.current?.focus();
  };

  // Enter in the field: open the result area for this exact query.
  const onFieldKey = e => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); e.stopPropagation(); remember();
    const ready = !state.loading && state.resultsFor === q.trim() && state.done;
    const target = pageRef.current?.querySelector(RESULT) || (ready ? pageRef.current?.querySelector('.state .btn') : null);
    if (target) target.focus(); else pendingFocus.current = q.trim();
  };

  // Back: clear the query first, then leave the page (searchModel.searchBack).
  const onPageKey = e => {
    if (e.defaultPrevented) return;
    const action = searchBack({
      key: e.key, keyCode: e.keyCode,
      tv: document.documentElement.getAttribute('data-tv') === 'true',
      inField: e.target === inputRef.current, query: q,
    });
    if (!action) return;
    e.preventDefault();
    if (action === 'clear') clear();
    else if (window.history.length > 1) window.history.back();
    else window.location.assign('/');
  };

  const query = q.trim();
  const phase = searchPhase({ query: q, resultsFor: state.resultsFor, loading: state.loading,
    done: state.done, count: state.titles.length, error: state.error });
  const { top, groups } = groupResults(phase === 'results' || phase === 'error' ? state.titles : []);
  const lang = firstLanguage(langs);

  return (
    <div className="search-page" ref={pageRef} onClickCapture={openResult} onKeyDown={onPageKey}>
      <div className="search-field" role="search">
        <Icon name="search" size={19} className="search-ico" />
        <input
          ref={inputRef}
          className="search-input" data-focus=""
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
          value={q}
          onChange={e => { savedSearch.href = null; restoreHref.current = null; pendingFocus.current = null; setQ(e.target.value); }}
          onKeyDown={onFieldKey}
          placeholder="Search movies, shows and people"
          aria-label="Search films and series"
        />
        <script dangerouslySetInnerHTML={{ __html: EARLY_INPUT_SCRIPT }} />
        {q && (
          <button type="button" className="icon-btn focusable" data-focus="" aria-label="Clear search" onClick={clear}>
            <Icon name="close" size={15} />
          </button>
        )}
      </div>

      <p className="search-summary" aria-live="polite">
        {phase === 'results' && `${state.titles.length} ${state.titles.length === 1 ? 'result' : 'results'} for “${query}”`}
        {phase === 'loading' && `Searching for “${query}”`}
      </p>

      {phase === 'idle' && (
        <SearchIdle recent={recent} onPick={pick} onRemove={drop}
          onBrowse={() => { savedSearch.browse = true; }}
          onClearAll={() => { clearRecent(); setRecent([]); }}
          trending={trending}
          trendingLabel={langs.length === 1 ? `Trending in ${lang.label}` : 'Trending now'} />
      )}

      {phase === 'loading' && (
        <section className="row-sec search-results search-results-skel" aria-busy="true" aria-label="Loading search results">
          <TopResultSkeleton />
          <GroupSkeleton count={6} />
        </section>
      )}

      {phase === 'error' && (
        <ErrorState title={state.titles.length ? 'Partial search results' : 'Search unavailable'} hint={state.error} onRetry={() => setRetry(n => n + 1)} />
      )}

      {top && (
        <section className="row-sec search-results" aria-label={`Search results for ${query}`}>
          <TopResult title={top} />
          <ResultGroups groups={groups} />
        </section>
      )}

      {phase === 'empty' && (
        <NoResults query={query} onPick={pick} langLabel={lang.label}
          browseHref={`/browse?lang=${lang.code}`}
          suggestions={trendingTerms(trending.titles, 6)} />
      )}
    </div>
  );
}
