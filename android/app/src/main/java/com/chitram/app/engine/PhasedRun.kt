package com.chitram.app.engine

import com.chitram.app.data.Level
import com.chitram.app.data.SubtitleRef
import com.chitram.app.engine.parts.AskCoolDown
import com.chitram.app.engine.parts.ClaimPlan
import com.chitram.app.engine.parts.SessionStep
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.FileTags
import com.chitram.app.resolve.FirstSegment
import com.chitram.app.resolve.Hls
import com.chitram.app.resolve.Master
import com.chitram.app.resolve.Mp4AudioLang
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.fetch
import com.chitram.app.resolve.shared.SourceKey
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Runs a phased source ([PhasedParts.runs]) on the device. The order (Node steps asksSession.js,
 * asksPlan.js, asksPhased.js, asksBook.js, 3proof.js, 4rows.js, lateRows.js):
 * 1. hosts: the served seed field (heal.startHost.seedField), the record's own copy, then source.base; the
 *    next host only when this one is dead (refused, reset, DNS, a 5xx or a non-JSON plain answer).
 * 2. session: the page; its values ({v.<name>}, {v.url}) go with every ask. failOn statuses fail the run; another
 *    4xx, a network error or the step time (onError continue) go on without values. A marker without a value fails.
 * 3. the ask list (askEach.listPath from the session text, kept cacheMs, withKept, else the fallback), less items
 *    paused or cooled (sources.sourceCoolDown); under the plain ask's 429 pause only the plain ask and the items
 *    this call read go out.
 * 4. every ask at once (the plain ask plus one per item, askEach.query); the phase ends when all answered, stepMs
 *    after it started, or at the budget less min(reserveMs, budget/2). An answer naming an unknown item asks it
 *    (listPath.addNamed). A cut ask runs on to lateMs: its new rows are kept keepMs for the title (late.lateRows).
 * 5. each listed source as its answer lands: a file kind (fields.fileEntries) is a progressive row; a source in
 *    the evidence MPD folder plays its signed MPD (the MPD is its own evidence); else its master is read (a media
 *    playlist is one row, media.mediaPlaylistRow). Its first segment or bytes are checked (verify.firstSegment,
 *    one alternate header profile on a 403 or 429); a refused row is kept and marked.
 * 6. languages: each row's stated language (statedText) on a lone generic rendition (stated.oneRendition); one claim
 *    per title wins with the record's evidence (oneClaimWins: MPD tag, file header).
 * 7. rows in ask order, one per source (pick.sameFile), playback headers (fields.noReferrer keeps only the listed
 *    ones); incomplete when an ask failed in any way, was cut or paused, or a source built no row.
 * Values never logged: session values. No server names here.
 */
class PhasedRun(client: OkHttpClient, private val deps: EngineDeps, private val lateScope: CoroutineScope = LATE_SCOPE) {
    // The engine guard (https, public address); media reads cut at the bound, not refused.
    private val http = JsonSourceEngine.guarded(client, cutBodies = true).newBuilder().connectTimeout(8_000, TimeUnit.MILLISECONDS).callTimeout(30_000, TimeUnit.MILLISECONDS).build()

    private class SessionFail(val status: Int?, message: String) : Exception(message)
    private class HostDown(val result: EngineResult.Failed) : Exception(result.message)

    /** One ask's outcome. */
    private class Answer(val label: String, val plain: Boolean, val ok: Boolean = false, val timedOut: Boolean = false, val status: Int = 0,
                         val error: String? = null, val dead: Boolean = false, val root: JsonElement? = null,
                         val sources: List<Listed> = emptyList(), val skipped: Int = 0, val noReferrer: Boolean = false, val named: String? = null)
    /** One listed source: url, stated language, listed quality, a file kind. */
    private class Listed(val url: String, val stated: String?, val quality: String?, val file: Boolean)
    /** [audio0]: the row's tracks before the plan's stamp (a late re-plan stamps them again). */
    private class Built(val row: Resolved?, val label: String, val audio0: List<AudioTrack> = emptyList())
    private class LateRow(val row: Resolved, val ask: String, val at: Long)

    /** The record's settings, read once per run. */
    private inner class Set(val rec: EngineRecord) {
        val src = rec.source
        val session = obj(obj(src["session"])?.get("request"))!!
        val failOn = SessionStep.failOnOf(str(session["failOn"]))
        val step = (src["requests"] as JsonArray)[0] as JsonObject
        val noFollow = str(src["stepRedirects"]) == "answer"
        val sv = obj(src["sources"])!!
        val ask = obj(sv["askEach"])!!
        val asName = str(ask["as"]) ?: "item"
        val plain = obj(ask["plain"])
        val plainLabel = plain?.let { str(it["label"]) ?: "default" }
        val each = str(obj(ask["query"])?.get("each")) ?: ""
        val listPath = obj(ask["listPath"])
        val phased = obj(sv["phased"])
        val stepMs = num(phased?.get("stepMs")) ?: 12_000L
        val reserveMs = num(phased?.get("reserveMs")) ?: 0L
        val lateMs = num(phased?.get("lateMs"))
        val trustPlainOrAll = str(sv["emptyTrust"]) == "plainOrAll"
        val coolDown = AskCoolDown.of(rec.id, obj(sv["sourceCoolDown"]), deps.now)
        // statuses.throttled (default [429], Node jsonSourceParts DEFAULT_STATUSES): only these park the provider for its
        // Retry-After (Node throttleError, throttleScope 'provider'). Another 429 is a plain failure: Node books it as an
        // error and the next call asks again (under the plain ask's own hostPause429Ms pause, the plain ask first).
        val throttledStatuses = (obj(src["statuses"])?.get("throttled") as? JsonArray)?.mapNotNull { num(it)?.toInt() }?.toSet() ?: setOf(429)
        fun parks(status: Int?) = status != null && status in throttledStatuses
        val f = obj(src["fields"])!!
        val entries = obj(f["fileEntries"])
        val fileKinds = (entries?.get("kinds") as? JsonArray).orEmpty().mapNotNull { str(it) }.toSet()
        val keepKinds = (obj(obj(src["pick"])?.get("countOtherKinds"))?.get("keep") as? JsonArray)?.mapNotNull { str(it) }?.toSet()
        val mastersMax = num(f["mastersMax"])?.toInt() ?: 32
        val noReferrer = obj(f["noReferrer"])
        val plainNamed = str(obj(f["variant"])?.get("plainNamed"))
        val codecPattern = obj(f["codecPattern"])
        val durationFrom = (f["durationFrom"] as? JsonArray)?.mapNotNull { str(it) }?.toSet().orEmpty()
        val bareRows = f["bareRows"] == JsonPrimitive(true)
        val subPrefix = obj(obj(src["subtitles"])?.get("fromMasterFiles"))?.let { str(it["idPrefix"]) ?: "sub" }
        val media = obj(src["media"])
        val mediaMs = num(media?.get("timeoutMs")) ?: 8_000L
        val mediaPlaylistRow = media?.get("mediaPlaylistRow") == JsonPrimitive(true)
        val mpdRoute = obj(media?.get("route"))?.get("mpdToHls") != null
        val alternate = obj(obj(media?.get("headerProfiles"))?.get("alternate"))
        val lang = obj(src["languages"])
        val claim = obj(lang?.get("oneClaimWins"))
        val evidence = obj(claim?.get("evidence"))
        val mpdEv = obj(evidence?.get("mpd"))
        val ownTags = obj(obj(obj(media?.get("route"))?.get("mpdToHls"))?.get("fallbackOwnTag"))
        val plan = ClaimPlan(
            language = str(claim?.get("language")) ?: "",
            codes = (obj(mpdEv?.get("codes")) ?: ownTags).orEmpty().mapNotNull { (k, v) -> str(v)?.let { k to it } }.toMap(),
            mpdHost = str(mpdEv?.get("host")),
            signParams = (mpdEv?.get("signParams") as? JsonArray).orEmpty().mapNotNull { str(it) },
            noneWords = (obj(lang?.get("statedText"))?.get("none") as? JsonArray).orEmpty().mapNotNull { str(it) },
            noSubtitleWords = obj(lang?.get("statedText"))?.get("noSubtitleWords") == JsonPrimitive(true),
            genericNames = str(obj(obj(lang?.get("stated"))?.get("oneRendition"))?.get("genericNames")),
        )
        val mp4Head = evidence?.get("mp4Head") == JsonPrimitive(true) && claim != null
        val evidenceMs = num(evidence?.get("timeoutMs")) ?: 2_500L
        /**
         * evidence.lateHeaderMs (opt-in): a file header read goes on to this time; one that lands after the
         * evidence wait re-plans the rows already given (rows never wait longer). Null: off.
         */
        val lateHeaderMs = num(evidence?.get("lateHeaderMs"))?.takeIf { mp4Head }
        val seg = obj(obj(src["verify"])?.get("firstSegment"))
        val segOn = (seg?.get("on") as? JsonArray)?.mapNotNull { str(it) }?.toSet() ?: if (seg != null) setOf("master", "file") else emptySet()
        val segMs = num(seg?.get("timeoutMs")) ?: 5_000L
        val late = obj(obj(src["late"])?.get("lateRows"))
        val keepMs = num(late?.get("keepMs"))
        val titlesMax = num(late?.get("titlesMax"))?.toInt() ?: 500
        val idInAddress = obj(src["pageProof"])?.containsKey("idInAddress") == true
        /**
         * fields.rowText on the device: the row's label is the name's text before its first field
         * ("Name | {quality} | {word}" gives "Name"). The device builds the rest (quality, the
         * languages, Telugu first) from the row's own levels and audio, as for every other row.
         */
        val rowLabel = str(obj(f["rowText"])?.get("name"))?.substringBefore("{")?.trimEnd(' ', '|', '\u00b7', '-', ':')?.takeIf { it.isNotBlank() } ?: rec.label
        /** The host this run asks (heal.startHost order). */
        var origin: String = ""
        /** This call's late rows, as they are built (after the call returned). */
        var onLate: ((List<Resolved>) -> Unit)? = null
        /** This call's partial answer healed: its row urls and the late rows (every unheard ask answered 2xx, every source built). */
        var onHealed: ((List<String>, List<Resolved>) -> Unit)? = null
    }

    suspend fun resolve(rec: EngineRecord, t: EngineTitle, onLate: ((List<Resolved>) -> Unit)? = null,
                        onHealed: ((List<String>, List<Resolved>) -> Unit)? = null): EngineResult {
        val s = Set(rec)
        s.onLate = onLate
        s.onHealed = onHealed
        val tag = "[${rec.id}]"
        s.keepMs?.let { keepMsOf[rec.id] = it } ?: keepMsOf.remove(rec.id)
        val t0 = deps.now()
        val budget = rec.limits.budgetMs
        // The host that last gave rows goes first: this process's, else the one kept over an app start (GoodHosts),
        // only while the record lists it.
        val listed = hostsOf(rec)
        val hosts = listed.let { list -> (lastGood[rec.id] ?: GoodHosts.firstOf(rec.id, list))?.takeIf { it in list }?.let { g -> listOf(g) + (list - g) } ?: list }
        if (hosts.isEmpty()) return EngineResult.Failed(null, false, null, "$tag no host")
        var last: EngineResult.Failed? = null
        for (origin in hosts) {
            val left = budget - (deps.now() - t0)
            if (left <= 250) break
            try {
                s.origin = origin
                val out = runAt(s, t, origin, left, tag)
                if (out is EngineResult.Rows && out.rows.isNotEmpty()) { lastGood[rec.id] = origin; GoodHosts.remember(rec.id, origin, listed.first(), GoodHosts.How.LISTED) }
                return out
            } catch (e: HostDown) {
                log("$tag host $origin dead (${e.result.message}): next host")
                last = e.result
            }
        }
        return last ?: EngineResult.Failed(null, false, null, "$tag budget ${budget}ms spent")
    }

    private fun titlePath(t: EngineTitle) = if (t.type == "tv") "tv/${t.tmdbId}/${t.season.coerceAtLeast(1)}/${t.episode.coerceAtLeast(1)}" else "movie/${t.tmdbId}"

    private suspend fun runAt(s: Set, t: EngineTitle, origin: String, budgetMs: Long, tag: String): EngineResult = coroutineScope {
        val t0 = deps.now()
        fun left() = budgetMs - (deps.now() - t0) - 250
        val titleLook: (String) -> String? = { n ->
            when (n) {
                "base" -> origin
                "tmdb" -> t.tmdbId.toString()
                "season" -> t.season.coerceAtLeast(1).toString()
                "episode" -> t.episode.coerceAtLeast(1).toString()
                else -> null
            }
        }
        // 2. session
        val sess = try { session(s, t, titleLook, minOf(num(s.session["stepMs"]) ?: left(), left()).coerceAtLeast(1)) } catch (e: SessionFail) {
            val failed = EngineResult.Failed(e.status, s.parks(e.status), null, "$tag ${e.message}")
            if ((e.status ?: 0) >= 500) throw HostDown(failed)
            return@coroutineScope failed
        }
        val values = sess.first
        val look: (String) -> String? = { n -> if (n.startsWith("v.")) values[n.removePrefix("v.")] else titleLook(n) }

        // 3. the ask list
        val cd = s.coolDown
        val throttled = cd?.hostPaused() == true
        val (listed, fresh) = askList(s, sess.second)
        var items = if (throttled) listed.filter { it in fresh } else listed
        val cooled = ArrayList<String>()
        // An item left out for its own 429 pause is unheard (the answer is partial); one cooled by its streak is not.
        val paused = ArrayList<String>()
        if (cd != null) items = items.filter { id -> when (cd.gate(id)) { AskCoolDown.Gate.ASK -> true; AskCoolDown.Gate.PAUSED -> { paused += id; false }; else -> { cooled += id; false } } }
        if (throttled) log("$tag paused after a 429: plain ask and ${items.size} read item(s) only for ${t.tmdbId}")
        val labels = ArrayList<String>()
        if (s.plainLabel != null && str(s.plain?.get("at")) != "last") labels += s.plainLabel
        labels += items
        if (s.plainLabel != null && str(s.plain?.get("at")) == "last") labels += s.plainLabel
        val known = HashSet(listed)

        // 4. every ask at once
        val events = Channel<Answer>(Channel.UNLIMITED)
        val calls = ConcurrentHashMap<String, Deferred<Answer>>()
        val askHttp = if (s.noFollow) http.newBuilder().followRedirects(false).followSslRedirects(false).build() else http
        fun start(label: String) {
            val isPlain = label == s.plainLabel
            val query = if (isPlain) "" else s.each.replace("{v.${s.asName}}", Grammar.encodeURIComponent(label))
            val cap = maxOf(s.stepMs, s.lateMs ?: 0L)
            val call = lateScope.async { askOnce(s, askHttp, t, look, label, isPlain, query, cap) }
            calls[label] = call
            launchForward(call, events)
        }
        // An abort (the caller cancelled) cancels every running ask at once, and frees the probe marks this
        // call holds and has not booked, so a cancelled probe never leaves its server cooled.
        var booked = false
        val probes = items.toMutableList()
        coroutineContext[kotlinx.coroutines.Job]?.invokeOnCompletion { cause ->
            if (cause !is CancellationException) return@invokeOnCompletion
            calls.values.forEach { it.cancel() }
            if (!booked) synchronized(probes) { probes.forEach { cd?.release(it) } }
        }
        labels.forEach(::start)
        var open = labels.size
        val answers = LinkedHashMap<String, Answer>()
        val order = ArrayList(labels)
        val budgetCap = budgetMs - minOf(s.reserveMs, budgetMs / 2)
        val phaseStart = deps.now()
        var why = "all answered"

        // 5. sources as their answers land
        val jobs = LinkedHashMap<String, Deferred<Built>>()
        val lists = ArrayList<List<Pair<String, String?>>>()
        val files = LinkedHashMap<String, String?>()
        val mpds = LinkedHashMap<String, Deferred<ClaimPlan.Evidence>>()
        val proofs = LinkedHashMap<String, Deferred<ClaimPlan.Evidence?>>()
        // Each header read's in-time end (epoch ms): the rows wait for it no later than this.
        val proofBy = ConcurrentHashMap<String, Long>()
        val lengths = ConcurrentHashMap<String, Double>()
        val planDone = CompletableDeferred<ClaimPlan.Plan>()
        var skippedKinds = 0
        val headers = playbackHeaders(s, origin)
        fun rowHeaders(a: Answer) = if (a.noReferrer) keepOnly(headers, s.noReferrer) else headers
        fun take(a: Answer) {
            lists += a.sources.map { it.url to it.stated }
            skippedKinds += a.skipped
            for (l in a.sources) {
                val k = SourceKey.of(l.url)
                if (k in jobs) continue
                if (jobs.size >= s.mastersMax) { log("$tag mastersMax ${s.mastersMax}: ${l.url.take(40)} not read"); continue }
                val hdrs = rowHeaders(a)
                val mpdUrl = if (s.mpdRoute) s.plan.mpdUrlOf(l.url) else null
                jobs[k] = when {
                    l.file -> {
                        files[k] = l.quality
                        if (s.mp4Head && mpdUrl == null && s.plan.statedLanguage(l.stated) == s.plan.language) {
                            val inCap = minOf(s.evidenceMs, left()).coerceAtLeast(1)
                            proofBy[k] = System.currentTimeMillis() + inCap
                            proofs[k] = lateScope.async { mp4Proof(l.url, hdrs, s.lateHeaderMs?.coerceAtLeast(inCap) ?: inCap) { lengths[k] = it } }
                        }
                        async { fileRow(s, l, k, hdrs, planDone, lengths, left = { left() }, label = a.label) }
                    }
                    mpdUrl != null -> {
                        val m = async { readMpd(mpdUrl, headers, minOf(s.mediaMs, left())) }
                        mpds[k] = m
                        async { dashRow(s, l, k, mpdUrl, m.await(), headers, planDone, a.label) }
                    }
                    else -> async { hlsRow(s, l, k, hdrs, planDone, left = { left() }, label = a.label) }
                }
            }
        }
        while (open > 0) {
            val now = deps.now()
            val stopAt = minOf(phaseStart + s.stepMs, t0 + budgetCap)
            if (now >= stopAt) { why = if (t0 + budgetCap < phaseStart + s.stepMs) "budget cap" else "step cap"; break }
            val a = withTimeoutOrNull(stopAt - now) { events.receive() } ?: continue
            open--
            answers[a.label] = a
            if (a.ok) {
                take(a)
                // listPath.addNamed: an answer naming an item this call does not know asks it once.
                val n = a.named
                if (n != null && !throttled && n !in known && n != s.plainLabel) {
                    known += n
                    when (cd?.gate(n) ?: AskCoolDown.Gate.ASK) { AskCoolDown.Gate.ASK -> { synchronized(probes) { probes += n }; order += n; open++; start(n) }; AskCoolDown.Gate.PAUSED -> paused += n; else -> {} }
                }
            }
        }
        events.close()
        // book each item's outcome (a cut ask is no answer)
        for (l in order) {
            val a = answers[l]
            cd?.book(l, a?.ok == true, a?.status?.takeIf { it > 0 }, l == s.plainLabel)
        }
        booked = true
        if (cd != null && answers[s.plainLabel]?.ok == true) cd.endHostPause()
        val summary = order.joinToString(" ") { l ->
            val a = answers[l]
            when { a == null -> "$l=cut"; a.timedOut -> "$l=timeout"; !a.ok -> "$l=error(${if (a.status > 0) "HTTP ${a.status}" else a.error})"; else -> "$l=${a.sources.size}" }
        }
        log("$tag asks for ${t.tmdbId} after ${deps.now() - t0}ms ($why): $summary" + if (cooled.isEmpty()) "" else " cooled=${cooled.joinToString(",")}")
        if (skippedKinds > 0) log("$tag ${t.tmdbId}: $skippedKinds listed source(s) of a kind not played")

        // late asks: cut by the phase, they run on to lateMs; new rows are kept for the title
        val path = titlePath(t)
        val cut = order.filter { answers[it] == null || answers[it]!!.timedOut }
        calls.forEach { (l, c) -> if (s.lateMs == null || s.keepMs == null || l !in cut) c.cancel() }
        // ask label -> its late rows when the late answer was 2xx and every new source built; null otherwise
        val heals = HashMap<String, Deferred<List<Resolved>?>>()
        if (s.lateMs != null && s.keepMs != null && cut.isNotEmpty()) {
            val baseLists = lists.toList()
            val known0 = jobs.keys.toSet()
            val baseEvidence: Map<String, Deferred<ClaimPlan.Evidence?>> = mpds + proofs
            val baseFiles = files.toMap()
            cut.forEach { l -> calls[l]?.let { heals[l] = healLate(s, it, s.rec.id, path, known0, baseLists, baseEvidence, baseFiles, headers, l) } }
        }

        // On the device every ask not heard (cut, timed out, any error) makes the answer partial:
        // the kept list then refreshes sooner and a later call asks again (sources.partialOn is the
        // server's rule for its own error text and cache).
        val short = order.filter { answers[it]?.ok != true } + paused
        fun watchHeal(returned: List<Resolved>, dropped: Int) {
            val cb = s.onHealed ?: return
            if (throttled || dropped > 0 || short.isEmpty() || !short.all { it in heals }) return
            val waits = short.map { heals.getValue(it) }
            lateScope.launch {
                val outcomes = waits.map { runCatching { it.await() }.getOrNull() }
                if (outcomes.any { it == null }) { log("$tag partial stays for ${t.tmdbId}: late answers incomplete"); return@launch }
                val lateBuilt = outcomes.flatMap { it!! }
                log("$tag partial-healed for ${t.tmdbId}: ${short.joinToString(",")} answered, ${lateBuilt.size} late row(s)")
                runCatching { cb(returned.map { it.url }, lateBuilt) }
            }
        }

        if (jobs.isEmpty()) {
            planDone.complete(s.plan.plan(emptyList(), emptyMap()))
            val carried = if (short.isNotEmpty() || throttled) carry(s.rec.id, path, emptySet()) { answers[it]?.ok == true } else emptyList()
            if (carried.isNotEmpty()) { watchHeal(carried, 0); return@coroutineScope rows(s, carried.map { it.copy(incomplete = true) }, carried.map { "late" }) }
            val def = s.plainLabel?.let { answers[it] }
            val asked = order.filter { it != s.plainLabel }
            // plainOrAll (Node asksPhased.emptyOrThrow): the plain ask answered, or every ask did, the plain one
            // included. A failed plain ask with every listed server 2xx empty is a failure, not "not listed".
            val trusted = if (s.trustPlainOrAll) def?.ok == true || (order.isNotEmpty() && order.all { answers[it]?.ok == true })
                else answers.values.any { it.ok }
            if (trusted) { log("$tag no source for ${t.tmdbId}"); return@coroutineScope rows(s, emptyList(), emptyList()) }
            val first = order.mapNotNull { answers[it] }.firstOrNull { !it.ok }
            val failed = EngineResult.Failed(first?.status?.takeIf { it > 0 }, s.parks(first?.status), null, "$tag asks failed: $summary")
            val dead = def != null && !def.ok && !def.timedOut && (def.dead || def.status >= 500 || def.error == NOT_JSON)
            if (dead || (def == null && asked.isNotEmpty() && asked.all { answers[it]?.dead == true })) throw HostDown(failed)
            return@coroutineScope failed
        }

        // 6. languages: the evidence in by its time limit, then one plan for the title
        val evidenceIn = HashMap<String, ClaimPlan.Evidence>()
        mpds.forEach { (k, d) -> evidenceIn[k] = d.await() }
        proofs.forEach { (k, d) ->
            // A late header read runs on past its in-time end; the rows wait no longer than without it.
            val wait = if (s.lateHeaderMs == null) s.evidenceMs + 250 else ((proofBy[k] ?: 0L) - System.currentTimeMillis()).coerceAtLeast(0L) + 250
            withTimeoutOrNull(wait) { runCatching { d.await() }.getOrNull() }?.let { evidenceIn[k] = it }
        }
        val plan = s.plan.plan(lists, evidenceIn, files)
        // This plan covers these files now: an older late re-plan of theirs no longer applies.
        if (s.lateHeaderMs != null) lists.flatten().forEach { (u, _) -> FileTags.forgetPlan(u) }
        if (plan.fallback) log("$tag claim fallback for ${t.tmdbId}: ${plan.why}; winner ${plan.winner ?: "-"}")
        log("$tag claim ${t.tmdbId} claims=${plan.claims} proven=${plan.proven} fixed=${plan.fixed} fallback=${if (plan.fallback) 1 else 0}")
        planDone.complete(plan)
        evidenceIn.forEach { (k, e) -> if (e.header == "mp4" && s.plan.proven(e)) lists.flatten().firstOrNull { SourceKey.of(it.first) == k }?.let { FileTags.remember(it.first, FileTags.Tags(listOf(s.plan.language), FileTags.MP4_SOURCE)) } }

        // 7. rows in ask order, one per source
        val done = jobs.mapValues { it.value.await() }
        if (s.lateHeaderMs != null) proofs.filterKeys { it !in evidenceIn }.takeIf { it.isNotEmpty() }?.let { replanLate(s, t, lists.toList(), files.toMap(), evidenceIn.toMap(), it, plan, done) }
        val seen = HashSet<String>()
        val out = ArrayList<Resolved>()
        val outLabels = ArrayList<String>()
        for (l in order) {
            val a = answers[l] ?: continue
            for (src in a.sources) {
                val k = SourceKey.of(src.url)
                if (!seen.add(k)) continue
                val b = done[k] ?: continue
                val row = b.row ?: continue
                out += row
                outLabels += variantName(s, a)
            }
        }
        val carried = carry(s.rec.id, path, seen) { answers[it]?.ok == true }
        out += carried
        repeat(carried.size) { outLabels += "late" }
        val dropped = done.values.count { it.row == null }
        log("$tag ${out.size} of ${jobs.size} source(s) for ${t.tmdbId} in ${deps.now() - t0}ms")
        if (throttled || short.isNotEmpty() || dropped > 0) {
            log("$tag partial for ${t.tmdbId}:${if (throttled) " paused" else ""}${if (short.isEmpty()) "" else " unheard=${short.joinToString(",")}"}${if (dropped > 0) " dropped=$dropped" else ""}")
            watchHeal(out, dropped)
            return@coroutineScope rows(s, out.map { it.copy(incomplete = true) }, outLabels)
        }
        rows(s, out, outLabels)
    }

    private fun rows(s: Set, rows: List<Resolved>, labels: List<String>) =
        EngineResult.Rows(rows, proof = if (s.idInAddress && rows.isNotEmpty()) "address" else null, serverLabels = labels,
            providerGroup = s.rec.group ?: s.rec.label)

    /** fields.variant.plainNamed: the plain ask's rows carry the name its answer gives; others their item. */
    private fun variantName(s: Set, a: Answer): String {
        if (!a.plain) return a.label
        val n = s.plainNamed?.let { p -> (Grammar.at(a.root, p) as? JsonPrimitive)?.takeIf { it.isString }?.content }
        return n?.takeIf { Regex("^[A-Za-z0-9_-]{1,32}$").matches(it) } ?: a.label
    }

    private fun launchForward(call: Deferred<Answer>, events: Channel<Answer>) {
        lateScope.async { runCatching { call.await() }.getOrNull()?.let { events.trySend(it) } }
    }

    // ---- session and asks -----------------------------------------------------------------------

    /** Hosts in order: the served seed field (heal.startHost.seedField), the record's own copy, source.base, then source.hosts.walk.list. */
    private fun hostsOf(rec: EngineRecord): List<String> {
        val seed = str(obj(obj(rec.source["heal"])?.get("startHost"))?.get("seedField"))
        val bare = Regex("^https://[A-Za-z0-9.-]+(:\\d{1,5})?$")
        val served = seed?.let { f -> runCatching { deps.config(rec.id, f) }.getOrNull() ?: rec.config?.get(f) }
        val listed = when (served) { is JsonArray -> served.mapNotNull { str(it) }; is JsonPrimitive -> listOfNotNull(str(served)); else -> emptyList() }
        val walk = (obj(obj(rec.source["hosts"])?.get("walk"))?.get("list") as? JsonArray).orEmpty().mapNotNull { str(it)?.trimEnd('/') }
        return (listed.map { it.trimEnd('/') } + listOfNotNull(str(rec.source["base"])?.trimEnd('/')) + walk)
            .filter { bare.matches(it) && RelayHosts.publicOrigin(it) == it }.distinct()
    }

    /** The session page: its values (plus url) and its text, or [SessionFail]. */
    private suspend fun session(s: Set, t: EngineTitle, look: (String) -> String?, capMs: Long): Pair<Map<String, String>, String?> {
        val set = s.session
        val tpl = set["url"].let { if (it is JsonObject) str(it[if (t.type == "tv") "tv" else "movie"]) else str(it) } ?: return emptyMap<String, String>() to null
        val url = Grammar.fillTemplate(tpl, "url", look)
        val b = Request.Builder().url(url)
        headersOf(set["headers"], look).forEach { (k, v) -> b.header(k, v) }
        val r = try {
            withTimeoutOrNull(capMs) { http.fetch(b.build()) }
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (str(set["onError"]) == "continue") null else throw SessionFail(null, "session ${e.message ?: e.javaClass.simpleName}")
        }
        if (r == null) {
            if (str(set["onError"]) == "continue") return mapOf("url" to url) to null
            throw SessionFail(null, "session no answer in ${capMs}ms")
        }
        if (s.failOn?.fails(r.code) == true) throw SessionFail(r.code, "session HTTP ${r.code}")
        if (r.code >= 400) return mapOf("url" to url) to null
        val values = SessionStep.valuesOf(r.body, set)
        SessionStep.markerWithoutValue(r.body, set, values)?.let { throw SessionFail(it, "session marker without a value (HTTP $it)") }
        return (values + ("url" to url)) to r.body
    }

    /** The items to ask (listPath) and the ids this call read. */
    private fun askList(s: Set, sessionText: String?): Pair<List<String>, List<String>> {
        val l = s.listPath ?: return emptyList<String>() to emptyList()
        val fallback = (l["fallback"] as? JsonArray).orEmpty().mapNotNull { str(it) }
        val cacheMs = num(l["cacheMs"])
        val kept = askLists[s.rec.id]?.takeIf { cacheMs != null && deps.now() - it.second < cacheMs }?.first
        val ids = SessionStep.listFrom(sessionText, l)
        if (ids != null) {
            if (cacheMs != null) askLists[s.rec.id] = ids to deps.now()
            if (l["withKept"] == JsonPrimitive(true)) { val first = kept ?: fallback; return (first + ids.filter { it !in first }) to ids }
            return ids to ids
        }
        return (kept ?: fallback) to emptyList()
    }

    /** One ask: its answer's sources, or its failure. Never throws but for cancellation. */
    private suspend fun askOnce(s: Set, client: OkHttpClient, t: EngineTitle, look: (String) -> String?, label: String, plain: Boolean, query: String, cap: Long): Answer = try {
        withTimeoutOrNull(cap) {
            val tpl = s.step["url"].let { if (it is JsonObject) str(it[if (t.type == "tv") "tv" else "movie"]) else str(it) }!!
            val url = address(tpl) { n -> if (n == "v.query") query else look(n) }
            val b = Request.Builder().url(url)
            headersOf(s.step["headers"], look).forEach { (k, v) -> b.header(k, v) }
            val r = client.fetch(b.build())
            if (!r.ok) return@withTimeoutOrNull Answer(label, plain, status = r.code)
            val root = try { json.parseToJsonElement(r.body) } catch (_: Exception) { null }
                ?: return@withTimeoutOrNull Answer(label, plain, status = r.code, error = NOT_JSON)
            val list = (Grammar.at(root, str(s.f["list"])) as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
            fun field(o: JsonObject, p: String?) = p?.let { (Grammar.at(o, it) as? JsonPrimitive)?.takeIf { x -> x.isString }?.content }
            val withUrl = list.filter { field(it, str(s.f["url"])) != null }
            val kindPath = str(s.f["kind"])
            val fileKindPath = str(s.entries?.get("kind")) ?: kindPath
            val playable = withUrl.filter { o ->
                val k = field(o, kindPath)
                s.keepKinds == null || k in s.keepKinds
            }
            val sources = playable.map { o ->
                val file = field(o, fileKindPath) in s.fileKinds
                Listed(field(o, str(s.f["url"]))!!, field(o, str(s.f["language"])), field(o, str(s.entries?.get("quality")) ?: "quality"), file)
            }
            val nr = s.noReferrer?.let { (Grammar.at(root, str(it["path"])) as? JsonPrimitive)?.content == "true" } == true
            Answer(label, plain, ok = true, status = r.code, root = root, sources = sources, skipped = withUrl.size - playable.size,
                noReferrer = nr, named = s.listPath?.let { SessionStep.namedIn(root, it) })
        } ?: Answer(label, plain, timedOut = true)
    } catch (e: CancellationException) { throw e } catch (e: Exception) {
        // Refused, reset, DNS: the host is gone. A socket or call timeout is not.
        Answer(label, plain, error = e.message ?: e.javaClass.simpleName, dead = e !is java.io.InterruptedIOException)
    }

    /** Fills an ask address: {v.<name>?} is query text, blank = nothing, filled raw. */
    private fun address(template: String, look: (String) -> String?): String {
        val optional = Regex("\\{v\\.([A-Za-z0-9]{1,20})\\?\\}")
        val sb = StringBuilder()
        var last = 0
        for (m in optional.findAll(template)) {
            if (m.range.first > last) sb.append(Grammar.fillTemplate(template.substring(last, m.range.first), "url", look))
            sb.append(look("v." + m.groupValues[1]).orEmpty())
            last = m.range.last + 1
        }
        if (last < template.length) sb.append(Grammar.fillTemplate(template.substring(last), "url", look))
        return sb.toString()
    }

    /** A header set: each value filled; a value whose token has no value is left out (no blank header goes out). */
    private fun headersOf(set: JsonElement?, look: (String) -> String?): Map<String, String> =
        obj(set).orEmpty().mapNotNull { (k, v) ->
            str(v)?.let { tpl -> runCatching { k to Grammar.fillTemplate(tpl, "raw", look) }.getOrNull() }
        }.toMap()

    private fun playbackHeaders(s: Set, origin: String): Map<String, String> = headersOf(s.src["playbackHeaders"]) { n -> if (n == "base") origin else null }

    private fun keepOnly(h: Map<String, String>, nr: JsonObject?): Map<String, String> {
        val keep = (nr?.get("keep") as? JsonArray).orEmpty().mapNotNull { str(it)?.lowercase() }.toSet()
        return h.filterKeys { it.lowercase() in keep }
    }

    // ---- rows ------------------------------------------------------------------------------------

    private fun base(s: Set, url: String, k: String, hdrs: Map<String, String>, audio: List<AudioTrack>, levels: List<Level>) = Resolved(
        provider = s.rec.id, label = s.rowLabel, url = url, headers = hdrs, segmentToken = null, audio = audio, levels = levels,
        codecs = null, key = "${s.rec.id}-$k")

    /** The plan's language for source [k]; a source the plan does not hold keeps its stated language. */
    private fun planned(s: Set, plan: ClaimPlan.Plan, k: String, stated: String?): String? {
        val d = plan.sources[k]
        return if (d != null) d.language else s.plan.statedLanguage(stated)
    }

    private suspend fun fileRow(s: Set, l: Listed, k: String, hdrs0: Map<String, String>, planDone: Deferred<ClaimPlan.Plan>, lengths: Map<String, Double>,
                                left: () -> Long, label: String): Built = coroutineScope {
        val check = if ("file" in s.segOn) async { firstBytes(l.url, hdrs0, s.alternateFor(hdrs0), minOf(s.segMs, left())) } else null
        val plan = planDone.await()
        val (refused, hdrs) = check?.await() ?: (null to hdrs0)
        val h = ClaimPlan.listedHeight(l.quality)
        val audio0 = listOf(AudioTrack(null, "Audio", true))
        val row = base(s, l.url, k, hdrs, s.plan.stamp(audio0, planned(s, plan, k, l.stated)),
            if (h > 0) listOf(Level(height = h, quality = "${h}p")) else emptyList())
            .copy(progressive = true, durationSec = lengths[k]?.takeIf { "mp4Head" in s.durationFrom })
        Built(if (refused != null) row.copy(segmentRefused = true).also { log("[${s.rec.id}] first bytes refused: http $refused, row sinks") } else row, label, audio0)
    }

    private suspend fun hlsRow(s: Set, l: Listed, k: String, hdrs0: Map<String, String>, planDone: Deferred<ClaimPlan.Plan>, left: () -> Long, label: String): Built = coroutineScope {
        val cap = minOf(s.mediaMs, left())
        val text = if (cap <= 0) null else withTimeoutOrNull(cap) {
            // A long film's media playlist nears the 1 MiB text bound (906 KB recorded): read up to PLAYLIST_MAX so its
            // ENDLIST and length stay; a longer one is cut there and still gives its row (no length).
            try { http.fetch(Request.Builder().url(l.url).apply { hdrs0.forEach { (a, b) -> header(a, b) } }
                .tag(JsonSourceEngine.Companion.Limit::class.java, JsonSourceEngine.Companion.Limit(PLAYLIST_MAX, cut = true)).build()).takeIf { it.ok }?.body }
            catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        }
        if (text == null) { planDone.await(); return@coroutineScope Built(null, label) }
        var m = Hls.parse(text, l.url)
        val media = !m.isMaster || (m.levels.isEmpty() && m.firstVariant == null)
        if (media && m.levels.isEmpty() && m.firstVariant == null) {
            if (!s.mediaPlaylistRow || !text.contains("#EXTINF")) { planDone.await(); return@coroutineScope Built(null, label) }
            val h = if (s.bareRows) ClaimPlan.listedHeight(l.quality) else 0
            m = m.copy(levels = listOf(Level(height = h, quality = if (h > 0) "${h}p" else null)), audio = listOf(AudioTrack(null, "Audio", true)), firstVariant = l.url)
        }
        if (m.levels.isEmpty()) { planDone.await(); return@coroutineScope Built(null, label) }
        val check = if ("master" in s.segOn) async { segment(m, hdrs0, s.alternateFor(hdrs0), minOf(s.segMs, left())) } else null
        val plan = planDone.await()
        val (refused, hdrs) = check?.await() ?: (null to hdrs0)
        val subs = s.subPrefix?.let { masterSubtitles(text, l.url, it) }.orEmpty()
        val length = if ("mediaPlaylist" in s.durationFrom && media) mediaLength(text) else null
        val row = base(s, l.url, k, hdrs, s.plan.stamp(m.audio, planned(s, plan, k, l.stated)), m.levels.sortedByDescending { it.height })
            .copy(codecs = m.codecs, variantCodecs = m.variantCodecs, subtitles = subs, durationSec = length, videoCodec = codecOf(s, m, l.url))
        Built(if (refused != null) row.copy(segmentRefused = true).also { log("[${s.rec.id}] first segment refused: http $refused, row sinks") } else row, label, m.audio)
    }

    private suspend fun dashRow(s: Set, l: Listed, k: String, mpdUrl: String, m: ClaimPlan.Evidence, hdrs: Map<String, String>,
                                planDone: Deferred<ClaimPlan.Plan>, label: String): Built {
        val plan = planDone.await()
        if (!m.ok) { log("[${s.rec.id}] MPD source dropped: ${m.error}"); return Built(null, label) }
        val audio0 = listOf(AudioTrack(null, "Audio", true))
        val row = base(s, mpdUrl, k, hdrs, s.plan.stamp(audio0, planned(s, plan, k, l.stated)),
            m.levels.sortedByDescending { it.height }).copy(codecs = m.codecs, dash = true, durationSec = m.durationSec?.takeIf { "mpd" in s.durationFrom })
        return Built(row, label, audio0)
    }

    private fun Set.alternateFor(h: Map<String, String>): Map<String, String>? {
        val a = alternate ?: return null
        val o = this@PhasedRun.headersOf(a) { n -> if (n == "base") origin.takeIf { it.isNotEmpty() } else null }
        return o.takeIf { it.isNotEmpty() && it != h }
    }

    /** fields.codecPattern: the master's stated video codec family, else the pattern on the (decoded) address. */
    private fun codecOf(s: Set, m: Master, url: String): String? {
        val c = s.codecPattern ?: return null
        val stated = (m.codecs.orEmpty() + "," + m.variantCodecs.joinToString(",")).lowercase()
        if (Regex("(avc1|avc3|hvc1|hev1|av01)").containsMatchIn(stated)) return null
        val decoded = runCatching { java.net.URLDecoder.decode(url, "UTF-8") }.getOrDefault(url)
        return if (Grammar.patternFinds(str(c["pattern"])!!, decoded)) str(c["codec"]) ?: "hevc" else null
    }

    /** subtitles.fromMasterFiles: the master's SUBTITLES renditions that are files (not playlists). */
    internal fun masterSubtitles(text: String, base: String, prefix: String): List<SubtitleRef> =
        text.lines().map { it.trim() }.filter { it.startsWith("#EXT-X-MEDIA:") }.map(Hls::attrs)
            .filter { it["TYPE"] == "SUBTITLES" && !it["URI"].isNullOrBlank() }
            .map { Hls.resolve(it["URI"]!!, base) to it }
            .filter { (u, _) -> !Regex("\\.m3u8?(?=$|[?#&\\s])", RegexOption.IGNORE_CASE).containsMatchIn(runCatching { java.net.URLDecoder.decode(u, "UTF-8") }.getOrDefault(u)) }
            .mapIndexed { i, (u, a) -> SubtitleRef(url = u, lang = a["LANGUAGE"]?.takeIf { it.isNotBlank() } ?: a["NAME"] ?: "Subtitle ${i + 1}", id = "$prefix-$i", label = a["NAME"]) }

    // ---- reads -----------------------------------------------------------------------------------

    private suspend fun readMpd(url: String, headers: Map<String, String>, cap: Long): ClaimPlan.Evidence {
        if (cap <= 0) return ClaimPlan.Evidence(false, error = "budget spent")
        return try {
            withTimeoutOrNull(cap) {
                val r = http.fetch(Request.Builder().url(url).apply { headers.forEach { (k, v) -> header(k, v) } }.build())
                when {
                    !r.ok -> ClaimPlan.Evidence(false, error = "HTTP ${r.code}")
                    !r.body.contains("<MPD") -> ClaimPlan.Evidence(false, error = "not an MPD")
                    else -> ClaimPlan.mpdInfo(r.body)
                }
            } ?: ClaimPlan.Evidence(false, error = "no answer in ${cap}ms")
        } catch (e: CancellationException) { throw e } catch (e: Exception) { ClaimPlan.Evidence(false, error = e.message ?: e.javaClass.simpleName) }
    }

    /** The first variant's first segment (Range 0-15): (status when refused, the headers that worked). One alternate profile on 403/429. */
    private suspend fun segment(m: Master, hdrs: Map<String, String>, alt: Map<String, String>?, cap: Long): Pair<Int?, Map<String, String>> {
        val variant = m.firstVariant ?: return null to hdrs
        suspend fun once(h: Map<String, String>): Int? {
            if (cap <= 0) return null
            val deadline = System.currentTimeMillis() + cap
            return withTimeoutOrNull(cap + 250) {
                fun call(url: String, range: Boolean) = FirstSegment.bounded(http.newCall(Request.Builder().url(url).apply {
                    h.forEach { (k, v) -> header(k, v) }
                    if (range) header("Range", "bytes=0-15")
                }.build()), deadline)
                try { runInterruptible(Dispatchers.IO) { FirstSegment.status(::call, variant)?.takeIf { it !in 200..299 } } }
                catch (e: CancellationException) { throw e } catch (_: Exception) { null }
            }
        }
        val first = once(hdrs) ?: return null to hdrs
        if ((first == 403 || first == 429) && alt != null && once(alt) == null) return null to alt
        return first to hdrs
    }

    private suspend fun firstBytes(url: String, hdrs: Map<String, String>, alt: Map<String, String>?, cap: Long): Pair<Int?, Map<String, String>> {
        suspend fun once(h: Map<String, String>): Int? {
            if (cap <= 0) return null
            val deadline = System.currentTimeMillis() + cap
            return withTimeoutOrNull(cap + 250) {
                try {
                    runInterruptible(Dispatchers.IO) {
                        val c = FirstSegment.bounded(http.newCall(Request.Builder().url(url).apply {
                            h.forEach { (k, v) -> header(k, v) }
                            header("Range", "bytes=0-15")
                        }.build()), deadline)
                        try { c.execute().use { r -> r.code.takeIf { it !in 200..299 } } } finally { c.cancel() }
                    }
                } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
            }
        }
        val first = once(hdrs) ?: return null to hdrs
        if ((first == 403 || first == 429) && alt != null && once(alt) == null) return null to alt
        return first to hdrs
    }

    /**
     * evidence.lateHeaderMs: the header reads still out when the rows went, awaited without holding them. Once
     * one lands, the title is planned again with every header in (the same rule, [ClaimPlan.plan]); each row whose
     * languages that plan changes goes to [FileTags.replan], so the rows on screen and the kept rows take it
     * (FileTags.applyPlan). A row loses a label only on contrary proof of its own ([ClaimPlan.mayRelabel]).
     */
    private fun replanLate(s: Set, t: EngineTitle, lists: List<List<Pair<String, String?>>>, files: Map<String, String?>,
                           evidenceIn: Map<String, ClaimPlan.Evidence>, waiting: Map<String, Deferred<ClaimPlan.Evidence?>>,
                           plan: ClaimPlan.Plan, done: Map<String, Built>) {
        lateScope.launch {
            val got = HashMap(evidenceIn)
            waiting.forEach { (k, d) -> runCatching { d.await() }.onFailure { x -> if (x is CancellationException) throw x }.getOrNull()?.let { got[k] = it } }
            if (got.size == evidenceIn.size) return@launch
            val late = s.plan.plan(lists, got, files)
            for ((k, b) in done) {
                val row = b.row ?: continue
                val was = languagesOf(row)
                val lang = late.sources[k]?.language ?: plan.sources[k]?.language.takeIf { late.sources[k] == null }
                val now = languagesOf(row.copy(audio = s.plan.stamp(b.audio0, lang)))
                if (now == was || !s.plan.mayRelabel(was, now, got[k])) continue
                log("[${s.rec.id}] late header plan for ${t.tmdbId}: $k ${was.ifEmpty { listOf("-") }} -> ${now.ifEmpty { listOf("-") }}")
                FileTags.replan(row.url, now)
            }
        }
    }

    /** A row's languages as the list shows them (OnDeviceResolver.toSource). */
    private fun languagesOf(r: Resolved): List<String> = com.chitram.app.resolve.OnDeviceResolver.toSource(r, NO_CODECS).languages

    /** A file's own header (languages.oneClaimWins.evidence.mp4Head): an entry for the plan when its code is known. */
    private suspend fun mp4Proof(url: String, headers: Map<String, String>, cap: Long, onLength: (Double) -> Unit): ClaimPlan.Evidence? {
        val deadline = System.currentTimeMillis() + cap
        val info = withTimeoutOrNull(cap) {
            runCatching {
                Mp4AudioLang.infoOf { start, end ->
                    runInterruptible(Dispatchers.IO) {
                        val c = FirstSegment.bounded(http.newCall(Request.Builder().url(url).apply {
                            headers.forEach { (k, v) -> header(k, v) }
                            header("Range", "bytes=$start-$end")
                        }.build()), deadline)
                        try {
                            c.execute().use { r ->
                                if (r.code != 206 && r.code != 200) throw java.io.IOException("HTTP ${r.code}")
                                val src = r.body?.source() ?: throw java.io.IOException("no body")
                                val want = end - start + 1
                                if (r.code == 200) { src.request(end + 1); src.skip(minOf(start, src.buffer.size)); src.buffer.readByteArray(minOf(want, src.buffer.size)) }
                                else { src.request(want); src.buffer.readByteArray(minOf(want, src.buffer.size)) }
                            }
                        } finally { c.cancel() }
                    }
                }
            }.getOrNull()
        }
        info?.durationSec?.let { if (it > 0) onLength(it) }
        return info?.lang?.let { ClaimPlan.Evidence(true, it, header = "mp4", durationSec = info.durationSec) }
    }

    /** An ENDLIST media playlist's length: the sum of its EXTINF durations; null otherwise. */
    internal fun mediaLength(text: String): Double? {
        if (!text.contains("#EXT-X-ENDLIST")) return null
        val total = Regex("#EXTINF:([0-9.]+)").findAll(text).sumOf { it.groupValues[1].toDoubleOrNull() ?: 0.0 }
        return total.takeIf { it > 0 }
    }

    // ---- late rows -------------------------------------------------------------------------------

    /**
     * A cut ask that answers 2xx within lateMs: the sources this call never saw are built with the
     * call's own evidence plus their own (an MPD, a listed-claim file's header), kept for the title
     * keepMs, and handed to this call's onLate. Its value: the late rows when every new source built,
     * an empty list when nothing was new, null otherwise.
     */
    private fun healLate(s: Set, call: Deferred<Answer>, id: String, path: String, known: kotlin.collections.Set<String>,
                         baseLists: List<List<Pair<String, String?>>>, baseEvidence: Map<String, Deferred<ClaimPlan.Evidence?>>,
                         baseFiles: Map<String, String?>, headers: Map<String, String>, label: String): Deferred<List<Resolved>?> =
        lateScope.async {
            val a = try { call.await() } catch (e: CancellationException) { throw e } catch (_: Exception) { return@async null }
            if (!a.ok) { log("[$id] late ask $label: ${if (a.timedOut) "no answer in ${s.lateMs}ms" else "error ${a.status.takeIf { it > 0 } ?: a.error}"}"); return@async null }
            val fresh = a.sources.filter { SourceKey.of(it.url) !in known }.distinctBy { SourceKey.of(it.url) }
            if (fresh.isEmpty()) { log("[$id] late ask $label: ${a.sources.size} source(s), none new"); return@async emptyList() }
            val hdrs = if (a.noReferrer) keepOnly(headers, s.noReferrer) else headers
            val freshMpds = fresh.mapNotNull { l -> (if (s.mpdRoute) s.plan.mpdUrlOf(l.url) else null)?.let { u -> SourceKey.of(l.url) to (u to async { readMpd(u, headers, s.mediaMs) }) } }.toMap()
            val lengths = ConcurrentHashMap<String, Double>()
            val freshProofs = if (!s.mp4Head) emptyMap() else fresh.filter { l -> l.file && SourceKey.of(l.url) !in freshMpds && s.plan.statedLanguage(l.stated) == s.plan.language }
                .map { l -> val k = SourceKey.of(l.url); k to async { mp4Proof(l.url, hdrs, s.evidenceMs) { lengths[k] = it } } }
                .mapNotNull { (k, d) -> d.await()?.let { k to it } }.toMap()
            val got = HashMap<String, ClaimPlan.Evidence>()
            baseEvidence.forEach { (k, d) -> runCatching { d.await() }.getOrNull()?.let { got[k] = it } }
            freshMpds.forEach { (k, p) -> got[k] = p.second.await() }
            got.putAll(freshProofs)
            val p = s.plan.plan(baseLists + listOf(a.sources.map { it.url to it.stated }), got,
                baseFiles + fresh.filter { it.file }.associate { SourceKey.of(it.url) to it.quality })
            // A late claim is not stamped when this run already had one, unless its own header proves it.
            val baseClaims = baseLists.flatten().filter { s.plan.statedLanguage(it.second) == s.plan.language }.map { SourceKey.of(it.first) }.distinct().size
            if (p.fallback && baseClaims > 0) fresh.forEach { l ->
                val k = SourceKey.of(l.url)
                p.sources[k]?.let { d -> if (d.listed == s.plan.language && !d.drop && got[k]?.let { e -> s.plan.proven(e) } != true) { d.language = null; d.drop = true; d.reason = "duplicate" } }
            }
            val plan = CompletableDeferred(p)
            val built = fresh.mapNotNull { l ->
                val k = SourceKey.of(l.url)
                val mpd = freshMpds[k]
                val b = when {
                    l.file -> fileRow(s, l, k, hdrs, plan, lengths, { s.mediaMs }, label)
                    mpd != null -> dashRow(s, l, k, mpd.first, mpd.second.await(), headers, plan, label)
                    else -> hlsRow(s, l, k, hdrs, plan, { s.mediaMs }, label)
                }
                b.row?.let { k to it }
            }
            if (built.isEmpty()) { log("[$id] late ask $label: ${fresh.size} new source(s), no row built"); return@async null }
            val byTitle = late.getOrPut(id) { ConcurrentHashMap() }
            if (byTitle.size >= s.titlesMax && !byTitle.containsKey(path)) byTitle.keys.firstOrNull()?.let { byTitle.remove(it) }
            val kept = byTitle.getOrPut(path) { ConcurrentHashMap() }
            val at = deps.now()
            built.forEach { (k, row) -> kept[k] = LateRow(row, label, at) }
            log("[$id] late ask $label: ${built.size} row(s) kept ${(s.keepMs ?: 0) / 1000}s")
            s.onLate?.let { cb -> runCatching { cb(built.map { it.second }) }.onFailure { x -> log("[$id] late ask $label: not handed on: ${x.javaClass.simpleName}") } }
            // A source that built no row keeps the answer partial.
            if (built.size == fresh.size) built.map { it.second } else null
        }

    /** Rows a late ask brought on an earlier run of this title, not when that ask answered now or the row is here already. */
    private fun carry(id: String, path: String, seen: kotlin.collections.Set<String>, answered: (String) -> Boolean): List<Resolved> {
        val keepMs = keepMsOf[id] ?: return emptyList()
        val m = late[id]?.get(path) ?: return emptyList()
        m.entries.removeIf { deps.now() - it.value.at > keepMs }
        return m.entries.filter { (k, e) -> k !in seen && !answered(e.ask) }.map { it.value.row }
    }

    companion object {
        private const val NOT_JSON = "not JSON"
        private val NO_CODECS = com.chitram.app.data.CodecSupport { _, _ -> null }
        private val LATE_SCOPE = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val json = Json { ignoreUnknownKeys = true; isLenient = true }
        /** Per record: the last host that gave rows (also kept in [GoodHosts]), the ask list read and when, late rows by title then source key. */
        private val lastGood = ConcurrentHashMap<String, String>()
        private val askLists = ConcurrentHashMap<String, Pair<List<String>, Long>>()
        private val late = ConcurrentHashMap<String, ConcurrentHashMap<String, ConcurrentHashMap<String, LateRow>>>()
        private val keepMsOf = ConcurrentHashMap<String, Long>()

        fun of(client: OkHttpClient, deps: EngineDeps) = PhasedRun(client, deps)

        /** Tests: wait up to [ms] for the late asks and their row builds still running; false when some still run. */
        internal suspend fun awaitLate(ms: Long): Boolean =
            withTimeoutOrNull(ms) { LATE_SCOPE.coroutineContext[kotlinx.coroutines.Job]!!.children.forEach { it.join() }; true } ?: false

        /** Tests: forget every remembered host, list, late row and cool-down book. */
        fun clearState() { lastGood.clear(); GoodHosts.clear(); askLists.clear(); late.clear(); keepMsOf.clear(); AskCoolDown.clear() }

        /** The bound on one master or media playlist read (4 x Grammar.TEXT_MAX). */
        internal const val PLAYLIST_MAX = 4 * Grammar.TEXT_MAX
        private fun obj(v: JsonElement?) = v as? JsonObject
        private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun num(v: JsonElement?): Long? = (v as? JsonPrimitive)?.takeIf { !it.isString && v !is JsonNull }?.content?.toDoubleOrNull()?.toLong()
        private fun log(m: String) { runCatching { android.util.Log.i("Chitram", m) } }
    }

}
