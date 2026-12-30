'use strict';
// The two /api/streams routes, moved out of apiServer.js unchanged so a second
// host (the web's own Next.js backend, lib/web/ownStreams.js) can call the same
// aggregate in process. apiServer.js passes its own state in `deps`; nothing
// here keeps state of its own.
//
// aggregate(req, res, { only }): `only` (a Set of provider names) limits the
// fan-out to those providers and keys the memo apart. Express never passes it,
// so the VM route behaves exactly as before.
//
// aggregate(req, res, { earlyAnswer }): `earlyAnswer` ({ budgetMs, floorMs, onRows }) turns the
// early answer on for this call alone, with no PRIMARY_PROVIDERS list: the
// answer goes out once a preferred-language row has settled (after the grace,
// from floorMs), or with the rows settled by budgetMs, partial. The providers
// still running keep going and a full=1 follow-up in the same process joins
// them (providerInflight). The web's own host passes it (lib/web/ownHost.js);
// Express never does, so the VM keeps its env list and its budget.

// `__tagsUnread` (lib/media/tagHost.js markUnread) is an internal row marker
// for the web host's own backend, which reads it in process (callRoute sets
// req.keepInternal) and strips it. Every HTTP answer drops it here.
const TAGS_UNREAD = '__tagsUnread';
function forHttp(req, rows) {
  if ((req && req.keepInternal) || !Array.isArray(rows) || !rows.some((r) => r && typeof r === 'object' && TAGS_UNREAD in r)) return rows;
  return rows.map((r) => {
    if (!r || typeof r !== 'object' || !(TAGS_UNREAD in r)) return r;
    const { [TAGS_UNREAD]: _m, ...rest } = r;
    return rest;
  });
}

function createStreamsRoutes(deps) {
  const {
    answerGraceMs, applyFilters, breakerOpen, buildCastleDemuxEntry, canaryMod, CASTLE_GATE_MAX_MS, config,
    deadHosts, EARLY_ANSWER_FLOOR_MS, fetchProviderShared, filmIdentity, FIRST_ANSWER_GRACE_MS, getProvider,
    getStore, hasPreferredLanguage, hybridStream, isPrimary, languagesFromSameFile, languagesLater,
    lastKnownGood, listProviders, memoGet, memoKey, memoSet, memoUntilFor, metrics, mmHub, mmRanking,
    normaliseStream, normaliseStreams, parseSeasonEpisode, prewarmTopStreams, PRIMARY_LIST,
    processStreamsForProxy, providerEmptyCache, providerHitGet, providerInflight, providerPrior,
    providerRevision, publicBase, putHybridJob, REQUEST_BUDGET_MS, resolveImdbId, resolveMany, routeFor,
    routeStreamsForBrowser, rowLength, SAME_NAME_MEMO_WAIT_MS, sameNameField, SECONDARY_GRACE_MS, servedByRecord,
    serverUrlFor, settleSameName, SKIPPED_MEMO_MS, sortStreamsCanonically, STREAMS_CACHE_SECONDS,
    STREAMS_MEMO_MS, surfaceAllows, surfaceOf, surfaceOnDevice, TELUGU_WAIT_ON, teluguWait, throttled, urlExpiry,
    validTmdbId, validType, verifiableRow, verifyTopStreams, warmTeluguPlaylists
  } = deps;

async function aggregate(req, res, { only = null, earlyAnswer = null } = {}) {
  const reqT0 = Date.now();
  const { type, tmdbId } = req.params;
  if (!validType(type)) return res.status(400).json({ success:false, error:'INVALID_TYPE' });
  // A TMDB id is always a positive integer. Without this, "notanumber" ran the
  // full provider fan-out and returned 200 success:true with count:0 - several
  // seconds of upstream calls for an id that cannot exist, and worse, every
  // provider recorded a miss for it. Measured 2026-09-21: a handful of bogus
  // requests pushed onetouchtv to consecutiveMisses=5, one short of tripping
  // its breaker, purely from junk input.
  if (!validTmdbId(tmdbId)) {
    return res.status(400).json({ success:false, error:'INVALID_TMDB_ID' });
  }
  const { season, episode, badSeason } = parseSeasonEpisode(req.query);
  if (badSeason) return res.status(400).json({ success:false, error: badSeason });
  try {
    metrics.streamRequests++;
    const wantCaps = req.query.capabilities === '1';
    const surface = surfaceOf(req.query);
    // A limited run (`only`) never shares a memo entry with the full answer.
    const mk = memoKey(type, tmdbId, season, episode, wantCaps, surface) + (only ? `|only:${[...only].sort().join(',')}` : '');
    const cached = req.query.refresh === '1' ? null : memoGet(mk);
    if (cached) {
      metrics.memoHits = (metrics.memoHits || 0) + 1;
      // A short memo answer still names its unknown providers: no browser
      // cache past the server's own short window.
      const unknown = Array.isArray(cached.providerErrors) && cached.providerErrors.length;
      res.set('Cache-Control', unknown ? 'no-store' : `private, max-age=${STREAMS_CACHE_SECONDS}`);
      console.log(`[api] memo-hit tmdbId=${tmdbId} key=${mk}${unknown ? ` unknown=${cached.providerErrors.join(',')}` : ''}`);
      // The memo holds the order from when it was built. Re-rank on every
      // read so a playback report that landed since takes effect now, not
      // after STREAMS_MEMO_MS.
      await settleSameName(type, tmdbId, reqT0, SAME_NAME_MEMO_WAIT_MS);
      const ranked = sortStreamsCanonically(cached.streams.filter(servedByRecord), { tmdbId, type, season, episode });
      warmTeluguPlaylists(ranked, tmdbId);
      const { sameNameFilm: _stale, sameNameState: _staleState, ...rest } = cached;
      return res.json({ ...rest, streams: forHttp(req, ranked), cached: true, ...sameNameField(type, tmdbId) });
    }
    metrics.memoMisses = (metrics.memoMisses || 0) + 1;
    // Same-name films (lib/media/filmIdentity.js): TMDB, cached 6 h, runs
    // beside the providers. The answer waits for it inside the request
    // budget (settleSameName, before the final ranking).
    filmIdentity.start(type, tmdbId);
    const tmdbType = type === 'movie' ? 'movie' : 'tv';
    const imdbId = await resolveImdbId(tmdbType, tmdbId); if (imdbId) metrics.tmdbToImdbLookups++;
    const selectedProviders = (config.defaultProviders.length ? config.defaultProviders : listProviders().map(p=>p.name))
      .filter((name) => surfaceAllows(name, surface))
      // Owner 2026-11-22: a provider the APK resolves ON DEVICE (mapple,
      // vaplayer: providerRoutes apk:on-device) is not run here for ANY
      // caller. The web never uses it (surfaceAllows) and the APK runs it
      // itself. On the VM mapple is Cloudflare-blocked: its error or late
      // answer only kept APK answers out of the memo. The single-provider
      // route below still runs it, for debugging.
      .filter((name) => !surfaceOnDevice(name))
      // Task 8: an APK-on-device provider the canary found blocked on this
      // server is left to the device until a canary pass.
      .filter((name) => !canaryMod.serveSkip(name, surface, getStore(), surfaceOnDevice))
      .filter((name) => !only || only.has(name));
    const providerTimings = {};
    const aggregateRevisions = new Map(selectedProviders.map((name) => [name, providerRevision(name)]));

    // CastleTV runs ahead of the pack, alone, because the answer it gives
    // decides whether another provider needs calling at all. Its muxed
    // language tracks can be split into a real audio menu (buildCastleDemuxEntry),
    // and when that works NetMirror has nothing left to contribute - it exists
    // in this list to supply alternate-language audio.
    //
    // Measured on tmdbId 1443136: castletv 3.1s, netmirror 22.1s (and it
    // returned zero streams). Paying Castle's 3.1s serially to skip NetMirror's
    // 22.1s is a large net win, and it spares a provider that rate limits per IP.
    // Which provider gates and which it holds back are record data (records.json demuxGate).
    const demuxGate = require('../providers/records').demuxGate();
    const GATE_PROVIDER = demuxGate ? demuxGate.id : null;
    const GATED_BY_DEMUX = demuxGate ? demuxGate.holds : [];

    // If TMDB knows nothing about this id, an empty provider result is a fact
    // about the title, not about the provider - see recordProviderOutcome.
    const titleIsResolvable = Boolean(imdbId);

    // Providers skipped by an open breaker on this request. If nothing else
    // returns a stream they are retried below: a breaker trades a provider's
    // latency for the others' results, and with no results there is nothing
    // to trade for. Prod 2026-11-15 19:01: one flaky NetMirror probe re-tripped
    // its breaker, so The Paradise (1376856) returned 0 streams instantly for
    // 10 minutes while /api/streams/netmirror/movie/1376856 returned 1.
    const skippedByBreaker = [];
    // Providers that threw on this request. The response is then not
    // memoized, or one short upstream blip would pin a result without that
    // provider for STREAMS_MEMO_MS.
    const erroredProviders = [];
    // Why each errored provider failed, for the MM hub's /api/health view.
    const providerErrorWhy = {};
    // Why each provider with no rows was not listed (engineCore notListedText), for the answer.
    const providerNotListed = {};
    const refresh = req.query.refresh === '1';
    const titleKey = `${type}:${tmdbId}:${season ?? ''}:${episode ?? ''}`;
    // This request's provider runs, keyed like the provider caches.
    const requestRuns = new Map();
    // Providers whose rows in this answer are a cached or live partial.
    const partialFrom = new Set();
    const runProvider = async (name, { bypassBreaker = false } = {}) => {
      const prov = getProvider(name);
      if (!prov || !prov.enabled) return [];
      const ck = `${name}|${titleKey}`;
      if (!refresh) {
        const hit = providerHitGet(ck);
        if (hit) {
          providerTimings[name] = 0;
          // A cached partial stays partial: reported, and kept out of the memo.
          if (hit.partialError) partialFrom.add(name);
          if (hit.partialError && !erroredProviders.includes(name)) {
            erroredProviders.push(name);
            providerErrorWhy[name] = `cached partial: ${hit.partialError}`.slice(0, 120);
            console.log(`[api] provider-partial-hit ${name} tmdbId=${tmdbId} rows=${hit.length}`);
          }
          return languagesLater.apply([...hit], { type, tmdbId, season, episode });
        }
        if (providerEmptyCache.has(ck)) { providerTimings[name] = 0; return []; }
      }
      // The empty-answer retry bypasses a health trip, never a Retry-After.
      if (!requestRuns.has(ck) && !providerInflight.has(ck) && (throttled(name) || (!bypassBreaker && breakerOpen(name)))) {
        providerTimings[name] = null;
        skippedByBreaker.push(name);
        return [];
      }
      // One run per provider per request. A linked provider (gdmirror,
      // cineverse) asks for its VidBolt/Vidrift child through resolveService;
      // when the fan-out's own run of that child already ended with a partial
      // answer (then not cached; now cached 5 min) the in-flight entry is gone, and the child ran
      // again with fresh upstream calls. Prod 2026-11-24 [47d21642] 811941:
      // multimovies ran twice in one request, re-asking every VidBolt server.
      let shared = requestRuns.get(ck);
      const firstRun = !shared;
      if (firstRun) {
        shared = fetchProviderShared(prov, ck,
          { tmdbId, type, season, episode, imdbId, filters:{ }, resolveService: async child => {
            const rows=await runProvider(child);
            if(!providerErrorWhy[child])return rows;
            // A child with no rows (error, timeout, throttle, empty partial)
            // fails the parent as before.
            if(!rows.length)throw new Error(`Linked child ${child} failed`);
            // A child partial (fresh or cached) with rows: the parent keeps
            // them, and the mark makes its answer partial. A copy, so the
            // child's own cached or shared array is never marked. Prod
            // 2026-12-27: GD Mirror gave 0 rows while its child served 31.
            return Object.assign([...rows],{upstreamError:providerErrorWhy[child]});
          } }, { titleIsResolvable, titleKey });
        requestRuns.set(ck, shared);
      } else {
        console.log(`[api] provider-reuse ${name} tmdbId=${tmdbId}: this request's run shared`);
      }
      const o = await shared;
      providerTimings[name] = o.ms;
      if (o.outcome === 'partial' && o.streams.length) partialFrom.add(name);
      // error, timeout and partial all leave this title's answer UNKNOWN for
      // the provider, so the response must not be cached (see below).
      if (firstRun && o.outcome !== 'hit' && o.outcome !== 'empty') {
        erroredProviders.push(name);
        providerErrorWhy[name] = String(o.error || o.outcome).slice(0, 120);
      }
      if (o.outcome === 'empty' && o.notListed) providerNotListed[name] = o.notListed;
      return languagesLater.apply(urlExpiry.dropExpiredStreams(o.streams), { type, tmdbId, season, episode });
    };

    const serverUrlEarly = publicBase(req);
    let castleStreams = [];
    let demuxed = null;
    // The gate only holds while Castle actually covers the user's language.
    // NetMirror now reports its own languages (post.php carries a `lang` array),
    // so skipping it when Castle lacks the wanted language throws away the only
    // provider that has it - measured on Kuberaa, where Castle has no Tamil and
    // NetMirror does. Skip NetMirror only when Castle's demux already offers
    // the preferred language.
    const preferredLanguage = String(process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu');
    const preferredRe = new RegExp(preferredLanguage, 'i');
    // A row known (now) to be another film of the same name is no Telugu
    // evidence: it must not end the Telugu wait or skip NetMirror.
    const notSuspect = (s) => !rowLength.knownSuspect(s, filmIdentity.peek(type, tmdbId), getStore());
    const hasPreferred = (list) => Array.isArray(list)
      && list.some((s) => s && Array.isArray(s.languages) && s.languages.some((l) => preferredRe.test(l)) && notSuspect(s));
    // The castle demux offers Telugu only if Castle's file is not known to be
    // another film (the demux is built from Castle's rows).
    const demuxSuspect = (rows) => Array.isArray(rows) && rows.length > 0 && !rows.some(notSuspect);
    // Providers Castle does not gate start NOW, alongside Castle. They used to
    // start only after Castle (and its demux probe) finished, which put
    // Castle's ~3s in front of every other provider for no reason: the gate
    // only decides whether NetMirror runs.
    const early = new Map(selectedProviders
      .filter((name) => name !== GATE_PROVIDER && !GATED_BY_DEMUX.includes(name))
      .map((name) => [name, runProvider(name)]));
    // Byte-check prewarm. The answer is often ready long before
    // EARLY_ANSWER_FLOOR_MS (a Telugu row at 325-585 ms), and verifyTopStreams
    // after the floor used to add 0.3-1.0 s of master + segment reads. Start
    // the same checks on the best rows as they land, and again only when the
    // top rows change, so the call after the floor joins checks already
    // running or done (segmentVerify cachedVerify). It only warms that cache:
    // the rows, their order and their tags still come from the code below.
    const landed = new Map();
    let prewarmedTop = '';
    let prewarmOpen = typeof prewarmTopStreams === 'function';
    const prewarm = () => {
      if (!prewarmOpen) return;
      try {
        let rows = [...(landed.get(GATE_PROVIDER) || []),
          ...[...landed].filter(([n]) => n !== GATE_PROVIDER).flatMap(([, r]) => r)];
        rows = applyFilters(urlExpiry.dropExpiredStreams(rows), 'aggregate', config.minQualities, config.excludeCodecs);
        rows = sortStreamsCanonically(rows, { tmdbId, type, season, episode });
        const top = rows.filter((x) => verifiableRow(x, serverUrlEarly))
          .slice(0, 3).map((x) => x.url).join('\n');
        if (!top || top === prewarmedTop) return;
        prewarmedTop = top;
        const started = prewarmTopStreams(rows, { skipPrefix: serverUrlEarly });
        console.log(`[api] verify-prewarm tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms rows=${rows.length} checks=${started.length}`);
      } catch (e) {
        console.warn(`[api] verify-prewarm failed for ${tmdbId}: ${e.message}`);
      }
    };
    // Fast start: warm a Telugu row's playlists the moment its provider lands,
    // not when the answer goes out (first open after a restart, 2026-11-24:
    // RRR's insertunit row landed at +2.8 s, the answer left at +5.8 s, and
    // the player then waited 2.3 s on the same playlists).
    const warmLanded = (rows) => {
      try {
        const proxied = rows.filter((x) => x && typeof x.url === 'string' && x.headers && Object.keys(x.headers).length
          && lastKnownGood.isTelugu(x) && routeFor(x.provider, x.url).web !== 'direct')
          .map((x) => processStreamsForProxy([x], serverUrlEarly)[0]);
        warmTeluguPlaylists(proxied, tmdbId);
      } catch (e) { console.warn(`[warm] land failed ${tmdbId}: ${e.message}`); }
    };
    const onLanded = (name, p) => p.then((rows) => {
      if (Array.isArray(rows) && rows.length) {
        landed.set(name, rows); prewarm(); warmLanded(rows);
        // The per-call early answer's caller hears that rows landed (lib/web/ownStreams.js hold).
        if (earlyAnswer && typeof earlyAnswer.onRows === 'function') { try { earlyAnswer.onRows(name, rows.length); } catch { /* caller's hook only */ } }
      }
    }, () => {});
    for (const [name, p] of early) onLanded(name, p);
    // ?full=1 is the web's follow-up to a partial answer: it waits for every
    // provider (each still capped by the registry deadline). The providers the
    // first answer left running are joined in flight, not started again.
    const wantFull = req.query.full === '1';
    const earlyAnswerOn = (PRIMARY_LIST.length > 0 || Boolean(earlyAnswer)) && !wantFull;
    // This call's budget and floor: the per-call early answer's, else the env's.
    const requestBudgetMs = earlyAnswer && Number(earlyAnswer.budgetMs) > 0 ? Number(earlyAnswer.budgetMs) : REQUEST_BUDGET_MS;
    const earlyFloorMs = earlyAnswer && earlyAnswer.floorMs != null && Number.isFinite(Number(earlyAnswer.floorMs)) ? Number(earlyAnswer.floorMs) : EARLY_ANSWER_FLOOR_MS;
    // The gate is capped at CASTLE_GATE_MAX_MS. A slower Castle joins the
    // fan-out as an ordinary primary task and NetMirror starts at once.
    //
    // The gate exists to decide whether NetMirror runs (it is skipped when
    // Castle's demux already has the preferred language). It also held the
    // answer: Krack 784572 (2026-11-22) had a multimovies Telugu row at
    // 2440 ms, waited for the 3000 ms cap plus 400 ms grace, and went out at
    // 4.25 s with Castle still late. So once a non-gated provider has a
    // preferred-language row, the answer stops waiting on the gate
    // (castle-gate-release). Castle joins the fan-out as a primary task and
    // is in the first answer if it lands before EARLY_ANSWER_FLOOR_MS, else
    // it is late (partial) and the ?full=1 follow-up carries it. NetMirror's
    // start still waits for the gate decision (Castle's result or the cap),
    // so NetMirror is not called more often than before.
    let castleGate = null;
    let gateDecision = null; // the gate's NetMirror decision, after a release
    let gateReleased = false;
    if (selectedProviders.includes(GATE_PROVIDER)) {
      castleGate = (async () => {
        const rows = await runProvider(GATE_PROVIDER);
        onLanded(GATE_PROVIDER, Promise.resolve(rows));
        return { rows, demux: await buildCastleDemuxEntry(rows, serverUrlEarly) };
      })();
      let gateTimer;
      const capped = Promise.race([castleGate,
        new Promise((r) => { gateTimer = setTimeout(() => r(null), CASTLE_GATE_MAX_MS); })]);
      const RELEASE = Symbol('release');
      const release = earlyAnswerOn
        ? new Promise((r) => { for (const [, p] of early) p.then((rows) => { if (hasPreferred(rows)) r(RELEASE); }, () => {}); })
        : new Promise(() => {});
      const gate = await Promise.race([capped, release]);
      if (gate === RELEASE) {
        gateReleased = true;
        console.log(`[api] castle-gate-release tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms reason=preferred-row-elsewhere`
          + ` - answer no longer waits on ${GATE_PROVIDER}; ${GATED_BY_DEMUX.join(', ')} still waits for the gate`);
        gateDecision = capped.then((g) => {
          clearTimeout(gateTimer);
          if (!g) {
            console.log(`[api] castle-gate-cap ${GATE_PROVIDER} not done after ${CASTLE_GATE_MAX_MS}ms for ${tmdbId} - starting ${GATED_BY_DEMUX.join(', ')} anyway`);
            return false;
          }
          const holds = Boolean(g.demux) && new RegExp(preferredLanguage, 'i')
            .test(`${g.demux.name || ''} ${g.demux.language || ''}`) && !demuxSuspect(g.rows);
          console.log(holds
            ? `[api] castle demux available for ${tmdbId} (has ${preferredLanguage}) - skipping ${GATED_BY_DEMUX.join(', ')}`
            : `[api] castle for ${tmdbId} has no ${preferredLanguage} demux - still querying ${GATED_BY_DEMUX.join(', ')}`);
          return holds;
        }, () => false);
      } else {
        clearTimeout(gateTimer);
      }
      if (gateReleased) {
        // castleGate stays set: Castle is a fan-out task below.
      } else if (gate) {
        castleStreams = gate.rows;
        demuxed = gate.demux;
        castleGate = null;
      } else {
        console.log(`[api] castle-gate-cap ${GATE_PROVIDER} not done after ${CASTLE_GATE_MAX_MS}ms for ${tmdbId} - starting ${GATED_BY_DEMUX.join(', ')} anyway`);
      }
      if (demuxed) {
        const covered = new RegExp(preferredLanguage, 'i')
          .test(`${demuxed.name || ''} ${demuxed.language || ''}`);
        if (covered && demuxSuspect(castleStreams)) {
          demuxed.__keepGated = true;
          console.log(`[api] castle demux for ${tmdbId} is another film of the same name - still querying ${GATED_BY_DEMUX.join(', ')}`);
        } else if (!covered) {
          demuxed.__keepGated = true;
          console.log(`[api] castle demux for ${tmdbId} lacks ${preferredLanguage} - still querying ${GATED_BY_DEMUX.join(', ')}`);
        } else {
          console.log(`[api] castle demux available for ${tmdbId} (has ${preferredLanguage}) - skipping ${GATED_BY_DEMUX.join(', ')}`);
        }
      }
    }
    const gateHolds = Boolean(demuxed) && !demuxed.__keepGated;

    const remaining = selectedProviders.filter((name) =>
      name !== GATE_PROVIDER && !(gateHolds && GATED_BY_DEMUX.includes(name)));

    const tasks = remaining.map((name) => ({ name, p: early.get(name)
      || (gateDecision && GATED_BY_DEMUX.includes(name)
        ? gateDecision.then((holds) => (holds ? [] : runProvider(name)))
        : runProvider(name)) }));
    if (castleGate) tasks.push({ name: GATE_PROVIDER, p: castleGate.then((g) => g.rows) });
    for (const x of tasks) if (!early.has(x.name) && x.name !== GATE_PROVIDER) onLanded(x.name, x.p);
    // Answer early once a stream in the preferred language is in hand: the
    // viewer can start, and everything still running fills providerHitCache
    // for the next request. Without a preferred-language stream it keeps
    // waiting (CLAUDE.md rule 1): first for the wait set, then for a Telugu
    // row or for every provider that can still bring one. Opt-in with
    // PRIMARY_PROVIDERS, like the rest of the early answer.
    //
    // Wait set (lib/runtime/teluguWait.js): the providers that delivered
    // Telugu fast lately, plus the ones that gave this title Telugu before,
    // minus breaker-open or throttled ones. PRIMARY_PROVIDERS seeds a cold
    // start. noTelugu: providers the data shows never return Telugu.
    const tw = earlyAnswerOn && TELUGU_WAIT_ON
      ? teluguWait.forRequest({ tmdbId, type, season, episode },
        { skip: (n) => throttled(n) || breakerOpen(n), selected: selectedProviders })
      : null;
    if (tw) {
      console.log(`[api] telugu-wait tmdbId=${tmdbId} source=${tw.source} wait=${tw.order.join(',') || '-'}`
        + ` memory=${[...tw.memory].join(',') || '-'} noTelugu=${[...tw.noTelugu].join(',') || '-'}`);
    }
    let foundPreferred;
    let preferredFrom = null;
    const preferredFound = new Promise((r) => { foundPreferred = r; });
    // A Telugu row from a provider whose measured plays are fast and reliable
    // (providerPrior.good), whenever it lands. Prod 2026-12-19..21: 71 of 169
    // Telugu first answers held the 2.5 s floor although a Telugu row was in
    // hand at p50 +26 ms (a cached gdmirror row, no prior), so a good
    // provider's Telugu row landing later still waited for the floor.
    let foundGood;
    let goodFrom = null;
    const goodFound = new Promise((r) => { foundGood = r; });
    const primary = (name) => wantFull || (tw ? tw.wait.has(name) : isPrimary(name));
    if (earlyAnswerOn) {
      if (gateHolds || hasPreferred(castleStreams)) {
        preferredFrom = GATE_PROVIDER; foundPreferred(true);
        if (providerPrior.good(GATE_PROVIDER)) { goodFrom = GATE_PROVIDER; foundGood(true); }
      }
      for (const x of tasks) {
        x.p.then((r) => {
          if (!hasPreferred(r)) return;
          if (!preferredFrom) preferredFrom = x.name;
          foundPreferred(true);
          if (!goodFrom && providerPrior.good(x.name)) { goodFrom = x.name; foundGood(true); }
        }, () => {});
      }
    }
    const LATE = Symbol('late');
    // ?full=1 has no budget: it is the follow-up that collects late rows.
    // budgetFired: a timer can fire a millisecond before Date.now() agrees.
    let budgetTimer;
    let budgetFired = false;
    const budgetOver = wantFull ? new Promise(() => {}) : new Promise((r) => {
      budgetTimer = setTimeout(() => { budgetFired = true; r(LATE); },
        Math.max(0, requestBudgetMs - (Date.now() - reqT0)));
    });
    const budgetSpent = () => !wantFull && (budgetFired || Date.now() - reqT0 >= requestBudgetMs);
    const answeredEarly = await Promise.race([
      Promise.all(tasks.filter((x) => primary(x.name)).map((x) => x.p)).then(() => false),
      preferredFound,
      budgetOver.then(() => false),
    ]);
    // The wait set settled with no Telugu row. The old code gave the rest
    // SECONDARY_GRACE_MS (1.5 s) here, and 656908 went out with Russian and
    // Hindi while MultiMovies' Telugu row was 0.85 s away. Now: wait for a
    // Telugu row (then FIRST_ANSWER_GRACE_MS) or for every provider that can
    // still bring one, up to the request budget. Only providers the data shows
    // never return Telugu are cut at SECONDARY_GRACE_MS.
    let lateTelugu = false;
    if (earlyAnswerOn && !answeredEarly && !budgetSpent()) {
      const noTelugu = tw ? tw.noTelugu : new Set();
      const capable = tasks.filter((x) => !noTelugu.has(x.name));
      const waitT0 = Date.now();
      lateTelugu = await Promise.race([
        Promise.all(capable.map((x) => Promise.resolve(x.p).then(() => {}, () => {}))).then(() => false),
        preferredFound,
        budgetOver.then(() => false),
      ]);
      console.log(`[api] no-telugu-wait tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms waited=${Date.now() - waitT0}ms`
        + ` result=${lateTelugu ? `telugu from ${preferredFrom}` : (budgetSpent() ? 'budget' : 'all-settled')}`);
    }
    const teluguInHand = answeredEarly || lateTelugu;
    let grace;
    // Early-answer grace counts from request start, with a floor, so the
    // castle gate's time is not taken out of the other providers' time. A
    // Telugu row from a provider that gave this title Telugu before (a
    // repeat play) answers after FIRST_ANSWER_GRACE_MS, without the floor.
    // A Telugu row from a provider whose measured playback is fast and
    // reliable (providerPrior.good) skips the floor too.
    const repeatHit = Boolean(tw && preferredFrom && tw.memory.has(preferredFrom));
    const priorGood = Boolean(teluguInHand && preferredFrom && providerPrior.good(preferredFrom));
    const graceMs = answerGraceMs({ teluguInHand, repeatHit, priorGood, elapsedMs: Date.now() - reqT0,
      graceMs: FIRST_ANSWER_GRACE_MS, floorMs: earlyFloorMs, secondaryMs: SECONDARY_GRACE_MS });
    if (teluguInHand) {
      console.log(`[api] answer-grace tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms from=${preferredFrom || '-'}`
        + ` grace=${graceMs}ms floor=${repeatHit ? 'skip-repeat' : priorGood ? 'skip-prior' : 'kept'}`);
    }
    // The floor ends early once a good-prior provider's Telugu row is in hand:
    // FIRST_ANSWER_GRACE_MS after it lands, as when it lands first.
    let goodGrace;
    let floorDone = false;
    const floorHeld = teluguInHand && graceMs > FIRST_ANSWER_GRACE_MS;
    const goodOver = floorHeld
      ? goodFound.then(() => new Promise((r) => {
        if (floorDone) return;
        const at = Date.now() - reqT0;
        goodGrace = setTimeout(() => {
          console.log(`[api] answer-floor-cut tmdbId=${tmdbId} good=${goodFrom} landed=+${at}ms answer=+${Date.now() - reqT0}ms`);
          r(LATE);
        }, FIRST_ANSWER_GRACE_MS);
      }))
      : new Promise(() => {});
    const graceOver = Promise.race([budgetOver, goodOver, new Promise((r) => {
      grace = setTimeout(() => r(LATE), graceMs);
    })]);
    let results = await Promise.all(tasks.map((x) =>
      Promise.race([x.p, (primary(x.name) && !teluguInHand) ? budgetOver : graceOver])));
    clearTimeout(grace);
    clearTimeout(goodGrace);
    floorDone = true;
    prewarmOpen = false;
    const late = tasks.filter((x, i) => results[i] === LATE);
    results = results.map((r) => (r === LATE ? [] : r));
    if (late.length && castleStreams.length === 0 && results.every((r) => r.length === 0)) {
      // Nothing yet: an answer with streams is worth waiting for, up to the
      // request budget.
      const settled = await Promise.all(late.map((x) => Promise.race([x.p, budgetOver])));
      const still = late.filter((x, k) => settled[k] === LATE);
      late.forEach((x, k) => { if (settled[k] !== LATE) results[tasks.indexOf(x)] = settled[k]; });
      late.length = 0;
      late.push(...still);
    }
    clearTimeout(budgetTimer);
    // File tags that landed while the answer waited (lib/media/languagesLater.js)
    // go on now, not only on the next request.
    const tagsAppliedAt = Date.now();
    results = results.map((r) => languagesLater.apply(r, { type, tmdbId, season, episode }));
    castleStreams = languagesLater.apply(castleStreams, { type, tmdbId, season, episode });
    if (budgetSpent() && late.length) {
      console.log(`[api] request-budget spent after ${Date.now() - reqT0}ms for ${tmdbId}; late: ${late.map((x) => x.name).join(', ')}`);
    }
    // A Castle that missed the gate cap but answered in time still gets its
    // demuxed audio menu.
    const castleTask = tasks.find((x) => x.name === GATE_PROVIDER);
    // MultiMovies hub: once each MM-server provider has settled (late ones
    // included), record its outcome per listed server. Background only.
    {
      const mmTasks = tasks.filter((x) => mmRanking.MM_PROVIDERS.has(x.name));
      if (mmTasks.length) {
        Promise.all(mmTasks.map((x) => Promise.resolve(x.p).then((rows) => rows, () => [])))
          .then((settled) => {
            const by = new Map(mmTasks.map((x, k) => [x.name, { rows: Array.isArray(settled[k]) ? settled[k] : [],
              // Breaker-skipped: never asked, so not an observation.
              skipped: skippedByBreaker.includes(x.name) && !providerErrorWhy[x.name],
              err: erroredProviders.includes(x.name) && !(settled[k] || []).length
                ? (providerErrorWhy[x.name] || 'provider error') : null }]));
            return mmHub.observe({ tmdbId, type, season, episode, imdbId }, by);
          })
          .catch((e) => console.warn(`[mm] observe failed ${tmdbId}: ${e.message}`));
      }
    }
    if (castleTask && castleGate && !late.includes(castleTask)) {
      const g = await castleGate;
      if (!demuxed) demuxed = g.demux;
      // After a gate release Castle's rows keep their usual place, first,
      // as when the gate itself returned them.
      if (gateReleased) {
        castleStreams = g.rows;
        results[tasks.indexOf(castleTask)] = [];
      }
    }
    for (const x of late) {
      providerTimings[x.name] = null;
      console.log(`[api] ${x.name} still running after grace for ${tmdbId}; on settle a complete result is cached 30 min, a partial one 5 min`);
      // What actually happened once it settles: the line above is a promise.
      const run = requestRuns.get(`${x.name}|${titleKey}`);
      if (run) run.then((o) => {
        const cached = o.outcome === 'hit' ? 'cached complete'
          : o.outcome === 'partial' && o.streams.length ? 'cached partial ttl=5min'
          : o.outcome === 'empty' ? 'cached empty' : 'not cached';
        console.log(`[api] late-settled ${x.name} tmdbId=${tmdbId} outcome=${o.outcome} rows=${o.streams.length} ${cached}`);
      }, () => {});
    }
    if (castleStreams.length === 0 && results.every((r) => r.length === 0) && skippedByBreaker.length
        && budgetSpent()) {
      console.log(`[api] request-budget spent after ${Date.now() - reqT0}ms for ${tmdbId}; skipping breaker retry: ${skippedByBreaker.join(', ')}`);
    } else if (castleStreams.length === 0 && results.every((r) => r.length === 0) && skippedByBreaker.length) {
      const retry = skippedByBreaker.splice(0);
      console.log(`[api] no streams for ${tmdbId}; retrying breaker-skipped providers: ${retry.join(', ')}`);
      if (retry.includes(GATE_PROVIDER)) {
        castleStreams = await runProvider(GATE_PROVIDER, { bypassBreaker: true });
        if (!demuxed) demuxed = await buildCastleDemuxEntry(castleStreams, serverUrlEarly);
      }
      const others = retry.filter((name) => name !== GATE_PROVIDER);
      results.push(...await Promise.all(others.map((name) => runProvider(name, { bypassBreaker: true }))));
    }
    // A provider still skipped by its breaker was never asked about this
    // title. Its answer is unknown, so this response must not be memoized as
    // complete for STREAMS_MEMO_MS or kept by the browser.
    // Except with a Telugu row in hand and a provider the data shows never
    // returns Telugu: named in providersSkipped, and the answer is kept for
    // SKIPPED_MEMO_MS. Prod 2026-12-21..23: Nexus (0 Telugu in 73 calls) made
    // 201 of 265 answers no-store, the memo had 0 hits, and clients sent 131
    // ?full=1 follow-ups.
    const quietSkips = [];
    const teluguRow = [...castleStreams, ...(demuxed && !demuxSuspect(castleStreams) ? [normaliseStream(demuxed)] : []), ...results.flat()]
      .some((x) => hasPreferredLanguage(x) && notSuspect(x));
    const neverTelugu = skippedByBreaker.length && teluguRow && TELUGU_WAIT_ON
      ? (tw || teluguWait.forRequest({ tmdbId, type, season, episode })).noTelugu : new Set();
    for (const name of skippedByBreaker) {
      const quiet = neverTelugu.has(name);
      console.log(`[api] provider-unknown ${name} tmdbId=${tmdbId} reason=breaker-open${quiet ? ' quiet=never-telugu' : ''}`);
      (quiet ? quietSkips : erroredProviders).push(name);
    }
    let streams = languagesFromSameFile([...castleStreams, ...results.flat()], tmdbId);
    // A provider can hand back a URL already past its stated expiry; it would
    // only 403 on play.
    const liveCount = urlExpiry.dropExpiredStreams(streams).length;
    if (liveCount !== streams.length) {
      console.log(`[api] url-expired dropped=${streams.length - liveCount} tmdbId=${tmdbId}`);
      streams = urlExpiry.dropExpiredStreams(streams);
    }
    streams = applyFilters(streams, 'aggregate', config.minQualities, config.excludeCodecs);
    metrics.streamsReturned += streams.length;
    const serverUrl = serverUrlEarly;
    // Castle ships its language tracks muxed into one file; splitting them out
    // gives a real audio menu without depending on another provider. Built
    // above, before the fan-out, so its result could gate the other providers.
    if (demuxed) {
      delete demuxed.__keepGated;
      // buildCastleDemuxEntry hand-builds a raw stream (name/quality/url only);
      // normalise it too so it carries `languages`/`title`/`container`/etc
      // like every provider-sourced stream, and sorts correctly below.
      streams = [normaliseStream(demuxed), ...streams];
    }
    // Hybrid pairings: one provider's picture bound to another's audio
    // renditions (utils/hybridStream.js).
    //
    // OFF BY DEFAULT since 2026-09-22. The viewer picks video and audio
    // independently in the player instead of being handed a pre-fused
    // "showsst+CastleTV" row, so a combination chosen here would compete with
    // the one they chose there. The machinery stays - /hybrid/:id/master.m3u8
    // is exactly how a viewer-chosen pair is played - only the automatic
    // injection into the source list is gone.
    //
    // Set enableHybridStreams:true in user-config.json to restore the old
    // auto-paired behaviour.
    if (config.enableHybridStreams === true && streams.length > 1) {
      try {
        const plans = await hybridStream.planPairings(streams);
        if (plans.length) {
          const entries = hybridStream.describePlansAsStreams(plans, serverUrlFor(req));
          for (const entry of entries) {
            putHybridJob(entry.__hybrid.id, { plan: entry.__hybrid.plan, playlist: null });
            delete entry.__hybrid;
          }
          // Ranked above the originals: a merged entry is strictly better than
          // the video-only stream it was built from - same picture, plus
          // languages - so it should be what the player picks by default.
          streams = [...normaliseStreams(entries), ...streams];
          console.log(`[hybrid] offering ${entries.length} pairing(s) for ${tmdbId}`);
        }
      } catch (e) {
        // A hybrid is an enhancement. If it throws, the ordinary streams must
        // still be served rather than the whole request failing.
        console.error('[hybrid] planning failed:', e.message);
      }
    }

    const learn = { tmdbId, type, season, episode };
    // Last-known-good (owner go 2026-11-24): no live Telugu row, but one was
    // seen earlier and its URL is still inside its expiry -> one master +
    // first-segment check, then served tagged `lastKnownGood` with the tags
    // it had when live. A failed check evicts it.
    try {
      const kept = await lastKnownGood.serveIfMissing(learn, streams);
      if (kept.length) streams = [...streams, ...kept];
    } catch (e) {
      console.warn(`[lkg] serve failed ${tmdbId}: ${e.message}`);
    }
    streams = streams.filter(servedByRecord);
    // The ranking below marks rows lengthSuspect from the same-name lookup:
    // wait for it here (never past the request budget; a per-call early answer's budget too).
    await settleSameName(type, tmdbId, reqT0, earlyAnswer ? Math.max(0, requestBudgetMs - (Date.now() - reqT0)) : Infinity);
    // Byte checks the providers ran themselves (multimovies segment check)
    // count toward their host; then rows on a host proven dead lately, with
    // no check of their own, sink in their language group (lib/media/deadHosts).
    deadHosts.noteRows(streams, { skipPrefix: serverUrl });
    streams = deadHosts.annotate(streams, { skipPrefix: serverUrl, log: (m) => console.log(`[api] ${m} tmdbId=${tmdbId}`) });
    streams = sortStreamsCanonically(streams, learn);
    // Read the first bytes of the top candidates before serving them. Runs
    // before routeStreamsForBrowser, which strips the upstream headers the
    // origin needs. Failures are demoted by the re-sort, never removed.
    const verifyT0 = Date.now();
    const verified = await verifyTopStreams(streams, { skipPrefix: serverUrl });
    deadHosts.noteRows(verified, { skipPrefix: serverUrl });
    streams = sortStreamsCanonically(verified, learn);
    console.log(`[api] verify-top tmdbId=${tmdbId} at=+${verifyT0 - reqT0}ms took=${Date.now() - verifyT0}ms`);
    // Keep this answer's Telugu rows (any provider) before the routing below
    // strips the upstream headers they need.
    // Not rows of a provider whose content changed while this request ran.
    const revNow = new Map();
    const unchangedRows = streams.filter((x) => {
      const n = String((x && x.provider) || '').toLowerCase();
      if (!aggregateRevisions.has(n)) return true;
      if (!revNow.has(n)) revNow.set(n, providerRevision(n));
      return aggregateRevisions.get(n) === revNow.get(n);
    });
    try { lastKnownGood.remember(learn, unchangedRows, { skipPrefix: serverUrl }); } catch (e) {
      console.warn(`[lkg] remember failed ${tmdbId}: ${e.message}`);
    }
    streams = routeStreamsForBrowser(streams, serverUrl);
    // Every call here fans out to a dozen providers, and NetMirror rate limits
    // per IP ("Too Many Requests in Short Period of Time"). A plain page reload
    // re-ran the whole fan-out and burned another NetMirror probe even when the
    // viewer was about to play a CastleTV stream. Letting the browser reuse the
    // response for a few minutes removes that entirely, for every client, with
    // no cache bookkeeping of our own.
    //
    // `private` because the payload carries signed, per-session upstream URLs
    // that must never land in a shared cache. The TTL stays well under the
    // signature lifetime so a cached entry cannot outlive its own URLs.
    // ?capabilities=1 resolves every stream's real ladder and audio renditions
    // in the same round trip, so a UI can render both menus without a second
    // call per card. Off by default: it costs one manifest fetch per stream
    // (cached 5 min in lib/media/probe.js), which is wasted work for a caller
    // that only lists titles.
    if (wantCaps) {
      const caps = await resolveMany(streams);
      streams = streams.map((st, i) => {
        const c = caps[i];
        const st2 = { ...st, capabilities: c };
        // A measured ladder overrides the provider's claim on the top-level
        // `quality` field too, not just inside `capabilities`. A UI reads
        // `quality` for its label and its menu; leaving the claim there meant
        // the card said 1080p while the highest rendition the player could
        // actually select was 720p. `claimedQuality` keeps the original so the
        // disagreement stays visible rather than being quietly erased.
        if (c && c.qualitySource === 'manifest' && c.quality && c.quality !== st.quality) {
          st2.claimedQuality = st.quality;
          st2.quality = c.quality;
        }
        return st2;
      });
      // Re-sort: the ranking above ran on claimed values, and a correction may
      // have changed the order.
      streams = sortStreamsCanonically(streams, learn);
    }

    // A provider can finish before another one, then move while we await the
    // slower source or enrich metadata. Never stamp those rows as current.
    const changedProviders = selectedProviders.filter((name) => aggregateRevisions.get(name) !== providerRevision(name));
    if (changedProviders.length) {
      // Exact ids only, and never a blank answer (review 2026-12-19 finding 7):
      // Telugu rows of unchanged providers stay, hybrid or not.
      streams = require('../runtime/changedProviderRows').dropChangedProviderRows(streams, changedProviders);
      for (const name of changedProviders) {
        if (!erroredProviders.includes(name)) erroredProviders.push(name);
        providerErrorWhy[name] = 'configuration changed during aggregate lookup';
      }
    }
    const payload = { success:true, tmdbId, imdbId, count: streams.length, providerTimings, streams,
      ...sameNameField(type, tmdbId, { log: true }) };
    // Tells a client cache not to keep this answer: a provider was still
    // running when it went out, and the next request will include it.
    if (late.length || changedProviders.length) payload.partial = true;
    // A provider that threw is down right now, not missing the title. The
    // browser must not keep this answer either (HTTP cache or the web app's
    // sessionStorage), or a short upstream blip hides that server for minutes.
    if (erroredProviders.length) payload.providerErrors = [...erroredProviders];
    if (quietSkips.length) payload.providersSkipped = quietSkips;
    if (Object.keys(providerNotListed).length) payload.providersNotListed = { ...providerNotListed };
    // An error from a provider the APK resolves ON DEVICE (mapple, vaplayer:
    // providerRoutes surfaceOnDevice) hides nothing from a non-web caller: the
    // APK runs that provider itself. mapple errors on almost every VM call (the
    // VM is Cloudflare-blocked), so counting it kept every APK answer out of
    // the memo and every repeat play paid the floor again. It is still named
    // in providerErrors. The web never runs these providers (surfaceAllows).
    // Since 2026-11-22 the aggregate runs them for no caller (selectedProviders),
    // so this filter only guards a future caller that runs one anyway.
    const cacheBlockingErrors = erroredProviders.filter((name) =>
      surface === 'web' || !surfaceOnDevice(name));
    // A partial answer is missing a provider that is still running; any HTTP
    // cache that kept it (max-age=300) would hide that provider for 5 min.
    if (cacheBlockingErrors.length || late.length) {
      res.set('Cache-Control', 'no-store');
    } else {
      res.set('Cache-Control', `private, max-age=${STREAMS_CACHE_SECONDS}`);
    }
    // A response missing a late provider is not memoized, so the next request
    // rebuilds it and picks that provider up from providerHitCache.
    // A probe that landed after the tags were applied above: this answer
    // lacks them, so it is not memoised (the next request rebuilds).
    const langLanded = languagesLater.landedSince(String(tmdbId), tagsAppliedAt);
    // An unknown provider blocks the memo unless a rebuild before a known
    // time would give this same answer (memoUntilFor). Then the memo keeps it
    // until the earliest such time, at most SKIPPED_MEMO_MS, and the answer
    // stays marked (providerErrors, no-store).
    const memoNow = Date.now();
    const stable = cacheBlockingErrors.map((name) => [name, changedProviders.includes(name) ? null
      : memoUntilFor(name, titleKey, memoNow, partialFrom.has(name))]);
    const shortMemo = stable.length && stable.every(([, u]) => u) ? Math.min(SKIPPED_MEMO_MS, ...stable.map(([, u]) => u.until - memoNow)) : 0;
    const memoTtl = !cacheBlockingErrors.length ? (quietSkips.length ? SKIPPED_MEMO_MS : STREAMS_MEMO_MS) : shortMemo;
    const memoWhy = late.length ? `late=${late.map((x) => x.name).join(',')}` : langLanded ? 'lang-landed'
      : memoTtl > 0 ? null : `unknown=${stable.filter(([, u]) => !u).map(([n]) => n).join(',')}`;
    if (!memoWhy) memoSet(mk, payload, memoTtl, stable.map(([n, u]) => [n, u.why === 'partial' ? u.until : 0]));
    console.log(`[api] memo-${memoWhy ? 'skip' : 'store'} tmdbId=${tmdbId} key=${mk} at=+${memoNow - reqT0}ms`
      + (memoWhy ? ` why=${memoWhy}` : ` ttl=${Math.round(urlExpiry.cappedTtlMs(memoTtl, streams) / 1000)}s`)
      + (!memoWhy && stable.length ? ` short=${stable.map(([n, u]) => `${n}:${u.why}`).join(',')}` : ''));
    if (erroredProviders.length > cacheBlockingErrors.length) {
      console.log(`[api] memo-ondevice-error tmdbId=${tmdbId} ignored=${erroredProviders.filter((n) => !cacheBlockingErrors.includes(n)).join(',')}`
        + ` cached=${!late.length && !cacheBlockingErrors.length}`);
    }
    warmTeluguPlaylists(streams, tmdbId);
    res.json({ ...payload, streams: forHttp(req, payload.streams) });
  } catch (e) {
    // A public answer and the health view: known secrets and key-like query values scrubbed.
    metrics.lastError = require('../providers/secretScrub').scrubText(e.message);
    res.status(500).json({ success:false, error:'INTERNAL_ERROR', message: metrics.lastError });
  }
}

async function provider(req, res) {
  const { provider, type, tmdbId } = req.params;
  if (!validType(type)) return res.status(400).json({ success:false, error:'INVALID_TYPE' });
  const { season, episode, badSeason } = parseSeasonEpisode(req.query);
  if (badSeason) return res.status(400).json({ success:false, error: badSeason });
  const prov = getProvider(provider);
  if (!prov) return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOUND' });
  if (!surfaceAllows(prov.name, surfaceOf(req.query))) {
    return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOR_WEB' });
  }
  if (!prov.enabled) return res.status(503).json({ success:false, error:'PROVIDER_DISABLED' });
  if (!validTmdbId(req.params.tmdbId)) {
    return res.status(400).json({ success:false, error:'INVALID_TMDB_ID' });
  }
  try {
    metrics.streamRequests++;
    const tmdbType = type === 'movie' ? 'movie' : 'tv';
    const imdbId = await resolveImdbId(tmdbType, tmdbId); if (imdbId) metrics.tmdbToImdbLookups++;
    const t0 = Date.now();
    // Shares the aggregate route's per-provider cache and in-flight call. The
    // web asks /api/streams/netmirror/... after every playback start; that
    // used to be a fresh NetMirror fetch each time even when the aggregate had
    // just fetched it (prod 2026-11-18..20: 43 NetMirror fetches, 21 from the
    // aggregate), and NetMirror throttles per IP.
    const titleKey = `${type}:${tmdbId}:${season ?? ''}:${episode ?? ''}`;
    const ck = `${prov.name}|${titleKey}`;
    const refresh = req.query.refresh === '1';
    let raw = refresh ? undefined : providerHitGet(ck);
    // A provider failure keeps this route's old contract (200, count 0) and
    // says why in providerError, instead of a 500.
    let providerError = raw && raw.partialError ? `cached partial: ${raw.partialError}` : null;
    let notListed = null;
    if (!raw && !refresh && providerEmptyCache.has(ck)) raw = [];
    if (!raw) {
      const o = await fetchProviderShared(prov, ck, { tmdbId, type, season, episode, imdbId, filters:{} },
        { titleIsResolvable: Boolean(imdbId), titleKey });
      if (o.outcome !== 'hit' && o.outcome !== 'empty') providerError = require('../providers/secretScrub').scrubText(o.error || o.outcome, [], { provider: prov.name });
      if (o.outcome === 'empty' && o.notListed) notListed = o.notListed;
      raw = o.streams;
    }
    let streams = urlExpiry.dropExpiredStreams(raw);
    if (streams.length !== raw.length) {
      console.log(`[api] url-expired dropped=${raw.length - streams.length} provider=${prov.name} tmdbId=${tmdbId}`);
    }
    // File tags and late rows that landed after the provider answered
    // (lib/media/languagesLater.js), as the aggregate route's runProvider does.
    streams = languagesLater.apply(streams, { type, tmdbId, season, episode });
    const providerTimings = { [prov.name]: Date.now()-t0 };
    streams = applyFilters(streams, prov.name, config.minQualities, config.excludeCodecs);
    metrics.streamsReturned += streams.length;
    streams = sortStreamsCanonically(streams, { tmdbId, type, season, episode });
    streams = routeStreamsForBrowser(streams, publicBase(req));
    res.json({ success:true, provider: prov.name, tmdbId, imdbId, count: streams.length, providerTimings,
      ...(providerError ? { providerError } : {}), ...(notListed ? { notListed } : {}), streams: forHttp(req, streams) });
  } catch (e) {
    // A public answer and the health view: known secrets and key-like query values scrubbed.
    metrics.lastError = require('../providers/secretScrub').scrubText(e.message);
    res.status(500).json({ success:false, error:'INTERNAL_ERROR', message: metrics.lastError });
  }
}

  return { aggregate, provider, sortStreamsCanonically };
}

module.exports = { createStreamsRoutes };
