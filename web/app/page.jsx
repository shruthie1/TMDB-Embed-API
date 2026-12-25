'use client';
import { useEffect, useMemo, useState, useRef } from 'react';
import { Row } from '../components/Row';
import Hero from '../components/Hero';
import { fetchRow, fetchTitleFull, fetchSimilar } from '../lib/api';
import { getContinueWatching, getSeeds, getFinishedMovieKeys, PROGRESS_EVENT } from '../lib/progress';
import { getList, LIST_EVENT } from '../lib/list';
import { warmContinueWatching } from '../lib/prefetch';
import { getPrefs, prefsQuery, effectiveLangs, PREFS_EVENT } from '../lib/prefs';
import { homeRows, dedupeRows, PERSONALIZED_AFTER, heroPool, HERO_KIND } from '../lib/homeRows';
import { readHome, patchHome, clearHome, cacheHomeRow, heroRefreshDelay, homeRowDue } from '../lib/homeCache';
import { rankRecommendations } from '../lib/recommendations';
import { abortReason } from '../lib/abortReason';
import { EARLY_ROWS_SCRIPT } from '../lib/earlyRows';

// True once a Home has mounted in this tab. The first Home render is a
// hydration of server HTML, and the server has no localStorage, so that render
// must not read storage: a stored language choice changed the row hrefs and
// labels, React threw #418/#423/#425 and re-rendered the whole document on the
// client, dropping taps on poster cards. Later mounts (Back to home) are plain
// client renders and read storage at once, so the in-tab cache still seeds the
// first paint.
let mountedOnce = false;

// Remote rows requested before the rest (top 10, new, series and the first
// genres): what a phone, desktop or TV shows above the fold.
const FIRST_ROWS = 5;

export default function Home() {
  // null on the server and during hydration; the stored prefs on a client
  // re-mount. The mount effect below fills it in either way.
  const [prefs, setPrefs] = useState(() => {
    if (!mountedOnce || typeof window === 'undefined') return null;
    try { return getPrefs(); } catch { return null; }
  });
  const query = prefs ? prefsQuery(prefs) : '';
  // Seed from the in-tab cache so Back to home shows the last rows at once
  // instead of skeletons + a full re-fetch (the carousel used to reload).
  const cached = prefs && typeof window !== 'undefined' ? readHome(query) : null;
  // Each row owns its loading state, so rows appear as they arrive
  // instead of the page blocking on the slowest one.
  const [data, setData] = useState(() => cached?.data ?? {});
  const [rowErrors, setRowErrors] = useState(() => cached?.rowErrors ?? {});
  // Personalised rows, derived from what has actually been watched. Kept
  // separate from the discovery rows because their labels and count depend on history.
  const [recs, setRecs] = useState(() => cached?.recs ?? []);
  const [refresh, setRefresh] = useState(0);
  // Bumped after each timed hero refresh, to arm the next one.
  const [heroTick, setHeroTick] = useState(0);
  const generation = useRef(0);
  const rowRequests = useRef(new Map());
  const retryControllers = useRef(new Map());
  const rows = useMemo(() => (prefs ? homeRows(effectiveLangs(prefs)) : []), [prefs]);

  useEffect(() => {
    mountedOnce = true;
    // Read storage once mounted: the hydration render used null (see above).
    setPrefs(previous => previous || getPrefs());
    // A save in the header modal refreshes the rails in place. The cached rows
    // no longer match the new languages, so drop the cache too.
    const onSave = () => {
      clearHome();
      setData(d => ({ continue: d.continue, list: d.list }));
      setRecs([]);
      setRowErrors({});
      setPrefs(getPrefs());
    };
    window.addEventListener(PREFS_EVENT, onSave);
    return () => window.removeEventListener(PREFS_EVENT, onSave);
  }, []);

  useEffect(() => {
    const resume = () => { if (document.visibilityState !== 'hidden') setRefresh(n => n + 1); };
    window.addEventListener('focus', resume);
    window.addEventListener('storage', resume);
    window.addEventListener(PROGRESS_EVENT, resume);
    window.addEventListener(LIST_EVENT, resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('focus', resume);
      window.removeEventListener('storage', resume);
      window.removeEventListener(PROGRESS_EVENT, resume);
      window.removeEventListener(LIST_EVENT, resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);

  useEffect(() => {
    if (!prefs) return undefined;
    const version = ++generation.current;
    const retries = retryControllers.current;
    const ctrl = new AbortController();
    const current = () => !ctrl.signal.aborted && generation.current === version;
    const fresh = readHome(query);
    setRowErrors(fresh?.rowErrors || {});
    const completed = getFinishedMovieKeys();
    if (fresh) fresh.data = Object.fromEntries(Object.entries(fresh.data).map(([kind, titles]) =>
      [kind, kind === 'continue' || kind === 'list' ? titles : titles.filter(t => !completed.has(`${t.mediaType}:${t.tmdbId}`))]));
    const cw = getContinueWatching(12);
    const list = getList();
    setData({ ...(fresh?.data || {}), continue: cw, list });
    patchHome(query, { data: { continue: cw, list } });
    const finished = getFinishedMovieKeys();
    const visible = titles => titles.filter(t => !finished.has(`${t.mediaType}:${t.tmdbId}`));

    const shows = [...new Set(cw.filter(p => p.mediaType === 'tv').map(p => p.tmdbId))];
    if (shows.length) {
      Promise.all(shows.map(id => fetchTitleFull('tv', id, { signal: ctrl.signal })
        .then(r => r.ok ? [id, r.body.seasonList] : null)))
        .then(pairs => {
          if (!current()) return;
          const map = Object.fromEntries(pairs.filter(Boolean));
          if (Object.keys(map).length) setData(d => ({ ...d, continue: getContinueWatching(12, map) }));
        }).catch(() => { /* optional season enrichment; local resume stays usable */ });
    }
    warmContinueWatching(cw);
    // One explainable rail; saved titles are a weaker cold-start signal.
    const watched = getSeeds(3);
    const seeds = watched.length ? watched : list.slice(0, 1);
    const recKey = seeds.length ? `rec-${seeds.map(sd => `${sd.mediaType}-${sd.tmdbId}`).join('-')}` : null;
    const previous = (fresh?.recs || []).filter(r => r.key === recKey);
    setRecs(previous);
    if (seeds.length) {
      Promise.all(seeds.map(seed => fetchSimilar(seed.mediaType, seed.tmdbId, { signal: ctrl.signal })))
        .then(results => {
          if (!current()) return;
          if (!results.some(r => r.ok && r.body?.status !== 'error')) return;
          const titles = rankRecommendations(results.flatMap(r => r.ok ? r.body?.titles || [] : []),
            { langs: effectiveLangs(prefs), seed: seeds[0], finished })
            .filter(t => !seeds.some(sd => sd.mediaType === t.mediaType && sd.tmdbId === t.tmdbId));
          const next = titles.length ? [{ key: recKey,
            label: `${watched.length ? 'Because you watched' : 'Inspired by your list'} ${seeds[0].title}`, titles }] : [];
          setRecs(next); patchHome(query, { recs: next });
        });
    } else patchHome(query, { recs: [] });

    // The hero row (TMDB trending today) first: it is the top of the page.
    const remote = [HERO_KIND, ...rows.map(r => r.kind)].filter(kind => kind !== 'continue' && kind !== 'list' && (!fresh?.fresh?.[kind] || fresh?.rowErrors?.[kind]));
    const load = async kind => {
      // Explicit retry may have filled this still-queued rail already.
      const latest = readHome(query);
      if (latest?.fresh?.[kind] && !latest?.rowErrors?.[kind]) return;
      const seq = (rowRequests.current.get(kind) || 0) + 1;
      rowRequests.current.set(kind, seq);
      const res = await fetchRow(kind, { query, signal: ctrl.signal });
      if (!current() || res.aborted || rowRequests.current.get(kind) !== seq) return;
      const usable = res.ok && res.body?.status !== 'error' && Array.isArray(res.body?.titles);
      const degraded = res.body?.status === 'degraded' || res.body?.stale;
      const error = !usable || degraded ? 'Showing saved picks when available. Refresh this section to try again.' : null;
      setRowErrors(errors => ({ ...errors, [kind]: error }));
      patchHome(query, { rowErrors: { [kind]: error } });
      if (usable) {
        const titles = visible(res.body.titles);
        // A partial empty response must not erase the last successful rail.
        if (!degraded || titles.length || !readHome(query)?.data?.[kind]) {
          setData(d => ({ ...d, [kind]: titles }));
          if (!degraded) cacheHomeRow(query, kind, res.body.titles, res.body, { ageMs: (res.age || 0) * 1000 });
        }
      } else if (!readHome(query)?.data?.[kind]) setData(d => ({ ...d, [kind]: [] }));
    };
    // Bound concurrency while giving the first visible rails priority.
    let cursor = 0;
    const worker = async () => { while (current() && cursor < remote.length) await load(remote[cursor++]); };
    Promise.allSettled(Array.from({ length: Math.min(FIRST_ROWS, remote.length) }, worker));
    return () => {
      ctrl.abort(abortReason('home changed or closed'));
      for (const c of retries.values()) c.abort(abortReason('home changed or closed'));
      retries.clear();
    };
  }, [prefs, rows, query, refresh]);

  const retryRow = async kind => {
    const version = generation.current;
    const seq = (rowRequests.current.get(kind) || 0) + 1;
    rowRequests.current.set(kind, seq);
    retryControllers.current.get(kind)?.abort(abortReason('retry superseded'));
    const ctrl = new AbortController();
    retryControllers.current.set(kind, ctrl);
    try {
      const res = await fetchRow(kind, { query, signal: ctrl.signal, force: true });
      if (ctrl.signal.aborted || generation.current !== version || rowRequests.current.get(kind) !== seq) return;
      const usable = res.ok && res.body?.status !== 'error' && Array.isArray(res.body?.titles);
      const degraded = res.body?.status === 'degraded' || res.body?.stale;
      const error = !usable || degraded ? 'Could not refresh this section. Try again.' : null;
      setRowErrors(e => ({ ...e, [kind]: error }));
      patchHome(query, { rowErrors: { [kind]: error } });
      if (usable && (!degraded || res.body.titles.length || !readHome(query)?.data?.[kind])) {
        const finished = getFinishedMovieKeys();
        setData(d => ({ ...d, [kind]: res.body.titles.filter(t => !finished.has(`${t.mediaType}:${t.tmdbId}`)) }));
        if (!degraded) cacheHomeRow(query, kind, res.body.titles, res.body, { ageMs: (res.age || 0) * 1000 });
      }
    } finally {
      if (retryControllers.current.get(kind) === ctrl) retryControllers.current.delete(kind);
    }
  };

  // An open Home (a TV left on, a tab in front) asks for the hero again when
  // it expires (10 min, server HERO_TTL_SEC), never sooner than the contract
  // floor. Only the hero: rows under a focused card must not move. A hidden
  // page waits; becoming visible runs the reload above, which re-arms this.
  // A failed or empty answer keeps the last good list.
  useEffect(() => {
    if (!prefs) return undefined;
    const ctrl = new AbortController();
    const id = setTimeout(async () => {
      if (document.visibilityState === 'hidden') return;
      const res = await fetchRow(HERO_KIND, { query, signal: ctrl.signal, force: true });
      if (ctrl.signal.aborted) return;
      const titles = res.ok && res.body?.status !== 'error' && Array.isArray(res.body?.titles) ? res.body.titles : [];
      if (titles.length) {
        const finished = getFinishedMovieKeys();
        setData(d => ({ ...d, [HERO_KIND]: titles.filter(t => !finished.has(`${t.mediaType}:${t.tmdbId}`)) }));
        if (!(res.body.status === 'degraded' || res.body.stale)) cacheHomeRow(query, HERO_KIND, titles, res.body, { ageMs: (res.age || 0) * 1000 });
      }
      setHeroTick(n => n + 1);
    }, heroRefreshDelay(readHome(query)?.rowMeta?.[HERO_KIND], Date.now(), homeRowDue(query, HERO_KIND)));
    return () => { clearTimeout(id); ctrl.abort(abortReason('hero refresh superseded')); };
  }, [prefs, query, refresh, heroTick, data[HERO_KIND]]); // eslint-disable-line react-hooks/exhaustive-deps

  // The hero is trending only (lib/homeRows heroPool): TMDB trending today in
  // the viewer's languages. Continue watching is the first row, not a slide.
  // Top 10, New and Series fill it only when that row failed or came back
  // short, so the hero is never empty while any row has a title. It waits for
  // Top 10 only when the hero row has nothing, so it never shows Top 10 first.
  const heroReady = data[HERO_KIND] !== undefined
    && (data[HERO_KIND].length > 0 || data.top10 !== undefined);
  const heroTitles = heroReady
    ? heroPool({ hero: data[HERO_KIND] || [],
      fallback: [...(data.top10 || []), ...(data.recent || []), ...(data.series || [])] })
    : undefined;

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') {
      console.info('[chitram home] hero', {
        continueCount: data.continue?.length,
        top10Count: data.top10?.length,
        loading: heroTitles === undefined,
        titles: heroTitles?.map(t => ({ id: t.tmdbId, title: t.title, backdrop: t.backdrop })) || [],
      });
    }
  }, [data.continue, data.top10, heroTitles]);

  // One "Because you watched" row, after Series to start (contract
  // personalizedAfter). Built into ONE ordered list with the fixed rows so
  // dedupe and render walk the same order.
  const display = useMemo(() => {
    const out = [];
    for (const row of rows) {
      out.push(row);
      if (row.kind === PERSONALIZED_AFTER && recs[0]) out.push({ kind: recs[0].key, label: recs[0].label, thin: 4, rec: true });
    }
    return out;
  }, [rows, recs]);
  // Recomputed from every loaded row on each arrival: a title belongs to the
  // first row in plan order, whatever order the rows answer in.
  const shown = useMemo(() => dedupeRows(display, {
    ...data, ...Object.fromEntries(recs.map(r => [r.key, r.titles])),
  }), [display, data, recs]);

  return (
    <div className="home-page">
      {/* Starts the first rows' requests while the HTML parses, not after
          hydration (lib/earlyRows.js). Inert on a client re-mount. */}
      <script dangerouslySetInnerHTML={{ __html: EARLY_ROWS_SCRIPT }} suppressHydrationWarning />
      <Hero titles={heroTitles || []} loading={heroTitles === undefined}
        keep={t => !getFinishedMovieKeys().has(`${t.mediaType}:${t.tmdbId}`)} />

      {/* Before mount (server render, and the seconds a TV spends loading
          JS) prefs is null and `display` is empty, so the hero skeleton stood
          alone above a blank screen. The first two discovery rows have fixed
          labels whatever the languages, so they show as skeletons in the same
          place the real rows land. TV only (nav.css); phone and desktop keep
          their current first paint. */}
      {!prefs && (
        <div className="home-boot-rows">
          {homeRows([]).filter(r => r.kind !== 'continue' && r.kind !== 'list').slice(0, 2)
            .map(({ kind, label }) => (
              <Row key={kind} kind={kind} label={label} titles={[]} loading homeSection />
            ))}
        </div>
      )}

      {display.map(({ kind, label, href, thin, rec }) => {
        const titles = shown[kind];
        // Hide a row that is empty, or thin once earlier rows have claimed
        // their titles, rather than showing a near-empty rail.
        if (thin && titles && titles.length < thin && !rowErrors[kind]) return null;
        // Local rows are instant; hide them when empty rather than showing
        // an empty rail or a skeleton that never fills.
        if ((kind === 'continue' || kind === 'list') && (!titles || titles.length === 0)) return null;
        return (
          <Row
            key={kind}
            label={label}
            href={href}
            titles={titles || []}
            loading={titles === undefined}
            error={rec ? null : rowErrors[kind]}
            onRetry={rec ? undefined : () => retryRow(kind)}
            kind={kind}
            homeSection
          />
        );
      })}
    </div>
  );
}
