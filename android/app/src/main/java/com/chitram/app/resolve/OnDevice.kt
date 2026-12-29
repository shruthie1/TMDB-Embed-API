package com.chitram.app.resolve

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.anyVariantPlays
import com.chitram.app.data.Source
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Every provider the phone can resolve itself (mapple, vaplayer, NetMirror,
 * CastleTV, MultiMovies, showsst, OneTouchTV, Vidrift, VIDOUT, HubCloud),
 * from the device's own (residential) IP. Owner 2026-11-24 (device-first): each
 * of them runs on every start, VM up or down; the VM is asked only for what the
 * phone cannot do (VM-required providers, hybrid audio, file language tags).
 * Each resolve is bounded by its config budget and breaker and never throws: a
 * failure is a missing row, so the player simply has one source fewer.
 */
class OnDeviceResolver(
    private val api: Api?,
    private val config: ResolveConfigStore,
    private val mapple: MappleResolver,
    private val vaplayer: VaplayerResolver,
    /**
     * imdb id for a title (ImdbLookup): device cache, then /api/title/:type/:id/full
     * (cached 1 h), then TMDB direct with the config's tmdb.apiKey when the server
     * fails. The default keeps its cache in memory; App passes a persistent one.
     */
    private val imdbFor: suspend (type: String, id: Long) -> String? = ImdbLookup(
        server = { t, i -> api?.titleFull(if (t == "tv") "tv" else "movie", i)?.imdbId },
        tmdb = api?.let { TmdbClient(it.client) },
        key = { config.current().tmdb.apiKey },
    ).let { l -> { t, i -> l.lookup(t, i) } },
    /**
     * Title facts (title, year, original title, runtime, countries, original language, the
     * OneTouchTV cross-check id): our hosts first, TMDB direct with the config's key when they
     * fail (TitleLookup). Null: no lookups (tests without an Api).
     */
    private val titleLookup: TitleLookup? = api?.let { a ->
        TitleLookup(
            server = { t, i -> a.titleFull(t, i) }, serverCached = { t, i -> a.titleFullCached(t, i) },
            search = { q -> a.search(q, emptyList()) },
            tmdb = TmdbClient(a.client), key = { config.current().tmdb.apiKey },
        )
    },
    /** Search title, year and original title for Castle; default [titleLookup] (/api/title/:type/:id/full, then TMDB). */
    private val titleFor: suspend (type: String, id: Long) -> Triple<String, Int?, String?>? = { t, i -> titleLookup?.title(t, i) },
    /**
     * Our film's TMDB facts for Castle's same-title scoring (FilmIdentity.Want): the
     * /full answer [titleFor] already fetched, read from the HTTP cache only (no request);
     * when our host failed, the TMDB answer (TitleLookup.want).
     */
    private val wantFor: suspend (type: String, id: Long) -> FilmIdentity.Want? = { t, i -> titleLookup?.want(t, i) },
    /**
     * The title's TMDB names (TMDB title, the server's main title, and its other names),
     * asked only after a title search found nothing: one TMDB request per title with the
     * config's tmdb.apiKey, kept for the process (TmdbNamesLookup).
     */
    private val namesFor: suspend (type: String, id: Long) -> TmdbNames? = TmdbNamesLookup(
        api?.let { TmdbClient(it.client) }, key = { config.current().tmdb.apiKey },
    ).let { l -> { t, i -> l.lookup(t, i) } },
    private val castle: CastleResolver? = null,
    private val multimovies: MultiMoviesResolver? = null,
    private val netmirror: NetmirrorResolver? = null,
    /** showsst and OneTouchTV, on every start (device-first). Built from the app's client when an Api is given. */
    private val showsst: ShowsstResolver? = api?.let { ShowsstResolver(it.client) },
    private val onetouch: OneTouchTvResolver? = api?.let { OneTouchTvResolver(it.client) },
    /** Vidrift Orion (RRR Telugu), on every start (device-first). */
    private val vidrift: VidriftResolver? = api?.let { VidriftResolver(it.client, hosts = mapple.hostBook) },
    /** VIDOUT (MultiMovies server, tagged Telugu masters), on every start (device-first). Insertunit was deleted 2026-12-26. */
    private val vidout: VidoutResolver? = api?.let { VidoutResolver(it.client) },
    private val hubcloud: HubcloudResolver? = api?.let { HubcloudResolver(it.client) },
    /**
     * TMDB id for OneTouchTV's matched title (the server's IMDB cross-check,
     * utils/tmdbTitleToImdb.js, on TMDB ids). Default asks /api/search; null
     * (no answer, no confident match) passes, as on the server.
     */
    private val tmdbIdFor: suspend (title: String, year: Int?, series: Boolean) -> Long? = { t, y, series -> titleLookup?.tmdbId(t, y, series) },
    /** Rows kept 30 min on the device (StreamCache); null keeps no rows (tests). */
    private val cache: StreamCache? = null,
    /** Playlist bodies kept with the rows (PlaylistCache); dropped with them. */
    private val playlists: PlaylistCache? = null,
    /**
     * Prewarm done: fetch the top-ranked row's master and first playlists into
     * [playlists] (no segments). Null: no warm-up (tests). Never given a VM url.
     */
    private val warmPlaylists: (suspend (Source, String) -> Unit)? = null,
    /**
     * The device has no network (NetState). Gap 13.10: a resolve or prewarm then
     * sends nothing, and a no-network error never counts toward a breaker.
     */
    private val offline: () -> Boolean = { false },
    /** The active network is metered (mobile data). Gap 3.8: no playlist warm-up then. */
    private val metered: () -> Boolean = { false },
    /** Local path repairs (client self-heal spec 2.8): overlaid on the served mapple and vaplayer paths. */
    private val repairs: RepairBook? = null,
    /**
     * Engine 1 (json-source records with resolveOn device or both, EngineRecords.device()).
     * Built from the app's client when an Api is given. No served device record: unused.
     */
    private val engine: com.chitram.app.engine.JsonSourceEngine? = null,
    // Last: callers pass the clock as a trailing lambda.
    private val now: () -> Long = System::currentTimeMillis,
) {

    /**
     * Circuit breaker per provider: after BREAKER_FAILS chain failures in a row the
     * provider is skipped for BREAKER_OPEN_MS (doubling, max 30 min), so a site that
     * is down does not cost every play its full budget. After the pause one try is
     * let through; a success (or a clean "not here") closes the breaker.
     */
    /** [lastTitle]: the title of the last counted failure; the same title failing again counts once (server lastMissTitle). */
    /** [throttledUntil]: end of a provider-wide Retry-After window (server recordProviderThrottle); not a failure. */
    private class Breaker(var fails: Int = 0, var openUntil: Long = 0, var lastTitle: String? = null, var throttledUntil: Long = 0)
    private val breakers = java.util.concurrent.ConcurrentHashMap<String, Breaker>()

    private fun pausedUntil(name: String): Long = breakers[name]?.let { maxOf(it.openUntil, it.throttledUntil) } ?: 0L
    internal fun isOpen(name: String): Boolean = pausedUntil(name) > now()
    /** Tests: failures counted toward [name]'s breaker. */
    internal fun breakerFails(name: String): Int = breakers[name]?.fails ?: 0

    /** A new local repair for [name] (RepairRunner): its breaker closes, so the next play can prove it. */
    fun repairReady(name: String) { breakers.remove(name) }

    /**
     * 1.2.67: the breaker holds [name] back for this title. Every skip logs one
     * `[breaker] skip` line and says why on the Check row (never a silent empty).
     */
    private suspend fun skipOpen(name: String, titleKey: String): Boolean {
        val left = pausedUntil(name) - now()
        if (left <= 0) return false
        val limited = (breakers[name]?.throttledUntil ?: 0L) - now() == left
        android.util.Log.i("Chitram", "[breaker] skip $name $titleKey: open, ${left / 1000}s left${if (limited) " (rate limited, Retry-After)" else ""}")
        kotlin.coroutines.coroutineContext[Outcome]?.let { it.skipped = true; it.note = "${displayName(name)} ${if (limited) "rate limited" else "paused"}, try in ${minutes(left)} min" }
        return true
    }

    /**
     * The providers [launch] starts, in its order: every provider with a resolver on
     * this device, VM up or down (device-first, owner 2026-11-24).
     */
    fun names(): List<String> {
        val built = listOf(MAPPLE, VAPLAYER) + listOfNotNull(NETMIRROR.takeIf { netmirror != null }, CASTLE.takeIf { castle != null }, MULTIMOVIES.takeIf { multimovies != null },
            SHOWSST.takeIf { showsst != null }, ONETOUCH.takeIf { onetouch != null }, VIDRIFT.takeIf { vidrift != null },
            VIDOUT.takeIf { vidout != null }, HUBCLOUD.takeIf { hubcloud != null })
        // Engine records after the built-in resolvers; an id a built-in resolver owns stays the built-in one.
        return if (engineOn() == null) built else built + com.chitram.app.engine.EngineRecords.device().map { it.id }.filter { it !in BUILT_IN }.distinct()
    }

    /** The engine that runs served device records: the one given, else one on the app's client. */
    private val engineDefault: com.chitram.app.engine.JsonSourceEngine? by lazy {
        engine ?: api?.let { a -> com.chitram.app.engine.JsonSourceEngine(a.client, com.chitram.app.engine.EngineDeps(
            imdbOf = { t, i -> imdbOrScreen(t, i) },
            runtimeMinutes = { i -> runtimes.entries.firstOrNull { it.key.startsWith("movie:$i:") }?.value ?: wantFor("movie", i)?.runtimeMin ?: screenOf("movie", i)?.runtimeMin },
            now = now,
            // Engine 2 {title}/{year}: the app's own TMDB detail answer (asked only when a template uses them),
            // else the title on screen with no year, as the compiled resolvers search (titleOrScreen).
            titleInfo = { t, i -> titleOrScreen(t, i)?.let { it.first to it.second?.toString() } },
            // Wave 3 id cross-check and second title, as the compiled OneTouchTV resolver: tmdbIdFor, names().
            titleIdOf = { title, year, t -> tmdbIdFor(title, year, t == "tv") },
            otherTitle = { t, i -> names(t, i)?.title },
            // Catalogue sources: title facts as the compiled catalogue resolver gets them (catalogueFacts).
            titleFacts = { t, i -> catalogueFacts(t, i) },
            // Hand-over sources: a listed service runs through this app's own resolver for it.
            handOver = { sid, t -> handOverRows(sid, t) },
        )) }
    }
    private fun engineOn(): com.chitram.app.engine.JsonSourceEngine? = engineDefault

    /**
     * One general hand-over step (HandOverRun): the rows of service [id] for [t] from the resolver this
     * app runs for that id. Its engine record when [engineFor] gives one (so a service moved to the
     * engine is taken from there with no change here), else its built-in resolver. Off = no rows.
     */
    private suspend fun handOverRows(id: String, t: com.chitram.app.engine.EngineTitle): com.chitram.app.engine.HandOverAnswer {
        val none = com.chitram.app.engine.HandOverAnswer(emptyList())
        val cfg = cfgNow()
        if (!cfg.enabled(id)) return none
        engineRecord(id)?.let { rec ->
            return when (val r = engineOn()!!.resolve(rec, t)) {
                is com.chitram.app.engine.EngineResult.Rows -> com.chitram.app.engine.HandOverAnswer(r.rows, partial = r.rows.any { it.incomplete })
                is com.chitram.app.engine.EngineResult.NotListed -> com.chitram.app.engine.HandOverAnswer(emptyList(), notListed = true)
                is com.chitram.app.engine.EngineResult.WrongFilm -> com.chitram.app.engine.HandOverAnswer(emptyList(), notListed = true)
                is com.chitram.app.engine.EngineResult.Failed -> if (r.titleEmpty) com.chitram.app.engine.HandOverAnswer(emptyList(), titleEmpty = true) else throw StepException(id, r.status ?: 0, r.message)
            }
        }
        val rows = when (id) {
            MULTIMOVIES -> multimovies?.resolveAll(t.type, t.tmdbId, t.season, t.episode, null, budgetMs = MULTIMOVIES_BUDGET_MS)
            VIDRIFT -> vidrift?.resolveAll(t.type, t.tmdbId, t.season, t.episode, null, budgetMs = VIDRIFT_BUDGET_MS, cfg = cfg.vidrift)
            VIDOUT -> vidout?.resolveAll(t.type, t.tmdbId, t.season, t.episode, budgetMs = cfg.vidout.budgetMs, cfg = cfg.vidout)
            else -> null
        }
        return com.chitram.app.engine.HandOverAnswer(rows.orEmpty(), partial = rows.orEmpty().any { it.incomplete })
    }

    /**
     * The host a running engine record healed to after it gave rows ([com.chitram.app.engine.GoodHosts]), for the
     * heal hint after a good play (PlayerVm.reportHeal). Null when the compiled resolver runs [provider], or none healed.
     */
    fun healedHost(provider: String): String? =
        nameFor(provider)?.let { engineRecord(it) }?.let { com.chitram.app.engine.GoodHosts.healed(it.id) }

    /** True while a served engine record runs [provider] (its compiled resolver's heal state is then stale). */
    fun runsOnEngine(provider: String): Boolean = nameFor(provider)?.let { engineRecord(it) } != null

    /** The served engine record [name] runs, or null for a built-in resolver (or none served). */
    private fun engineRecord(name: String): com.chitram.app.engine.EngineRecord? = engineOn()?.let { engineFor(name, com.chitram.app.engine.EngineRecords.device()) }

    fun launch(scope: CoroutineScope, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String = PREFERRED_DEFAULT, title: String? = null): List<Deferred<Source?>> =
        names().map { n -> scope.async(kotlinx.coroutines.Dispatchers.Default) { resolveOne(n, type, id, season, episode, codecs, preferred, fresh = false, title = title) } }

    /** Providers may return several distinct catalogs/dubs; keep every row. */
    /**
     * `late` (mapple-speed-2): mapple returns its first playable front at once and
     * keeps looking for the preferred language in `lateScope`; that row (or nothing)
     * completes `late`, always, so a caller can join it like any late row. It is not
     * one of the returned jobs, so the start never waits on it.
     *
     * `outcomes`: each provider's [Outcome] (failure, note, page-shape drift), filled
     * as its job runs, as the Check path's providerCheck does: a drift reaches the
     * `provider` event as "page shape changed", never as "no rows".
     */
    internal fun launchAll(scope: CoroutineScope, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String = PREFERRED_DEFAULT, title: String? = null, originalLang: String? = null,
                  late: kotlinx.coroutines.CompletableDeferred<List<Source>>? = null, lateScope: CoroutineScope = scope,
                  outcomes: MutableMap<String, Outcome>? = null): List<Deferred<List<Source>>> =
        names().map { n ->
            val later = if (n == MAPPLE && late != null) MappleResolver.Later(lateScope) { r -> late.complete(listOfNotNull(r?.let { toSource(it, codecs) })) } else null
            val out = Outcome().also { outcomes?.put(n, it) }
            // Off the caller's thread: Play passes viewModelScope (Main), and a resolver's CPU work
            // (HubCloud v2 proof of work, page JSON, regex) there froze the TV's loader. The prewarm
            // already runs this same resolveAll on IO, so the state it touches is thread-safe.
            scope.async(out + kotlinx.coroutines.Dispatchers.Default) { resolveAll(n, type, id, season, episode, codecs, preferred, title = title, originalLang = originalLang, later = later) }
        }.also { if (late != null && MAPPLE !in names()) late.complete(emptyList()) }

    /**
     * One provider's rows. Kept rows (StreamCache, 30 min) answer first with no request;
     * then a details-page prewarm job; else a resolve, whose rows are kept. `fresh`
     * (a row failed in playback) drops the kept rows and resolves once more.
     */
    suspend fun resolveAll(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String = PREFERRED_DEFAULT, fresh: Boolean = false, title: String? = null, originalLang: String? = null,
                           later: MappleResolver.Later? = null): List<Source> =
        // 1.2.110 gap 1: rows kept or fresh carry a MultiMovies header plan that landed before they return (FileTags.applyPlan).
        resolveAllUnplanned(name, type, id, season, episode, codecs, preferred, fresh, title, originalLang, later).map(FileTags::applyPlan)

    private suspend fun resolveAllUnplanned(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String, fresh: Boolean, title: String?, originalLang: String?,
                           later: MappleResolver.Later?): List<Source> {
        if (kotlin.coroutines.coroutineContext[ResolveLeaseContext] != null) {
            val lease=kotlin.coroutines.coroutineContext[ResolveLeaseContext]!!.value
            val rows=resolveAllLeased(name,type,id,season,episode,codecs,preferred,fresh,title,originalLang,later)
            return rows.takeIf { config.isCurrent(lease) }.orEmpty()
        }
        if (kotlin.coroutines.coroutineContext[Prewarming] == null) {
            config.refreshIfDueAsync()
            val hasCache=cache?.hasDevice(StreamCache.key(type,id,season,episode),name,preferred) == true
            val hasWarm=warm.containsKey("${warmTitle(type,id,season,episode,preferred)}|$name")
            if (!hasCache && !hasWarm) config.get()
        }
        for (attempt in 0..1) {
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            val lease=config.lease(name)
            if (!lease.cfg.enabled(name)) return emptyList()
            observeConfig(lease)
            val rows=try { withContext(ResolveLeaseContext(config, lease)) {
                resolveAllLeased(name,type,id,season,episode,codecs,preferred,fresh || attempt > 0,title,originalLang,later)
            } } catch (obsolete: ObsoleteConfiguration) { kotlinx.coroutines.currentCoroutineContext().ensureActive(); continue }
            if (config.isCurrent(lease)) return rows
        }
        return emptyList()
    }

    private suspend fun resolveAllLeased(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String = PREFERRED_DEFAULT, fresh: Boolean = false, title: String? = null, originalLang: String? = null,
                           later: MappleResolver.Later? = null): List<Source> {
        val lease = kotlin.coroutines.coroutineContext[ResolveLeaseContext]?.value ?: config.lease(name)
        if (!lease.cfg.enabled(name)) return emptyList()
        val c = cache ?: return resolveAllNow(name, type, id, season, episode, codecs, preferred, fresh, title, originalLang, later)
        val key = StreamCache.key(type, id, season, episode)
        // An edited engine record: rows kept from the old record are dropped, not shown (brief, engine 2 fixes).
        if (!fresh && engineRecord(name) != null && c.device(key, name, preferred) != null && c.deviceFingerprint(key, name, preferred) != lease.fingerprint) {
            android.util.Log.i("Chitram", "[cache] $name $type/$id record edited: kept rows dropped")
            c.evictDevice(key, name)
        }
        // Gap 10.5: a fresh resolve keeps the old rows until its own answer is known.
        if (!fresh) c.device(key, name, preferred)?.let { rows ->
            // mapple's late preferred-language row is kept in the same slot: nothing more comes.
            later?.deliver(null)
            val changed = c.deviceFingerprint(key,name,preferred) != lease.fingerprint
            val partial = changed || c.devicePartial(key, name, preferred)
            android.util.Log.i("Chitram", "[cache] $name $type/$id hit: ${rows.size} row(s), 0 requests${if (partial) ", partial" else ""}")
            if (partial) refreshPartial(c, key, name, type, id, season, episode, codecs, preferred, title, originalLang)
            // A MultiMovies header read that landed after these rows were kept: resolveAll applies it (FileTags.applyPlan).
            return if (changed) rows.map { it.copy(incomplete=true) } else rows
        }
        if (later == null) {
            val out = kotlin.coroutines.coroutineContext[Outcome] ?: Outcome()
            return withContext(out) { resolveAllNow(name, type, id, season, episode, codecs, preferred, fresh, title, originalLang, null) }.also { keep(c, key, name, preferred, it, fresh, out, lease) }
        }
        // mapple: keep its first rows and the late row together, once the late outcome is known,
        // so a kept slot never lacks the preferred-language row a live resolve would add.
        val first = kotlinx.coroutines.CompletableDeferred<List<Source>>()
        val lateRow = kotlinx.coroutines.CompletableDeferred<Source?>()
        val tap = MappleResolver.Later(CoroutineScope(later.scope.coroutineContext + ResolveLeaseContext(config, lease))) { r -> val active=r?.takeIf { config.isCurrent(lease) }; lateRow.complete(active?.let { toSource(it, codecs) }); later.deliver(active) }
        val out = kotlin.coroutines.coroutineContext[Outcome] ?: Outcome()
        later.scope.launch {
            val rows = first.await()
            val extra = if (tap.handedOff) lateRow.await() else null
            keep(c, key, name, preferred, rows + listOfNotNull(extra), fresh, out, lease)
        }
        return try {
            withContext(out) { resolveAllNow(name, type, id, season, episode, codecs, preferred, fresh, title, originalLang, tap) }.also { first.complete(it) }
        } finally {
            later.handedOff = tap.handedOff
            first.complete(emptyList())
        }
    }

    /**
     * Keeps a resolve's rows. Rows replace the kept ones. Gap 10.5: a fresh resolve
     * that failed (network, budget, offline) keeps the old rows; a clean empty
     * answer drops them (the provider no longer has the title).
     */
    private fun keep(c: StreamCache, key: String, name: String, preferred: String, rows: List<Source>, fresh: Boolean, out: Outcome, lease: ResolveConfigStore.Lease) {
        config.ifCurrent(lease) {
            if (rows.isNotEmpty()) { if (fresh) c.evictDevice(key, name); c.putDevice(key, name, preferred, rows, lease.fingerprint) }
            else if (fresh) {
                if (out.failed || offline()) android.util.Log.i("Chitram", "[refresh] $name $key failed: kept rows stay")
                else c.evictDevice(key,name)
            }
        }
    }

    private suspend fun resolveAllNow(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String, fresh: Boolean, title: String?, originalLang: String?,
                                      later: MappleResolver.Later?): List<Source> {
        // Play after a details-page prewarm: continue from that work, never a second fetch.
        if (!fresh && kotlin.coroutines.coroutineContext[Prewarming] == null) claimWarm(name, type, id, season, episode, preferred)?.let { w -> return awaitWarm(name, w, later) }
        engineRecord(name)?.let { return resolveEngine(it, type, id, season, episode, codecs, fresh, title, preferred) }
        if (name == MULTIMOVIES) return resolveMultiMovies(type, id, season, episode, codecs, fresh, originalLang, preferred)
        if (name == VIDRIFT) return resolveVidrift(type, id, season, episode, codecs, fresh, originalLang)
        if (name == VIDOUT || name == HUBCLOUD) return resolveTagged(name, type, id, season, episode, codecs, fresh)
        if (name == SHOWSST || name == ONETOUCH) return resolveRows(name, type, id, season, episode, codecs, fresh, title)
        if (name != NETMIRROR) return listOfNotNull(resolveOne(name, type, id, season, episode, codecs, preferred, fresh, title, later))
        val titleKey = "$type:$id:$season:$episode"
        if (!fresh && skipOpen(name, titleKey)) return emptyList()
        if (!fresh && netmirrorEmpty(titleKey)) {
            android.util.Log.i("Chitram", "on-device netmirror: $type/$id had no rows ${(now() - (netmirrorNoRows[titleKey] ?: 0)) / 1000}s ago, not asked")
            return emptyList()
        }
        var searched = false
        val prewarming = kotlin.coroutines.coroutineContext[Prewarming] != null
        val tapping = !prewarming && kotlin.coroutines.coroutineContext[UserTap] != null
        val got = guarded(name, titleKey) {
            val cfg = cfgNow().netmirror
            if (!cfg.enabled) return@guarded emptyList()
            var timedOut = true
            val completed = mutableListOf<Resolved>()
            val rows = withTimeoutOrNull(cfg.budgetMs) {
                val t = withTimeoutOrNull(TITLE_WAIT_MS) {
                    try { titleFor(type, id) } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        null
                    }
                }?.takeIf { it.first.isNotBlank() }
                    ?: title?.let { Triple(it, null, null) }
                val result = if (t == null) emptyList() else netmirror?.resolve(cfg, type, t.first, t.second, season, episode, fresh, prewarm = prewarming, tap = tapping) { completed += it }.orEmpty()
                searched = t != null && netmirror != null
                timedOut = false
                result
            }
            if (timedOut && completed.isEmpty()) throw StepException(name, 0, "budget ${cfg.budgetMs}ms spent")
            (rows ?: completed.map { it.copy(incomplete = true) }).map { toSource(it, codecs) }
        }
        // Gap 2.5: a clean "not on NetMirror" is remembered NO_ROWS_MS; rows clear the mark.
        if (got != null && got.isEmpty() && searched) netmirrorNoRows[titleKey] = now()
        else if (!got.isNullOrEmpty()) netmirrorNoRows.remove(titleKey)
        kotlin.coroutines.coroutineContext[Outcome]?.let { o -> o.note = netmirrorNote(got, o, cfgNow().netmirror) }
        return got.orEmpty()
    }

    /** Gap 2.5: NetMirror titles that answered "no rows", with when. Memory only. */
    private val netmirrorNoRows = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private fun netmirrorEmpty(titleKey: String): Boolean = netmirrorNoRows[titleKey]?.let { now() - it in 0 until NETMIRROR_NO_ROWS_MS } == true

    /** Every VidBolt source as its own row (one per language master): never only the first. */
    private suspend fun resolveMultiMovies(type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, fresh: Boolean, originalLang: String?, preferred: String = PREFERRED_DEFAULT): List<Source> {
        val m = multimovies ?: return emptyList()
        val titleKey = "$type:$id:$season:$episode"
        if (!fresh && skipOpen(MULTIMOVIES, titleKey)) return emptyList()
        val lease = kotlin.coroutines.coroutineContext[ResolveLeaseContext]?.value
        return guarded(MULTIMOVIES, titleKey) {
            var timedOut = true
            // The resolver keeps its masters inside the budget and returns what finished;
            // this outer cap is only a backstop (review I5).
            val r = withTimeoutOrNull(MULTIMOVIES_BUDGET_MS + 2_000) { m.resolveAll(type, id, season, episode, originalLang, budgetMs = MULTIMOVIES_BUDGET_MS,
                onLate = { rows -> keepLate(type, id, season, episode, preferred, rows.map { toSource(it, codecs).copy(incomplete = true) }, lease) },
                onHealed = { anchors, rows -> keepHealed(type, id, season, episode, preferred, anchors, rows.map { toSource(it, codecs) }, lease) }).also { timedOut = false } }
            if (timedOut) throw StepException(MULTIMOVIES, 0, "budget ${MULTIMOVIES_BUDGET_MS}ms spent")
            r.orEmpty().map { toSource(it, codecs) }
        }.orEmpty()
    }

    /**
     * A MultiMovies late-heal answer, kept in the StreamCache when it lands (server twin:
     * late-settled answers are cached on arrival), so the next Play has it with no
     * request. Rows stay `incomplete`: the slot stays partial and merges with the kept
     * rows (StreamCache.putDevice), never dropping one; [keepHealed] lifts the partial
     * mark once every unheard server answered. Not kept under a replaced config.
     */
    private fun keepLate(type: String, id: Long, season: Int, episode: Int, preferred: String, rows: List<Source>, lease: ResolveConfigStore.Lease?, name: String = MULTIMOVIES) {
        val c = cache ?: return
        if (rows.isEmpty()) return
        val key = StreamCache.key(type, id, season, episode)
        val put = { c.putDevice(key, name, preferred, rows, lease?.fingerprint); android.util.Log.i("Chitram", "[cache] $name $type/$id late rows kept: ${rows.size}") }
        if (lease == null) put() else config.ifCurrent(lease) { put() }
    }

    /**
     * MultiMovies "now full" (server twin: lib/mmhub/partialHeal.js + apiServer.js heal
     * handler): every server unheard at return answered 2xx later and its masters built.
     * The kept answer holding one of [anchors] loses its partial mark; its rows and its
     * expiry stay (StreamCache.healDevice). A 429, timeout, 5xx or failed master never
     * calls this, so those answers stay partial. Not applied under a replaced config.
     */
    private fun keepHealed(type: String, id: Long, season: Int, episode: Int, preferred: String, anchors: List<String>, rows: List<Source>, lease: ResolveConfigStore.Lease?, name: String = MULTIMOVIES) {
        val c = cache ?: return
        val key = StreamCache.key(type, id, season, episode)
        val heal = {
            val healed = c.healDevice(key, name, preferred, anchors.toSet(), rows, lease?.fingerprint)
            android.util.Log.i("Chitram", "[cache] $name $type/$id ${if (healed) "partial-healed: kept answer complete" else "heal not applied: no partial slot with its rows"}")
        }
        if (lease == null) heal() else config.ifCurrent(lease) { heal() }
    }

    /** Every Vidrift Orion master as its own row (one per language). */
    private suspend fun resolveVidrift(type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, fresh: Boolean, originalLang: String?): List<Source> {
        val v = vidrift ?: return emptyList()
        val titleKey = "$type:$id:$season:$episode"
        if (!fresh && skipOpen(VIDRIFT, titleKey)) return emptyList()
        return guarded(VIDRIFT, titleKey) {
            var timedOut = true
            // The resolver keeps page + masters inside the budget; this outer cap is only a backstop.
            val r = withTimeoutOrNull(VIDRIFT_BUDGET_MS + 2_000) { v.resolveAll(type, id, season, episode, originalLang, budgetMs = VIDRIFT_BUDGET_MS, cfg = cfgNow().vidrift).also { timedOut = false } }
            if (timedOut) throw StepException(VIDRIFT, 0, "budget ${VIDRIFT_BUDGET_MS}ms spent")
            r.orEmpty().map { toSource(it, codecs) }
        }.orEmpty()
    }

    /** VIDOUT / HubCloud: one tagged master each, bounded by its budget (server budgetMs). */
    private suspend fun resolveTagged(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, fresh: Boolean): List<Source> {
        val titleKey = "$type:$id:$season:$episode"
        if (!fresh && skipOpen(name, titleKey)) return emptyList()
        if (name == VIDOUT && vidout == null || name == HUBCLOUD && hubcloud == null) return emptyList()
        val cfg = cfgNow()
        if (!cfg.enabled(name)) return emptyList()
        val budget = when (name) { HUBCLOUD -> cfg.hubcloud.budgetMs; else -> cfg.vidout.budgetMs }
        return guarded(name, titleKey) {
            var timedOut = true
            val r = withTimeoutOrNull(budget + 2_000) {
                val out = if (name == HUBCLOUD) {
                    // The id only saves a redirect here: a slow lookup must not hold the title.
                    val imdb = if (type == "tv" || type == "series") null else (withTimeoutOrNull(HUBCLOUD_IMDB_WAIT_MS) {
                        try { imdbFor(type, id) } catch (error: Exception) {
                            if (error is kotlinx.coroutines.CancellationException) throw error
                            null
                        }
                    } ?: screenOf(type, id)?.imdbId)
                    hubcloud!!.resolveAll(type, id, imdb, season, episode, budgetMs = budget,
                        base = cfg.hubcloud.base, userAgent = cfg.hubcloud.userAgent, sealSecrets = cfg.hubcloud.sealSecrets)
                } else vidout!!.resolveAll(type, id, season, episode, budgetMs = budget, cfg = cfg.vidout)
                timedOut = false
                out
            }
            if (timedOut) throw StepException(name, 0, "budget ${budget}ms spent")
            r.orEmpty().map { toSource(it, codecs) }
        }.orEmpty()
    }

    /**
     * One engine record's rows (engine 1, json-source). The engine keeps its own budget and
     * step limits. "Not listed" and "wrong film" are clean empties (the breaker closes);
     * a rate limit is skipped for its Retry-After with no miss; any other failure counts.
     */
    private suspend fun resolveEngine(rec: com.chitram.app.engine.EngineRecord, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, fresh: Boolean, screenTitle: String? = null, preferred: String = PREFERRED_DEFAULT): List<Source> {
        val e = engineOn() ?: return emptyList()
        val titleKey = "$type:$id:$season:$episode"
        if (!fresh && skipOpen(rec.id, titleKey)) return emptyList()
        if (!cfgNow().enabled(rec.id)) return emptyList()
        val title = com.chitram.app.engine.EngineTitle(if (type == "movie") "movie" else "tv", id, season, episode)
        val lease = kotlin.coroutines.coroutineContext[ResolveLeaseContext]?.value
        return guarded(rec.id, titleKey) {
            // A phased record's late rows and healed answer for this call are kept as the compiled resolver's are.
            when (val r = kotlinx.coroutines.withContext(ScreenTitle(screenTitle)) { e.resolve(rec, title,
                onLate = { rows -> keepLate(type, id, season, episode, preferred, rows.map { toSource(it, codecs).copy(incomplete = true) }, lease, rec.id) },
                onHealed = { anchors, rows -> keepHealed(type, id, season, episode, preferred, anchors, rows.map { toSource(it, codecs) }, lease, rec.id) }) }) {
                // ENGINE 3: late rows (a later preferred-language row joins here, as mapple's Later does).
                // The engine's serverLabel per row (Node rowFields) goes on the row: the VM join compares services (StartRace.sameForViewer).
                is com.chitram.app.engine.EngineResult.Rows -> r.rows.mapIndexed { i, x -> toSource(x, codecs).let { s -> r.serverLabels.getOrNull(i)?.let { l -> s.copy(serverLabel = l) } ?: s } }
                is com.chitram.app.engine.EngineResult.NotListed -> emptyList()
                is com.chitram.app.engine.EngineResult.WrongFilm -> emptyList()
                is com.chitram.app.engine.EngineResult.Failed -> {
                    // ENGINE 3: repair (a record's declared repairable fields, as RepairBook does for mapple).
                    if (r.throttled) throw ProviderThrottled(rec.id, r.retryAfterMs ?: 60_000L, r.message)
                    // Wave 2 W12/W13: not here on one host, failures on the rest: not the provider's failure.
                    if (r.titleEmpty) throw TitleEmpty(rec.id, r.message).also { ex -> r.cause?.let { ex.initCause(it) } }
                    throw StepException(rec.id, r.status ?: 0, r.message).also { ex -> r.cause?.let { ex.initCause(it) } }
                }
            }
        }.orEmpty()
    }

    /**
     * showsst / OneTouchTV: every row, bounded by its budget, never throws. A
     * progressive (MP4) row stays progressive, or media3 would parse it as HLS.
     */
    private suspend fun resolveRows(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, fresh: Boolean, title: String?): List<Source> {
        val titleKey = "$type:$id:$season:$episode"
        if (!fresh && skipOpen(name, titleKey)) return emptyList()
        return guarded(name, titleKey) {
            val budget = if (name == SHOWSST) SHOWSST_BUDGET_MS else ONETOUCH_BUDGET_MS
            var timedOut = true
            val rows = withTimeoutOrNull(budget) {
                val out = if (name == SHOWSST) showsst?.resolveAll(type, id, season, episode, cfgNow().showsst).orEmpty() else {
                    val t = withTimeoutOrNull(TITLE_WAIT_MS) { runCatching { titleFor(type, id) }.getOrNull() }
                        ?.takeIf { it.first.isNotBlank() } ?: screenTriple(type, id, title)
                    val imdb = if (type == "tv") (withTimeoutOrNull(IMDB_WAIT_MS) { runCatching { imdbFor(type, id) }.getOrNull() } ?: screenOf(type, id)?.imdbId)?.takeIf { it.startsWith("tt") } else null
                    val ot = onetouch
                    if (t == null || ot == null) emptyList() else ot.resolveAll(type, id, t.first, t.second, imdb, season, episode, cfgNow().onetouchtv, tmdbIdFor).ifEmpty {
                        // Not found by the catalog title: the server searches by TMDB's title (onetouchtv.js).
                        val main = names(type, id)?.title?.takeIf { TitleMatch.normalize(it) != TitleMatch.normalize(t.first) }
                        if (main == null) emptyList() else ot.resolveAll(type, id, main, t.second, imdb, season, episode, cfgNow().onetouchtv, tmdbIdFor)
                    }
                }
                timedOut = false
                out
            }
            if (timedOut) throw StepException(name, 0, "budget ${budget}ms spent")
            rows.orEmpty().map { toSource(it.resolved, codecs).copy(progressive = it.progressive, quality = it.quality) }
        }.orEmpty()
    }

    /** The title on screen for one engine run: what the compiled resolvers search by when [titleFor] has nothing. */
    private class ScreenTitle(val title: String?) : kotlin.coroutines.AbstractCoroutineContextElement(ScreenTitle) {
        companion object Key : kotlin.coroutines.CoroutineContext.Key<ScreenTitle>
    }

    /**
     * Title, year and original title for an engine run, as the compiled catalogue resolvers get them:
     * [titleFor] (our host, else TMDB direct) within TITLE_WAIT_MS, else the title on screen with the year
     * and original title the screen holds ([noteTitleFacts]; null when it holds none). Null when no title is known.
     */
    internal suspend fun titleOrScreen(type: String, id: Long): Triple<String, Int?, String?>? =
        withTimeoutOrNull(TITLE_WAIT_MS) {
            try { titleFor(type, id) } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                null
            }
        }?.takeIf { it.first.isNotBlank() }
            ?: screenTriple(type, id, kotlin.coroutines.coroutineContext[ScreenTitle]?.title)

    /** The title on screen with the year and original title the screen holds; null without a title. */
    private fun screenTriple(type: String, id: Long, title: String?): Triple<String, Int?, String?>? {
        val t = title?.takeIf { it.isNotBlank() } ?: return null
        val f = screenOf(type, id)
        return Triple(t, f?.year, f?.originalTitle?.takeIf { it.isNotBlank() })
    }

    /** Engine imdb id: [imdbFor] (device cache, our host, TMDB direct), else the id the screen holds. */
    private suspend fun imdbOrScreen(type: String, id: Long): String? {
        val got = try { imdbFor(type, id) } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            null
        }
        return got?.takeIf { it.isNotBlank() } ?: screenOf(type, id)?.imdbId
    }

    /**
     * Title facts the screen already holds (the details page's /full answer, from our host or its disk cache):
     * used only when our host and TMDB give none, so a same-name film is told apart by year, original title,
     * runtime, countries and language the way the server engine does. Never guessed: a fact the screen lacks stays null.
     */
    data class ScreenFacts(
        val year: Int? = null,
        val originalTitle: String? = null,
        val runtimeMin: Int? = null,
        val countries: List<String> = emptyList(),
        val originalLang: String? = null,
        val imdbId: String? = null,
    )

    private val screenFacts = java.util.concurrent.ConcurrentHashMap<String, ScreenFacts>()
    private fun screenKey(type: String, id: Long) = "${if (type == "tv") "tv" else "movie"}:$id"
    private fun screenOf(type: String, id: Long): ScreenFacts? = screenFacts[screenKey(type, id)]

    /** Notes the facts the screen holds for a title (details page, player start). Null forgets them. */
    fun noteTitleFacts(type: String, id: Long, facts: ScreenFacts?) {
        val k = screenKey(type, id)
        if (facts == null) { screenFacts.remove(k); return }
        if (screenFacts.size >= RUNTIMES_MAX) screenFacts.clear()
        screenFacts[k] = facts
    }

    /**
     * Title facts for a catalogue source, as the compiled catalogue resolver gets them: [titleOrScreen]
     * (our host, else TMDB direct, else the title on screen), [wantFor] for films, [names] when the title
     * finds no row. Null when no title is known.
     */
    private suspend fun catalogueFacts(type: String, id: Long): com.chitram.app.engine.TitleFacts? {
        val t = titleOrScreen(type, id) ?: return null
        val want = if (type == "tv") null else runCatching { wantFor(type, id) }.getOrNull() ?: screenWant(type, id)
        return com.chitram.app.engine.TitleFacts(t.first, t.second, listOfNotNull(t.third), want) { names(type, id) }
    }

    /** Castle's same-title facts from the screen: null when it holds none of runtime, countries or language. */
    private fun screenWant(type: String, id: Long): FilmIdentity.Want? {
        val f = screenOf(type, id) ?: return null
        if (f.runtimeMin == null && f.countries.isEmpty() && f.originalLang.isNullOrBlank()) return null
        return FilmIdentity.Want(f.runtimeMin?.takeIf { it > 0 }, f.countries, f.originalLang?.takeIf { it.isNotBlank() })
    }

    /** [namesFor] capped at [NAMES_WAIT_MS]; null on a failure or no answer. */
    private suspend fun names(type: String, id: Long): TmdbNames? = withTimeoutOrNull(NAMES_WAIT_MS) {
        try { namesFor(type, id) } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            null
        }
    }

    /** TMDB runtimes (minutes) by title key, noted by the player and the details page. */
    private val runtimes = java.util.concurrent.ConcurrentHashMap<String, Int>()

    /**
     * The title's TMDB runtime for mapple's bumper check (MappleResolver.shortVod).
     * null or 0 forgets it: mapple then accepts any non-empty playlist, as before.
     */
    fun noteRuntime(type: String, id: Long, season: Int, episode: Int, runtimeMin: Int?) {
        val k = "$type:$id:$season:$episode"
        if (runtimeMin == null || runtimeMin <= 0) { runtimes.remove(k); return }
        if (runtimes.size >= RUNTIMES_MAX) runtimes.clear()
        runtimes[k] = runtimeMin
    }

    private fun runtimeOf(type: String, id: Long, season: Int, episode: Int): Int? = runtimes["$type:$id:$season:$episode"]

    /**
     * One provider, bounded by its budget, never throws. `fresh` = recovery after a
     * playback error: a new mapple session, a new vaplayer token for the current IP.
     */
    suspend fun resolveOne(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String = PREFERRED_DEFAULT, fresh: Boolean = false, title: String? = null,
                           later: MappleResolver.Later? = null): Source? =
        try { resolveOneNow(name, type, id, season, episode, codecs, preferred, fresh, title, later) }
        // No background search live (skipped, failed, Telugu first, cancelled): nothing more will come.
        finally { if (later != null && !later.handedOff) later.deliver(null) }

    private suspend fun resolveOneNow(name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String, fresh: Boolean, title: String?, later: MappleResolver.Later?): Source? {
        if (name == NETMIRROR || name == MULTIMOVIES || name == SHOWSST || name == ONETOUCH || name == VIDRIFT || name == VIDOUT || name == HUBCLOUD || engineRecord(name) != null) return com.chitram.app.data.Ranking.rank(resolveAll(name, type, id, season, episode, codecs, preferred, fresh, title), preferred).firstOrNull()
        val titleKey = "$type:$id:$season:$episode"
        if (!fresh && skipOpen(name, titleKey)) return null
        var repair: RepairBook.Repair? = null
        return guarded(name, titleKey) {
            val all = cfgNow()
            when (name) {
                MAPPLE -> {
                    // A local path repair over the served paths (read from memory; spec 2.7, 2.8).
                    val served = all.mapple
                    repair = repairs?.active(MAPPLE, MappleResolver.pathValues(served), served.bases.firstOrNull(), all.deviceRepair)
                    val cfg = repair?.let { MappleResolver.withPaths(served, it.fields) } ?: served
                    if (!cfg.enabled) return@guarded null
                    // The late Telugu row is built off this path: it carries the repair id too.
                    later?.repairId = repair?.id
                    var timedOut = true
                    val r = withTimeoutOrNull(cfg.budgetMs) {
                        mapple.resolve(cfg, type, id, season, episode, preferred, fresh, later, runtimeOf(type, id, season, episode)).also { timedOut = false }
                    }
                    if (timedOut) throw StepException(name, 0, "budget ${cfg.budgetMs}ms spent")
                    r
                }
                CASTLE -> {
                    val c = castle ?: return@guarded null
                    var timedOut = true
                    val r = withTimeoutOrNull(CASTLE_BUDGET_MS) {
                        // The catalog title (with year) when it answers quickly; else the title on screen.
                        val t = withTimeoutOrNull(TITLE_WAIT_MS) { runCatching { titleFor(type, id) }.getOrNull() }
                            ?.takeIf { it.first.isNotBlank() } ?: title?.let { Triple(it, null, null) }
                        val want = if (t == null || type == "tv") null else runCatching { wantFor(type, id) }.getOrNull()
                        val out = if (t == null) null else c.resolve(type, t.first, t.second, season, episode, preferred, listOfNotNull(t.third), want, names = { names(type, id) })
                        timedOut = false
                        out
                    }
                    if (timedOut) throw StepException(name, 0, "budget ${CASTLE_BUDGET_MS}ms spent")
                    r
                }
                else -> {
                    val served = all.vaplayer
                    repair = repairs?.active(VAPLAYER, mapOf("vaSrcPath" to served.vaSrcPath, "generatePath" to served.generatePath), served.wrapperBases.firstOrNull(), all.deviceRepair)
                    val cfg = repair?.let { r -> served.copy(vaSrcPath = r.fields["vaSrcPath"] ?: served.vaSrcPath, generatePath = r.fields["generatePath"] ?: served.generatePath) } ?: served
                    if (!cfg.enabled) return@guarded null
                    var timedOut = true
                    val r = withTimeoutOrNull(cfg.budgetMs) {
                        val imdb = (withTimeoutOrNull(IMDB_WAIT_MS) { imdbFor(type, id) } ?: screenOf(type, id)?.imdbId)?.takeIf { Regex("^tt\\d{6,}$").matches(it) }
                        val out = if (imdb == null) null else vaplayer.resolve(cfg, imdb, type, season, episode)
                        timedOut = false
                        out
                    }
                    if (timedOut) throw StepException(name, 0, "budget ${cfg.budgetMs}ms spent")
                    r
                }
            }
        }?.let { r ->
            // Rows from a repaired resolve carry the repair id: a confirmed play proves it (spec 2.5).
            repair?.let { repairs?.resolvedOk(name) }
            toSource(r, codecs).copy(repairId = repair?.id)
        }
    }

    // ---- prewarm (prewarm.md) -------------------------------------------------

    /** Marks a prewarm resolve: config from cache only, so it sends nothing to the VM. */
    private class Prewarming : kotlin.coroutines.AbstractCoroutineContextElement(Prewarming) {
        companion object Key : kotlin.coroutines.CoroutineContext.Key<Prewarming>
    }

    /**
     * What a resolve ended with, set by [guarded]: a failure, and whether it was
     * the network (no route, DNS, refused, or the device offline). Gap X2: a
     * finished prewarm job that failed is not reused by Play.
     */
    internal class Outcome : kotlin.coroutines.AbstractCoroutineContextElement(Outcome) {
        companion object Key : kotlin.coroutines.CoroutineContext.Key<Outcome>
        @Volatile var failed = false
        @Volatile var network = false
        /** The provider held itself back (cooldown, budget share): a prewarm job that did this is never reused. */
        @Volatile var skipped = false
        /** Why the provider gave no rows, in words for the Check row (1.2.67: every provider); null with rows or a clean empty. */
        @Volatile var note: String? = null
        /** The provider's page changed shape ([ShapeDrift]): for the event reporter; null otherwise. */
        @Volatile var drift: ShapeDrift? = null
        /** Spec 3.2 `fail` (step, code, class) of the failure; null with rows or a clean empty. */
        @Volatile var fail: RepairTrigger.Fail? = null
    }

    /** Config for a resolve: a prewarm never fetches it (the fetch goes to the VM). */
    private suspend fun cfgNow(): ResolveConfig = kotlin.coroutines.coroutineContext[ResolveLeaseContext]?.value?.cfg
        ?: if (kotlin.coroutines.coroutineContext[Prewarming] != null) config.current() else config.get()

    /** One provider's prewarm: its rows, plus mapple's background preferred-language row. */
    private class Warm(val at: Long, val rows: Deferred<List<Source>>, val late: kotlinx.coroutines.CompletableDeferred<Resolved?>?, val outcome: Outcome = Outcome(), val fingerprint: String? = null)
    private val warm = java.util.concurrent.ConcurrentHashMap<String, Warm>()
    private val warmScope = CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
    /** NetMirror titles prewarmed, with when: never again inside PREWARM_TTL_MS or NetMirror's cooldown (gap 13.9). */
    private val netmirrorWarmed = java.util.concurrent.ConcurrentHashMap<String, Long>()

    private fun warmTitle(type: String, id: Long, season: Int, episode: Int, preferred: String) = "$type:$id:$season:$episode:${preferred.lowercase()}"

    /** Providers a prewarm starts: config `prewarm` true and a resolver on this device. */
    fun prewarmNames(): List<String> {
        val cfg = config.current()
        val names = names().filter { it in cfg.prewarm && cfg.enabled(it) }
        val line = prewarmLine(names, if (cfg.prewarmExplicit) config.source() else ResolveConfigStore.FROM_BUILTIN)
        if (prewarmLogged.getAndSet(line) != line) android.util.Log.i("Chitram", line)
        return names
    }
    /** The last `prewarm: providers=` line logged: printed once, again only when it changes. */
    private val prewarmLogged = java.util.concurrent.atomic.AtomicReference<String?>(null)

    /**
     * Details page opened: start the on-device resolve of every prewarm provider for
     * the title Play would open, in parallel, off the main thread, and keep each
     * job for PREWARM_TTL_MS. Play's [resolveAll] then awaits the job instead of
     * fetching again. Never calls the VM (config from cache, catalog from Vercel).
     * Each provider keeps its own budget and breaker; one slow or failing provider
     * never delays another. Another title's unclaimed jobs are cancelled: one
     * title is prewarmed at a time, so at most one NetMirror prewarm is in flight.
     */
    fun prewarm(type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String = PREFERRED_DEFAULT, title: String? = null, originalLang: String? = null,
                first: String? = null): List<String> {
        val t = warmTitle(type, id, season, episode, preferred)
        val at = now()
        warm.entries.removeIf { (k, w) ->
            (!k.startsWith("$t|") || at - w.at > PREWARM_TTL_MS).also { drop -> if (drop) { w.rows.cancel(); w.late?.cancel() } }
        }
        // Gap 13.10: no network, nothing to warm; no request, no breaker count.
        if (offline()) { android.util.Log.i("Chitram", "prewarm: $type/$id offline, skipped"); return emptyList() }
        val nmCfg = config.current().netmirror
        val nmGuardMs = maxOf(PREWARM_TTL_MS, nmCfg.cooldownMs)
        netmirrorWarmed.entries.removeIf { at - it.value !in 0 until nmGuardMs }
        val started = mutableListOf<String>()
        val kept = mutableListOf<String>()
        val jobs = mutableListOf<Deferred<List<Source>>>()
        // The title's last provider (LastProviderStore) starts first.
        val lead = nameFor(first)
        for (n in prewarmNames().let { all -> if (lead != null && lead in all) listOf(lead) + (all - lead) else all }) {
            val lease=config.lease(n)
            observeConfig(lease)
            val k = "$t|$n"
            // Rows kept from an earlier resolve: nothing to warm, 0 requests.
            if (cache?.hasDevice(StreamCache.key(type, id, season, episode), n, preferred) == true && cache.deviceFingerprint(StreamCache.key(type,id,season,episode),n,preferred) == lease.fingerprint) { kept += n; continue }
            if (warm.containsKey(k)) continue
            // Breaker open: the provider is paused for Play too; nothing to warm.
            if (isOpen(n)) { android.util.Log.i("Chitram", "[breaker] skip $n $type:$id:$season:$episode: open, prewarm not started"); continue }
            if (n == NETMIRROR) {
                // Gap 2.5: NetMirror said "no rows" for this title a short while ago.
                if (netmirrorEmpty("$type:$id:$season:$episode")) continue
                // Gap 13.9: the prewarm share of the window budget is spent; Play keeps the rest.
                if (netmirror?.prewarmShareSpent(nmCfg) == true) { android.util.Log.i("Chitram", "prewarm: netmirror $type/$id skipped, prewarm share of the request budget spent"); continue }
                if (netmirrorWarmed.putIfAbsent("$type:$id:$season:$episode", at) != null) continue
            }
            val late = if (n == MAPPLE) kotlinx.coroutines.CompletableDeferred<Resolved?>() else null
            val later = late?.let { l -> MappleResolver.Later(warmScope) { r -> l.complete(r) } }
            val outcome = Outcome()
            val job = warmScope.async(Prewarming() + outcome + ResolveLeaseContext(config, lease), start = kotlinx.coroutines.CoroutineStart.LAZY) {
                val t0 = now()
                try {
                    resolveAll(n, type, id, season, episode, codecs, preferred, fresh = false, title = title, originalLang = originalLang, later = later).also { rows ->
                        if (n == NETMIRROR) android.util.Log.i("Chitram", "prewarm: netmirror $type/$id result=${if (rows.isNotEmpty()) "rows" else if (netmirror?.throttled == true) "throttled" else "error"} ms=${now() - t0} rows=${rows.size}")
                    }
                } catch (e: kotlinx.coroutines.CancellationException) {
                    if (n == NETMIRROR) android.util.Log.i("Chitram", "prewarm: netmirror $type/$id result=cancelled ms=${now() - t0} rows=0")
                    throw e
                } finally {
                    // No background search live (none, or cancelled first): nothing more comes.
                    if (later != null && !later.handedOff) late?.complete(null)
                }
            }
            warm[k] = Warm(at, job, late, outcome, lease.fingerprint)
            job.start()
            jobs += job
            started += n
        }
        if (started.isNotEmpty() || kept.isNotEmpty()) warmTop(type, id, season, episode, preferred, jobs)
        if (kept.isNotEmpty()) android.util.Log.i("Chitram", "prewarm: $type/$id s$season e$episode kept rows, skipped ${kept.joinToString(",")}")
        if (started.isNotEmpty()) android.util.Log.i("Chitram", "prewarm: $type/$id s$season e$episode started ${started.joinToString(",")}")
        return started
    }

    /**
     * Providers with a fresh prewarm job for this Play, not yet taken, in launch order.
     * Play continues each of them so its rows join the first list at once.
     */
    fun prewarmedNames(type: String, id: Long, season: Int, episode: Int, preferred: String): List<String> =
        warmSplit(type, id, season, episode, preferred).let { (kept, jobs) -> names().filter { it in kept || it in jobs } }

    /**
     * [prewarmedNames] in two parts, each in launch order: providers whose rows are
     * kept (StreamCache, 0 requests), and providers with a live prewarm job.
     */
    fun warmSplit(type: String, id: Long, season: Int, episode: Int, preferred: String): Pair<List<String>, List<String>> {
        val t = warmTitle(type, id, season, episode, preferred)
        val at = now()
        val key = StreamCache.key(type, id, season, episode)
        val all = names()
        val kept = all.filter { n -> cache?.hasDevice(key, n, preferred) == true }
        val jobs = all.filter { n -> n !in kept && warm["$t|$n"]?.let { at - it.at <= PREWARM_TTL_MS && !it.rows.isCancelled } == true }
        return kept to jobs
    }

    /**
     * A row failed in playback: drop the kept rows it came from, so the next resolve
     * (this play's one re-resolve, or the next Play) fetches fresh. A device row drops
     * its provider's rows; a VM row drops the kept VM answers.
     */
    fun dropKept(type: String, id: Long, season: Int, episode: Int, row: Source, persist: ((() -> Unit) -> Unit)? = null) {
        val c = cache ?: return
        val key = StreamCache.key(type, id, season, episode)
        val n = row.onDevice?.let(::nameFor)
        if (n != null) c.evictDevice(key, n, persist) else if (row.onDevice == null) c.evictVm(key, persist) else return
        dropPlaylists(listOfNotNull(row.url, row.directUrl, row.proxyUrl))
        android.util.Log.i("Chitram", "[cache] ${row.provider} $type/$id failed in playback: kept ${n ?: "vm"} rows dropped")
    }

    /**
     * "Refresh sources": forget everything kept for this title and episode, so no
     * stored row and no prewarm job answers the next resolve. Returns the urls
     * that were kept (the refresh compares the new answer against them).
     */
    fun forgetTitle(type: String, id: Long, season: Int, episode: Int): Set<String> {
        val key = StreamCache.key(type, id, season, episode)
        // Gap 10.5: the kept rows stay until a provider's new answer replaces them
        // (resolveAll fresh); a failed refresh keeps them.
        val kept = cache?.urls(key).orEmpty()
        val prefix = "$type:$id:$season:$episode:"
        warm.entries.removeIf { (k, w) -> k.startsWith(prefix).also { if (it) { w.rows.cancel(); w.late?.cancel() } } }
        netmirrorNoRows.remove("$type:$id:$season:$episode")
        android.util.Log.i("Chitram", "[refresh] $type/$id s$season e$episode: ${kept.size} kept url(s) stay until new rows come, prewarm jobs dropped")
        return kept
    }

    /** A refresh answered: drop the playlists of kept urls the new answer no longer has. */
    fun dropOldPlaylists(kept: Set<String>, fresh: Set<String>) = dropPlaylists(kept - fresh)

    /**
     * "Refresh sources": every provider in [names] resolves anew, in parallel
     * (fresh: no kept rows, no prewarm job, no NetMirror answer memo; its session
     * token and single-flight lock stay). mapple's preferred-language row is
     * awaited too, so the Telugu row a Play would add is in the answer. Each
     * provider's count goes to [onProvider] as it lands. The rows are kept again
     * (StreamCache) by [resolveAll].
     */
    suspend fun refreshAll(names: List<String>, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport, preferred: String = PREFERRED_DEFAULT, title: String? = null, originalLang: String? = null,
                           onProvider: (String, Int) -> Unit = { _, _ -> }): List<Source> = kotlinx.coroutines.coroutineScope {
        val late = kotlinx.coroutines.CompletableDeferred<List<Source>>()
        // mapple's background search lives here; cancelled once the wait below ends.
        val bg = kotlinx.coroutines.SupervisorJob(coroutineContext[kotlinx.coroutines.Job])
        val lateScope = CoroutineScope(coroutineContext + bg + kotlinx.coroutines.Dispatchers.Default)
        val jobs = names.map { n ->
            val later = if (n == MAPPLE) MappleResolver.Later(lateScope) { r -> late.complete(listOfNotNull(r?.let { toSource(it, codecs) })) } else null
            // Off the caller's thread, as in launchAll: a refresh starts from viewModelScope (Main).
            async(UserTap() + kotlinx.coroutines.Dispatchers.Default) {
                val rows = resolveAll(n, type, id, season, episode, codecs, preferred, fresh = true, title = title, originalLang = originalLang, later = later)
                if (later != null && !later.handedOff) late.complete(emptyList())
                onProvider(n, rows.size)
                rows
            }
        }
        if (MAPPLE !in names) late.complete(emptyList())
        val rows = jobs.flatMap { it.await() }
        val lateRows = withTimeoutOrNull(REFRESH_LATE_WAIT_MS) { late.await() }
        // Done: let the cache write of mapple's slot finish. Timed out: stop the search.
        if (lateRows == null) bg.cancel() else bg.complete()
        val extra = lateRows.orEmpty().filter { e -> rows.none { it.url == e.url } }
        if (extra.isNotEmpty()) onProvider(MAPPLE, extra.size + rows.count { nameFor(it.onDevice) == MAPPLE })
        rows + extra
    }

    private fun dropPlaylists(urls: Collection<String>) {
        val p = playlists ?: return
        val n = urls.sumOf { p.evict(it) }
        if (n > 0) android.util.Log.i("Chitram", "[playlist] $n kept playlist(s) dropped with their rows")
    }

    /**
     * After the prewarm: the rows it kept or resolved, ranked as Play ranks the
     * device rows; the first one's playlists are fetched into memory. VM urls are
     * skipped (the prewarm never loads the VM).
     */
    private fun warmTop(type: String, id: Long, season: Int, episode: Int, preferred: String, jobs: List<Deferred<List<Source>>>) {
        val warmUp = warmPlaylists ?: return
        // Gap 3.8 (owner rule: cut data on browse): rows only on mobile data, no playlists.
        if (metered()) { android.util.Log.i("Chitram", "[playlist] warm skipped: metered network"); return }
        val key = StreamCache.key(type, id, season, episode)
        warmScope.launch(Prewarming()) {
            val fresh = jobs.flatMap { j -> runCatching { j.await() }.getOrDefault(emptyList()) }
            val kept = names().flatMap { n -> cache?.device(key, n, preferred).orEmpty() }
            val top = com.chitram.app.data.Ranking.rank((fresh + kept).distinctBy { it.url }.filter { !it.unsupported }, preferred).firstOrNull() ?: return@launch
            runCatching { warmUp(top, preferred) }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                android.util.Log.i("Chitram", "[playlist] warm ${top.provider} failed: ${it.javaClass.simpleName}")
            }
        }
    }

    /** Unclaimed prewarm jobs (tests). */
    internal fun partialRefreshJobs(): List<kotlinx.coroutines.Job> = partialJobs.values.filter { it.isActive }
    private val partialJobs = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.Job>()

    /**
     * 1.2.52: Play got a partial answer's kept rows. Ask the provider again in the
     * background, as a prewarm (NetMirror: its half of the request budget only), so a
     * complete answer replaces them; a failed or partial one keeps every kept row.
     * Skipped offline, with the breaker open, or once NetMirror's prewarm share is spent.
     * One refresh per title and provider at a time. Never delays the caller.
     */
    private fun refreshPartial(c: StreamCache, key: String, name: String, type: String, id: Long, season: Int, episode: Int, codecs: CodecSupport,
                               preferred: String, title: String?, originalLang: String?) {
        val why = when {
            offline() -> "offline"
            isOpen(name) -> "breaker open"
            name == NETMIRROR && netmirror?.prewarmShareSpent(config.current().netmirror) == true -> "prewarm share of the request budget spent"
            name == NETMIRROR && netmirrorEmpty("$type:$id:$season:$episode") -> "no rows lately"
            else -> null
        }
        if (why != null) { android.util.Log.i("Chitram", "[cache] $name $type/$id partial: no refresh, $why"); return }
        val lease=config.lease(name)
        if (!lease.cfg.enabled(name)) return
        val k = "$key|$name|${preferred.lowercase()}"
        if (partialJobs[k]?.isActive == true) return
        partialJobs[k] = warmScope.launch(Prewarming() + ResolveLeaseContext(config, lease)) {
            val out = Outcome()
            val rows = try {
                withContext(out) { resolveAllNow(name, type, id, season, episode, codecs, preferred, false, title, originalLang, null) }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                emptyList()
            }
            keep(c, key, name, preferred, rows, fresh = false, out = out, lease = lease)
            android.util.Log.i("Chitram", "[cache] $name $type/$id partial refresh: ${rows.size} row(s), complete=${rows.isNotEmpty() && rows.none { it.incomplete }}")
        }.also { j -> j.invokeOnCompletion { partialJobs.remove(k, j) } }
    }
    internal fun prewarmJobs(): List<Deferred<List<Source>>> = warm.values.map { it.rows }

    /** Details page left: cancel this title's prewarm jobs Play has not taken. */
    fun cancelPrewarm(type: String, id: Long) {
        warm.entries.removeIf { (k, w) -> k.startsWith("$type:$id:").also { if (it) { w.rows.cancel(); w.late?.cancel() } } }
    }

    /** Takes this provider's prewarm job for this title, once; null when none is fresh. */
    private fun claimWarm(name: String, type: String, id: Long, season: Int, episode: Int, preferred: String): Warm? {
        val w = warm.remove("${warmTitle(type, id, season, episode, preferred)}|$name") ?: return null
        if (now() - w.at > PREWARM_TTL_MS || w.rows.isCancelled) { w.rows.cancel(); w.late?.cancel(); return null }
        if (unusable(name, w)) {
            w.late?.cancel()
            android.util.Log.i("Chitram", "prewarm: $name $type/$id job ended with 0 rows (${if (w.outcome.network) "network" else if (w.outcome.skipped) "skipped" else if (w.outcome.failed) "failed" else "empty"}), resolving again")
            return null
        }
        android.util.Log.i("Chitram", "prewarm: $name $type/$id reused (age ${now() - w.at}ms, ${if (w.rows.isCompleted) "done" else "in flight"})")
        return w
    }

    /**
     * Gap X2: a finished prewarm job with 0 rows is not reused when it failed on
     * the network (or offline), for every provider; nor when it was empty or
     * failed, for every provider but NetMirror. A NetMirror upstream failure is
     * reused (fewest NetMirror requests); its clean empty is the no-rows mark.
     */
    private fun unusable(name: String, w: Warm): Boolean {
        if (!w.rows.isCompleted || w.rows.isCancelled) return false
        val rows = runCatching { w.rows.getCompleted() }.getOrNull()
        if (!rows.isNullOrEmpty()) return false
        if (w.outcome.network) return true
        // A prewarm that stopped on its own share or a cooldown asked nothing: Play asks with its own budget.
        if (w.outcome.skipped) return true
        return name != NETMIRROR
    }

    /** Play's rows from a prewarm job; mapple's late row goes through Play's own [later], as a list entry only. */
    private suspend fun awaitWarm(name: String, w: Warm, later: MappleResolver.Later?): List<Source> {
        if (later != null) {
            val l = w.late
            if (l == null) later.deliver(null) else {
                later.handedOff = true
                l.invokeOnCompletion { cause -> later.deliver(if (cause == null) l.getCompleted() else null) }
            }
        }
        return try { w.rows.await() } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) {
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                if (!w.rows.isCancelled) throw e
            }
            android.util.Log.i("Chitram", "prewarm: $name job ended without rows: ${e.javaClass.simpleName}")
            emptyList()
        }.also { kotlin.coroutines.coroutineContext[Outcome]?.takeIf { it !== w.outcome }?.let { o -> adopt(o, w.outcome) } }
    }

    /** Play continued from a prewarm job: that job's outcome (drift included) is Play's outcome. */
    private fun adopt(into: Outcome, from: Outcome) {
        if (from.failed) into.failed = true
        if (from.network) into.network = true
        if (from.skipped) into.skipped = true
        from.note?.let { into.note = it }
        from.drift?.let { into.drift = it }
    }

    private val observedConfig = java.util.concurrent.ConcurrentHashMap<String,String>()
    private fun observeConfig(lease: ResolveConfigStore.Lease) {
        val previous=observedConfig.put(lease.provider,lease.fingerprint)
        if (previous == null || previous == lease.fingerprint) return
        val name=lease.provider
        warm.entries.removeIf { (key,job) ->
            (key.endsWith("|$name") && job.fingerprint != lease.fingerprint).also { if (it) { job.rows.cancel(); job.late?.cancel() } }
        }
        partialJobs.entries.removeIf { (key,job) -> key.contains("|$name|").also { if (it) job.cancel() } }
        breakers.remove(name)
        if (name == NETMIRROR) { netmirrorWarmed.clear(); netmirrorNoRows.clear() }
    }
    init {
        config.onChange { before,after ->
            names().filter { before.fingerprint(it) != after.fingerprint(it) }.forEach { name -> observeConfig(config.lease(name)) }
        }
    }

    /** Why NetMirror gave no rows, in words for the Check row: pause, budget, upstream error, or not there. */
    private fun netmirrorNote(got: List<Source>?, out: Outcome, cfg: NetmirrorConfig): String? {
        if (!got.isNullOrEmpty()) return null
        if (got != null) return NOTE_NOT_ON_NETMIRROR
        if (out.network) return "No network"
        val nm = netmirror ?: return NOTE_UNAVAILABLE
        nm.pausedForMs().takeIf { it > 0 }?.let { return "NetMirror paused, try in ${minutes(it)} min" }
        nm.budgetSpentForMs(cfg).takeIf { it > 0 }?.let { return "Budget spent, try in ${minutes(it)} min" }
        return NOTE_UNAVAILABLE
    }
    private fun minutes(ms: Long) = ((ms + 59_999) / 60_000).coerceAtLeast(1)
    /** A short reason for the Check row: the step error's message, one line, at most 60 chars. */
    private fun reason(e: Exception): String = (e.message ?: e.javaClass.simpleName).let { m -> if (e is StepException) m.removePrefix("${e.step}: ") else m }.lineSequence().first().let { if (it.length > 60) it.take(59) + "…" else it }

    private suspend fun <T> guarded(name: String, titleKey: String, block: suspend () -> T?): T? {
        val t0 = now()
        val out = kotlin.coroutines.coroutineContext[Outcome]
        // Gap 13.10: no network: send nothing, count nothing.
        if (offline()) {
            out?.apply { failed = true; network = true; note = "No network" }
            android.util.Log.i("Chitram", "on-device $name: offline, skipped")
            return null
        }
        return try {
            block().also {
                breakers.remove(name)
                android.util.Log.i("Chitram", "on-device $name: ${if (it != null && (it as? Collection<*>)?.isEmpty() != true) "ok" else "none"} in ${now() - t0}ms${rowsSuffix(it)}")
            }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            val net = isNetwork(e)
            out?.apply { failed = true; network = network || net || offline(); note = if (network) "No network" else "${displayName(name)} failed: ${reason(e)}"; fail = RepairTrigger.failOf(e, network) }
            if (e is ShapeDriftException) {
                out?.drift = e.drift
                android.util.Log.i("Chitram", "[drift] $name ${e.drift.tmdbId} ${e.drift.host}: ${e.drift.reason} ${e.drift.fields}")
            }
            // Gap 13.10: the device went offline mid-resolve, or a prewarm hit its share: not the provider's fault.
            if (offline()) {
                android.util.Log.i("Chitram", "on-device $name failed in ${now() - t0}ms, not counted (offline): ${e.message}")
                return null
            }
            countFailure(name, titleKey, e, out, t0)
            null
        }
    }

    /**
     * A resolve failed online: count it toward [name]'s breaker, unless the provider held
     * itself back ([SelfImposedSkip]) or asked us to wait ([ProviderThrottled]: skipped for
     * its Retry-After window, no miss, server twin lib/runtime/metrics.js recordProviderThrottle).
     */
    internal fun countFailure(name: String, titleKey: String, e: Exception, out: Outcome? = null, t0: Long = now()) {
        // 1.2.54: the provider's own pause or budget (cooldown active, budget spent): nothing failed.
        if (e is SelfImposedSkip) {
            out?.apply { skipped = true; note = "${displayName(name)} held back: ${reason(e)}" }
            android.util.Log.i("Chitram", "[breaker] skip not counted: $name ${e.message}")
            return
        }
        if (e is ProviderThrottled) {
            val b = breakers.getOrPut(name) { Breaker() }
            synchronized(b) { b.throttledUntil = maxOf(b.throttledUntil, now() + e.retryAfterMs.coerceAtLeast(0)) }
            out?.apply { skipped = true; note = "${displayName(name)} rate limited, try in ${minutes(e.retryAfterMs)} min" }
            android.util.Log.i("Chitram", "[breaker] $name rate limited; skipping for ${e.retryAfterMs / 1000}s (Retry-After), not counted")
            return
        }
        val b = breakers.getOrPut(name) { Breaker() }
        synchronized(b) {
            // 1.2.67: one title failing again is one failure, not a site outage (server metrics.js lastMissTitle).
            if (b.fails > 0 && b.lastTitle == titleKey) {
                android.util.Log.i("Chitram", "[breaker] $name $titleKey failed again, not counted (${b.fails} in a row)")
                android.util.Log.i("Chitram", "on-device $name failed in ${now() - t0}ms: ${e.message}")
                return
            }
            b.lastTitle = titleKey
            b.fails++
            if (b.fails >= BREAKER_FAILS) {
                val open = (BREAKER_OPEN_MS shl (b.fails - BREAKER_FAILS).coerceAtMost(3)).coerceAtMost(BREAKER_MAX_MS)
                b.openUntil = now() + open
                android.util.Log.i("Chitram", "on-device $name: ${b.fails} failures in a row, paused ${open / 1000}s")
            }
        }
        android.util.Log.i("Chitram", "on-device $name failed in ${now() - t0}ms: ${e.message}")
    }

    companion object {
        /** The language asked for when the caller names none (the standing Telugu rule). */
        const val PREFERRED_DEFAULT = "Telugu"
        const val MAPPLE = "mapple"
        const val VAPLAYER = "vaplayer"
        private const val RUNTIMES_MAX = 256
        const val CASTLE = "castletv"
        const val MULTIMOVIES = "multimovies"
        const val NETMIRROR = "netmirror"
        const val SHOWSST = "showsst"
        const val ONETOUCH = "onetouchtv"
        const val VIDRIFT = "vidrift"
        const val VIDOUT = "vidout"
        const val HUBCLOUD = "hubcloud"
        /** Ids with a built-in resolver: an engine record never takes one of them over, but for [ENGINE_MAY_TAKE]. */
        private val BUILT_IN = setOf(MAPPLE, VAPLAYER, CASTLE, MULTIMOVIES, NETMIRROR, SHOWSST, ONETOUCH, VIDRIFT, VIDOUT, HUBCLOUD)
        /**
         * Wave 1 switch: built-in ids an engine 3 record may take over. The switch is the served
         * record: while the server sends this id as a json-source record with an engine 3 source
         * that this app finds valid, the engine runs it; otherwise (no source served, an older
         * engine, or the record skipped as invalid) the compiled resolver runs, as before.
         * Installed apps without this set keep their compiled resolver whatever is served.
         */
        private val ENGINE_MAY_TAKE = setOf(VIDOUT, VIDRIFT, HUBCLOUD, SHOWSST, ONETOUCH, CASTLE, MULTIMOVIES)

        /** The served engine record that runs [name], or null for its built-in resolver (or none served). */
        internal fun engineFor(name: String, served: List<com.chitram.app.engine.EngineRecord>): com.chitram.app.engine.EngineRecord? {
            if (name in BUILT_IN && name !in ENGINE_MAY_TAKE) return null
            val r = served.firstOrNull { it.id == name } ?: return null
            if (name in BUILT_IN && com.chitram.app.engine.JsonSourceEngine.versionOf(r.source) < 3) return null
            return r
        }
        const val NOTE_NOT_ON_NETMIRROR = "Not on NetMirror"
        const val NOTE_UNAVAILABLE = "NetMirror unavailable"
        /** The provider's name on the Check row: its record label, else the name itself. */
        fun displayName(name: String): String = com.chitram.app.data.ProviderRecords.label(name) ?: name
        const val SHOWSST_BUDGET_MS = 15_000L
        const val ONETOUCH_BUDGET_MS = 20_000L
        const val CASTLE_BUDGET_MS = 25_000L
        const val MULTIMOVIES_BUDGET_MS = 15_000L
        /** Server vidrift budgetMs: page + mirror + masters together. */
        const val VIDRIFT_BUDGET_MS = 15_000L
        private const val TITLE_WAIT_MS = 4_000L
        /** TMDB names wait (TmdbClient's own call cap, plus DNS). */
        private const val NAMES_WAIT_MS = 4_000L
        /** ImdbLookup: server (ImdbLookup.SERVER_WAIT_MS) then TMDB direct (TmdbClient.TIMEOUT_MS), with margin. */
        private const val IMDB_WAIT_MS = 6_000L
        /** HubCloud plays without it (/watch/tmdb-<id>); same wait as providers/hubcloud.js. */
        private const val HUBCLOUD_IMDB_WAIT_MS = 1_500L

        /** OnDeviceResolver name for a row's provider or onDevice value, or null when the device cannot resolve it. */
        fun nameFor(provider: String?): String? = when (provider?.lowercase()) {
            MAPPLE -> MAPPLE
            VAPLAYER -> VAPLAYER
            CASTLE -> CASTLE
            MULTIMOVIES -> MULTIMOVIES
            NETMIRROR -> NETMIRROR
            SHOWSST -> SHOWSST
            ONETOUCH -> ONETOUCH
            VIDRIFT -> VIDRIFT
            VIDOUT -> VIDOUT
            HUBCLOUD -> HUBCLOUD
            // A served device engine record (none served: null, as before).
            else -> provider?.lowercase()?.let { p -> com.chitram.app.engine.EngineRecords.device().firstOrNull { it.id == p }?.id }
        }
        /** ` rows=N langs=[..]` for a list of rows (the audio languages each row carries), else empty. */
        internal fun rowsSuffix(result: Any?): String {
            val rows = (result as? List<*>)?.filterIsInstance<Source>() ?: return ""
            if (rows.isEmpty()) return ""
            return " rows=${rows.size} langs=[${rows.flatMap { it.audioLanguages ?: it.languages }.distinctBy { it.lowercase() }.joinToString(",")}]"
        }
        /** `[race] cache hit:` (kept rows) and `[race] continuing prewarm:` (live jobs), each only when not empty. */
        fun raceLines(kept: List<String>, jobs: List<String>): List<String> =
            listOfNotNull(kept.takeIf { it.isNotEmpty() }?.let { "[race] cache hit: ${it.joinToString(",")}" },
                jobs.takeIf { it.isNotEmpty() }?.let { "[race] continuing prewarm: ${it.joinToString(",")}" })
        /** Greppable once-per-change line: which providers prewarm, and whose config said so. */
        fun prewarmLine(names: List<String>, source: String): String = "prewarm: providers=${names.joinToString(",").ifEmpty { "none" }} source=$source"
        /** A prewarm job older than this is not reused (signed links age). */
        const val PREWARM_TTL_MS = 120_000L
        /** A refresh waits this long for mapple's late preferred-language row after every provider answered. */
        const val REFRESH_LATE_WAIT_MS = 15_000L
        /** Gap 2.5: NetMirror's "no rows" for a title holds this long (a Refresh asks anyway). */
        const val NETMIRROR_NO_ROWS_MS = 10 * 60 * 1000L
        const val BREAKER_FAILS = 3

        /** No route to the host: DNS, refused, unreachable (also as a cause). */
        fun isNetwork(e: Throwable): Boolean = generateSequence(e) { it.cause }.take(5).any {
            it is java.net.UnknownHostException || it is java.net.ConnectException || it is java.net.NoRouteToHostException
        }
        const val BREAKER_OPEN_MS = 5 * 60 * 1000L
        const val BREAKER_MAX_MS = 30 * 60 * 1000L

        fun toSource(r: Resolved, codecs: CodecSupport): Source {
            val top = r.levels.maxOfOrNull { it.height } ?: 0
            return Source(
                id = "device-${r.key ?: r.provider}",
                provider = r.provider,
                label = r.label,
                url = r.url,
                progressive = r.progressive,
                quality = r.quality ?: r.levels.maxByOrNull { it.height }?.quality ?: if (top > 0) "${top}p" else "Auto",
                levels = r.levels,
                // From the master's EXT-X-MEDIA renditions, in master order: the
                // language ranking needs them (never drop a language tag).
                languages = (Hls.languages(r.audio) + r.languages).mapNotNull(com.chitram.app.data.Ranking::languageLabel).distinctBy { it.lowercase() },
                selectableAudio = r.audio.size > 1 && !r.muxed,
                audioLanguages = if (r.provider == NETMIRROR || r.audio.isNotEmpty()) Hls.languages(r.audio).mapNotNull(com.chitram.app.data.Ranking::languageLabel).distinctBy { it.lowercase() } else null,
                audioTagsOnly = r.audioTagsOnly,
                audio = r.audio.map { a -> com.chitram.app.data.RawAudio(
                    language = com.chitram.app.data.Ranking.languageLabel(a.language), languageCode = a.language,
                    name = a.name, uri = a.uri, channels = a.channels?.toDouble(), codec = a.codec, isDefault = a.isDefault) },
                uriLanguages = r.audio.filter { !it.uri.isNullOrBlank() }.mapNotNull { com.chitram.app.data.Ranking.languageLabel(it.language) }.distinctBy { it.lowercase() },
                catalogLanguages = r.catalogLanguages.mapNotNull(com.chitram.app.data.Ranking::languageLabel).distinctBy { it.lowercase() },
                netmirrorCatalog = r.netmirrorCatalog,
                incomplete = r.incomplete,
                hybrid = false,
                subtitles = r.subtitles,
                videoCodec = r.videoCodec,
                codecString = r.codecs,
                unsupported = !codecs.anyVariantPlays(r.videoCodec, r.codecs, r.levels, r.variantCodecs),
                onDevice = r.provider,
                headers = r.headers,
                segmentToken = r.segmentToken,
                dash = r.dash,
                bytesRefused = r.segmentRefused,
                thumbnails = r.thumbnails,
                // The played file's own length only (ENDLIST playlist, MPD); never a catalogue figure.
                durationSec = r.durationSec?.takeIf { it.isFinite() && it > 0 },
                repairId = r.repairId,
            )
        }
    }
}

/**
 * 1.2.54: marks a resolve the viewer asked for now (a NetMirror row pick that
 * failed, Check streams, Refresh sources). NetMirror then tries past its own cooldown.
 */
class UserTap : kotlin.coroutines.AbstractCoroutineContextElement(UserTap) {
    companion object Key : kotlin.coroutines.CoroutineContext.Key<UserTap>
}
