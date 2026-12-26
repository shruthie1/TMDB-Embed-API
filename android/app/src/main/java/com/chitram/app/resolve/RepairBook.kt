package com.chitram.app.resolve

import com.chitram.app.data.KeyValue
import com.chitram.app.data.MemoryKeyValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient

/**
 * Local path repairs (client self-heal spec 2.5, 2.6, 2.8). One repair per provider, kept in
 * [kv] under `resolve.repair.<provider>` and read from memory after the first load, so a
 * resolve never waits on disk. A repair is a `trial` until a play of a row resolved with it
 * is confirmed good ([proven]); only then is it reported, once per install.
 */
class RepairBook(private val kv: KeyValue, private val now: () -> Long = System::currentTimeMillis) {

    @Serializable
    data class Repair(
        val id: String,
        val provider: String,
        val fields: Map<String, String>,
        val was: Map<String, String>,
        val host: String,
        val dpl: String? = null,
        val state: String = TRIAL,
        val foundAt: Long,
        val provenAt: Long? = null,
        val fails: Int = 0,
        val reported: Boolean = false,
        /** Last fresh resolve with this repair ([resolvedOk]): a play failure counts only for a row resolved in that play. */
        val resolvedAt: Long? = null,
    )

    private val mem = java.util.concurrent.ConcurrentHashMap<String, Optional>()
    private class Optional(val r: Repair?)

    fun get(provider: String): Repair? = mem.getOrPut(provider) {
        Optional(kv.get(key(provider))?.let { runCatching { json.decodeFromString(Repair.serializer(), it) }.getOrNull() })
    }.r

    private fun put(provider: String, r: Repair?) {
        mem[provider] = Optional(r)
        kv.put(key(provider), r?.let { json.encodeToString(Repair.serializer(), it) })
    }

    fun drop(provider: String, why: String) {
        if (get(provider) == null) return
        put(provider, null)
        android.util.Log.i("Chitram", "[repair] $provider local repair dropped: $why")
    }

    fun dropAll(why: String) = PROVIDERS.forEach { drop(it, why) }

    /**
     * The repair to use for [provider] against what the server serves now, after the
     * spec 2.8 drop rules. [served]: the provider's path fields as served; [servedHost]:
     * its first host.
     */
    fun active(provider: String, served: Map<String, String>, servedHost: String?, cfg: DeviceRepairConfig): Repair? {
        if (!cfg.enabled) { dropAll("served deviceRepair.enabled=false"); return null }
        if (!cfg.allows(provider)) { drop(provider, "served deviceRepair.providers does not list it"); return null }
        val r = get(provider) ?: return null
        val t = now()
        val why = when {
            r.state == TRIAL && t - r.foundAt > TRIAL_TTL_MS -> "trial not proven in 24 h"
            r.state == PROVEN && t - (r.provenAt ?: r.foundAt) > PROVEN_TTL_MS -> "7 days after proof"
            r.fields.all { (k, v) -> served[k] == v } -> "served config holds the same values"
            r.fields.keys.any { k -> served[k] != r.was[k] && served[k] != r.fields[k] } -> "served config changed a repaired field"
            servedHost != null && servedHost.trimEnd('/') != r.host -> "served host differs"
            r.fails >= MAX_FAILS -> "$MAX_FAILS failures in a row"
            else -> null
        }
        if (why != null) { drop(provider, why); return null }
        return r
    }

    /** A passing candidate test (spec 2.4): live on this device only, until a play proves it. */
    fun trial(provider: String, fields: Map<String, String>, was: Map<String, String>, host: String, dpl: String?): Repair {
        val r = Repair(id = "r-" + java.util.UUID.randomUUID().toString().replace("-", "").take(16), provider = provider,
            fields = fields, was = was, host = host.trimEnd('/'), dpl = dpl, foundAt = now())
        put(provider, r)
        android.util.Log.i("Chitram", "[repair] $provider trial ${r.id}: $fields (was $was)")
        return r
    }

    /** A resolve with the repair gave rows: the failure count starts again. */
    fun resolvedOk(provider: String) {
        val r = get(provider) ?: return
        put(provider, r.copy(fails = 0, resolvedAt = now()))
    }

    /**
     * Player: a row failed in playback. It counts against its repair only when it is
     * evidence about the paths ([playFailureCounts]); a timeout, slow network, decoder
     * fault or a kept row from an earlier resolve says nothing about them.
     */
    fun playFailed(s: com.chitram.app.data.Source, reason: String?, framed: Boolean, requestedAt: Long) {
        val id = s.repairId ?: return
        val provider = s.provider.lowercase()
        val r = get(provider)?.takeIf { it.id == id } ?: return
        if (!playFailureCounts(reason, framed, r.resolvedAt, requestedAt)) {
            android.util.Log.i("Chitram", "[repair] $provider ${r.id}: play failure not counted ($reason)")
            return
        }
        failed(provider, id)
    }

    /** Player: a row reached confirmOk. Its repair (if any) is proven; returns the heal event to queue once. */
    fun playOk(s: com.chitram.app.data.Source, proofTitle: Long, report: Boolean, eventId: String, at: Long): JsonObject? =
        s.repairId?.let { proven(it, proofTitle, report, eventId, at) }

    /** A repaired step failed (resolve path miss, or the row's play failed). Two in a row drop it (spec 2.5). */
    fun failed(provider: String, repairId: String? = null) {
        val r = get(provider) ?: return
        if (repairId != null && repairId != r.id) return
        val n = r.copy(fails = r.fails + 1)
        if (n.fails >= MAX_FAILS) drop(provider, "$MAX_FAILS failures in a row") else put(provider, n)
    }

    /**
     * A row resolved with repair [repairId] reached confirmOk (first frame plus the runtime
     * check, spec 2.5): the repair is proven. Returns the spec 3.1 `heal` event the first
     * time (and only when [report] allows), else null.
     */
    fun proven(repairId: String, proofTitle: Long, report: Boolean, eventId: String, at: Long): JsonObject? {
        val r = PROVIDERS.firstNotNullOfOrNull { p -> get(p)?.takeIf { it.id == repairId } } ?: return null
        var cur = r
        if (cur.state != PROVEN) {
            cur = cur.copy(state = PROVEN, provenAt = now(), fails = 0)
            put(r.provider, cur)
            android.util.Log.i("Chitram", "[repair] ${r.provider} ${r.id} proven by a play of $proofTitle")
        }
        if (!report || cur.reported) return null
        val e = com.chitram.app.data.DeviceEvents.healPaths(r.provider, cur.fields, cur.was, proofTitle, eventId, at) ?: return null
        put(r.provider, cur.copy(reported = true))
        return e
    }

    // ---- attempt limits (spec 2.6) ----------------------------------------------

    private class Tries(val day: Long, val count: Int, val dpl: String?, val result: String?, val at: Long)

    private fun tries(k: String): Tries? = kv.get(k)?.split('|')?.let { p ->
        Tries(p.getOrNull(0)?.toLongOrNull() ?: return null, p.getOrNull(1)?.toIntOrNull() ?: 0,
            p.getOrNull(2)?.ifEmpty { null }, p.getOrNull(3)?.ifEmpty { null }, p.getOrNull(4)?.toLongOrNull() ?: 0L)
    }

    private fun today() = now() / DAY_MS

    /** Under the per-provider (2) and all-provider (3) daily caps. */
    fun mayAttempt(provider: String): Boolean {
        val d = today()
        val mine = tries(triesKey(provider))?.takeIf { it.day == d }?.count ?: 0
        val all = tries(ALL_TRIES)?.takeIf { it.day == d }?.count ?: 0
        return mine < PER_PROVIDER_DAY && all < ALL_DAY
    }

    /** The last attempt on this same deployment failed less than 24 h ago. */
    fun sameDplFailed(provider: String, dpl: String?): Boolean {
        val t = tries(triesKey(provider)) ?: return false
        return dpl != null && t.dpl == dpl && t.result != OK_RESULT && now() - t.at < DAY_MS
    }

    fun recordAttempt(provider: String, dpl: String?, result: String) {
        val d = today()
        val mine = tries(triesKey(provider))?.takeIf { it.day == d }?.count ?: 0
        val all = tries(ALL_TRIES)?.takeIf { it.day == d }?.count ?: 0
        kv.put(triesKey(provider), "$d|${mine + 1}|${dpl.orEmpty()}|$result|${now()}")
        kv.put(ALL_TRIES, "$d|${all + 1}|||${now()}")
        android.util.Log.i("Chitram", "[repair] $provider attempt ${mine + 1} today: $result (dpl ${dpl ?: "-"})")
    }

    companion object {
        const val TRIAL = "trial"; const val PROVEN = "proven"
        const val OK_RESULT = "trial"
        const val TRIAL_TTL_MS = 24 * 3600 * 1000L
        const val PROVEN_TTL_MS = 7 * 24 * 3600 * 1000L
        const val MAX_FAILS = 2
        const val PER_PROVIDER_DAY = 2
        const val ALL_DAY = 3
        const val DAY_MS = 24 * 3600 * 1000L
        /** The served config section names (OnDeviceResolver MAPPLE, VAPLAYER). */
        val PROVIDERS = listOf("mapple", "vaplayer")

        /** A stream that answered 403, 404 or 410: the signed path or its token is wrong (spec 2.5). */
        private val PATH_HTTP = Regex("(?i)\\b(?:http|response code:?)\\s*(403|404|410)\\b")

        /**
         * Review 734fdc8 finding 3: a play failure is evidence about a repair's paths only
         * when the row never framed, was resolved in this play (not a kept row), and a
         * stream request answered 403, 404 or 410.
         */
        fun playFailureCounts(reason: String?, framed: Boolean, resolvedAt: Long?, requestedAt: Long): Boolean =
            !framed && resolvedAt != null && resolvedAt >= requestedAt && reason != null && PATH_HTTP.containsMatchIn(reason)
        private const val ALL_TRIES = "resolve.repair.tries"
        fun key(provider: String) = "resolve.repair.$provider"
        fun triesKey(provider: String) = "resolve.repair.$provider.tries"
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    }
}

/** Reads [inner], writes only to memory: a trial resolve learns nothing into the real FrontBook. */
internal class OverlayKeyValue(private val inner: KeyValue) : KeyValue {
    private val mem = MemoryKeyValue()
    private val gone = HashSet<String>()
    override fun get(key: String): String? = synchronized(this) { if (key in gone) null else mem.get(key) ?: inner.get(key) }
    override fun put(key: String, value: String?) = synchronized(this) { if (value == null) gone += key else gone -= key; mem.put(key, value) }
}

/**
 * The background repair (spec 2.3 to 2.6), on the app scope, never on the play path. A
 * path failure arms it; it runs only while no player is open (review 734fdc8 finding 4:
 * 2.6 MB of scripts never download beside a playing film). A player opening stops a
 * running search; it is not counted and stays armed for the next close.
 */
class RepairRunner(
    private val scope: CoroutineScope,
    private val book: RepairBook,
    private val client: OkHttpClient,
    /** The real KeyValue: a trial resolve reads FrontBook order from it, never writes. */
    private val kv: KeyValue,
    private val config: () -> ResolveConfig,
    private val refreshConfig: suspend () -> ResolveConfig,
    private val offline: () -> Boolean = { false },
    private val metered: () -> Boolean = { false },
    /** A new trial: the provider's breaker opens again for the proof play. */
    private val onTrial: (String) -> Unit = {},
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val pending = java.util.concurrent.ConcurrentHashMap<String, PathFailure>()
    private val mutex = Mutex()
    private val openPlayers = java.util.concurrent.atomic.AtomicInteger()
    @Volatile private var job: Job? = null

    /** From the resolver (MappleResolver.onPathFailure): no request, no wait. */
    fun onPathFailure(f: PathFailure) {
        val cfg = config()
        if (!cfg.deviceRepair.allows(f.provider) || f.provider != MappleResolver.NAME) return
        // A repaired step failed: count it against the repair, no new search.
        val r = book.get(f.provider)
        if (r != null && r.fields[f.field] != null && r.fields[f.field] == f.values[f.field]) { book.failed(f.provider, r.id); return }
        if (pending.putIfAbsent(f.provider, f) != null) return
        android.util.Log.i("Chitram", "[repair] ${f.provider} ${f.step} HTTP ${f.code}: path signature, search when no player is open")
        maybeStart()
    }

    /** A player opened: no search beside it; a running one stops, uncounted. */
    fun playerOpened() {
        openPlayers.incrementAndGet()
        job?.let { if (it.isActive) { android.util.Log.i("Chitram", "[repair] player opened: search stopped, kept for the next close"); it.cancel() } }
    }

    /** A player closed: with none left open, an armed search runs. */
    fun playerClosed() {
        if (openPlayers.decrementAndGet() < 0) openPlayers.set(0)
        maybeStart()
    }

    @Synchronized private fun maybeStart() {
        if (openPlayers.get() > 0 || pending.isEmpty() || job?.isActive == true) return
        job = scope.launch { if (openPlayers.get() == 0) runPending() }
    }

    /** Tests: armed searches not yet done. */
    internal fun pendingCount() = pending.size

    /** Tests: waits until no search is running. */
    internal suspend fun awaitIdle() { while (true) { val j = job ?: return; if (!j.isActive) return; j.join() } }

    /** Runs every armed attempt now, one at a time. Results by provider (test seam). */
    suspend fun runPending(): Map<String, String> = mutex.withLock {
        val out = LinkedHashMap<String, String>()
        for ((p, f) in pending.entries.toList()) {
            val res = try { attempt(f) } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                "error: ${e.message}"
            }
            out[p] = res
            // Metered: wait for an unmetered network (spec 2.6), up to a day.
            if (res != WAIT_UNMETERED || now() - f.at > RepairBook.DAY_MS) pending.remove(p, f)
        }
        out
    }

    internal suspend fun attempt(f: PathFailure): String {
        if (!config().deviceRepair.allows(f.provider)) return "off"
        if (offline()) return "offline"
        if (metered()) return WAIT_UNMETERED
        if (!book.mayAttempt(f.provider)) return "limit"
        // Spec 2.2: the served config may already carry a fix; then the next resolve uses it.
        val served = runCatching { refreshConfig() }.getOrNull() ?: config()
        if (!served.deviceRepair.allows(f.provider)) return "off"
        val mapple = served.mapple
        val vals = MappleResolver.pathValues(mapple)
        if (vals[f.field] != f.values[f.field]) return "config-changed"
        val base = mapple.bases.firstOrNull()?.trimEnd('/') ?: return "no host"

        val budget = PathFinder.Budget()
        val http = client.newBuilder().addInterceptor(budget.interceptor).build()
        val finder = PathFinder(http.newBuilder().followRedirects(false).build(), mapple.userAgent, budget)
        val watchUrl = base + mapple.watchPath.replace("{type}", f.type).replace("{id}", "${f.id}")
        var dpl: String? = null
        val result = try {
            withTimeoutOrNull(budget.maxMs) {
                // Spec 2.3 step 1: the same deployment failed before: stop after the watch page.
                val found = finder.find(watchUrl, vals - "watchPath", f.field, PathFinder.MAPPLE_RULES, base) { d -> book.sameDplFailed(f.provider, d) }
                dpl = when (found) { is PathFinder.Result.Found -> found.dpl; is PathFinder.Result.NotRenamed -> found.dpl; is PathFinder.Result.Failed -> found.dpl }
                if (found is PathFinder.Result.Failed && found.why == PathFinder.SAME_DPL) return@withTimeoutOrNull "same-dpl"
                when (found) {
                    is PathFinder.Result.NotRenamed -> "not-renamed"
                    is PathFinder.Result.Failed -> "failed: ${found.why}"
                    is PathFinder.Result.Found -> test(found, f, mapple, base, http, dpl)
                }
            } ?: "failed: time cap ${budget.maxMs}ms"
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            if (offline()) return "offline" // aborted, not counted (spec 7.1)
            "failed: ${e.message}"
        }
        // A player opened mid-search (runCatching inside may have kept going): not counted, stays armed.
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        if (offline()) return "offline"
        if (result == "same-dpl") return result
        book.recordAttempt(f.provider, dpl, if (result.startsWith("trial")) RepairBook.OK_RESULT else result.substringBefore(':'))
        android.util.Log.i("Chitram", "[repair] ${f.provider} attempt: $result, ${budget.requests.get()} requests, ${budget.bytes} bytes")
        return result
    }

    /** Spec 2.4: cheapest first, then one full resolve with the trial config. */
    private suspend fun test(found: PathFinder.Result.Found, f: PathFailure, served: MappleConfig, base: String, http: OkHttpClient, dpl: String?): String {
        if (found.targets.isEmpty()) return "failed: no target"
        if (found.targets.values.any { it.isEmpty() }) return "failed: no candidate for ${found.targets.filterValues { it.isEmpty() }.keys}"
        val overlay = OverlayKeyValue(kv)
        val trialResolver = MappleResolver(http, HostBook(MemoryKeyValue(), now), overlay, now = now)
        // Review finding 5: FrontBook's best known fronts only; a dead first front costs about 3 requests.
        val fronts = trialFronts(FrontBook(overlay, now), served.fronts)
        val chosen = LinkedHashMap<String, String>()
        found.targets["sessionPath"]?.let { cands ->
            // One candidate: the full resolve below is its test (saves 2 requests).
            val ok = cands.singleOrNull() ?: cands.firstOrNull { c -> trialResolver.probeSession(served.copy(sessionPath = c), base, mediaType(f.type), "${f.id}") }
                ?: return "failed: no session candidate passed"
            chosen["sessionPath"] = ok
        }
        val rest = found.targets.filterKeys { it != "sessionPath" }
        for (combo in combos(rest).take(MAX_COMBOS)) {
            // One front at a time and the first hit wins: a candidate test, inside the 45-request cap
            // (29 script requests on 2026-12-26 before every field was decided).
            val trial = MappleResolver.withPaths(served, chosen + combo).copy(fronts = fronts, frontParallelism = 1, betterWaitMs = 0, betterWaitMaxMs = 0)
            val rows = runCatching { trialResolver.resolve(trial, f.type, f.id, f.season, f.episode, fresh = true) }.getOrNull()
            if (rows != null) {
                val fields = chosen + combo
                book.trial(f.provider, fields, fields.keys.associateWith { MappleResolver.pathValues(served).getValue(it) }, base, dpl)
                onTrial(f.provider)
                return "trial $fields"
            }
        }
        return "failed: no candidate set resolved"
    }

    companion object {
        const val WAIT_UNMETERED = "metered"
        const val MAX_COMBOS = 9
        const val TRIAL_FRONTS = 3

        /** The trial's fronts: FrontBook's order (best known first), skipped ones out, at most [TRIAL_FRONTS]. */
        internal fun trialFronts(book: FrontBook, fronts: List<String>): List<String> {
            val plan = book.plan(fronts)
            return plan.order.filter { it !in plan.skipped }.take(TRIAL_FRONTS).ifEmpty { fronts.take(TRIAL_FRONTS) }
        }

        /**
         * App wiring (review finding 6): the runner reads the served config, a trial closes
         * the provider's breaker, and the mapple resolver reports path failures to it.
         */
        fun wire(scope: CoroutineScope, book: RepairBook, client: OkHttpClient, kv: KeyValue, store: ResolveConfigStore,
                 onDevice: OnDeviceResolver, mapple: MappleResolver,
                 offline: () -> Boolean = { false }, metered: () -> Boolean = { false }): RepairRunner =
            RepairRunner(scope, book, client, kv, config = { store.current() }, refreshConfig = { store.refresh() },
                offline = offline, metered = metered, onTrial = { onDevice.repairReady(it) })
                .also { mapple.onPathFailure = it::onPathFailure }
        private fun mediaType(t: String) = if (t == "tv" || t == "series") "tv" else "movie"

        /** Every pick of one candidate per field, in rank order; one empty map for no fields. */
        internal fun combos(targets: Map<String, List<String>>): List<Map<String, String>> =
            targets.entries.fold(listOf(emptyMap())) { acc, (k, vs) -> acc.flatMap { m -> vs.map { m + (k to it) } } }
    }
}
