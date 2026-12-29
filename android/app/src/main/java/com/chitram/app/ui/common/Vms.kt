package com.chitram.app.ui.common

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.chitram.app.App
import com.chitram.app.data.DiscoveryContract
import com.chitram.app.data.CatalogGeneration
import com.chitram.app.data.CatalogSnapshotStore
import com.chitram.app.data.PrefsKeyValue
import com.chitram.app.data.Episode
import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.PersonResponse
import com.chitram.app.data.Progress
import com.chitram.app.data.SeasonInfo
import com.chitram.app.data.Title
import com.chitram.app.data.TitleFull
import com.chitram.app.player.PlayRequest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * One home row. `progress` is set only on Continue watching. `thin` hides a
 * row that has fewer titles than that after cross-row dedupe (web homeRows).
 */
data class Row(
    val kind: String,
    val label: String,
    val titles: List<Title> = emptyList(),
    val progress: Map<String, Progress> = emptyMap(),
    val loading: Boolean = true,
    val ranked: Boolean = false,
    /** Show and claim only the first `limit` titles (Top 10); 0 = no cap. */
    val limit: Int = 0,
    val thin: Int = 1,
    val error: Boolean = false,
    val rec: Boolean = false,
    /** Shown once loaded this session: stays on Home so rows never collapse under the viewer. */
    val keep: Boolean = false,
    /** Last-good catalog shown while refresh is unavailable. */
    val stale: Boolean = false,
) {
    val personal: Boolean get() = kind == "continue" || kind == "list"

    /** Web Home: hide an empty personal row, a thin row, and an empty row. */
    val shown: Boolean get() = when {
        keep -> true
        error -> !rec
        loading -> !personal
        else -> titles.size >= maxOf(thin, 1)
    }
}

object HomeRows {
    private val contract get() = DiscoveryContract.bundled

    /**
     * Both surfaces consume the same build-time versioned row/query descriptors.
     * Languages drive every row's ranking (the row query); there are no per-language rows,
     * so the plan is the same for every [chosen] set.
     */
    fun plan(@Suppress("UNUSED_PARAMETER") chosen: List<String>): List<Row> {
        fun row(d: DiscoveryContract.Descriptor): Row {
            val personal = d.kind == "continue" || d.kind == "list"
            return Row(d.kind, d.label, loading = !personal, thin = d.thin, ranked = d.ranked, limit = d.limit)
        }
        return buildList {
            addAll(contract.leadingRows.map { row(it) })
            for (g in contract.genreRows) add(Row("genre-${g.id}", g.label, thin = 6))
            addAll(contract.tailRows.map { row(it) })
        }
    }

    /** One useful personalized rail near the top; additional seeds diversify its candidates. */
    fun withRecs(base: List<Row>, recs: List<Row>): List<Row> = buildList {
        for (r in base) {
            add(r)
            if (r.kind == contract.personalizedAfter) addAll(recs.take(1))
        }
    }

    /**
     * Each title shows once, in the first row in PLAN order that has it (web dedupeRows).
     * Load order does not matter: the VM recomputes from every loaded row on each
     * arrival, so a row that answers late takes its titles back from rows below it.
     * Personal rows and the ranked Top 10 keep every title but still claim them.
     * A row with a `limit` (Top 10) shows and claims only its first `limit` titles.
     * A row under its thin limit is hidden and claims nothing.
     */
    fun dedupe(rows: List<Row>, raw: Map<String, List<Title>>): List<Row> {
        val seen = HashSet<String>()
        return rows.map { r ->
            val src = ((if (r.personal) r.titles else raw[r.kind]) ?: return@map r)
                .let { if (r.limit > 0) it.take(r.limit) else it }
            val out = if (r.personal || r.ranked) src else src.filter { it.key !in seen }
            if (r.personal || r.keep || out.size >= maxOf(1, r.thin)) out.forEach { seen += it.key }
            r.copy(titles = out)
        }
    }

    /**
     * Home must not move under the viewer. A row that showed loaded stays shown
     * for the session, even when Continue watching later claims some of its titles
     * and it falls under its thin limit. [kept] records the rows (by kind).
     */
    fun keepShown(rows: List<Row>, kept: MutableSet<String>): List<Row> = rows.map { r ->
        // An emptied personal row (the viewer cleared it) still hides.
        if (r.kind in kept && !r.shown && !(r.personal && r.titles.isEmpty())) r.copy(keep = true) else r
    }.onEach { r -> if (r.shown && !r.loading) kept += r.kind }

    /** Hero slides and the hero row kind (contract hero). */
    val HERO_COUNT get() = DiscoveryContract.bundled.hero.count
    val HERO_KIND get() = DiscoveryContract.bundled.hero.kind

    /**
     * Hero pool (web lib/homeRows heroPool): trending only (user 2026-12-25), the
     * hero row (TMDB trending today); Continue watching is the first row, never a
     * slide. [fallback] (Top 10, New, Series) fills it only when that row failed
     * or came back short. With a backdrop; [HERO_COUNT].
     */
    fun heroPool(hero: List<Title>, fallback: List<Title>): List<Title> =
        (hero + fallback).filter { !it.backdrop.isNullOrEmpty() }.distinctBy { it.key }.take(HERO_COUNT)

    /**
     * A refreshed hero list must not swap the slide under the viewer (web
     * stableHero): the title at [at] keeps that place (or the nearest one), the
     * new list fills the rest. An empty refresh keeps what is shown. A title
     * [keep] rejects (the viewer finished it) is not held. Returns the list and
     * the viewed slide's index.
     */
    fun stableHero(shown: List<Title>, incoming: List<Title>, at: Int, keep: (Title) -> Boolean = { true }): Pair<List<Title>, Int> {
        if (incoming.isEmpty()) return shown to at
        val current = if (shown.isEmpty()) null else shown[at.mod(shown.size)]
        if (current == null || !keep(current)) return incoming.take(HERO_COUNT) to 0
        val fresh = incoming.firstOrNull { it.key == current.key } ?: current
        val rest = incoming.filter { it.key != current.key }
        val pos = minOf(at.mod(shown.size), rest.size)
        return (rest.take(pos) + fresh + rest.drop(pos)).take(HERO_COUNT) to pos
    }

    /**
     * Continue watching cards. The overview comes from the saved progress, else
     * from `known` (catalogue rows, My list or a fetched title), so the TV hero
     * has its overview line.
     */
    fun continueTitles(cw: List<Progress>, known: (String) -> String?): List<Title> = cw.map {
        val key = "${it.mediaType}:${it.tmdbId}"
        Title(it.tmdbId, it.mediaType, it.title, it.poster, it.backdrop, overview = it.overview ?: known(key))
    }
}

class HomeVm(
    private val api: com.chitram.app.data.Api = App.instance.api,
    private val prefs: LanguagePrefs = App.instance.prefs,
    private val progressStore: com.chitram.app.data.ProgressStore = App.instance.progress,
    private val myList: com.chitram.app.data.MyListStore = App.instance.myList,
    private val snapshots: CatalogSnapshotStore = CatalogSnapshotStore(PrefsKeyValue(App.instance, "catalog")),
    private val scope: kotlinx.coroutines.CoroutineScope? = null,
    /**
     * Every snapshot read and write runs here, never on Main: the first read decodes up to
     * 1.5 MB of JSON and each write encodes the whole map. One thread, so writes land in the
     * order rows answered and a newer pool is never overwritten by an older one.
     */
    private val snapshotIo: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
    /** Monotonic milliseconds (never jumps with the wall clock); the hero refresh counts on it. */
    private val monoNow: () -> Long = { System.nanoTime() / 1_000_000 },
) : ViewModel() {
    /** Every planned row, deduplicated; render `rows.filter { it.shown }`. */
    var rows by mutableStateOf<List<Row>>(emptyList()); private set
    /** null until the popular candidate pool has answered (web shows a skeleton). */
    var heroTitles by mutableStateOf<List<Title>?>(null); private set
    /** The hero slide on screen. Kept here so a refreshed list can hold it in place. */
    var heroAt by mutableIntStateOf(0); private set
    fun showHero(i: Int) { heroAt = i }
    /** When the hero row is due again on [monoNow]'s clock; null = unknown. */
    @Volatile private var heroDue: Long? = null
    /** Device-clock expiry to a monotonic due time: a clock corrected while Home is open does not move it. */
    private fun dueFrom(expiresAt: Long?): Long? = expiresAt?.let { monoNow() + (it - System.currentTimeMillis()) }
    private val heroKind = HomeRows.HERO_KIND
    private var loadedFor: List<String>? = null
    private var base: List<Row> = emptyList()
    private var recs: List<Row> = emptyList()
    /** Rows shown loaded this session (HomeRows.keepShown); reset when languages change. */
    private val kept = HashSet<String>()

    /** Raw catalogue rows as fetched; `rows` shows them deduplicated in order. */
    private val raw = HashMap<String, List<Title>>()
    private val failed = HashSet<String>()
    private val overviews = HashMap<String, String>()
    private val overviewAsked = HashSet<String>()

    private val generation = CatalogGeneration()
    private var currentGeneration = 0L
    private val jobs = HashMap<String, Job>()
    private var loadJob: Job? = null
    /** Test hook: a load, row or recs request is still running. */
    internal val busy: Boolean get() = loadJob?.isActive == true || recJob?.isActive == true || jobs.values.any { it.isActive }
    private val rowGenerations = HashMap<String, CatalogGeneration>()
    private var recJob: Job? = null
    private var seedsFor: String? = null
    private val stale = HashSet<String>()
    private fun pool(kind: String) = "$kind|${loadedFor.orEmpty().joinToString(",")}"

    /**
     * Called on route entry/resume. Keep layout while expired pools refresh individually.
     * The saved catalog is read on [snapshotIo]; rows are rebuilt only once it is in, so a
     * cached Home never shows loading rows first, and Main is not blocked by the decode.
     */
    fun load(force: Boolean = false) {
        val chosen = prefs.effective()
        val changed = loadedFor != chosen
        if (changed) {
            currentGeneration = generation.next()
            jobs.values.forEach { it.cancel() }; jobs.clear(); recJob?.cancel()
            loadedFor = chosen
            raw.clear(); failed.clear(); stale.clear(); recs = emptyList(); kept.clear(); local.clear()
            seedsFor = null
            base = HomeRows.plan(chosen)
        }
        val id = currentGeneration
        // The hero row first: it is the top of the page.
        val pools = (listOf(heroKind) + base.filter { !it.personal }.map { it.kind }).associateWith { pool(it) }
        loadJob = (scope ?: viewModelScope).launch {
            val saved = withContext(snapshotIo) { pools.mapValues { (_, p) -> snapshots.get(p)?.let { it to snapshots.fresh(p) } } }
            if (!generation.current(id)) return@launch
            if (changed) {
                heroTitles = null; heroAt = 0
                for ((kind, s) in saved) s?.let { (snap, fresh) -> raw[kind] = snap.titles; if (!fresh) stale += kind }
                heroDue = dueFrom(saved[heroKind]?.first?.expiresAt)
            }
            refreshLocal()
            for (kind in pools.keys) if (force || kind in failed || kind in stale || saved[kind]?.second != true) fetch(kind, force)
            loadRecs()
        }
    }

    fun retry(kind: String) {
        failed.remove(kind)
        rebuild()
        fetch(kind, true)
    }

    private fun fetch(kind: String, force: Boolean = false) {
        if (!force && jobs[kind]?.isActive == true) return
        jobs.remove(kind)?.cancel()
        val id = currentGeneration
        val rowGeneration = rowGenerations.getOrPut(kind) { CatalogGeneration() }
        val requestId = rowGeneration.next()
        fun current() = generation.current(id) && rowGeneration.current(requestId)
        val poolKey = pool(kind)
        val query = "langs=" + loadedFor.orEmpty().joinToString(",")
        jobs[kind] = (scope ?: viewModelScope).launch {
            try {
                val result = api.rowResult(kind, query, refresh = force || kind in stale)
                if (!current()) return@launch
                if (result.degraded) {
                    // Prefer the last-good pool to a partial replacement; do not renew its age.
                    if (kind !in raw) raw[kind] = result.titles
                    stale += kind
                    failed += kind
                } else {
                    val expires = withContext(snapshotIo) { snapshots.put(poolKey, result); snapshots.get(poolKey)?.expiresAt }
                    if (!current()) return@launch
                    if (kind == heroKind && expires != null) heroDue = dueFrom(expires)
                    raw[kind] = result.titles
                    failed.remove(kind); stale.remove(kind)
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                if (!current()) return@launch
                val saved = withContext(snapshotIo) { snapshots.get(poolKey) != null }
                if (!current()) return@launch
                // A hard bound: expired last-good content is not retained forever in memory.
                if (!saved) raw.remove(kind)
                failed += kind
                if (kind in raw) stale += kind
            }
            if (current()) rebuild()
        }
    }

    private fun loadRecs() {
        val watched = progressStore.seeds(3)
        val seeds = if (watched.isNotEmpty()) watched.map { p ->
            val known = raw.values.firstNotNullOfOrNull { list -> list.firstOrNull { it.mediaType == p.mediaType && it.tmdbId == p.tmdbId } }
            Title(p.tmdbId, p.mediaType, p.title, p.poster, p.backdrop, originalLang = known?.originalLang)
        } else myList.all().take(1)
        val signature = (if (watched.isNotEmpty()) "watched:" else "list:") +
            seeds.joinToString("|") { it.key } + watched.joinToString("|") { it.updatedAt.toString() }
        if (signature == seedsFor) return
        seedsFor = signature
        recJob?.cancel()
        recs.forEach { raw.remove(it.kind) }
        recs = emptyList()
        if (seeds.isEmpty()) { rebuild(); return }
        val id = currentGeneration
        val langs = loadedFor.orEmpty()
        recJob = (scope ?: viewModelScope).launch {
            val candidates = ArrayList<Title>()
            for (s in seeds) {
                try { candidates += api.similar(s.mediaType, s.tmdbId) }
                catch (e: CancellationException) { throw e }
                catch (_: Exception) { /* Other independent seed candidates remain useful. */ }
            }
            if (!generation.current(id) || seedsFor != signature) return@launch
            val finished = progressStore.seeds(200).filter { it.mediaType == "movie" && it.finished }
                .map { "${it.mediaType}:${it.tmdbId}" }.toSet()
            val titles = com.chitram.app.data.DiscoveryRanking.recommendations(candidates, langs, seeds.first(), finished,
                seeds.map { it.key }.toSet()).take(40)
            if (titles.isNotEmpty()) {
                raw["rec-personal"] = titles
                recs = listOf(Row("rec-personal", "${if (watched.isNotEmpty()) "Because you watched" else "Inspired by your list"} ${seeds.first().title}", thin = 4, rec = true))
            } else seedsFor = null // A failure must not prevent a later successful resume.
            rebuild()
        }
    }

    private var local = HashMap<String, Row>()

    private fun rebuild() {
        val planned = HomeRows.withRecs(base, recs).map { r ->
            local[r.kind] ?: r.copy(loading = r.kind !in raw && r.kind !in failed, error = r.kind in failed, stale = r.kind in stale)
        }
        // Private completion signals filter the view, never the shared/cached catalog pools.
        // Preserve Continue watching and My list; completed episodes do not hide an entire series.
        val finished = progressStore.seeds(200).filter { it.mediaType == "movie" && it.finished }
            .map { "${it.mediaType}:${it.tmdbId}" }.toSet()
        val visibleRaw = raw.mapValues { (_, titles) -> titles.filterNot { it.key in finished } }
        rows = HomeRows.keepShown(HomeRows.dedupe(planned, visibleRaw), kept)
        // Use the same filtered pools for the hero; raw pools stay available after history changes.
        // The hero row (TMDB trending today) leads; it waits for Top 10 only when it has nothing.
        val heroHas = visibleRaw[heroKind].orEmpty().isNotEmpty()
        val heroSettled = heroKind in raw || heroKind in failed
        if (heroHas || heroSettled && ("top10" in raw || "top10" in failed)) {
            val incoming = HomeRows.heroPool(visibleRaw[heroKind].orEmpty(),
                visibleRaw["top10"].orEmpty() + visibleRaw["recent"].orEmpty() + visibleRaw["series"].orEmpty())
            val (pool, at) = HomeRows.stableHero(heroTitles.orEmpty(), incoming, heroAt) { it.key !in finished }
            if (pool != heroTitles) heroTitles = pool
            if (at != heroAt) heroAt = at
        }
    }

    fun refreshLocal(refreshRecommendations: Boolean = true) {
        val cw = progressStore.continueWatching()
        val listed = myList.all()
        val titles = HomeRows.continueTitles(cw) { key ->
            overviews[key] ?: raw.values.firstNotNullOfOrNull { l -> l.firstOrNull { it.key == key }?.overview }
                ?: listed.firstOrNull { it.key == key }?.overview
        }
        // Progress saved before 1.0.1 has no overview: fetch it once (HTTP-cached).
        val id = currentGeneration
        titles.filter { it.overview == null && overviewAsked.add(it.key) }.forEach { t ->
            (scope ?: viewModelScope).launch {
                try {
                    val overview = api.titleFull(t.mediaType, t.tmdbId).overview
                    if (generation.current(id) && overview != null) { overviews[t.key] = overview; refreshLocal(refreshRecommendations = false) }
                } catch (e: CancellationException) { overviewAsked.remove(t.key); throw e }
                catch (_: Exception) { overviewAsked.remove(t.key) }
            }
        }
        local["continue"] = Row("continue", "Continue watching", titles, cw.associateBy { "${it.mediaType}:${it.tmdbId}" }, loading = false)
        local["list"] = Row("list", "My list", listed, loading = false)
        if (refreshRecommendations) loadRecs()
        rebuild()
    }

    /**
     * How long an open Home waits before asking for the hero again: until it
     * expires, never sooner than the contract floor (web heroRefreshDelay).
     */
    suspend fun heroRefreshInMs(): Long {
        // Right after a resume the saved hero is still being read, and a hero
        // request may be running: wait for both, or the delay drops to the floor
        // on an old or unknown due time and Home asks twice.
        loadJob?.join()
        jobs[heroKind]?.join()
        return maxOf(heroDue?.let { it - monoNow() } ?: 0L, DiscoveryContract.bundled.hero.minRefreshSec * 1000L)
    }

    /** The open-Home hero refresh: network only; a failure keeps the last good list. */
    suspend fun refreshHero() {
        if (loadedFor == null) return
        fetch(heroKind, force = true)
        // Returns when the answer (or failure) has landed, so the next delay
        // counts from the new due time (web re-arms after its fetch too).
        jobs[heroKind]?.join()
    }

    /** First catalogue title: the TV hero before anything is focused. */
    val hero: Title?
        get() = heroTitles?.firstOrNull() ?: rows.firstOrNull { !it.personal && it.titles.isNotEmpty() }?.titles?.firstOrNull()
}

/**
 * Details-page prewarm waits [dwellMs] on the page (P13). A quick look-and-leave
 * costs 0 provider requests. [fire] starts it at once (Play pressed, or TV Play
 * focused by the user); [leave] drops it. Thread-safe: the timer runs on [context].
 */
class PrewarmDwell(
    private val scope: kotlinx.coroutines.CoroutineScope,
    private val dwellMs: Long = DWELL_MS,
    private val context: kotlin.coroutines.CoroutineContext = Dispatchers.IO,
    private val now: () -> Long = System::currentTimeMillis,
    private val wait: suspend (Long) -> Unit = { delay(it) },
    private val log: (String) -> Unit = { android.util.Log.i("Chitram", it) },
) {
    private var pending: (() -> Unit)? = null
    private var timer: Job? = null
    private var armedAt = 0L

    val armed: Boolean get() = synchronized(this) { pending != null }

    /** Replaces any pending start; [start] runs after the dwell unless [leave] comes first. */
    fun arm(start: () -> Unit) {
        val t = synchronized(this) {
            timer?.cancel()
            pending = start; armedAt = now()
            scope.launch(context, start = kotlinx.coroutines.CoroutineStart.LAZY) { wait(dwellMs); fire() }.also { timer = it }
        }
        t.start()
    }

    /** Starts the pending prewarm now, on the caller's thread. False when nothing was pending. */
    fun fire(): Boolean {
        val (start, ms) = synchronized(this) {
            val p = pending ?: return false
            pending = null
            // From the timer itself this cancels its own job; [start] does not suspend, so it still runs.
            timer?.cancel(); timer = null
            p to (now() - armedAt)
        }
        log("prewarm: dwell ${ms} start")
        start()
        return true
    }

    /** Page left: a prewarm still waiting never starts. */
    fun leave(why: String = "left before dwell") {
        val dropped = synchronized(this) {
            timer?.cancel(); timer = null
            (pending != null).also { pending = null }
        }
        if (dropped) log("prewarm: $why")
    }

    companion object {
        /** Time on the details page before the prewarm starts (PENDING-WORK P13). */
        const val DWELL_MS = 1_500L
    }
}

class DetailVm : ViewModel() {
    private val g = App.instance
    var full by mutableStateOf<TitleFull?>(null); private set
    var error by mutableStateOf<String?>(null); private set
    var season by mutableStateOf(1); private set
    var episodes by mutableStateOf<List<Episode>>(emptyList()); private set
    var episodesLoading by mutableStateOf(false); private set
    var inList by mutableStateOf(false); private set
    var resume by mutableStateOf<Progress?>(null); private set
    /** "More like this"; null while loading. */
    var similar by mutableStateOf<List<Title>?>(null); private set
    private var key: String? = null
    private var epJob: Job? = null

    fun load(type: String, id: Long) {
        val k = "$type:$id"
        when (reopen(sameTitle = key == k, loaded = full != null, failed = error != null)) {
            Reopen.WAIT -> { refreshLocal(); return }
            // Back on the page (from Play or another title): prewarm again. Providers with kept rows
            // or a live job are skipped inside OnDeviceResolver.prewarm, so this costs 0 requests then.
            Reopen.PREWARM -> { refreshLocal(); full?.let { rewarm(it) }; return }
            // A failed page retries when it is opened again.
            Reopen.LOAD -> { error = null }
        }
        key = k
        viewModelScope.launch {
            similar = runCatching { g.api.similar(type, id) }.getOrDefault(emptyList())
        }
        viewModelScope.launch {
            // A stored /full shows at once, even past its 1 h max-age; the network answer
            // replaces it in the background, and a failed refresh keeps the stored page.
            val cached = g.api.titleFullCached(type, id)
            val t = cached ?: runCatching { g.api.titleFull(type, id) }.onFailure { android.util.Log.w("Chitram", "title $type/$id failed", it); error = "Could not load this title." }.getOrNull() ?: return@launch
            full = t
            if (cached != null) launch {
                runCatching { g.api.titleFull(type, id) }
                    .onSuccess { if (key == k && it != full) full = it }
                    .onFailure { android.util.Log.w("Chitram", "title $type/$id refresh failed; stored page kept", it) }
            }
            refreshLocal()
            // Prewarm (prewarm.md): same title and language Play passes (playRequest).
            if (t.mediaType != "tv") prewarm(t, 0, 0)
            if (t.mediaType == "tv") {
                val next = g.progress.nextUp(t.tmdbId, t.seasonList)
                // A show's Play needs the season list: prewarm the episode Play opens.
                val (ps, pe) = prefetchEpisode(next, t.seasonList)
                prewarm(t, ps, pe)
                selectSeason(next?.season?.takeIf { s -> t.seasonList.any { it.number == s } } ?: t.seasonList.firstOrNull { it.number > 0 }?.number ?: 1)
            }
        }
    }

    /** The same episode Play opens now (next up may have moved since the first load). */
    private fun rewarm(t: TitleFull) {
        if (t.mediaType != "tv") { prewarm(t, 0, 0); return }
        val (ps, pe) = prefetchEpisode(g.progress.nextUp(t.tmdbId, t.seasonList), t.seasonList)
        prewarm(t, ps, pe)
    }

    /**
     * On-device resolve of the config's prewarm providers, after [PrewarmDwell.DWELL_MS]
     * on the page (P13); the first load and a reopen alike. The dwell timer runs off
     * the main thread. The same dwell also asks the VM /api/streams (2026-12-19):
     * Api.streams keeps one call per title, so Play joins it or reads the kept answer
     * and sends no second request. Leaving before the dwell starts neither.
     * Never blocks the page; any failure is dropped and Play resolves as usual.
     */
    private fun prewarm(t: TitleFull, season: Int, episode: Int) {
        warmed = t.mediaType to t.tmdbId
        playTarget = season to episode
        dwell.arm {
            // The title's last provider (LastProviderStore) is started first.
            val first = g.lastProvider.get(t.mediaType, t.tmdbId, season, episode)?.provider
            // A film's runtime for mapple's bumper check; an episode's runtime is noted at Play (PlayRequest.runtimeMin).
            if (t.mediaType == "movie") g.onDevice.noteRuntime(t.mediaType, t.tmdbId, season, episode, t.runtimeMin)
            g.onDevice.noteTitleFacts(t.mediaType, t.tmdbId, com.chitram.app.resolve.OnDeviceResolver.ScreenFacts(t.year, t.originalTitle,
                if (t.mediaType == "movie") t.runtimeMin else null, t.country, t.originalLang, t.imdbId))
            runCatching { g.onDevice.prewarm(t.mediaType, t.tmdbId, season, episode, g.codecs, g.prefs.preferredAudio(), t.title, t.originalLang, first = first) }
                .onFailure { android.util.Log.i("Chitram", "prewarm: skipped: ${it.javaClass.simpleName}") }
            warmVm(t.mediaType, t.tmdbId, season, episode)
        }
    }
    private val dwell = PrewarmDwell(viewModelScope)

    /** The prewarm's VM call. Off while the VM breaker is open; its answer lands in the StreamCache. */
    private fun warmVm(type: String, id: Long, season: Int, episode: Int) {
        if (!g.api.vmUp) { android.util.Log.i("Chitram", "prewarm: vm skipped (paused)"); return }
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { g.api.streams(type, id, season, episode) }
                .onSuccess { android.util.Log.i("Chitram", "prewarm: vm $type/$id ${it.streams.size} row(s)") }
                .onFailure { if (it !is kotlinx.coroutines.CancellationException) android.util.Log.i("Chitram", "prewarm: vm failed: ${it.javaClass.simpleName}") }
        }
    }

    /** TV: the user moved focus onto Play. The prewarm starts now, not after the dwell. */
    fun playFocused() { dwell.fire() }

    /** The details screen left composition (another page, back): a waiting prewarm never starts. */
    fun leftPage() = dwell.leave()

    /**
     * Play pressed inside the dwell: the waiting prewarm starts now, on this thread, so its
     * jobs exist before the player resolves and Play continues from them (prewarm.md).
     * Play for another episode drops it: the player resolves that episode itself.
     */
    private fun warmForPlay(target: Pair<Int, Int>) {
        if (target == playTarget) dwell.fire() else dwell.leave("dropped, Play opens another episode")
    }
    private var warmed: Pair<String, Long>? = null
    /** Season and episode Play opens (0/0 for a film): what "Refresh sources" refreshes. */
    private var playTarget: Pair<Int, Int>? = null

    /** "Refresh sources" next to Play (RefreshModel). */
    var refreshModel by mutableStateOf(com.chitram.app.player.RefreshModel()); private set
    private var refreshJob: Job? = null

    /**
     * Drops every kept row of the title Play opens, asks every provider and the
     * VM (refresh=1) anew and keeps the new rows, so Play starts from them. No
     * list on this page: the result line says what came back. One per 30 s.
     */
    fun refreshSources() {
        val t = full ?: return
        val (season, episode) = playTarget ?: return
        if (refreshModel.running) return
        val now = System.currentTimeMillis()
        val readyAt = g.refresh.readyAt(t.mediaType, t.tmdbId, season, episode)
        if (readyAt > now) { refreshModel = refreshModel.blocked(now, readyAt); return }
        refreshModel = refreshModel.start(now, now + com.chitram.app.resolve.SourceRefresh.COOLDOWN_MS)
        val preferred = g.prefs.preferredAudio()
        refreshJob = viewModelScope.launch {
            val res = try {
                g.refresh.run(t.mediaType, t.tmdbId, season, episode, g.codecs, preferred, t.title, t.originalLang,
                    onProvider = { n, c -> refreshModel = refreshModel.answered(n, c) })
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                null
            }
            val at = System.currentTimeMillis()
            refreshModel = when (res) {
                is com.chitram.app.resolve.SourceRefresh.Throttled -> refreshModel.blocked(at, res.readyAt)
                null -> refreshModel.finish(at, com.chitram.app.player.RefreshModel.Copy.FAILED)
                is com.chitram.app.resolve.SourceRefresh.Done -> {
                    val vmRows = res.vm?.let { com.chitram.app.data.Ranking.fromResponse(it, preferred, g.codecs) }.orEmpty()
                    val rows = com.chitram.app.data.Ranking.merge(vmRows, res.device, preferred)
                    refreshModel.finish(at, com.chitram.app.player.RefreshModel.outcome(res.kept, rows, res.failed, preferred))
                }
            }
        }
    }

    /** Page gone (back out): jobs Play did not take are cancelled; a job Play took is untouched. */
    override fun onCleared() {
        dwell.leave()
        warmed?.let { (type, id) -> runCatching { g.onDevice.cancelPrewarm(type, id) } }
    }

    /** What [load] does for a title: a fresh load, a new prewarm, or nothing (the first load is still running). */
    enum class Reopen { LOAD, PREWARM, WAIT }

    companion object {
        /**
         * A different title, or the same one whose load failed: load (retry). The same
         * title already loaded: prewarm again. The same title still loading: wait.
         */
        fun reopen(sameTitle: Boolean, loaded: Boolean, failed: Boolean): Reopen = when {
            !sameTitle -> Reopen.LOAD
            loaded -> Reopen.PREWARM
            failed -> Reopen.LOAD
            else -> Reopen.WAIT
        }

        /** The episode Play opens with no tap on an episode: next up, else S(first)E1 (playRequest). */
        fun prefetchEpisode(next: Progress?, seasons: List<SeasonInfo>?): Pair<Int, Int> =
            next?.let { it.season to it.episode }
                ?: ((seasons.orEmpty().firstOrNull { it.number > 0 }?.number ?: 1) to 1)
    }

    fun retry() {
        val k = key ?: return
        key = null
        error = null
        val (type, id) = k.split(":")
        load(type, id.toLong())
    }

    fun refreshLocal() {
        val t = full ?: return
        inList = g.myList.contains(t.asTitle())
        resume = if (t.mediaType == "tv") g.progress.nextUp(t.tmdbId, t.seasonList)
        else g.progress.get(t.mediaType, t.tmdbId)?.takeIf { !it.finished && it.positionMs > 0 }
    }

    fun selectSeason(n: Int) {
        val t = full ?: return
        season = n
        epJob?.cancel()
        episodesLoading = true
        epJob = viewModelScope.launch {
            episodes = runCatching { g.api.season(t.tmdbId, n) }.getOrDefault(emptyList())
            episodesLoading = false
        }
    }

    fun toggleList(): Boolean { full?.let { inList = g.myList.toggle(it.asTitle()) }; return inList }

    fun episodeProgress(ep: Episode): Progress? = full?.let { g.progress.get("tv", it.tmdbId, ep.season, ep.episode) }

    /** Play label, as on the web title page. */
    fun playLabel(): String {
        val t = full ?: return "Play"
        val r = resume
        return when {
            t.mediaType != "tv" -> if (r != null) "Resume" else "Play"
            r == null -> "Play S1 E1"
            r.positionMs > 0 -> "Resume S${r.season} E${r.episode}"
            else -> "Play S${r.season} E${r.episode}"
        }
    }

    /** True when Start over makes sense: a saved position mid-way. */
    val canStartOver: Boolean get() = (resume?.positionMs ?: 0) > 0

    fun playRequest(ep: Episode? = null, fromStart: Boolean = false): PlayRequest? {
        val t = full ?: return null
        if (t.mediaType != "tv") {
            warmForPlay(0 to 0)
            return PlayRequest("movie", t.tmdbId, t.title, poster = t.poster, backdrop = t.backdrop, overview = t.overview, fromStart = fromStart, imdbId = t.imdbId, runtimeMin = t.runtimeMin, originalLang = t.originalLang,
                year = t.year, originalTitle = t.originalTitle, country = t.country, logo = t.logo)
        }
        val e = ep ?: resume?.let { r -> Episode(r.episode, r.season, r.epTitle ?: episodes.firstOrNull { it.season == r.season && it.episode == r.episode }?.title ?: "") }
            ?: episodes.firstOrNull() ?: Episode(1, season)
        warmForPlay(e.season to e.episode)
        return PlayRequest("tv", t.tmdbId, t.title, e.season, e.episode, t.poster, t.backdrop, e.title.ifEmpty { null }, t.seasonList, t.overview, fromStart = fromStart, imdbId = t.imdbId, runtimeMin = e.runtimeMin ?: t.runtimeMin, originalLang = t.originalLang,
            year = t.year, originalTitle = t.originalTitle, country = t.country, logo = t.logo)
    }
}

class PersonVm : ViewModel() {
    private val g = App.instance
    /** null while loading; `person == null` inside means not found or failed. */
    var data by mutableStateOf<PersonResponse?>(null); private set
    private var id = 0L

    fun load(personId: Long) {
        if (id == personId) return
        id = personId
        viewModelScope.launch {
            data = runCatching { g.api.person(personId) }.getOrDefault(PersonResponse())
        }
    }
}

class SearchVm(
    private val searchApi: suspend (String, List<String>, Boolean) -> com.chitram.app.data.CatalogTitles =
        { q, langs, refresh -> App.instance.api.searchResult(q, langs, refresh) },
    private val prefs: () -> List<String> = { App.instance.prefs.effective() },
    private val recents: com.chitram.app.data.RecentSearchStore = App.instance.recent,
    private val scope: kotlinx.coroutines.CoroutineScope? = null,
    /** Trending titles for the idle screen (web useTrending: /api/rows/trending). */
    private val trendingApi: suspend (List<String>) -> List<Title> =
        { langs -> App.instance.api.rowResult("trending", "langs=" + langs.joinToString(",")).titles },
) : ViewModel() {
    var query by mutableStateOf(""); private set
    var trending by mutableStateOf<List<Title>>(emptyList()); private set
    var trendingLoading by mutableStateOf(false); private set
    private var trendingFor: List<String>? = null
    private var trendingJob: Job? = null
    /** The languages search ranks first; Telugu leads when none is chosen. */
    val languages: List<String> get() = prefs()
    val phase: SearchPhase get() = SearchModel.phase(query, resultsFor, loading, results.size + people.size, error != null)
    /** Titles in the API's order: the one results grid. */
    var results by mutableStateOf<List<Title>>(emptyList()); private set
    /** The people line above the grid (SearchModel.people: at most three). */
    var people by mutableStateOf<List<com.chitram.app.data.SearchPerson>>(emptyList()); private set
    /** The trimmed query results belong to; old results are removed as soon as input changes. */
    var resultsFor by mutableStateOf(""); private set
    var loading by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    var degraded by mutableStateOf(false); private set
    var recent by mutableStateOf(recents.all()); private set
    private var job: Job? = null
    private val generation = CatalogGeneration()
    private var searchedLangs = prefs()
    private var inFlight: String? = null

    fun onQuery(q: String) {
        query = q
        search(debounceMs = 300)
    }

    /** Called on route entry/resume after changing language preferences. */
    fun refreshPreferences() {
        recent = recents.all()
        val next = prefs()
        if (next != searchedLangs) { searchedLangs = next; search(debounceMs = 0) }
        loadTrending()
    }

    /** Once per language set; a failure leaves the list empty (the grid then hides). */
    fun loadTrending() {
        val langs = prefs()
        if (trendingFor == langs && (trending.isNotEmpty() || trendingJob?.isActive == true)) return
        trendingFor = langs
        trendingJob?.cancel()
        trendingLoading = true
        trendingJob = (scope ?: viewModelScope).launch {
            try {
                val found = trendingApi(langs)
                if (trendingFor == langs) trending = found
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { if (trendingFor == langs) trending = emptyList() }
            finally { if (trendingFor == langs) trendingLoading = false }
        }
    }

    fun submit() {
        val q = query.trim()
        remember(q)
        if ((resultsFor == q && !loading && error == null && !degraded) || inFlight == q) return
        search(debounceMs = 0)
    }

    fun retry() = search(debounceMs = 0, refresh = true)
    fun remember(q: String = query) { recents.add(q); recent = recents.all() }
    fun clearRecent() { recents.clear(); recent = emptyList() }

    private fun search(debounceMs: Long, refresh: Boolean = false) {
        val q = query.trim()
        val langs = prefs()
        searchedLangs = langs
        val id = generation.next()
        job?.cancel()
        inFlight = null
        // Results are actionable cards: never let an old query's cards be opened for new input.
        results = emptyList(); people = emptyList(); resultsFor = ""; error = null; degraded = false
        if (q.length < 2) { resultsFor = q; loading = false; return }
        loading = true // Includes debounce; TV must not announce no matches yet.
        job = (scope ?: viewModelScope).launch {
            delay(debounceMs)
            if (!generation.current(id)) return@launch
            inFlight = q
            try {
                val found = searchApi(q, langs, refresh)
                if (!generation.current(id)) return@launch
                results = found.titles
                people = SearchModel.people(found.people)
                degraded = found.degraded
                if (degraded) error = "Some search sources are unavailable. Try again."
                resultsFor = q
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                if (generation.current(id)) { error = "Search failed. Check the connection."; resultsFor = q }
            } finally {
                if (generation.current(id)) { inFlight = null; loading = false }
            }
        }
    }
}

/** TV Search focus: move to the first card once results for this query are in. */
/** What changes the pending "move focus to the results" intent on TV search. */
enum class SearchFocusEvent { SUBMIT, RETRY_PRESSED, RETRY_FOCUSED, RESULT_FOCUSED, TYPED }

object SearchFocus {
    /** Submit and Try again ask for the move; focus on Try again keeps it; a result taking focus or typing ends it. */
    fun pending(before: Boolean, event: SearchFocusEvent): Boolean = when (event) {
        SearchFocusEvent.SUBMIT, SearchFocusEvent.RETRY_PRESSED -> true
        SearchFocusEvent.RETRY_FOCUSED -> before
        SearchFocusEvent.RESULT_FOCUSED, SearchFocusEvent.TYPED -> false
    }
    fun ready(pending: Boolean, query: String, resultsFor: String, loading: Boolean, count: Int, placedFor: String? = resultsFor, windowFocused: Boolean = true): Boolean =
        pending && !loading && count > 0 && resultsFor == query.trim() && placedFor == resultsFor && windowFocused
}
