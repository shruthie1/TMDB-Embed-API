'use client';
import { useEffect, useState, useRef, useCallback } from 'react';
import { ErrorState } from '../../components/ui';
import Icon from '../../components/Icon';
import { SearchIdle } from '../../components/search/SearchIdle';
import { PeopleLine, ResultGrid, GridSkeleton } from '../../components/search/Results';
import { NoResults } from '../../components/search/NoResults';
import { useTrending } from '../../components/search/useTrending';
import { searchPhase, searchBack, peopleLine, COPY, SEARCH_HOME_EVENT } from '../../components/search/searchModel';
import { searchTitles } from '../../lib/api';
import { getRecent, addRecent, clearRecent } from '../../lib/recent';
import { abortReason } from '../../lib/abortReason';
import { SCROLL_RESTORED_EVENT } from '../../components/Dpad';
import { getPrefs, effectiveLangs, PREFS_EVENT } from '../../lib/prefs';

// Every result link on the page: people and posters.
const RESULT = '.search-results a[href^="/title/"], .search-results a[href^="/person/"]';
// The first control under the field, in visual order: a recent chip, a
// person, a poster, Retry or a trending poster. Down and Enter land here.
const firstBelow = (root) => [...(root?.querySelectorAll('.search-main [data-focus]') || [])]
  .find(el => !el.closest('[hidden]')) || null;
const firstAction = (root) => root?.querySelector(RESULT) || firstBelow(root);
// Every card Back can return to: results, and Trending now on the idle and
// no-results pages.
const CARDS = '.search-main a[href^="/title/"], .search-main a[href^="/person/"]';
const urlQuery = () => new URLSearchParams(window.location.search).get('q') || '';

// The card opened from a /search history entry lives in that entry's own
// state: Back restores it, and a fresh visit to /search (a new entry) does not.
const MARK = 'chitramSearch';
const entryMark = () => window.history.state?.[MARK] || null;
function markEntry(mark) {
  window.history.replaceState({ ...(window.history.state || {}), [MARK]: mark }, '');
}

/**
 * Keep the query in the address bar (/search?q=vikram) without a history
 * entry. Only q and the TV override (tv) mean anything here; anything else
 * (lang, row, sort from an old redirected link) is dropped.
 */
function syncUrl(query) {
  const url = new URL(window.location.href);
  const tv = url.searchParams.get('tv');
  url.search = '';
  if (query) url.searchParams.set('q', query);
  if (tv !== null) url.searchParams.set('tv', tv);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
}

// Keystrokes typed before hydration. React resets a controlled input to its
// state ('') when it hydrates, so on a slow phone or TV "Devara" typed early
// became "vara" (measured on chtrm2, 2026-11-20). This runs with the server
// HTML, records what the input holds, and the page adopts it on mount.

const EARLY_INPUT_KEY = '__chitramEarlySearch';
const EARLY_INPUT_SCRIPT = `(function(){var k='${EARLY_INPUT_KEY}';function r(e){var t=e.target;if(t&&t.classList&&t.classList.contains('search-input'))window[k]=t.value}document.addEventListener('input',r,true);window[k+'Off']=function(){document.removeEventListener('input',r,true)}})()`;

export default function Search({ searchParams } = {}) {
  // /search?q=vikram opens with that query (the server renders it too).
  const urlQ = typeof searchParams?.q === 'string' ? searchParams.q : '';
  // In the browser the address bar wins: on Back, Next can hand the props of
  // the entry as first loaded (no q) after typing put q in its URL.
  const [q, setQ] = useState(() => (typeof window === 'undefined' ? urlQ : urlQuery()));
  const [state, setState] = useState({ loading: false, titles: [], people: [], done: false, resultsFor: '', error: null });
  const [recent, setRecent] = useState([]);
  // Bumped when prefs change, so the current query re-ranks in place.
  const [prefsRev, setPrefsRev] = useState(0);
  const inputRef = useRef(null);
  const pageRef = useRef(null);
  // The history entry's mark ({ q, href, y }) while a Back restore is pending.
  const restore = useRef(null);
  const request = useRef(0);
  const pendingFocus = useRef(null);
  // Set by Try again: focus follows the new answer, not the removed button.
  const retryFocus = useRef(false);
  const qRef = useRef(q);
  qRef.current = q;
  const [retry, setRetry] = useState(0);
  // Languages search ranks first; Telugu leads when none is chosen.
  const [langs, setLangs] = useState(() => effectiveLangs(null));
  const trending = useTrending(langs);

  // A navigation from outside the page (a link, the tab, Back) set a new
  // query in the URL. The page's own typing also rewrites the URL; that keeps
  // the field and the URL equal, so it never lands here.
  const fromOutside = useCallback((next, allowRestore) => {
    const mark = allowRestore ? entryMark() : null;
    restore.current = mark && mark.q === next.trim() ? mark : null;
    pendingFocus.current = null; retryFocus.current = false;
    if (next !== qRef.current) setQ(next);
    if (!restore.current) inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const w = window;
    w[`${EARLY_INPUT_KEY}Off`]?.();
    const early = w[EARLY_INPUT_KEY];
    delete w[EARLY_INPUT_KEY];
    // The URL is the truth: /search without q is the idle page.
    const fromUrl = urlQuery();
    const typed = typeof early === 'string' && early ? early : '';
    if (typed || fromUrl) setQ(typed || fromUrl);
    // Back to this entry restores the card it opened, for the same query.
    const mark = entryMark();
    restore.current = !typed && mark && mark.q === fromUrl.trim() ? mark : null;
    if (!restore.current) inputRef.current?.focus();
    setRecent(getRecent());
    setLangs(effectiveLangs(getPrefs()));
    const onSave = () => { setPrefsRev(n => n + 1); setLangs(effectiveLangs(getPrefs())); };
    // Back/Forward between two /search entries.
    const onPop = () => fromOutside(urlQuery(), true);
    // The Search tab or "/" while already here: empty field, no history entry.
    const onHome = () => fromOutside('', false);
    window.addEventListener(PREFS_EVENT, onSave);
    window.addEventListener('popstate', onPop);
    window.addEventListener(SEARCH_HOME_EVENT, onHome);
    return () => {
      window.removeEventListener(PREFS_EVENT, onSave);
      window.removeEventListener('popstate', onPop);
      window.removeEventListener(SEARCH_HOME_EVENT, onHome);
    };
  }, [fromOutside]);

  const propSeen = useRef(false);
  useEffect(() => {
    if (!propSeen.current) { propSeen.current = true; return; }
    // A stale prop (the URL has moved on with typing) is not a navigation.
    if (urlQ === urlQuery() && urlQ.trim() !== qRef.current.trim()) fromOutside(urlQ, true);
  }, [urlQ, fromOutside]);

  useEffect(() => {
    const version = ++request.current;
    const query = q.trim();
    syncUrl(query);
    if (!query) {
      setState({ loading: false, titles: [], people: [], done: false, resultsFor: '', error: null });
      return;
    }
    // Old-query cards are never actionable during the debounce interval.
    setState({ loading: true, titles: [], people: [], done: false, resultsFor: query, error: null });
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      const res = await searchTitles(query, { signal: ctrl.signal, langs: effectiveLangs(getPrefs()), force: retry > 0 });
      // Only this page's own cancel means "superseded". getJson also reports
      // aborted:true for a browser-level AbortError; returning then left
      // loading=true and the skeleton up for good.
      if (ctrl.signal.aborted || version !== request.current) return;
      const degraded = res.body?.status === 'degraded' || res.body?.stale;
      // Titles stay in the API's order; people get one line above them.
      const titles = res.ok && Array.isArray(res.body?.titles) ? res.body.titles.filter(Boolean) : [];
      setState({ loading: false, titles, people: res.ok ? peopleLine(res.body?.people) : [], done: true, resultsFor: query,
        error: !res.ok ? 'Search is unavailable. Please try again.' : degraded ? 'Some results may be unavailable. Try again to refresh.' : null });
    }, 260);
    return () => { clearTimeout(t); ctrl.abort(abortReason('search superseded by newer query')); };
  }, [q, prefsRev, retry]);

  // Try again removed the focused button. Focus the first thing shown, or
  // Try again (else the field) when the search fails again.
  useEffect(() => {
    if (!retryFocus.current || state.loading || !state.done) return;
    retryFocus.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const again = state.error ? pageRef.current?.querySelector('.search-main .state button') : null;
    (again || firstAction(pageRef.current) || inputRef.current)?.focus();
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
    const link = e.target.closest?.(CARDS);
    if (!link) return;
    // Only a real result makes the query a recent search; Trending now does not.
    if (link.closest('.search-results')) remember();
    markEntry({ q: q.trim(), href: link.getAttribute('href'), y: window.scrollY });
  };

  const pick = useCallback((term) => {
    restore.current = null; pendingFocus.current = null; retryFocus.current = false;
    setQ(term); inputRef.current?.focus();
  }, []);
  const clear = () => {
    pendingFocus.current = null; restore.current = null; retryFocus.current = false;
    setQ(''); inputRef.current?.focus();
  };

  // Enter in the field: open the result area for this exact query.
  // Down in the field: the first thing shown under it. Plain geometry picked
  // the control nearest the middle of the full-width field.
  const onFieldKey = e => {
    if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const next = firstBelow(pageRef.current);
      if (next) { e.preventDefault(); next.focus(); }
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault(); e.stopPropagation(); remember();
    const ready = !state.loading && state.resultsFor === q.trim() && state.done;
    const target = pageRef.current?.querySelector(RESULT) || (ready ? firstBelow(pageRef.current) : null);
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
    done: state.done, count: state.titles.length + state.people.length, error: state.error });
  const showResults = (phase === 'results' || phase === 'error') && (state.titles.length > 0 || state.people.length > 0);

  // Back to this entry: the same query, scroll and card, once its cards are
  // on screen (results, or Trending now on the idle and no-results pages).
  useEffect(() => {
    const mark = restore.current;
    if (!mark) return;
    const ready = phase === 'results' || phase === 'error' || ((phase === 'idle' || phase === 'empty') && !trending.loading);
    if (!ready) return;
    restore.current = null;
    const card = [...(pageRef.current?.querySelectorAll(CARDS) || [])].find(a => a.getAttribute('href') === mark.href);
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (card && mark.y) {
      window.scrollTo(0, mark.y);
      // Dpad holds every new route at the top for a moment; keep this offset.
      window.dispatchEvent(new Event(SCROLL_RESTORED_EVENT));
    }
    (card || firstAction(pageRef.current) || inputRef.current)?.focus();
  }, [phase, trending.loading]);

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
          onChange={e => { restore.current = null; pendingFocus.current = null; retryFocus.current = false; setQ(e.target.value); }}
          onKeyDown={onFieldKey}
          placeholder={COPY.placeholder}
          aria-label="Search films and series"
        />
        <script dangerouslySetInnerHTML={{ __html: EARLY_INPUT_SCRIPT }} />
        {q && (
          <button type="button" className="icon-btn focusable" data-focus="" aria-label="Clear search" onClick={clear}>
            <Icon name="close" size={15} />
          </button>
        )}
      </div>

      <p className="sr-only" aria-live="polite">
        {phase === 'results' && `${state.titles.length} ${state.titles.length === 1 ? 'result' : 'results'} for “${query}”`}
        {phase === 'loading' && `Searching for “${query}”`}
      </p>

      <div className="search-main">
        {phase === 'idle' && (
          <SearchIdle recent={recent} onPick={pick}
            onClear={() => { clearRecent(); setRecent([]); inputRef.current?.focus(); }}
            trending={trending} />
        )}

        {phase === 'loading' && (
          <section className="search-results search-results-skel" aria-busy="true" aria-label="Loading search results">
            <GridSkeleton />
          </section>
        )}

        {phase === 'error' && (
          <ErrorState title={showResults ? 'Partial search results' : 'Search unavailable'} hint={state.error} onRetry={() => { retryFocus.current = true; setRetry(n => n + 1); }} />
        )}

        {showResults && (
          <section className="search-results" aria-label={`Search results for ${query}`}>
            <PeopleLine people={state.people} />
            {state.titles.length > 0 && <ResultGrid titles={state.titles} />}
          </section>
        )}

        {phase === 'empty' && <NoResults query={query} trending={trending} />}
      </div>
    </div>
  );
}
