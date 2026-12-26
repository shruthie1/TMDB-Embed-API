package com.chitram.app.resolve

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * MultiMovies (VidBolt), resolved on the device (port of providers/multimovies.js).
 * Used when the VM is down or its multimovies row failed: one JSON call gives the
 * HLS master, whose EXT-X-MEDIA renditions carry the languages. Since 1.2.50 a
 * sacdn `/dash/` source is a dash-direct row: its signed index.mpd, played with
 * media3 DASH (StreamInterceptor signs the segments); `/hls/` sources keep the
 * bridge master.
 *
 * Not ported: the server's dead-audio-rendition probe and its "segments disguised
 * as images" probe. A row that cannot play fails in the player and the start
 * moves on; no language tag is dropped.
 *
 * Late heal (2026-12-19, server twin lateAskMs / lateRowsTtlMs): an ask still
 * unanswered when the ask phase ends runs on in [lateScope] up to [lateAskMs]
 * from its start. A 2xx then builds the sources this call never saw; those rows
 * are kept [LATE_ROWS_TTL_MS] for the title and carried by the next resolve (the
 * cached partial answer's background refresh, OnDevice.refreshPartial), so a slow
 * Telugu server is not lost to the step cap. They also go to `onLate` on arrival:
 * OnDevice keeps them in the StreamCache then, not one Play later.
 */
class MultiMoviesResolver(
    client: OkHttpClient,
    origin: String = ORIGIN,
    /** Per-master cap (server MASTER_TIMEOUT_MS): a slow master drops only its own row. */
    private val masterTimeoutMs: Long = MASTER_TIMEOUT_MS,
    /** Remembers the VidBolt host that last answered (7 days); a throwaway book when null. */
    hosts: HostBook? = null,
    /**
     * VidBolt hosts and resolvePath from resolve-config: the VM puts a verified
     * heal first in `bases`, so the device needs no title-page or scraper trail.
     * [origin] alone by default.
     */
    private val config: () -> MultiMoviesConfig = { MultiMoviesConfig(bases = listOf(origin)) },
    /** Ask-phase wait, from when the asks go out (server resolveStepMs). */
    private val resolveStepMs: Long = RESOLVE_STEP_MS,
    /** Server lateAskMs: how long an unanswered ask runs on after the ask phase. Null: cut at the step. */
    private val lateAskMs: Long? = LATE_ASK_MS,
    private val now: () -> Long = System::currentTimeMillis,
    /** Late asks and their row builds run here, past the caller's scope and budget. */
    private val lateScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    /** Cap on the embed-page (bootstrap) call (server bootstrapStepMs). */
    private val bootstrapStepMs: Long = BOOTSTRAP_STEP_MS,
    /** The ask phase also ends at budgetMs minus this, so late masters fit (server masterReserveMs). */
    private val masterReserveMs: Long = MASTER_RESERVE_MS,
    /** Cap on a row's first-segment check (server segmentCheckMs). */
    private val segmentCheckMs: Long = SEGMENT_CHECK_MS,
) {
    private val hosts = hosts ?: HostBook(com.chitram.app.data.MemoryKeyValue())
    /** Tried after the config hosts, so a config list without it never removes it (review I2). */
    private val builtIn = listOf(origin)

    /**
     * 8 s connect (review I1): covers the measured 7.6 s connect to a live
     * Cloudflare host. The resolver has no proxy fallback, so no 3 s here.
     */
    internal val http = client.newBuilder()
        .connectTimeout(com.chitram.app.data.Api.DEVICE_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .callTimeout(API_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    // Do not forward the title-bound bootstrap token to a redirect destination.
    // A late ask outlives the step cap: its call timeout covers lateAskMs (the ask phase caps by coroutine).
    private val apiHttp = http.newBuilder().callTimeout(maxOf(API_TIMEOUT_MS, resolveStepMs, lateAskMs ?: 0L), TimeUnit.MILLISECONDS)
        .followRedirects(false).followSslRedirects(false).build()

    /** A row a server brought after the ask phase, by title then master key (server lateRows). */
    private class LateRow(val row: Resolved, val server: String, val at: Long)
    private val lateRows = java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.ConcurrentHashMap<String, LateRow>>()

    /**
     * Header answers that are evidence (tel/tam/kan/hin/mal), by masterKey. Review of app
     * 1.2.110, fault 2: a header that landed after the rows must decide the next play too;
     * the next resolve of the file plans with it at once (no read, no wait).
     */
    private val headerMemo = object : LinkedHashMap<String, MpdResult>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, MpdResult>?) = size > HEADER_MEMO_MAX
    }

    private fun titlePath(type: String, tmdbId: Long, season: Int, episode: Int): String =
        if (type == "tv" || type == "series") "tv/$tmdbId/${season.coerceAtLeast(1)}/${episode.coerceAtLeast(1)}" else "movie/$tmdbId"

    private fun lateRowsFor(path: String): List<Pair<String, LateRow>> {
        val m = lateRows[path] ?: return emptyList()
        m.entries.removeIf { now() - it.value.at > LATE_ROWS_TTL_MS }
        if (m.isEmpty()) { lateRows.remove(path, m); return emptyList() }
        return m.entries.map { it.key to it.value }
    }

    /** Late rows kept for this title (tests and the log). */
    internal fun lateRows(type: String, tmdbId: Long, season: Int, episode: Int): List<Resolved> =
        lateRowsFor(titlePath(type, tmdbId, season, episode)).map { it.second.row }

    /**
     * Rows a server brought late on an earlier run of this title. Not carried when that
     * server answered 2xx this time (its answer is the truth now), nor when this run has
     * the master already.
     */
    private fun carry(path: String, seen: Set<String>, answered: (String) -> Boolean): List<Resolved> =
        lateRowsFor(path).filter { (k, e) -> k !in seen && !answered(e.server) }.map { it.second.row }

    /** The first row of [resolveAll], or null when there is none. Throws when the API call failed. */
    suspend fun resolve(type: String, tmdbId: Long, season: Int, episode: Int): Resolved? =
        resolveAll(type, tmdbId, season, episode).firstOrNull()

    /**
     * One row per VidBolt HLS master from EVERY VidBolt server (server twin:
     * providers/multimovies.js). The plain /api/resolve returns whichever server
     * VidBolt picks (RRR: `luna`, one unlabelled 720p row, while `callisto` had
     * the two Telugu masters, 2026-11-21), so each server is also asked with
     * `only=<id>` in parallel. Server ids come from the embed page's "servers"
     * JSON (cached [SERVER_LIST_TTL_MS]), [FALLBACK_SERVERS] until it is read.
     * The ask phase waits [RESOLVE_STEP_MS] from when the asks go out (after the embed
     * page, itself capped at [BOOTSTRAP_STEP_MS]) and ends by budgetMs minus
     * [MASTER_RESERVE_MS]; it ends earlier when all have answered. No settle after the plain answer (server
     * settleMs null): a 2 s settle cut the servers carrying the Telugu master
     * (Pushpa 2 857598: quantum/vega/dracula). Masters start as each answer lands, each capped at
     * [masterTimeoutMs] and by what is left of [budgetMs]; a dead or slow one
     * drops only its row. Rows keep ask order (plain first, then servers),
     * one per master ([masterKey]). Each source's own `language` labels a lone
     * generic rendition; "Original" labels nothing. Each sacdn source's
     * index.mpd audio `lang` then decides Telugu and corrects tam/kan/hin/mal
     * ([mpdLanguagePlan]); when an MPD fails the title falls back to "last
     * listed Telugu wins" ([teluguClaimWinner]).
     * `originalLang` is accepted for the caller and not used: "Original" is
     * never the TMDB language (server twin, 2026-11-22). Throws when no ask got a 2xx answer.
     * `onLate`: called with the rows a late-heal ask built, when they arrive (after this
     * call returned), so the caller keeps them at once, not on the next resolve.
     * `onHealed`: called once, with the urls of the rows this call returned (the anchors)
     * and every row the late asks built, when this answer was partial only because some
     * servers had not answered yet and every one of them then answered 2xx and all their
     * masters built. A 429, a timeout, an error or a dropped master never calls it.
     */
    @Suppress("UNUSED_PARAMETER")
    suspend fun resolveAll(type: String, tmdbId: Long, season: Int, episode: Int, originalLang: String? = null, budgetMs: Long = Long.MAX_VALUE,
                           onLate: ((List<Resolved>) -> Unit)? = null,
                           onHealed: ((List<String>, List<Resolved>) -> Unit)? = null): List<Resolved> {
        val t0 = System.currentTimeMillis()
        val cfg = config()
        fun left() = if (budgetMs == Long.MAX_VALUE) Long.MAX_VALUE else budgetMs - (System.currentTimeMillis() - t0)
        // Host probe = the resolve itself (no extra request). The host moves only
        // when it is dead (review I3): refused/reset, DNS failure, a 2xx that is not
        // JSON (parked page) or a 5xx on the plain resolve. A timeout, 403 or 429
        // fails the call and keeps the host. A 2xx with no source is the title, not
        // the host: the next host is not asked (VidBolt 429s after ~16 calls in 15 s)
        // and the 7-day pin is not refreshed.
        val (_, out) = hosts.heal(NAME, cfg.bases, builtIn) { base ->
            if (left() <= BUDGET_MARGIN_MS) return@heal HostBook.Probe.Dead(StepException("multimovies resolve", 0, "budget spent before $base"), counts = false)
            try {
                val rows = resolveAt(base, cfg.resolvePath, type, tmdbId, season, episode, left(), onLate, onHealed)
                HostBook.Probe.Ok(Result.success(rows), remember = rows.isNotEmpty() || hosts.healed(NAME) != base)
            } catch (x: HostDown) {
                android.util.Log.i("Chitram", "[multimovies] host $base dead (${x.error.message}): next host")
                HostBook.Probe.Dead(x.error)
            } catch (x: StepException) {
                android.util.Log.i("Chitram", "[multimovies] host $base kept (code ${x.code}): call failed, host not moved")
                HostBook.Probe.Ok(Result.failure(x), remember = false)
            }
        }
        return out.getOrThrow()
    }

    private suspend fun resolveAt(origin: String, resolvePath: String, type: String, tmdbId: Long, season: Int, episode: Int, budgetMs: Long,
                                  onLate: ((List<Resolved>) -> Unit)? = null,
                                  onHealed: ((List<String>, List<Resolved>) -> Unit)? = null): List<Resolved> = coroutineScope {
        val t0 = System.currentTimeMillis()
        val tv = type == "tv" || type == "series"
        val s = season.coerceAtLeast(1)
        val e = episode.coerceAtLeast(1)
        val path = titlePath(type, tmdbId, season, episode)
        val lease = kotlin.coroutines.coroutineContext[ResolveLeaseContext] ?: kotlin.coroutines.EmptyCoroutineContext
        val api = if (tv) "$origin$resolvePath?type=tv&id=$tmdbId&season=$s&episode=$e" else "$origin$resolvePath?type=movie&id=$tmdbId"
        val referer = "$origin/$path"
        val bootstrap = async {
            try {
                withTimeoutOrNull(minOf(bootstrapStepMs, budgetMs).coerceAtLeast(1)) {
                    http.fetch(Request.Builder().url(referer).apply {
                        VidboltProtocol.embedHeaders(UA, referer).forEach { (k, v) -> header(k, v) }
                    }.build())
                }
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                null // Legacy resolve APIs can outlive their embed page.
            }
        }
        fun left() = if (budgetMs == Long.MAX_VALUE) Long.MAX_VALUE else budgetMs - (System.currentTimeMillis() - t0) - BUDGET_MARGIN_MS
        val headers = streamHeaders(origin)

        val throttled = System.currentTimeMillis() < throttledUntil
        val listed = if (throttled) emptyList() else knownServers()
        val servers = (listed ?: FALLBACK_SERVERS).toMutableList()
        // Servers asked this call; cooled ones are skipped (server twin: per-server cooldown).
        val asked = mutableListOf<String>()
        val cooled = mutableListOf<String>()
        if (throttled) android.util.Log.i("Chitram", "[multimovies] vidbolt throttled (429): plain resolve only for $tmdbId")

        val events = Channel<Any>(Channel.UNLIMITED)
        val askJobs = mutableListOf<kotlinx.coroutines.Job>()
        // Arrival order: teluguClaimWinner reads the first answer that lists two Telugu sources.
        val answers = LinkedHashMap<String, Answer>()
        val masters = LinkedHashMap<String, kotlinx.coroutines.Deferred<Resolved?>>()
        // masterKey -> listed quality, for every progressive file source (mpdLanguagePlan twins).
        val files = LinkedHashMap<String, String?>()
        var pending = 0

        // Each ask's call, kept so an unanswered one can run on past the ask phase (late heal).
        val calls = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.Deferred<Answer>>()

        fun ask(label: String, server: String?) {
            pending++
            askJobs += launch {
                val boot = bootstrap.await()
                val token = boot?.takeIf { it.ok }?.body?.let(VidboltProtocol::token)
                val bootCode = boot?.code ?: 0
                if ((bootCode >= 400 && bootCode != 404) || (boot?.ok == true && "window.__vbTok" in boot.body && token == null)) {
                    events.trySend(Answer(label, code = if (bootCode >= 400) bootCode else 502))
                    return@launch
                }
                val url = if (server == null) api else "$api&only=${java.net.URLEncoder.encode(server, "UTF-8")}"
                val step = minOf(resolveStepMs, left())
                val a = if (step <= 0) Answer(label, timedOut = true) else {
                    val call = lateScope.async(lease) { askOnce(label, url, referer, token, if (lateAskMs == null) step else maxOf(step, lateAskMs)) }
                    calls[label] = call
                    withTimeoutOrNull(step) { call.await() } ?: Answer(label, timedOut = true)
                }
                events.trySend(a)
            }
        }

        // Each answer's sources (url, raw language) in arrival order, complete once the ask phase ends.
        val listedSources = kotlinx.coroutines.CompletableDeferred<List<List<Pair<String, String?>>>>()
        // index.mpd per sacdn source, started as its answer lands (server twin fetchMpd).
        val mpds = LinkedHashMap<String, kotlinx.coroutines.Deferred<MpdResult>>()
        // The title's language plan, complete after the ask phase plus at most masterTimeoutMs (the MPD GETs).
        val langPlan = kotlinx.coroutines.CompletableDeferred<LangPlan>()
        // Server twin fetchMp4Lang: the header of each listed-Telugu mp4 file, started as its
        // answer lands, in lateScope so it never holds the rows. The plan takes the answers in
        // by then; a later tel answer is kept in FileTags, and the player's file-tag pass
        // relabels the row after the first frame (FileTags.wants).
        val proofs = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.Deferred<MpdResult?>>()
        val proofDone = java.util.concurrent.ConcurrentHashMap<String, MpdResult>()
        val proofLengths = java.util.concurrent.ConcurrentHashMap<String, Double>()
        // masterKey -> the row built again with another plan language (the late re-plan below).
        val rebuild = java.util.concurrent.ConcurrentHashMap<String, (String?) -> Resolved>()
        fun startProof(k: String, url: String, quality: String?, hdrs: Map<String, String>) {
            if (proofs.containsKey(k)) return
            val memo = headerKey(url)
            synchronized(headerMemo) { headerMemo[memo] }?.let { known ->
                proofDone[k] = known
                known.durationSec?.let { if (it > 0) proofLengths[k] = it }
                proofs[k] = kotlinx.coroutines.CompletableDeferred(known)
                return
            }
            val cap = minOf(MP4_LANG_TIMEOUT_MS, left()).coerceAtLeast(1)
            proofs[k] = lateScope.async(lease) {
                val r = mp4Proof(tmdbId, url, quality, hdrs, cap) { sec -> proofLengths[k] = sec }
                if (r != null) { proofDone[k] = r; synchronized(headerMemo) { headerMemo[memo] = r } }
                if (provenTelugu(r)) FileTags.remember(url, FileTags.Tags(listOf(TELUGU), FileTags.MP4_SOURCE))
                r
            }
        }

        // Selfheal F: what VidBolt listed vs what this call kept, with a reason per
        // drop (server twin lib/selfheal/dropAccount.js). Counting only.
        fun account(rows: List<Resolved>, done: Map<String, Resolved?> = emptyMap()): List<Resolved> {
            val tally = DropBook.Tally(NAME)
            val skipped = answers.values.filter { it.ok }.flatMap { it.skipped }.map(::masterKey).toSet() - masters.keys
            tally.found(masters.size + skipped.size)
            tally.drop("unsupported-kind", skipped.size)
            tally.drop("master-unreadable", done.values.count { it == null })
            tally.finish(rows.size, rows.count { !it.segmentRefused })
            return rows
        }

        // One GET per MPD: the language evidence AND, for a dash-direct row, its liveness
        // (200 with a Representation). Capped like a master: the MPD is now the row's master.
        fun mpdFetch(mpdUrl: String) = async { fetchMpd(mpdUrl, headers, minOf(masterTimeoutMs, left())) }

        fun master(url: String, raw: String?, quality: String?, hdrs: Map<String, String>) = async {
            val m = fetchMaster(url, hdrs, minOf(masterTimeoutMs, left()), quality) ?: return@async null
            // Server twin firstSegmentRefused: runs beside the plan wait, capped at
            // SEGMENT_CHECK_MS; no answer is "unknown", not dead.
            val seg = async { segmentRefused(m, hdrs, minOf(segmentCheckMs, left())) }
            // "Original" labels nothing (sourceLanguage). The title's plan
            // (MPD tags, or last-listed-wins when an MPD failed) decides the
            // language stamped on a lone generic rendition.
            val d = langPlan.await().sources[masterKey(url)]
            rebuild[masterKey(url)] = { lang -> hlsRow(url, m, lang, hdrs) }
            val row = hlsRow(url, m, if (d != null) d.language else sourceLanguage(raw), hdrs)
            val refused = seg.await()
            if (refused == null) row else {
                // Kept, never dropped (its language stays visible): it sinks and fails over at once.
                android.util.Log.i("Chitram", "[multimovies] first segment refused for $tmdbId: http $refused (${url.toHttpUrlOrNull()?.host ?: "?"}), row sinks")
                row.copy(segmentRefused = true)
            }
        }

        // A progressive file (VidBolt kind "mp4"): no playlist. Its first bytes are the check.
        fun fileJob(url: String, raw: String?, quality: String?, hdrs: Map<String, String>) = async {
            val code = async { fileRefused(url, hdrs, minOf(segmentCheckMs, left())) }
            val k = masterKey(url)
            val d = langPlan.await().sources[k]
            val refused = code.await()
            // Its own tel header, in after the plan but before this row (no wait for it): a
            // proven claim keeps Telugu, as the plan would have said. Only tel is applied late.
            val late = d?.drop == true && d.listed == TELUGU && provenTelugu(proofDone[k])
            if (late) android.util.Log.i("Chitram", "[multimovies] telugu-claim kept for $tmdbId: $k proven tel by its own header (after the plan)")
            rebuild[k] = { lang -> fileRow(url, quality, lang, hdrs, proofLengths[k]) }
            val row = fileRow(url, quality, if (late) TELUGU else if (d != null) d.language else sourceLanguage(raw), hdrs, proofLengths[k])
            if (refused == null) row else {
                android.util.Log.i("Chitram", "[multimovies] first bytes refused for $tmdbId: http $refused (${url.toHttpUrlOrNull()?.host ?: "?"}), row sinks")
                row.copy(segmentRefused = true)
            }
        }

        // A sacdn /dash/ source plays its signed index.mpd directly (media3 DASH): the
        // bridge master is not fetched (dash-hls-bridge out of quota, CF 1027, 2026-11-22).
        // Its row lives when the MPD answered 200 with a Representation.
        fun dashJob(k: String, mpdUrl: String, raw: String?, mpd: kotlinx.coroutines.Deferred<MpdResult>) = async {
            val m = mpd.await()
            if (!m.ok) {
                android.util.Log.i("Chitram", "[multimovies] dash-direct $tmdbId $k dropped: ${m.error}")
                return@async null
            }
            val d = langPlan.await().sources[k]
            rebuild[k] = { lang -> dashRow(k, mpdUrl, m, lang, headers) }
            dashRow(k, mpdUrl, m, if (d != null) d.language else sourceLanguage(raw), headers)
        }

        ask(DEFAULT, null)
        fun askServer(id: String) {
            if (cooling(id)) { cooled += id; return }
            asked += id
            ask(id, id)
        }
        servers.toList().forEach { askServer(it) }
        if (!throttled) {
            pending++
            askJobs += launch {
                val ids = try {
                    withTimeoutOrNull(minOf(bootstrapStepMs, left()).coerceAtLeast(1)) {
                        val r = bootstrap.await()
                        if (r?.ok == true) parseServerIds(r.body) else null
                    }
                } catch (x: Exception) {
                    if (x is kotlinx.coroutines.CancellationException) throw x
                    null
                }
                events.trySend(EmbedIds(ids))
            }
        }

        // The asks go out when the embed page settles: the wait is measured from then.
        askJobs += launch { bootstrap.await(); events.trySend(BootDone(System.currentTimeMillis() - t0)) }
        var askStart: Long? = null

        // Ask phase. Only this loop touches servers / answers / masters.
        var why = "all answered"
        // The reserve never takes more than half a small budget (a second host gets what is left).
        val budgetCap = if (budgetMs == Long.MAX_VALUE) Long.MAX_VALUE else budgetMs - minOf(masterReserveMs, budgetMs / 2)
        while (pending > 0) {
            val elapsed = System.currentTimeMillis() - t0
            // Server twin settleMs null: every asked server gets the full wait, a late Telugu answer included.
            val askCap = (askStart ?: bootstrapStepMs) + resolveStepMs
            val stopAt = minOf(askCap, budgetCap)
            if (elapsed >= stopAt) { why = if (budgetCap < askCap) "budget cap" else "step cap"; break }
            val ev = withTimeoutOrNull(stopAt - elapsed) { events.receive() } ?: continue
            if (ev is BootDone) { askStart = ev.at; continue }
            pending--
            when (ev) {
                is Answer -> {
                    answers[ev.label] = ev
                    if (ev.code == 429) throttledUntil = System.currentTimeMillis() + THROTTLE_COOLDOWN_MS
                    val named = ev.server
                    if (!throttled && ev.ok && named != null && named !in servers) { servers += named; askServer(named) }
                    for ((url, lang) in ev.sources) masterKey(url).let { k ->
                        if (k !in masters) {
                            val mpdUrl = mpdUrlOf(url)
                            val hdrs = if (ev.noReferrer) noReferrerHeaders() else headers
                            if (url in ev.files) {
                                files[k] = ev.qualities[url]
                                if (mpdUrl == null && sourceLanguage(lang) == TELUGU) startProof(k, url, ev.qualities[url], hdrs)
                                masters[k] = fileJob(url, lang, ev.qualities[url], hdrs)
                            } else if (mpdUrl != null) {
                                val f = mpdFetch(mpdUrl)
                                mpds[k] = f
                                masters[k] = dashJob(k, mpdUrl, lang, f)
                            } else masters[k] = master(url, lang, ev.qualities[url], hdrs)
                        }
                    }
                }
                is EmbedIds -> {
                    val ids = ev.ids
                    if (ids == null) {
                        android.util.Log.i("Chitram", "[multimovies] server list unreadable, using ${servers.joinToString(",")}")
                    } else {
                        serverList = ids to System.currentTimeMillis()
                        ids.filter { it !in servers }.forEach { servers += it; askServer(it) }
                    }
                }
            }
        }
        askJobs.forEach { it.cancel() }
        events.close()
        listedSources.complete(answers.values.filter { it.ok }.map { it.sources })

        // A 429 is VidBolt limiting our whole IP, not this server: the streak is left as is.
        asked.forEach { if (answers[it]?.code == 429) releaseProbe(it) else recordServer(it, answers[it]?.ok == true) }
        val labels = listOf(DEFAULT) + asked
        val summary = labels.joinToString(" ") { l ->
            val a = answers[l]
            when {
                a == null -> "$l=cut"
                a.timedOut -> "$l=timeout"
                !a.ok -> "$l=error(${a.code.takeIf { it > 0 }?.let { "HTTP $it" } ?: a.error})"
                else -> "$l=${a.sources.size}" + if (l == DEFAULT && a.server != null) "(${a.server})" else ""
            }
        }
        android.util.Log.i("Chitram", "[multimovies] servers for $tmdbId after ${System.currentTimeMillis() - t0}ms ($why): $summary" + if (cooled.isEmpty()) "" else " cooled=${cooled.joinToString(",")}")

        // Late heal: an ask cut by the step cap runs on (lateAskMs); a 2xx then builds the
        // sources this call never saw and keeps them for the title (server twin).
        val late = labels.filter { l -> answers[l].let { it == null || it.timedOut } && calls[l] != null }
        // label -> its late rows when the late answer was 2xx and every new master built; null otherwise.
        val heals = HashMap<String, kotlinx.coroutines.Deferred<List<Resolved>?>>()
        calls.forEach { (l, c) -> if (lateAskMs == null || l !in late) c.cancel() }
        if (lateAskMs != null && late.isNotEmpty()) {
            val known = masters.keys.toSet()
            val baseLists = answers.values.filter { it.ok }.map { it.sources }
            val baseMpds = mpds.toMap()
            val baseFiles = files.toMap()
            val baseProofs = proofs.toMap()
            late.forEach { l -> heals[l] = healLate(l, calls.getValue(l), path, tmdbId, known, baseLists, baseMpds + baseProofs, baseFiles, headers, lease, t0, onLate) }
        }
        val short = labels.filter { answers[it]?.ok != true }
        // Server twin partialHeal: partial only because some servers had not answered yet.
        // When every one of them answers 2xx and all their masters build, the answer is complete.
        fun watchHeal(returned: List<Resolved>, dropped: Int) {
            val cb = onHealed ?: return
            if (throttled || dropped > 0 || short.isEmpty() || !short.all { it in heals }) return
            val waits = short.map { heals.getValue(it) }
            lateScope.launch(lease) {
                val outcomes = waits.map { runCatching { it.await() }.getOrNull() }
                if (outcomes.any { it == null }) {
                    android.util.Log.i("Chitram", "[multimovies] partial stays for $tmdbId: late answers incomplete")
                    return@launch
                }
                val lateBuilt = outcomes.flatMap { it!! }
                android.util.Log.i("Chitram", "[multimovies] partial-healed for $tmdbId: ${short.joinToString(",")} answered, ${lateBuilt.size} late row(s)")
                runCatching { cb(returned.map { it.url }, lateBuilt) }
            }
        }

        if (masters.isEmpty()) {
            val carried = if (short.isNotEmpty() || throttled) carry(path, emptySet()) { answers[it]?.ok == true } else emptyList()
            if (carried.isNotEmpty()) {
                android.util.Log.i("Chitram", "[multimovies] late rows carried for $tmdbId: ${carried.size}")
                watchHeal(carried, 0)
                return@coroutineScope account(carried.map { it.copy(incomplete = true) })
            }
            val def = answers[DEFAULT]
            // Empty is trusted only when VidBolt said so: the plain resolve (which
            // walks every server) or every listed server answered 2xx.
            if (def?.ok == true || (asked.isNotEmpty() && asked.all { answers[it]?.ok == true })) {
                android.util.Log.i("Chitram", "[multimovies] no hls source for $tmdbId")
                return@coroutineScope account(emptyList())
            }
            val err = StepException("multimovies resolve", def?.code ?: 0, summary)
            val dead = def != null && !def.ok && !def.timedOut && (def.dead || def.code >= 500 || def.error == NOT_JSON)
            throw if (dead) HostDown(err) else err
        }

        val lists = listedSources.await()
        val mpdsDone = mpds.mapValues { it.value.await() }
        // Header answers already in; one still out is no entry now (never waited for).
        val proofsIn = proofDone.toMap()
        proofs.keys.filter { it !in proofsIn && proofs[it]?.isCompleted != true }.forEach {
            android.util.Log.i("Chitram", "[multimovies] mp4-lang $tmdbId $it: no answer before the rows, relabelled later if proven")
        }
        val plan = mpdLanguagePlan(lists, mpdsDone + proofsIn, files)
        if (plan.fallback) {
            android.util.Log.i("Chitram", "[multimovies] mpd-lang fallback for $tmdbId: ${plan.why} - last listed Telugu wins")
            val winner = plan.winner
            plan.sources.forEach { (k, d) ->
                if (d.drop && d.reason == "mpd") android.util.Log.i("Chitram", "[multimovies] telugu-claim dropped for $tmdbId: $k listed Telugu, its own header says ${d.mpd}")
                else if (d.drop) android.util.Log.i("Chitram", "[multimovies] telugu-claim dropped for $tmdbId: $k listed Telugu, " +
                    if (!winner.isNullOrEmpty()) "kept $winner (listed later)" else "claims never listed together - none kept")
                else if (d.listed == TELUGU && winner != null && winner != k && provenTelugu((mpdsDone + proofsIn)[k]))
                    android.util.Log.i("Chitram", "[multimovies] telugu-claim kept for $tmdbId: $k proven tel by its own header")
            }
        } else {
            plan.sources.forEach { (k, d) ->
                if (d.language != d.listed || d.drop) android.util.Log.i("Chitram", "[multimovies] mpd-lang fix for $tmdbId: $k listed ${d.listed ?: "-"}, mpd ${d.mpd ?: "-"} -> ${if (d.drop) "unverified" else d.language}")
            }
        }
        android.util.Log.i("Chitram", plan.line(tmdbId.toString()))
        // This plan covers these files now: an older late relabel of theirs no longer applies.
        lists.flatten().forEach { (u, _) -> FileTags.forgetPlan(u) }
        langPlan.complete(plan)
        val done = masters.mapValues { it.value.await() }
        replanLate(tmdbId, lists, mpdsDone, files, proofs.filterKeys { it !in proofsIn }, proofDone, done, rebuild, lease)
        val seen = HashSet<String>()
        val rows = labels.flatMap { l -> answers[l]?.sources.orEmpty() }
            .mapNotNull { (url, _) -> masterKey(url).takeIf { seen.add(it) }?.let { done[it] } }
            .let { found ->
                val carried = carry(path, seen) { answers[it]?.ok == true }
                if (carried.isNotEmpty()) android.util.Log.i("Chitram", "[multimovies] late rows carried for $tmdbId: ${carried.size}")
                found + carried
            }
        android.util.Log.i("Chitram", "[multimovies] ${rows.size} of ${masters.size} master(s) for $tmdbId in ${System.currentTimeMillis() - t0}ms")
        android.util.Log.i("Chitram", "[multimovies] dash-direct $tmdbId sources=${rows.count { it.dash }} bridge=${rows.count { !it.dash && unwrap(it.url) != it.url }}")
        // 1.2.67: a partial answer (throttled, a server cut/timed out/failed, a master dropped) is
        // marked incomplete so the cache keeps it 5 min, not 30 (server twin multimovies.js:811-823).
        val dropped = done.values.count { it == null }
        if (throttled || short.isNotEmpty() || dropped > 0) {
            android.util.Log.i("Chitram", "[multimovies] partial for $tmdbId:${if (throttled) " throttled" else ""}${if (short.isEmpty()) "" else " unheard=${short.joinToString(",")}"}${if (dropped > 0) " dropped=$dropped" else ""}")
            watchHeal(rows, dropped)
            return@coroutineScope account(rows.map { it.copy(incomplete = true) }, done)
        }
        account(rows, done)
    }

    /**
     * Review of app 1.2.110, faults 1 and 2. The rows never wait for a header read; one that
     * lands after them is planned here with the same rule ([mpdLanguagePlan], as the server,
     * which waits for it). Each built row whose languages the full plan changes goes to
     * [FileTags.replan], so the rows shown and the kept rows take it (FileTags.applyPlan).
     * A row loses a label only on contrary proof of its own: a tam/kan/hin/mal header.
     */
    private fun replanLate(tmdbId: Long, lists: List<List<Pair<String, String?>>>, mpds: Map<String, MpdResult>, files: Map<String, String?>,
                           waiting: Map<String, kotlinx.coroutines.Deferred<MpdResult?>>, proofDone: Map<String, MpdResult>,
                           done: Map<String, Resolved?>, rebuild: Map<String, (String?) -> Resolved>, lease: kotlin.coroutines.CoroutineContext) {
        if (waiting.isEmpty()) return
        // 1.2.110 gap 1: a header that landed while the masters were built is planned now, before
        // the rows go out, so the rows and the kept copy carry it (OnDeviceResolver applies the plan).
        val inNow = waiting.keys.filter { it in proofDone }.toSet()
        if (inNow.isNotEmpty()) relabelLate(tmdbId, lists, mpds, files, proofDone.toMap(), done, rebuild)
        if (inNow.size == waiting.size) return
        lateScope.launch(lease) {
            waiting.values.forEach { runCatching { it.await() }.onFailure { x -> if (x is kotlinx.coroutines.CancellationException) throw x } }
            if (waiting.keys.none { it in proofDone && it !in inNow }) return@launch
            relabelLate(tmdbId, lists, mpds, files, proofDone.toMap(), done, rebuild)
        }
    }

    private fun relabelLate(tmdbId: Long, lists: List<List<Pair<String, String?>>>, mpds: Map<String, MpdResult>, files: Map<String, String?>,
                            proofDone: Map<String, MpdResult>, done: Map<String, Resolved?>, rebuild: Map<String, (String?) -> Resolved>) {
        val plan = mpdLanguagePlan(lists, mpds + proofDone, files)
        for ((k, row) in done) {
            if (row == null) continue
            val build = rebuild[k] ?: continue
            val was = OnDeviceResolver.toSource(row, NO_CODECS).languages
            val now = OnDeviceResolver.toSource(build(plan.sources[k]?.language), NO_CODECS).languages
            if (now == was) continue
            if (!mayRelabel(was, now, proofDone[k])) continue
            android.util.Log.i("Chitram", "[multimovies] late header plan for $tmdbId: $k ${was.ifEmpty { listOf("-") }} -> ${now.ifEmpty { listOf("-") }}")
            FileTags.replan(row.url, now)
        }
    }

    /** One /api/resolve ask, capped at [cap] (the step, or lateAskMs for a late ask). */
    private suspend fun askOnce(label: String, url: String, referer: String, token: String?, cap: Long): Answer = try {
        withTimeoutOrNull(cap) {
            val r = apiHttp.fetch(Request.Builder().url(url).apply {
                VidboltProtocol.resolveHeaders(UA, referer, token).forEach { (k, v) -> header(k, v) }
            }.build())
            if (!r.ok) return@withTimeoutOrNull Answer(label, code = r.code)
            val body = MappleResolver.obj(r.body) ?: return@withTimeoutOrNull Answer(label, code = r.code, error = NOT_JSON)
            val stream = body["stream"] as? JsonObject
            // kind "mp4": a progressive file (server atlas, bcdnt.hakunaymatata.com, 2026-12-19).
            val all = (stream?.get("sources") as? JsonArray).orEmpty()
                .mapNotNull { it as? JsonObject }
                .filter { str(it, "url") != null }
            val listed = all.filter { str(it, "kind") == "hls" || str(it, "kind") == "mp4" }
            val sources = listed.map { o -> str(o, "url")!! to str(o, "language") }
            Answer(label, ok = true, code = r.code, server = stream?.let { str(it, "server") }, sources = sources,
                qualities = listed.associate { o -> str(o, "url")!! to str(o, "quality") },
                files = listed.filter { str(it, "kind") == "mp4" }.map { str(it, "url")!! }.toSet(),
                skipped = (all - listed.toSet()).map { str(it, "url")!! }.toSet(),
                noReferrer = (stream?.get("noReferrer") as? JsonPrimitive)?.contentOrNull == "true")
        } ?: Answer(label, timedOut = true)
    } catch (x: Exception) {
        if (x is kotlinx.coroutines.CancellationException) throw x
        // Refused, reset, DNS: the host is gone. A socket/call timeout is not.
        Answer(label, error = x.message ?: x.javaClass.simpleName, dead = x !is java.io.InterruptedIOException)
    }

    /** One GET per MPD: its language evidence and, for a dash-direct row, its liveness. */
    private suspend fun fetchMpd(mpdUrl: String, headers: Map<String, String>, cap: Long): MpdResult {
        if (cap <= 0) return MpdResult(false, error = "budget spent")
        return try {
            withTimeoutOrNull(cap) {
                val r = http.fetch(Request.Builder().url(mpdUrl).apply { headers.forEach { (k, v) -> header(k, v) } }.build())
                when {
                    !r.ok -> MpdResult(false, error = "HTTP ${r.code}")
                    !r.body.contains("<MPD") -> MpdResult(false, error = "not an MPD")
                    else -> mpdInfo(r.body)
                }
            } ?: MpdResult(false, error = "no answer in ${cap}ms")
        } catch (x: Exception) {
            if (x is kotlinx.coroutines.CancellationException) throw x
            MpdResult(false, error = x.message ?: x.javaClass.simpleName)
        }
    }

    /**
     * Server twin segmentStatus (providers/multimovies.js): the first variant's
     * first segment, Range bytes=0-15. Its HTTP code when the variant or the
     * segment answered non-2xx; null when both answered, or no answer in [cap]
     * (unknown), or the master has no variant. The variant is read only as far
     * as its first URI (relay variants are 0.5-1.2 MB).
     */
    private suspend fun segmentRefused(m: Master, headers: Map<String, String>, cap: Long): Int? {
        val variant = m.firstVariant ?: return null
        if (cap <= 0) return null
        // The calls carry the deadline too: a blocking read ignores the coroutine timeout.
        val deadline = System.currentTimeMillis() + cap
        return withTimeoutOrNull(cap + 250) {
            fun call(url: String, range: Boolean) = FirstSegment.bounded(http.newCall(Request.Builder().url(url).apply {
                headers.forEach { (k, v) -> header(k, v) }
                if (range) header("Range", "bytes=0-15")
            }.build()), deadline)
            try {
                kotlinx.coroutines.runInterruptible(Dispatchers.IO) { FirstSegment.status(::call, variant)?.takeIf { it !in 200..299 } }
            } catch (x: Exception) {
                if (x is kotlinx.coroutines.CancellationException) throw x
                null
            }
        }
    }

    /**
     * The HLS master, or null (no answer in [cap], an error, no video level). A media
     * playlist (server vega, 2026-12-19: no variants, its segments play) is one level at
     * the listed [quality], with one untagged track for the source language, and is its
     * own first variant for the segment check.
     */
    private suspend fun fetchMaster(url: String, headers: Map<String, String>, cap: Long, quality: String? = null): Master? {
        if (cap <= 0) return null
        val m = withTimeoutOrNull(cap) {
            try {
                val reply = http.fetch(Request.Builder().url(url).apply { headers.forEach { (k, v) -> header(k, v) } }.build())
                if (reply.ok) Hls.parse(reply.body, url) else null
            } catch (x: Exception) {
                if (x is kotlinx.coroutines.CancellationException) throw x
                null
            }
        }
        if (m != null && m.isMaster && m.levels.isEmpty() && m.firstVariant == null) {
            val h = listedHeight(quality)
            return m.copy(levels = listOf(com.chitram.app.data.Level(height = h, quality = if (h > 0) "${h}p" else null)),
                audio = listOf(AudioTrack(null, "Audio", true)), firstVariant = url)
        }
        return m?.takeIf { it.levels.isNotEmpty() }
    }

    /** HTTP code when a progressive file's first bytes are refused (non-2xx), else null (timeout: unknown). */
    private suspend fun fileRefused(url: String, headers: Map<String, String>, cap: Long): Int? {
        if (cap <= 0) return null
        val deadline = System.currentTimeMillis() + cap
        return withTimeoutOrNull(cap + 250) {
            try {
                kotlinx.coroutines.runInterruptible(Dispatchers.IO) {
                    val c = FirstSegment.bounded(http.newCall(Request.Builder().url(url).apply {
                        headers.forEach { (k, v) -> header(k, v) }
                        header("Range", "bytes=0-15")
                    }.build()), deadline)
                    try { c.execute().use { r -> r.code.takeIf { it !in 200..299 } } } finally { c.cancel() }
                }
            } catch (x: Exception) {
                if (x is kotlinx.coroutines.CancellationException) throw x
                null
            }
        }
    }

    /**
     * Server twin fetchMp4Lang: a listed-Telugu mp4 file's own header ([Mp4AudioLang]), with
     * the row's own headers, every read inside [cap] ms. A known code (MPD_EVIDENCE) is an
     * entry for the plan: tel proves the claim, tam/kan/hin/mal contradict it. Any other
     * code, no answer, or moov at the end: null (no entry, today's rule and label).
     * [onLength]: the mvhd length when the header states one.
     */
    private suspend fun mp4Proof(tmdbId: Long, url: String, quality: String?, headers: Map<String, String>, cap: Long, onLength: (Double) -> Unit = {}): MpdResult? {
        val deadline = System.currentTimeMillis() + cap
        val info = withTimeoutOrNull(cap.coerceAtLeast(1)) {
            Mp4AudioLang.infoOf { start, end ->
                kotlinx.coroutines.runInterruptible(Dispatchers.IO) {
                    val c = FirstSegment.bounded(http.newCall(Request.Builder().url(url).apply {
                        headers.forEach { (k, v) -> header(k, v) }
                        header("Range", "bytes=$start-$end")
                    }.build()), deadline)
                    try {
                        c.execute().use { r ->
                            // 200: the host ignored Range; the bytes from 0 hold [start, end].
                            if (r.code != 206 && r.code != 200) throw java.io.IOException("HTTP ${r.code}")
                            val src = r.body?.source() ?: throw java.io.IOException("no body")
                            val want = end - start + 1
                            if (r.code == 200) { src.request(end + 1); src.skip(minOf(start, src.buffer.size)); src.buffer.readByteArray(minOf(want, src.buffer.size)) }
                            else { src.request(want); src.buffer.readByteArray(minOf(want, src.buffer.size)) }
                        }
                    } finally { c.cancel() }
                }
            }
        }
        info?.durationSec?.let { if (it > 0) onLength(it) }
        val lang = info?.lang
        val evidence = lang?.let { MPD_EVIDENCE[it] }
        android.util.Log.i("Chitram", "[multimovies] mp4-lang $tmdbId ${url.toHttpUrlOrNull()?.host ?: "?"} ${quality ?: "?"} listed Telugu: header ${lang ?: "-"}" +
            when { evidence == TELUGU -> " - proven"; evidence != null -> " - contradicts ($evidence), never wins"; else -> " - not proof, label unchanged" })
        return if (evidence != null) MpdResult(true, lang, header = "mp4", durationSec = info?.durationSec) else null
    }

    /** One progressive file (VidBolt kind "mp4"): one level at the listed quality, the source language stamped. */
    private fun fileRow(url: String, quality: String?, lang: String?, headers: Map<String, String>, durationSec: Double? = null) = Resolved(
        provider = "multimovies",
        label = "MultiMovies",
        url = url,
        headers = headers,
        segmentToken = null,
        audio = withSourceLanguage(listOf(AudioTrack(null, "Audio", true)), lang),
        levels = listedHeight(quality).takeIf { it > 0 }?.let { listOf(com.chitram.app.data.Level(height = it, quality = "${it}p")) }.orEmpty(),
        codecs = null,
        key = "multimovies-${masterKey(url)}",
        progressive = true,
        durationSec = durationSec,
    )

    private fun hlsRow(url: String, m: Master, lang: String?, headers: Map<String, String>) = Resolved(
        provider = "multimovies",
        label = "MultiMovies",
        url = url,
        headers = headers,
        segmentToken = null,
        audio = withSourceLanguage(m.audio, lang),
        levels = m.levels.sortedByDescending { it.height },
        codecs = m.codecs,
        variantCodecs = m.variantCodecs,
        // Stable id from the master (review I4): a re-resolve in another order keeps each row's language.
        key = "multimovies-${masterKey(url)}",
    )

    // A sacdn /dash/ source plays its signed index.mpd directly (media3 DASH); the
    // bridge master is not fetched. Its row lives when the MPD answered 200 with a Representation.
    private fun dashRow(k: String, mpdUrl: String, m: MpdResult, lang: String?, headers: Map<String, String>) = Resolved(
        provider = "multimovies",
        label = "MultiMovies",
        url = mpdUrl,
        headers = headers,
        segmentToken = null,
        // One audio AdaptationSet, named like the bridge's lone "Audio"
        // rendition, so the plan's language is stamped the same way.
        audio = withSourceLanguage(listOf(AudioTrack(null, "Audio", true)), lang),
        levels = m.levels.sortedByDescending { it.height },
        codecs = m.codecs,
        key = "multimovies-$k",
        dash = true,
        durationSec = m.durationSec,
    )

    /**
     * Server late-heal: waits for [call] (a server cut by the step cap); a 2xx builds the
     * sources this run never saw with the title's language plan (the duplicate rule: no MPD
     * evidence and this run already had a Telugu claim, so a late claim is not stamped), and
     * keeps them [LATE_ROWS_TTL_MS]. A row it cannot build is not added; nothing is dropped.
     */
    private fun healLate(label: String, call: kotlinx.coroutines.Deferred<Answer>, path: String, tmdbId: Long, known: Set<String>,
                         baseLists: List<List<Pair<String, String?>>>, baseMpds: Map<String, kotlinx.coroutines.Deferred<MpdResult?>>, baseFiles: Map<String, String?>,
                         headers: Map<String, String>, lease: kotlin.coroutines.CoroutineContext, t0: Long,
                         onLate: ((List<Resolved>) -> Unit)? = null): kotlinx.coroutines.Deferred<List<Resolved>?> =
        lateScope.async(lease) {
            val late = try { call.await() } catch (x: Exception) { return@async null }
            if (!late.ok) {
                android.util.Log.i("Chitram", "[multimovies] late-heal $label for $tmdbId: ${if (late.timedOut) "no answer in ${lateAskMs}ms" else "error ${late.code.takeIf { it > 0 } ?: late.error}"}")
                return@async null
            }
            val fresh = late.sources.filter { masterKey(it.first) !in known }.distinctBy { masterKey(it.first) }
            if (fresh.isEmpty()) {
                android.util.Log.i("Chitram", "[multimovies] late-heal $label for $tmdbId: ${late.sources.size} source(s), none new")
                return@async emptyList()
            }
            val freshMpds = fresh.mapNotNull { (u, _) -> mpdUrlOf(u)?.let { masterKey(u) to (it to fetchMpd(it, headers, masterTimeoutMs)) } }.toMap()
            // Server twin startEvidence(late): a fresh listed-Telugu file's header, capped at MP4_LANG_TIMEOUT_MS.
            val lengths = java.util.concurrent.ConcurrentHashMap<String, Double>()
            val freshProofs = coroutineScope {
                fresh.filter { (u, raw) -> u in late.files && mpdUrlOf(u) == null && sourceLanguage(raw) == TELUGU }.map { (u, _) ->
                    val k = masterKey(u)
                    async { mp4Proof(tmdbId, u, late.qualities[u], if (late.noReferrer) noReferrerHeaders() else headers, MP4_LANG_TIMEOUT_MS) { lengths[k] = it }?.let { k to it } }
                }.awaitAll().filterNotNull().toMap()
            }
            val got = baseMpds.mapNotNull { (k, d) -> runCatching { d.await() }.getOrNull()?.let { k to it } }.toMap() + freshMpds.mapValues { it.value.second } + freshProofs
            val plan = mpdLanguagePlan(baseLists + listOf(late.sources), got, baseFiles + late.files.associate { masterKey(it) to late.qualities[it] })
            val baseClaims = baseLists.flatten().filter { sourceLanguage(it.second) == TELUGU }.map { masterKey(it.first) }.distinct().size
            if (plan.fallback && baseClaims > 0) fresh.forEach { (u, _) ->
                plan.sources[masterKey(u)]?.let { d -> if (d.listed == TELUGU && !d.drop && !provenTelugu(got[masterKey(u)])) { d.language = null; d.drop = true; d.reason = "duplicate" } }
            }
            val built = fresh.mapNotNull { (u, raw) ->
                val k = masterKey(u)
                val d = plan.sources[k]
                val lang = if (d != null) d.language else sourceLanguage(raw)
                val dash = freshMpds[k]
                val hdrs = if (late.noReferrer) noReferrerHeaders() else headers
                val row = if (u in late.files) fileRow(u, late.qualities[u], lang, hdrs, lengths[k])
                    else if (dash != null) dash.second.takeIf { it.ok }?.let { dashRow(k, dash.first, it, lang, headers) }
                    else fetchMaster(u, hdrs, masterTimeoutMs, late.qualities[u])?.let { hlsRow(u, it, lang, hdrs) }
                row?.let { k to it }
            }
            if (built.isEmpty()) {
                android.util.Log.i("Chitram", "[multimovies] late-heal $label for $tmdbId: ${fresh.size} new source(s), no row built")
                return@async null
            }
            val kept = lateRows.getOrPut(path) { java.util.concurrent.ConcurrentHashMap() }
            val at = now()
            built.forEach { (k, row) -> kept[k] = LateRow(row, label, at) }
            android.util.Log.i("Chitram", "[multimovies] late-heal $label for $tmdbId: ${built.size} row(s) kept ${LATE_ROWS_TTL_MS / 1000}s " +
                "(${built.joinToString(", ") { (_, r) -> r.audio.mapNotNull { it.language }.joinToString("/").ifEmpty { "?" } }}) after ${System.currentTimeMillis() - t0}ms")
            // Kept on arrival by the caller too (server twin: a late-settled answer is cached when it lands).
            onLate?.let { cb -> runCatching { cb(built.map { it.second }) }.onFailure { x -> android.util.Log.i("Chitram", "[multimovies] late-heal $label for $tmdbId: not kept: ${x.javaClass.simpleName}") } }
            // A source that built no row (APK twin of "a dropped master is partial") keeps the run partial.
            if (built.size == fresh.size) built.map { it.second } else null
        }

    private class Answer(
        val label: String,
        val ok: Boolean = false,
        val timedOut: Boolean = false,
        val code: Int = 0,
        val error: String? = null,
        val server: String? = null,
        val sources: List<Pair<String, String?>> = emptyList(),
        /** The fetch threw a non-timeout error (refused, reset, DNS). */
        val dead: Boolean = false,
        /** Listed quality per source url ("1080p"). */
        val qualities: Map<String, String?> = emptyMap(),
        /** Source urls with `kind:"mp4"`: one progressive file each. */
        val files: Set<String> = emptySet(),
        /** Selfheal F: source urls listed with a kind this resolver does not play (dash, mkv, ...). */
        val skipped: Set<String> = emptySet(),
        /** `stream.noReferrer`: the VidBolt player sends no Referer (its file CDN answers 429 to one). */
        val noReferrer: Boolean = false,
    )
    private class EmbedIds(val ids: List<String>?)
    /** The embed page settled at [at] ms after the call start: the asks go out then. */
    private class BootDone(val at: Long)
    /** The plain resolve says the host itself is gone: [HostBook] tries the next host. */
    private class HostDown(val error: StepException) : Exception(error.message)

    companion object {
        const val ORIGIN = "https://vidbolt.xyz"
        /** HostBook name; the same key the backend heals under. */
        const val NAME = "multimovies"
        const val UA = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36"
        private const val API_TIMEOUT_MS = 10_000L
        const val MASTER_TIMEOUT_MS = 8_000L
        /** Server mpdTimeoutMs, the cap on one mp4 header read (fetchMp4Lang). */
        const val MP4_LANG_TIMEOUT_MS = 2_500L
        /** Files whose header answer is kept for the next resolve ([headerMemo]). */
        private const val HEADER_MEMO_MAX = 300
        /** Languages only: codecs play no part in them (OnDeviceResolver.toSource). */
        private val NO_CODECS = com.chitram.app.data.CodecSupport { _, _ -> null }
        /**
         * Cap on a row's first-segment check (server segmentCheckMs). Was 1.5 s:
         * 1641520 (2026-12-23) gave its 403 at 1.6 to 6.6 s, so a dead row went
         * out unmarked and cost the viewer 14 s.
         */
        const val SEGMENT_CHECK_MS = 5_000L
        /**
         * Ask-phase wait from when the asks go out (server resolveStepMs). Was 5 s from the
         * call start: prod 2026-12-17..19 had 16 asks time out at it (comet 7, quantum 6);
         * Nov measured vega 9.2 s and quantum 10.8 s.
         */
        const val RESOLVE_STEP_MS = 12_000L
        /** Cap on the embed-page (bootstrap) call (server bootstrapStepMs). */
        const val BOOTSTRAP_STEP_MS = 5_000L
        /** Server masterReserveMs: prod after-phase time p90 2.46 s, 101 of 110 runs within 2.5 s. */
        const val MASTER_RESERVE_MS = 2_500L
        /** Server lateAskMs: an unanswered ask runs on this long from its start. */
        const val LATE_ASK_MS = 20_000L
        /** Server lateRowsTtlMs: late rows are carried this long per title. */
        const val LATE_ROWS_TTL_MS = 5 * 60 * 1000L
        /** After an HTTP 429 from VidBolt, only the plain resolve runs for this long (about 16 calls in ~15 s gave 429, 2026-11-21). */
        const val THROTTLE_COOLDOWN_MS = 60_000L
        private const val DEFAULT = "default"
        private const val NOT_JSON = "not JSON"
        /** vidbolt.xyz/movie/579974 embed page "servers", 2026-11-21. */
        val FALLBACK_SERVERS = listOf("orion", "callisto", "luna", "vega", "quantum", "quasar")
        const val SERVER_LIST_TTL_MS = 6 * 60 * 60 * 1000L

        /** Last server list read from an embed page, with the time it was read. */
        @Volatile private var serverList: Pair<List<String>, Long>? = null
        @Volatile private var throttledUntil = 0L
        internal fun knownServers(): List<String>? = serverList?.takeIf { System.currentTimeMillis() - it.second < SERVER_LIST_TTL_MS }?.first
        /** Tests only: forget the cached server list and any 429 cooldown. */
        internal fun resetServerState() { serverList = null; throttledUntil = 0L; synchronized(health) { health.clear() } }

        /**
         * Per-server cooldown (owner ruling 2026-11-21, server twin in providers/multimovies.js):
         * [COOLDOWN_STREAK] asks in a row with no 2xx answer (cut, timeout, error; a 429 leaves the streak as is), across
         * titles, and the server is not asked for [COOLDOWN_MS]. After that one ask probes it:
         * 2xx clears the streak, anything else starts another hour. callisto (the Telugu
         * server) is never cooled.
         */
        const val COOLDOWN_STREAK = 3
        const val COOLDOWN_MS = 60 * 60 * 1000L
        private val NEVER_COOLED = setOf("callisto")
        internal class Health(var streak: Int = 0, var until: Long = 0L, var probing: Boolean = false)
        private val health = HashMap<String, Health>()

        /** True when [id] must not be asked now; claims the single probe once the hour is over. */
        internal fun cooling(id: String): Boolean = synchronized(health) {
            if (id in NEVER_COOLED) return false
            val h = health.getOrPut(id) { Health() }
            if (h.streak < COOLDOWN_STREAK) return false
            if (System.currentTimeMillis() < h.until || h.probing) return true
            h.probing = true
            android.util.Log.i("Chitram", "[multimovies] server-cooldown probe $id streak=${h.streak}")
            false
        }

        /** A 429 answer: streak and hour unchanged, only the probe claim is released. */
        internal fun releaseProbe(id: String) = synchronized(health) { health[id]?.probing = false }

        internal fun recordServer(id: String, ok: Boolean) = synchronized(health) {
            val h = health.getOrPut(id) { Health() }
            h.probing = false
            if (ok) {
                if (h.streak >= COOLDOWN_STREAK) android.util.Log.i("Chitram", "multimovies: server-cooldown $id off streak=0")
                h.streak = 0; h.until = 0L
            } else {
                h.streak += 1
                if (h.streak >= COOLDOWN_STREAK && id !in NEVER_COOLED) {
                    h.until = System.currentTimeMillis() + COOLDOWN_MS
                    android.util.Log.i("Chitram", "multimovies: server-cooldown $id on streak=${h.streak}")
                }
            }
        }

        /** Tests only: a copy of one server's health, and a way to end its hour early. */
        internal fun serverHealth(id: String): Health = synchronized(health) { health[id]?.let { Health(it.streak, it.until, it.probing) } ?: Health() }
        internal fun endCooldown(id: String) = synchronized(health) { health[id]?.until = 0L }

        /** Server ids from the embed page's config JSON (`"servers":[{"id":"orion",...}]`), or null (server parseServerIds). */
        internal fun parseServerIds(html: String?): List<String>? {
            val m = Regex(""""servers"\s*:\s*(\[[^\]]*])""").find(html ?: return null) ?: return null
            val ids = Regex(""""id"\s*:\s*"([^"]*)""").findAll(m.groupValues[1]).map { it.groupValues[1] }
                .filter { Regex("^[a-z0-9_-]{1,32}$", RegexOption.IGNORE_CASE).matches(it) }.distinct().toList()
            return ids.ifEmpty { null }
        }
        /** Left of the caller's budget after the masters, so the outer budget never fires first. */
        private const val BUDGET_MARGIN_MS = 250L
        private val SACDN_ID = Regex("""/(\d{10,})_""")

        /** A url's inner target: `?url=` wrappers (m3u8-proxy, dash-hls-bridge) decoded, up to 3 deep. */
        internal fun unwrap(url: String): String {
            var u = url
            repeat(3) {
                val inner = u.toHttpUrlOrNull()?.queryParameter("url")?.takeIf { it.startsWith("http") } ?: return u
                u = inner
            }
            return u
        }

        /**
         * Stable id for one master across re-resolves: the sacdn encode id when
         * the url names one, else a hash of the inner host and path (the query
         * holds rotating signatures and keys).
         */
        internal fun masterKey(url: String): String {
            val inner = unwrap(url)
            SACDN_ID.find(inner)?.let { return it.groupValues[1] }
            val h = inner.toHttpUrlOrNull()
            val stem = if (h != null) h.host + h.encodedPath else inner.substringBefore('?')
            val d = java.security.MessageDigest.getInstance("SHA-1").digest(stem.toByteArray())
            return d.take(5).joinToString("") { "%02x".format(it) }
        }
        fun streamHeaders(origin: String) = mapOf("User-Agent" to UA, "Referer" to "$origin/", "Origin" to origin)
        private fun str(o: JsonObject, k: String) = (o[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

        /** A rendition NAME that says nothing about language (server GENERIC_AUDIO_NAME). */
        private val GENERIC_AUDIO_NAME = Regex("""^(audio|audio\s*\d+|track\s*\d*|default|main|aac|stereo|sound)$""", RegexOption.IGNORE_CASE)
        private val NO_LANGUAGE_CODE = Regex("^(und|unk|mul|zxx)$", RegexOption.IGNORE_CASE)

        /** "[4] Telugu", "1. English", "Hindi (Original)" -> "Telugu", "English", "Hindi" (server cleanName). */
        internal fun cleanName(name: String?): String =
            (name ?: "").replace(Regex("""^\s*(\[\d+]|\d+[.)])\s*"""), "").replace(Regex("""\s*\(.*\)\s*$"""), "").trim()

        private const val TELUGU = "Telugu"

        private const val MPD_HOST = "sacdn.hakunaymatata.com"
        private val SIGNED = listOf("Policy", "Signature", "Key-Pair-Id")
        /**
         * MPD audio `lang` that counts as evidence (server MPD_EVIDENCE). Against
         * speech ID on 13 titles (2026-11-22): tel 6 of 6, tam/kan/hin 4 of 4;
         * `eng` 0 of 1 (Vikram's Tamil) and `und` carry no evidence.
         */
        private val MPD_EVIDENCE = mapOf("tel" to TELUGU, "te" to TELUGU, "tam" to "Tamil", "ta" to "Tamil",
            "kan" to "Kannada", "kn" to "Kannada", "hin" to "Hindi", "hi" to "Hindi", "mal" to "Malayalam", "ml" to "Malayalam")

        /**
         * Server mpdUrlOf: the signed index.mpd beside a sacdn DASH master, from
         * any `?url=` wrapper (the bridge drops the DASH `lang`). The CloudFront
         * query signs the whole /dash/<id>/ folder. Null when not sacdn or unsigned.
         */
        internal fun mpdUrlOf(url: String): String? {
            val layers = mutableListOf<okhttp3.HttpUrl>()
            var u = url
            for (i in 0 until 4) {
                val h = u.toHttpUrlOrNull() ?: break
                layers += h
                u = h.queryParameter("url")?.takeIf { it.startsWith("http") } ?: break
            }
            val target = layers.lastOrNull() ?: return null
            if (target.host != MPD_HOST || !Regex("^/dash/[^/]+/").containsMatchIn(target.encodedPath)) return null
            val from = layers.asReversed().firstOrNull { l -> SIGNED.all { l.queryParameter(it) != null } } ?: return null
            val q = SIGNED.joinToString("&") { "$it=" + java.net.URLEncoder.encode(from.queryParameter(it)!!, "UTF-8").replace("+", "%20").replace("%7E", "~") }
            return "https://$MPD_HOST" + target.encodedPath.substringBeforeLast('/') + "/index.mpd" + "?" + q
        }

        /** Server mpdAudioLang: the one audio AdaptationSet `lang`, lower case, or null (none or several). */
        internal fun mpdAudioLang(text: String): String? =
            Regex("""<AdaptationSet\b[^>]*>""").findAll(text).map { it.value }
                .filter { Regex("""contentType="audio"|mimeType="audio/""").containsMatchIn(it) }
                .mapNotNull { Regex("""\slang="([^"]*)"""").find(it)?.groupValues?.get(1)?.trim()?.lowercase()?.takeIf(String::isNotEmpty) }
                .toSet().singleOrNull()

        internal class MpdResult(val ok: Boolean, val lang: String? = null, val error: String? = null,
                                 val levels: List<com.chitram.app.data.Level> = emptyList(), val codecs: String? = null,
                                 /** MPD `mediaPresentationDuration`, seconds (server lib/media/mpdHls.js isoSeconds); null when absent. */
                                 val durationSec: Double? = null,
                                 /** "mp4": the answer is an mp4 file's own header (server fetchMp4Lang), not an MPD. */
                                 val header: String? = null)

        /** Server provenTelugu: the source's own tag (MPD or mp4 header) says tel/te. */
        internal fun provenTelugu(e: MpdResult?): Boolean = e != null && e.ok && e.lang?.let { MPD_EVIDENCE[it] } == TELUGU
        /** Server contradictsTelugu: its own tag names another known language (tam/kan/hin/mal; eng and und are no evidence). */
        internal fun contradictsTelugu(e: MpdResult?): Boolean = e != null && e.ok && e.lang?.let { MPD_EVIDENCE[it] }.let { it != null && it != TELUGU }
        /** Its own header names a known language other than [label] (tam/kan/hin/mal/tel; eng and und are no evidence). */
        internal fun contradicts(e: MpdResult?, label: String): Boolean =
            e != null && e.ok && e.lang?.let { MPD_EVIDENCE[it] }.let { it != null && !it.equals(label, true) }
        /**
         * 1.2.110 gap 1: a late plan may move a row from [was] to [now] only when every label it
         * loses is contradicted by the row's own header ([own]). Gaining a label needs no proof.
         */
        internal fun mayRelabel(was: List<String>, now: List<String>, own: MpdResult?): Boolean =
            was.filter { w -> now.none { it.equals(w, true) } }.all { contradicts(own, it) }
        /**
         * 1.2.110 gap 4: the header memo's key for one file (server mp4AudioProbe cacheKey):
         * host+path, so a re-signed url (new sign/t) still hits; where the path names no file
         * (no dot in its last part) the query is the file, so it joins the key ([FileTags.fileKey]).
         */
        internal fun headerKey(url: String): String = FileTags.fileKey(url)

        /** ISO 8601 duration ("PT2H41M28.5S") in seconds, or null when absent or zero (server isoSeconds). */
        internal fun isoSeconds(v: String?): Double? = com.chitram.app.player.MpdHls.isoSeconds(v)?.takeIf { it > 0 }

        private val REPRESENTATION = Regex("""<Representation\b[^>]*>""")
        private fun attr(tag: String, name: String) = Regex("""\s$name="([^"]*)"""").find(tag)?.groupValues?.get(1)

        /**
         * A 200 MPD body: alive when it lists at least one Representation. Video
         * Representations (with a height) become levels, highest first; codecs are
         * the distinct video then audio codec strings ("hev1,mp4a.40.2"), so a
         * device without HEVC ranks the row last (CodecSupport). The audio `lang`
         * feeds the language plan.
         */
        internal fun mpdInfo(text: String): MpdResult {
            val reps = REPRESENTATION.findAll(text).map { it.value }.toList()
            if (reps.isEmpty()) return MpdResult(false, error = "no Representation")
            val video = reps.filter { attr(it, "height") != null }
            val levels = video.mapNotNull { r ->
                val h = attr(r, "height")?.toIntOrNull() ?: return@mapNotNull null
                com.chitram.app.data.Level(height = h, quality = "${h}p", bandwidth = attr(r, "bandwidth")?.toLongOrNull() ?: 0, codecs = attr(r, "codecs"))
            }
            val codecs = (video + reps.filter { it !in video }).mapNotNull { attr(it, "codecs") }.distinct().joinToString(",").ifEmpty { null }
            val total = Regex("""<MPD\b[^>]*>""").find(text)?.value?.let { attr(it, "mediaPresentationDuration") }
            return MpdResult(true, lang = mpdAudioLang(text), levels = levels, codecs = codecs, durationSec = isoSeconds(total))
        }
        internal class SourcePlan(val listed: String?, var language: String?, var drop: Boolean = false, var reason: String? = null, var mpd: String? = null)
        internal class LangPlan(val fallback: Boolean, val why: String?, val claims: Int, val tel: Int, val fixed: Int, val sources: Map<String, SourcePlan>,
                                /** Fallback only: the unproven claim that keeps Telugu ("" none, null nothing to drop). */
                                val winner: String? = null) {
            /** The greppable per-title line (server twin). */
            fun line(id: String) = "[multimovies] mpd-lang $id claims=$claims tel=$tel fixed=$fixed fallback=${if (fallback) 1 else 0}"
        }

        /**
         * Server mpdLanguagePlan. `lists`: each answer's (url, raw language) in
         * arrival order; `mpd`: masterKey -> result (no entry: no MPD).
         *  - MPD tel/te: Telugu, whatever the label (Devara "Kurdish sub").
         *  - Listed Telugu with any other or no tag: Telugu dropped, unverified.
         *  - A listed language contradicted by tam/kan/hin/mal: the tag.
         *  - eng, und, no tag: the label stands.
         * Any MPD failed, or a Telugu claim without one: [teluguClaimWinner] for the whole title,
         * except that a Telugu claim proven by its own MPD tel/te never drops.
         */
        internal fun mpdLanguagePlan(lists: List<List<Pair<String, String?>>>, mpd: Map<String, MpdResult>,
                                     files: Map<String, String?> = emptyMap()): LangPlan {
            val sources = LinkedHashMap<String, SourcePlan>()
            for ((url, raw) in lists.flatten()) masterKey(url).let { k -> if (k !in sources) sourceLanguage(raw).let { sources[k] = SourcePlan(it, it) } }
            val claims = sources.values.count { it.listed == TELUGU }
            val failed = sources.keys.filter { mpd[it]?.ok == false }
            // An mp4 header that is not tel is no MPD: the title stays on the fallback.
            val unsigned = sources.filter { (k, s) -> s.listed == TELUGU && (k !in mpd || (mpd[k]?.header == "mp4" && !provenTelugu(mpd[k]))) }.keys
            if (failed.isNotEmpty() || unsigned.isNotEmpty()) {
                // Server twin (Dhootha 200946, 2026-12-26): proven claims never drop; contradicted
                // claims never win; only the unproven follow "last listed wins".
                fun contradicted(k: String) = sources[k]?.listed == TELUGU && contradictsTelugu(mpd[k])
                val open = lists.map { l -> l.filter { !contradicted(masterKey(it.first)) } }
                val winner = teluguClaimWinner(lists, ::contradicted)
                val twins = mp4Twins(open, winner, files)
                val others = sources.count { (k, s) -> s.listed == TELUGU && !contradicted(k) }
                sources.forEach { (k, s) ->
                    if (s.listed != TELUGU || provenTelugu(mpd[k])) return@forEach
                    if (contradicted(k)) { if (others > 0) { s.language = null; s.drop = true; s.reason = "mpd"; s.mpd = mpd[k]?.lang } }
                    else if (winner != null && winner != k && k !in twins) { s.language = null; s.drop = true; s.reason = "duplicate" }
                }
                val why = listOfNotNull(
                    failed.takeIf { it.isNotEmpty() }?.joinToString(",", "mpd failed ") { "$it(${mpd[it]?.error})" },
                    unsigned.takeIf { it.isNotEmpty() }?.joinToString(",", "no mpd for Telugu claim "),
                ).joinToString("; ")
                return LangPlan(true, why, claims, 0, 0, sources, winner)
            }
            var tel = 0
            var fixed = 0
            sources.forEach { (k, s) ->
                val code = mpd[k]?.lang
                s.mpd = code
                val evidence = code?.let { MPD_EVIDENCE[it] }
                when {
                    evidence == TELUGU -> { tel++; if (s.listed != TELUGU) { s.language = TELUGU; fixed++ } }
                    s.listed == TELUGU -> { s.language = null; s.drop = true; s.reason = "mpd"; fixed++ }
                    evidence != null && s.listed != null && evidence != s.listed -> { s.language = evidence; fixed++ }
                }
            }
            return LangPlan(false, null, claims, tel, fixed, sources)
        }

        /**
         * Server mp4Siblings: when the winning Telugu claim is a progressive file, the other
         * Telugu files of the same answer at another quality are the same listing (atlas lists
         * each language at 1080p and 480p, 2026-12-19) and keep Telugu. HLS claims are untouched.
         * [files]: masterKey -> listed quality of every file source.
         */
        internal fun mp4Twins(lists: List<List<Pair<String, String?>>>, winner: String?, files: Map<String, String?>): Set<String> {
            if (winner.isNullOrEmpty() || winner !in files) return emptySet()
            val out = HashSet<String>()
            for (l in lists) {
                if (l.none { masterKey(it.first) == winner }) continue
                l.forEach { (u, raw) -> masterKey(u).let { k -> if (k in files && sourceLanguage(raw) == TELUGU && files[k] != files[winner]) out += k } }
            }
            return out
        }

        private val LISTED_HEIGHT = Regex("\\b(2160|1440|1080|720|480|360)p\\b", RegexOption.IGNORE_CASE)
        internal fun listedHeight(quality: String?): Int =
            LISTED_HEIGHT.find(quality.orEmpty())?.groupValues?.get(1)?.toIntOrNull() ?: 0

        fun noReferrerHeaders() = mapOf("User-Agent" to UA)

        /**
         * Server teluguClaimWinner. Two sources of one title may each say
         * "Telugu"; live 2026-11-22, RRR lists 5820588283537016992 and
         * 5355663801620775816 as Telugu, and speech ID reads the first as Tamil
         * (ta 0.60) and the second as Telugu (te 1.00), as the owner hears.
         * Only the LAST Telugu claim in the first answer listing two or more
         * stands. Claims never listed together: "" (none stands). One claim or
         * none: null (nothing to drop). `lists`: each answer's (url, raw language).
         * [out]: a claim its own header contradicts. It never wins but keeps its place in the
         * listing: an answer listing it beside another claim still orders them, and the last
         * claim in it that is not out wins (server twin; review of app 1.2.110, fault 3:
         * [[A 1080p, B 480p tam], [C]] lost Telugu on all three rows; A, as at b2f8b37, keeps it).
         */
        internal fun teluguClaimWinner(lists: List<List<Pair<String, String?>>>, out: (String) -> Boolean = { false }): String? {
            fun claims(list: List<Pair<String, String?>>) = list.filter { sourceLanguage(it.second) == TELUGU }.map { masterKey(it.first) }.distinct()
            if (lists.flatMap { claims(it) }.distinct().count { !out(it) } < 2) return null
            for (l in lists) claims(l).let { keys -> val open = keys.filter { !out(it) }; if (keys.size >= 2 && open.isNotEmpty()) return open.last() }
            return ""
        }

        /**
         * VidBolt's per-source `language` when it names a KNOWN audio language
         * (server sourceLanguage + knownLanguage). "<lang> sub/subs/subbed/
         * subtitles" carry the original audio with subtitles: never a language.
         * "Original" names no language, never the TMDB one: live 2026-11-22,
         * Vidrift's RRR "Original" (TMDB te) is byte-identical to the "English"
         * MovieBox source (speech ID ta/hi), Jailer's (TMDB ta) to a Malayalam
         * one (ml 1.00). Junk like "Hindi dubbed" or "Dual Audio" is null.
         */
        internal fun sourceLanguage(raw: String?): String? {
            val v = raw?.trim().orEmpty()
            if (v.isEmpty() || Regex("""\bsub(s|bed|titles?)?$""", RegexOption.IGNORE_CASE).containsMatchIn(v)) return null
            if (v.equals("original", true)) return null
            return com.chitram.app.data.Ranking.knownLanguageName(v)
        }

        /**
         * Server audioFromMaster precedence: a real master LANGUAGE wins. The
         * source language is stamped only when the master has exactly ONE
         * audio rendition, untagged (or `und`) with a generic or no NAME: one
         * source language cannot name several renditions (review C1).
         * Anything else keeps its NAME. Nothing is dropped.
         */
        internal fun withSourceLanguage(audio: List<AudioTrack>, sourceLang: String?): List<AudioTrack> {
            if (sourceLang == null || audio.size != 1) return audio
            val a = audio.single()
            val code = a.language?.trim().orEmpty()
            val name = cleanName(a.name)
            val tagged = code.isNotEmpty() && !NO_LANGUAGE_CODE.matches(code)
            return if (!tagged && (name.isEmpty() || GENERIC_AUDIO_NAME.matches(name))) listOf(a.copy(language = sourceLang)) else audio
        }
    }
}
