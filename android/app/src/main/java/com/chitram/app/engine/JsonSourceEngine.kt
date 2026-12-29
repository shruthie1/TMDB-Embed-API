package com.chitram.app.engine

import com.chitram.app.data.Level
import com.chitram.app.data.SubtitleRef
import com.chitram.app.engine.parts.FirstSegment
import com.chitram.app.engine.parts.LengthRule
import com.chitram.app.engine.parts.lengthRuleOf
import com.chitram.app.engine.parts.lengthVerdict
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.RedirectMove
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.TaggedHls
import com.chitram.app.resolve.fetch
import com.chitram.app.resolve.resolveAgainst
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Request
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import java.io.IOException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

/** The title an engine record is asked for. [type] is "movie" or "tv"; season and episode are 0 for a film. */
data class EngineTitle(val type: String, val tmdbId: Long, val season: Int = 0, val episode: Int = 0)

/**
 * What the engine needs from the app. [imdbOf] and [runtimeMinutes] answer null when unknown;
 * an exception counts as null (Node `.catch(() => null)`). [now] is epoch ms ({timestamp}).
 */
class EngineDeps(
    val imdbOf: suspend (type: String, tmdbId: Long) -> String?,
    val runtimeMinutes: suspend (tmdbId: Long) -> Int?,
    val now: () -> Long = System::currentTimeMillis,
    /**
     * Engine 2 {title} and {year}: the TMDB English title (film) or name (series) and the
     * year, as text. Called only when a template uses one of them (Node d.titleInfo).
     */
    val titleInfo: suspend (type: String, tmdbId: Long) -> Pair<String?, String?>? = { _, _ -> null },
    /**
     * A field of record id's served resolve-config section (public secrets, {heal.<field>}):
     * the same values the compiled resolvers read. Default: the served document (ServedConfig).
     */
    val config: (id: String, field: String) -> JsonElement? = { id, field -> ServedConfig.field(id, field) },
    /** The sections this APK ships (the built-in values), read where a step matches built-in entries first. */
    val builtInConfig: (id: String, field: String) -> JsonElement? = { id, field -> ServedConfig.shippedField(id, field) },
    /**
     * Wave 3 pageProof.idCrossCheck: the TMDB id of a catalogue row's own title and year (kind "movie" or
     * "tv"), or null when unknown. Null passes the row (inconclusive never rejects, as Node's check).
     */
    val titleIdOf: suspend (title: String, year: Int?, type: String) -> Long? = { _, _, _ -> null },
    /** Wave 3 closest title search: a second title to search by when the first finds nothing (the app's TMDB title), or null. */
    val otherTitle: suspend (type: String, tmdbId: Long) -> String? = { _, _ -> null },
    /** Catalogue sources (CatalogueRun): the title facts to search by, or null when unknown. */
    val titleFacts: suspend (type: String, tmdbId: Long) -> TitleFacts? = { _, _ -> null },
    /**
     * Hand-over sources (HandOverRun): the rows of service [id] for the title, from the app's own
     * resolver for it (its engine record, else its built-in resolver). Default: none.
     */
    val handOver: suspend (id: String, title: EngineTitle) -> HandOverAnswer = { _, _ -> HandOverAnswer(emptyList()) },
)

/** One engine run's answer. Only [Failed] is a provider failure; the rest never count toward a breaker. */
sealed class EngineResult {
    /** [proof] (engine 2, spec 6 / E7): "id" or "runtime"; null for engine 1. */
    data class Rows(val rows: List<Resolved>, val proof: String? = null,
                    /** Engine 3 (SPEC 2.14): each row's serverLabel, in row order; empty before engine 3. */
                    val serverLabels: List<String> = emptyList(),
                    /** Engine 3 (SPEC 2.14): record group, else label. */
                    val providerGroup: String? = null,
                    /**
                     * Wave 1 K11: no rows because every link was dropped (pick.dropWhen then "drop"); Node
                     * `[]` with droppedBy. Such a source never wins a hedge and joins as "dropped".
                     */
                    val droppedOnly: Boolean = false) : EngineResult()
    /**
     * [wrongFilm] (review 2 F4, lengthProof.wrongFilm 'notListed'): a wrong film by length that
     * leaves as not listed (Node notListed + titleMiss). Callers read it as not listed; inside the
     * engine (join, firstErrorStops) it is still a wrong film.
     */
    data class NotListed(val why: String? = null, val wrongFilm: Boolean = false) : EngineResult()
    /** [status] is null where Node's error carries none. [cause]: the network error, for the offline check. */
    data class Failed(val status: Int?, val throttled: Boolean, val retryAfterMs: Long?, val message: String, val cause: Throwable? = null,
                      /**
                       * Wave 2 W12: every host failed and at least one said the title is not there yet
                       * (Node err.titleEmpty): not the provider's failure, the breaker never counts it.
                       */
                      val titleEmpty: Boolean = false) : EngineResult()
    /** The film length check said another film: every row dropped (Node titleMiss, a policy drop, no breaker miss). */
    object WrongFilm : EngineResult()
}

/**
 * What one `source.engine` value turns on (shared decision 2, Node profileOf). The stored and
 * served key stays `source.engine`: installed apps read it. One flow ([JsonSourceEngine]) reads this.
 */
internal class Profile(
    /** Engine 1: one GET from `requestUrls` and the engine 1 pick; header values sent as written. */
    val singleRequest: Boolean,
    /** Ids and {title} {year} come from the names the templates use (engine 2 on). */
    val idsFromTemplates: Boolean,
    /** Spec 6: no id and no runtime check = not listed; the answer carries its proof (engine 2 on). */
    val proofRequired: Boolean,
    /** The `why` of a title the finder did not find (engine 2 on); null = the finder's own. */
    val notFoundWhy: String?,
    /** Fault 1: the length rule, resolved from the record, never stored. */
    val lengthRule: LengthRule,
    /** Engine 3 blocks are read from the source (drift 13a: on `>= 3`, as ENGINE_VERSION is the max). */
    val blocks: Boolean,
)

/** The profile of a `source.engine` value (absent = 1). [rule]: an engine 3 record's own `lengthProof.rule` (wave 1 K2). */
internal fun profileOf(version: Int, rule: String? = null): Profile =
    if (version >= 2) Profile(false, true, true, "not in its answer", lengthRuleOf(version, rule.takeIf { version >= 3 }), version >= 3)
    else Profile(true, false, false, null, lengthRuleOf(version), false)

/**
 * The json-source engine for the device: the Kotlin twin of providers/types/json-source.js.
 * One flow ([resolveTitle]) for every `source.engine`; the [Profile] says which steps run:
 *   title start (gate, ids) -> find (one request, or steps) -> pick -> proof -> subtitles ->
 *   master | files -> length -> rows. Engine 3 blocks are step functions the flow calls when on.
 * No hooks run here: a record that names one is not runnable on this app (SourceSpec).
 * Shared truth: test/fixtures/engine-shared/records*.json.
 */
class JsonSourceEngine(private val client: OkHttpClient, private val deps: EngineDeps) {

    private class EngineError(message: String, val status: Int? = null, val throttled: Boolean = false, val retryAfterSec: Long? = null, cause: Throwable? = null,
                              /** Another host's throttle (SPEC 10 R17): the master ended on that host's 429. */
                              val hostThrottle: Boolean = false,
                              val titleEmpty: Boolean = false) : Exception(message, cause)

    /** [proof] and [answerUrl]: engine 2 only (spec 6; the final URL of the last request). */
    private class Found(val kind: String, val links: List<Link>, var subtitles: List<SubtitleRef>, var proof: String? = null, val answerUrl: String? = null,
                        /** Engine 3: the last root (hosts.relays from) and the page runtime (lengthProof.pageRuntime). */
                        val root: JsonElement? = null, val pageRuntime: Int? = null,
                        /** Wave 3 media.noRead: the title shown on the rows; non-null = the links are the rows (no read). */
                        val listed: String? = null)
    /** [label]: engine 2 several-masters label (fields.label). */
    private class Link(val url: String, val quality: JsonElement? = null, val language: JsonElement? = null, val codec: JsonElement? = null,
                       val mode: JsonElement? = null, val kind: JsonElement? = null, val label: String? = null,
                       /** Engine 3 fields.thumbs: (vtt, sprite). */
                       val thumbs: Pair<String, String?>? = null,
                       /** Wave 2 W24: a second address read with the same headers when [url] gives no playlist. */
                       val fallback: String? = null,
                       /** Wave 2 W24: the fields.alsoLink master (never relayed, no stated language) and its own subtitles. */
                       val also: Boolean = false, val alsoSubs: List<SubtitleRef> = emptyList(),
                       /** Wave 2 W14, W15: [stated] is the stated language as the languages block reads it, when [statedSet]. */
                       val stated: String? = null, val statedSet: Boolean = false)
    private class Said(val original: Boolean, val audioName: String, val language: String?)

    /** One resolve's state: the record, its limits, and the guarded reader. */
    private inner class Run(val rec: EngineRecord, val title: EngineTitle, stepMs: Long) {
        /** A root decode hook said some sources could not be read: the rows are incomplete (Node run.partial). */
        @Volatile var decodePartial = false
        val profile: Profile = profileOf(versionOf(rec.source), Capabilities.lengthRuleOf(rec.source))
        /** The source as this side runs it: engine 3 drops blocks whose `on` is "server" (SPEC 0.6). */
        val source: JsonObject = if (profile.blocks) Capabilities.deviceView(rec.source) else rec.source
        /** Engine 3 settings; null for engine 1 and 2, and for an engine 3 source with no built setting on here (lead decision L4). */
        val caps: Capabilities.Settings? = if (profile.blocks) Capabilities.Settings(source).takeIf { it.anyOn } else null
        /** Wave 3 search steps (SearchSteps) on this side; null when none is written. */
        val w3: SearchSteps.Settings? = if (profile.blocks) SearchSteps.settingsOf(source) else null
        val state: Capabilities.State? = if (caps != null) stateFor(rec) else null
        val baseOrigin: String? = source["base"].str()?.let(RelayHosts::originOf)
        /** Origin this title started on: the record's base, or a proven move (drift 13b, Node startBase). */
        @Volatile var startOrigin: String? = baseOrigin
        /** The provider's own origins: the start and every move this title reached (Node ownOrigins). */
        fun own(o: String?): Boolean = o != null && (o == startOrigin || o in moves)
        /** Engine 3: origins a followed move reached this title, and the record's proven move (2.1, 2.5). */
        val moves: MutableSet<String> = java.util.Collections.synchronizedSet(LinkedHashSet<String>())
        /** Engine 3 (2.14): row url -> serverLabel. */
        val serverLabels = java.util.concurrent.ConcurrentHashMap<String, String>()
        /** Wave 1 K5: the drop account of this title (pick.dropWhen drops); stored when a drop rule counted a link. */
        val drops = com.chitram.app.resolve.DropBook.Tally(rec.id)
        @Volatile var dropsCounted = false
        /** Engine 3 (2.11): rows of sources that finished, for a budget end with rows. */
        val collected: MutableList<Resolved> = java.util.Collections.synchronizedList(ArrayList())
        /** SPEC 10 R6 (R6-a): what each source with rows proved, and the move its rows came through. */
        val evidence: MutableList<Evidence> = java.util.Collections.synchronizedList(ArrayList())
        val label: String = rec.label.ifBlank { rec.id }
        val tag = "[${rec.id}]"
        val desc = "${title.type} ${title.tmdbId}${if (title.type == "tv") " S${title.season}E${title.episode}" else ""}"
        val statuses: Map<String, List<Int>> = DEFAULT_STATUSES + ((source["statuses"] as? JsonObject)?.mapValues { (_, v) ->
            (v as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content?.toIntOrNull() }.orEmpty() } ?: emptyMap())
        // Manual redirects (each hop checked https), a private-address guard, the step timeout,
        // and a size bound on every body (a host that ignores Range must not fill memory).
        val http: OkHttpClient = client.newBuilder()
            .followRedirects(false).followSslRedirects(false)
            .callTimeout(stepMs, TimeUnit.MILLISECONDS)
            .dns(object : okhttp3.Dns {
                override fun lookup(hostname: String): List<java.net.InetAddress> {
                    val all = client.dns.lookup(hostname)
                    if (all.any { !publicAddress(it) }) throw UnknownHostException("engine private address rejected")
                    return all
                }
            })
            .apply { interceptors().add(0, BOUND) }
            // Rev-app recheck 3: a private value goes only to a host the shipped record names (each hop is a new call here).
            .apply { interceptors().add(0, EngineSecrets.privateGuard(rec)) }
            .build()

        fun said(status: Int, what: String) = statuses[what].orEmpty().contains(status)

        /**
         * Node `s.read`: https only, redirects followed by hand (every hop checked, the
         * address guard on each), text capped at Grammar.TEXT_MAX (an error), bytes cut at [maxBytes].
         * A POST keeps its method and body on 307/308; on any other redirect it turns into a
         * GET with no body, Content-Type or Content-Length, as Node safeFetch does. A hop to
         * another origin drops credential headers (Authorization, Proxy-Authorization, Cookie;
         * review I1) and secret-looking header names, and a 307/308 that would resend a body
         * there is refused (fix brief C3). Header values are sent as written (spec 3.3: raw text), non-ASCII
         * included, Content-Type on a GET too (engine 1 records may set it, review M1).
         * [Answer.url] is the final address after redirects.
         */
        /** One request, no redirect followed: https only, the address guard (IP literal here, DNS in [http]). */
        private suspend fun once(at: String, hs: Map<String, String>, m: String, b: ByteArray?, contentType: String?, bytes: Boolean, maxBytes: Int): com.chitram.app.resolve.Reply {
            if (Grammar.httpsUrl(at) == null) throw EngineError("refused address: https only ($label)")
            // An address written as an IP skips the DNS guard in OkHttp: check it here.
            val host = at.toHttpUrlOrNull()?.host
            if (host != null && (IPV4.matches(host) || ':' in host) && !publicAddress(java.net.InetAddress.getByName(host)))
                throw EngineError("refused address: private address ($label)")
            val hb = okhttp3.Headers.Builder()
            hs.forEach { (k, v) -> hb.addUnsafeNonAscii(k, v) }
            val rb = if (m == "POST") (b ?: ByteArray(0)).toRequestBody(contentType?.toMediaTypeOrNull()) else null
            val req = Request.Builder().url(at).headers(hb.build()).method(m, rb)
                .tag(Limit::class.java, Limit(maxBytes, cut = bytes)).build()
            return http.fetch(req, asBytes = bytes)
        }

        suspend fun read(url: String, headers: Map<String, String>, bytes: Boolean = false, maxBytes: Int = Grammar.TEXT_MAX,
                         method: String = "GET", body: ByteArray? = null, contentType: String? = null): Answer {
            var at = url
            var m = method
            var b = body
            var hs = headers
            for (hop in 0..MAX_REDIRECTS) {
                val r = once(at, hs, m, b, contentType, bytes, maxBytes)
                val loc = r.location()
                if (r.code in 300..399 && !loc.isNullOrBlank()) {
                    val next = resolveAgainst(at, loc) ?: throw EngineError("bad redirect ($label)")
                    if (r.code != 307 && r.code != 308 && m != "GET") {
                        m = "GET"; b = null
                        hs = hs.filterKeys { !it.equals("Content-Type", true) && !it.equals("Content-Length", true) }
                    }
                    if (!sameOrigin(at, next)) {
                        // Fix brief C3, Node safeFetch.nextHop: no credential header and no header whose
                        // name looks like a secret goes to another origin, and a body is never resent there.
                        hs = hs.filterKeys { !CREDENTIAL_HEADER.matches(it) && !SECRET_NAME.containsMatchIn(it) }
                        if (b != null) throw EngineError("refused: a ${r.code} redirect to another origin (${hostOf(next)}) would resend the request body")
                    }
                    at = next
                    continue
                }
                return Answer(r.code, r.body, r.bytes, r.headers["Retry-After"], at)
            }
            throw EngineError("too many redirects ($label)")
        }

        /**
         * Engine 3 hosts.followMove (SPEC 2.4): a find request on the base origin, redirects by
         * hand. At most 2 redirects; same origin followed; another origin only when
         * RedirectMove.candidate gives one, for one hop, with the headers filled again for
         * {base} = the candidate ([headersFor]); anything else refused. Every hop passes [once]
         * (https, address guard). Gives the answer and the candidate origin it reached, if any.
         */
        suspend fun readFollowingMove(url: String, headersFor: (String?) -> Map<String, String>, step: String,
                                      method: String = "GET", body: ByteArray? = null, contentType: String? = null,
                                      hopTried: suspend (suspend () -> com.chitram.app.resolve.Reply) -> com.chitram.app.resolve.Reply = { it() }): Pair<Answer, String?> {
            var at = url
            var m = method
            var b = body
            var hs = headersFor(null)
            val seen = hashSetOf(url)
            var redirects = 0
            var movedTo: String? = null
            while (true) {
                // Wave 1 gate 2 K24 find.retry.per 'hop': [hopTried] reads this hop again on a reset.
                val r = hopTried { once(at, hs, m, b, contentType, false, Grammar.TEXT_MAX) }
                val loc = r.location()
                if (r.code !in 300..399 || loc.isNullOrBlank()) return Answer(r.code, r.body, r.bytes, r.headers["Retry-After"], at) to movedTo
                val next = resolveAgainst(at, loc) ?: throw EngineError("bad redirect ($label)")
                if (++redirects > 2) throw EngineError("$label $step: redirect limit")
                if (!seen.add(next)) throw EngineError("$label $step: redirect cycle")
                if (r.code != 307 && r.code != 308 && m != "GET") {
                    m = "GET"; b = null
                    hs = hs.filterKeys { !it.equals("Content-Type", true) && !it.equals("Content-Length", true) }
                }
                if (sameOrigin(at, next)) { at = next; continue }
                val mv = RedirectMove.candidate(at, r.code, loc)
                if (mv?.origin != null && movedTo == null) {
                    if (b != null) throw EngineError("refused: a ${r.code} redirect to another origin (${hostOf(next)}) would resend the request body")
                    movedTo = mv.origin
                    moves.add(mv.origin)
                    // Spec 3.4 cross-origin drop first, then the headers filled for the candidate.
                    hs = headersFor(mv.origin).filterKeys { !CREDENTIAL_HEADER.matches(it) && !SECRET_NAME.containsMatchIn(it) }
                        .let { h -> if (m == "GET") h.filterKeys { !it.equals("Content-Type", true) } else h }
                    at = next
                    continue
                }
                val why = if (mv?.origin != null) "second hop" else mv?.refused
                throw EngineError("$label $step: untrusted redirect to ${hostOf(next)}" + (why?.let { " ($it)" } ?: ""))
            }
        }

        /** SPEC 2.1: a throttled answer from an own origin starts the cool-down on the start origin and that origin. */
        fun coolDownOn(url: String, retryAfterSec: Long) {
            val max = caps?.coolDownMaxSec ?: return
            val st = state ?: return
            val start = startOrigin ?: return
            val o = RelayHosts.originOf(url) ?: return
            if (own(o)) Capabilities.coolDownSet(st, listOf(start, o), retryAfterSec, max, deps.now())
        }
    }

    /** Engine 3 state per record id (SPEC 0.9): one per engine instance; a changed source starts it again. */
    private val states = HashMap<String, Capabilities.State>()
    /** Wave 3 find.cacheMs answers and late.lastGood rows: one store each per engine instance. */
    private val answers = SearchSteps.Answers<Pair<Answer, String?>>()
    private val lastGood = SearchSteps.LastGoodStore()

    private fun stateFor(rec: EngineRecord): Capabilities.State = synchronized(states) {
        val text = rec.source.toString()
        states[rec.id]?.takeIf { it.sourceText == text } ?: Capabilities.State(text).also { states[rec.id] = it }
    }

    /**
     * The host this engine healed [rec] to: a proven move of its base (hosts.followMove), else the
     * listed host that last gave the page (hosts.walk). Null while the record's own base works, and
     * for a record whose source changed since. The app reports it to our server after a good play.
     */
    fun healedHost(rec: EngineRecord): String? {
        val st = synchronized(states) { states[rec.id]?.takeIf { it.sourceText == rec.source.toString() } } ?: return null
        return st.moved ?: st.walked
    }

    internal class Answer(val status: Int, val text: String, val bytes: ByteArray?, val retryAfter: String?, val url: String = "") {
        /** Wave 2: the address asked (W24 fallback) and the relay host that answered (W26), when known. */
        var asked: String? = null
        var host: String? = null
    }

    /**
     * Never throws but for cancellation. [onLate] and [onHealed]: a phased record's late rows and
     * healed partial answer for this call, delivered after it returned (other kinds never call them).
     */
    suspend fun resolve(rec: EngineRecord, title: EngineTitle, onLate: ((List<Resolved>) -> Unit)? = null,
                        onHealed: ((List<String>, List<Resolved>) -> Unit)? = null): EngineResult {
        // Wave 3 late.lastGood: around the whole title; off = one plain run.
        val lg = (if (versionOf(rec.source) >= 3) SearchSteps.settingsOf(Capabilities.deviceView(rec.source))?.lastGood else null)
            ?: return resolveOnce(rec, title, onLate, onHealed)
        val t = title.copy(type = if (title.type == "movie") "movie" else "tv")
        val secrets = ((rec.source["decode"] as? JsonObject)?.get("secrets") as? JsonArray).orEmpty().mapNotNull { it.str() }
            .map { EngineSecrets.secretValue(rec, it, deps.config) }
        val key = SearchSteps.cacheKey(rec.id, (rec.source["base"].str() ?: "") + " ${t.type}:${t.tmdbId}:${t.season}:${t.episode}", secrets)
        val lastStep = (rec.source["requests"] as? JsonArray)?.lastOrNull()?.let { (it as? JsonObject)?.get("name").str() }
        return lastGood.around(key, lg, lastStep, deps.now, { m -> android.util.Log.i("Chitram", "[${rec.id}] $m") }) { resolveOnce(rec, title, onLate, onHealed) }
    }

    private suspend fun resolveOnce(rec: EngineRecord, title: EngineTitle, onLate: ((List<Resolved>) -> Unit)? = null,
                                    onHealed: ((List<String>, List<Resolved>) -> Unit)? = null): EngineResult {
        val source = rec.source
        val type = if (title.type == "movie") "movie" else "tv"
        val t = title.copy(type = type)
        val accepts = source["accepts"] as? JsonObject
        if (accepts?.get("movie").bool() != true && type == "movie" || accepts?.get("tv").bool() != true && type == "tv") return EngineResult.NotListed()
        if (type == "tv" && (title.season == 0 || title.episode == 0)) {
            // Wave 2 W17 gate.episodeRequired: no request, never a guessed S1E1; plain [] as the old resolver (shared case w2-episode-required).
            val required = (source["gate"] as? JsonObject)?.containsKey("episodeRequired") == true && versionOf(source) >= 3
            return if (required) EngineResult.Rows(emptyList()) else EngineResult.NotListed()
        }
        // Hand-over parts: an embed page whose listed services build the rows runs whole in HandOverRun.
        if (versionOf(source) >= 3 && HandOverParts.runs(source)) return HandOverRun(client, deps).resolve(rec, t)
        // Catalogue parts: a session plus a catalogue search runs whole in CatalogueRun.
        if (versionOf(source) >= 3 && CatalogueParts.runs(source)) return CatalogueRun(client, deps).resolve(rec, t)
        // Phased parts: a page session plus phased asks runs whole in PhasedRun.
        if (versionOf(source) >= 3 && PhasedParts.runs(source)) return PhasedRun.of(client, deps).resolve(rec, t, onLate, onHealed)
        // Step parts: a source whose rows are built from its answer runs whole in StepPartsRun.
        if (versionOf(source) >= 3 && StepParts.runs(source)) return StepPartsRun(client, deps).resolve(rec, t)
        // Engine defaults, then source.budgetMs / stepTimeoutMs, then record limits (SourceSpec.limits).
        val budget = rec.limits.budgetMs
        val step = rec.limits.stepTimeoutMs
        val s = Run(rec, t, step)
        val out = try {
            withTimeoutOrNull(budget) { resolveTitle(s, accepts) }
                // Engine 3 (SPEC 2.11): a budget end with rows from finished sources gives those rows, marked incomplete.
                ?: s.collected.toList().takeIf { s.caps != null && it.isNotEmpty() }?.let { rows -> finish3(s, rows.map { it.copy(incomplete = true) }, null) }
                ?: EngineResult.Failed(null, false, null, "${s.label} budget ${budget}ms spent")
        } catch (e: EngineError) {
            EngineResult.Failed(e.status, e.throttled, e.retryAfterSec?.let { it * 1000 }, e.message ?: "failed", e.cause, e.titleEmpty)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            EngineResult.Failed(null, false, null, "${s.label} ${e.message ?: e.javaClass.simpleName}", e)
        }
        // Wave 1 K5/K11: the drop account (lib/selfheal/dropAccount.js twin) when a drop rule counted a link.
        if (s.dropsCounted) s.drops.finish((out as? EngineResult.Rows)?.rows?.size ?: 0)
        return out
    }

    // ---- the finder, engine 1 profile (singleRequest) ----------------------------------

    /** One GET from `requestUrls`, then [pickSingle]: a [Found], or [EngineResult.NotListed]. Throws on a broken or throttled answer. */
    private suspend fun findSingle(s: Run, ids: Map<String, String?>): Any {
        val src = s.source
        val urls = src["requestUrls"] as? JsonObject
        val template = urls?.get(s.title.type).str() ?: throw EngineError("${s.label} request could not be built")
        val url = fill(template, mapOf(
            "base" to src["base"].str(), "tmdb" to ids["tmdb"], "imdb" to ids["imdb"],
            "season" to s.title.season.takeIf { s.title.type == "tv" }?.toString(),
            "episode" to s.title.episode.takeIf { s.title.type == "tv" }?.toString(),
            "timestamp" to (deps.now() / 1000).toString(),
        ))
        val headers = stringMap(src["requestHeaders"])
        val res = s.read(url, headers)
        // A throttle answer first (review 2: the old quota test ran before any status rule).
        throttleError(s, "request", res)?.let { throw it }
        if (s.said(res.status, "notListed")) return EngineResult.NotListed()
        if (res.status != 200) throw EngineError("${s.label} request HTTP ${res.status}", status = res.status)
        val root = extract(s, res.text, s.source["extract"] as? JsonObject) ?: return EngineResult.NotListed()
        val picked = pickSingle(s, root, ids)
        if (picked !is Found) return picked
        val links = picked.links.filter { Grammar.httpsUrl(it.url) != null }
        if (links.isEmpty()) return EngineResult.NotListed()
        return Found(picked.kind, links, picked.subtitles)
    }

    private fun shapeError(s: Run) = EngineError("${s.label} answer shape changed")

    private fun extract(s: Run, text: String, ex: JsonObject?): JsonElement? {
        // Wave 1 K3: `from` may be { movie, tv } (engine 3 request steps).
        val from = pathFor(ex?.get("from"), s.title.type).str() ?: "json"
        // Wave 1 K3: the answer body, trimmed, is the root's `text`. No parse error is possible.
        if (from == "text") return JsonObject(mapOf("text" to JsonPrimitive(text.trim())))
        // Engine 3 (SPEC 2.7): values a page script sets; never null; nesting above 64 is a changed answer.
        if (from == "script") return try {
            PageScript.values(text, (ex?.get("names") as? JsonObject).orEmpty().mapValues { it.value.str().orEmpty() }, ex?.get("assign").str() ?: "window")
        } catch (e: PageScript.TooDeep) { throw shapeError(s) }
        if (from == "next-rsc") {
            val rsc = rscText(text) ?: throw shapeError(s)
            val key = pathFor(ex?.get("startKey"), s.title.type).str()
            val i = rsc.indexOf("{\"$key\":")
            return if (i < 0) null else objectAt(rsc, i)
        }
        var json = text
        if (from == "pattern") json = Grammar.firstGroup(ex?.get("pattern").str().orEmpty(), text) ?: return null
        val body = try { Json.parseToJsonElement(json) } catch (e: Exception) { throw shapeError(s) }
        if (body !is JsonObject && body !is JsonArray) throw shapeError(s)
        return body
    }

    private fun idMismatch(s: Run, item: JsonElement?, idPath: String?, ids: Map<String, String?>): String? {
        if (idPath.isNullOrEmpty()) return null
        val id = Grammar.at(item, idPath)
        if (id == null || id is JsonNull) return null
        val want = ids[(s.source["accepts"] as? JsonObject)?.get("id").str()].takeUnless { it.isNullOrEmpty() } ?: ids["tmdb"]
        return if (jsString(id) != want) "page is for ${jsString(id)}" else null
    }

    /** The engine 1 pick (Node json-source pick): ids compared as JS strings, episodes by JS number. */
    private fun pickSingle(s: Run, root: JsonElement, ids: Map<String, String?>): Any {
        val src = s.source
        val p = src["pick"] as? JsonObject ?: JsonObject(emptyMap())
        val type = s.title.type
        val fields = src["fields"] as? JsonObject ?: JsonObject(emptyMap())
        val master = src["output"].str() == "master"
        var item = Grammar.at(root, pathFor(p["item"], type).str().orEmpty())
        val idPath = pathFor(p["titleId"], type).str()
        val e = p["episodes"] as? JsonObject
        if (type == "tv" && e != null) {
            val seasons = Grammar.at(item, e["seasons"].str())
            if (!truthy(item) || seasons !is JsonArray) return EngineResult.NotListed()
            idMismatch(s, item, idPath, ids)?.let { return EngineResult.NotListed(it) }
            val season = seasons.firstOrNull { jsNumberEq(Grammar.at(it, e["seasonNumber"].str()), s.title.season.toDouble()) }
            val list = season?.let { Grammar.at(it, e["list"].str()) }
            item = (list as? JsonArray)?.firstOrNull { jsNumberEq(Grammar.at(it, e["episodeNumber"].str()), s.title.episode.toDouble()) }
            val ready = e["ready"].str()
            if (!truthy(item) || (!ready.isNullOrEmpty() && (Grammar.at(item, ready) as? JsonPrimitive)?.let { !it.isString && it.booleanOrNull == false } == true)) return EngineResult.NotListed()
        } else if (!idPath.isNullOrEmpty() && master) {
            // A film page: no master is "not listed" before the id is compared.
            // Missing or empty is not listed; a link that is there but not https is a changed answer.
            val said = if (truthy(item)) Grammar.at(item, pathFor(fields["url"], type).str()) else null
            if (said == null || said is JsonNull || (said as? JsonPrimitive)?.let { it.isString && it.content.isEmpty() } == true) return EngineResult.NotListed()
            if (Grammar.httpsLink(said) == null) throw shapeError(s)
            idMismatch(s, item, idPath, ids)?.let { return EngineResult.NotListed(it) }
        } else if (!idPath.isNullOrEmpty()) {
            idMismatch(s, item, idPath, ids)?.let { return EngineResult.NotListed(it) }
        }
        if (item !is JsonObject && item !is JsonArray) return EngineResult.NotListed()
        val subSpec = src["subtitles"] as? JsonObject
        val subtitles = subtitlesOf(Grammar.at(item, pathFor(subSpec?.get("list"), type).str()), subSpec)
        if (master) {
            val said = Grammar.at(item, pathFor(fields["url"], type).str())
            val url = Grammar.httpsLink(said)
            // A link that is there but unusable is a changed answer, not a missing title.
            if (url == null && said != null && said !is JsonNull && !((said as? JsonPrimitive)?.let { it.isString && it.content.isEmpty() } ?: false)) throw shapeError(s)
            return if (url != null) Found("master", listOf(Link(url)), subtitles) else EngineResult.NotListed()
        }
        val list = Grammar.at(item, pathFor(fields["list"], type).str())
        if (list != null && list !is JsonNull && list !is JsonArray) throw shapeError(s)
        val kindWanted = (src["fileKind"].str() ?: "mp4").lowercase()
        fun field(t: JsonElement, k: String): JsonElement? = Grammar.at(t, pathFor(fields[k], type).str())
        val links = (list as? JsonArray).orEmpty().filter { it is JsonObject || it is JsonArray }
            .map { t ->
                val url = Grammar.httpsLink(field(t, "url"))
                Link(url.orEmpty(), field(t, "quality"), field(t, "language"), field(t, "codec"), field(t, "mode"),
                    if (fields["kind"] != null) field(t, "kind") else null)
            }
            .filter { it.url.isNotEmpty() && (if (truthy(it.kind)) jsString(it.kind) else kindWanted).lowercase() == kindWanted }
            .distinctBy { it.url }
        // Files are there and none is usable (kind filter included): the answer changed. An empty list is a missing title.
        if (links.isEmpty() && (list as? JsonArray).orEmpty().isNotEmpty()) throw shapeError(s)
        return if (links.isNotEmpty()) Found("files", keepFiles(s, links, FILES_MAX), subtitles) else EngineResult.NotListed()
    }

    /**
     * At most [max] files in the site's order (Node keepFiles). When some must go, Telugu
     * stays first, then one file of every language, then the rest.
     */
    private fun keepFiles(s: Run, links: List<Link>, max: Int, tag: String = "[${s.label}]", noun: String = "files"): List<Link> {
        if (links.size <= max) return links
        val langs = HashSet<String>()
        val rank = links.associateWith { l ->
            val said = (if (truthy(l.language)) jsString(l.language) else "").trim()
            val language = Grammar.knownLanguage(said) ?: said.lowercase()
            val first = langs.add(language)
            if (language == TELUGU) 0 else if (first) 1 else 2
        }
        val kept = links.sortedBy { rank.getValue(it) }.take(max).toSet()
        android.util.Log.i("Chitram", "$tag ${links.size} $noun, kept $max: Telugu, then one per language, then the rest")
        return links.filter { it in kept }
    }

    /**
     * Node subtitlesOf (engine 1) and subtitlesOf2 (engine 2): https only, no repeats; lang
     * from the code, a known hint or label, else the label as written. Engine 2 resolves a
     * relative link against [base] and keeps [start] (the main answer's subtitles) first.
     */
    private fun subtitlesOf(list: JsonElement?, spec: JsonObject?, base: String? = null, start: List<SubtitleRef> = emptyList(), idPrefix: String? = null): List<SubtitleRef> {
        val out = ArrayList<SubtitleRef>(start)
        val prefix = idPrefix ?: spec?.get("idPrefix").str() ?: "sub"
        // Wave 2 W9: subtitles.filesOnly and subtitles.bareLabel.
        val filesOnly = spec?.get("filesOnly") == JsonPrimitive(true)
        val bareLabel = spec?.get("bareLabel") == JsonPrimitive(true)
        for (s in (list as? JsonArray).orEmpty()) {
            if (s !is JsonObject && s !is JsonArray) continue
            val raw = firstOf(s, spec?.get("url"), "url")?.let(::jsString)
            val url = Grammar.httpsUrl(raw) ?: resolveLink(raw, base) ?: continue
            if (filesOnly && playlistUrl(url)) continue
            if (out.any { it.url == url }) continue
            val code = firstOf(s, spec?.get("language"), null)?.let(::jsString)
            val hint = firstOf(s, spec?.get("languageHint"), null)?.let(::jsString)
            val label = firstOf(s, spec?.get("label"), "label")?.let(::jsString)?.trim()?.takeIf { it.isNotEmpty() }
            val lang = if (bareLabel) {
                val bare = label?.let(::bareOf).orEmpty()
                // The app's language names first (old app rule: "nb" Norwegian Bokmål, "pt-br" Portuguese), then the shared table.
                com.chitram.app.data.Ranking.knownLanguageName(code) ?: com.chitram.app.data.Ranking.knownLanguageName(bare)
                    ?: Grammar.knownLanguage(code) ?: Grammar.knownLanguage(bare) ?: bare.ifEmpty { null } ?: label
                    ?: code?.takeIf { it.isNotEmpty() } ?: "Subtitle ${out.size + 1}"
            } else code?.let(Grammar::canonicalLanguage) ?: Grammar.knownLanguage(hint) ?: Grammar.knownLanguage(label) ?: label
                ?: code?.takeIf { it.isNotEmpty() } ?: "Subtitle ${out.size + 1}"
            out += SubtitleRef(url = url, lang = lang, id = "$prefix-${out.size}", label = label ?: lang)
        }
        return out
    }

    /** Wave 2 W9: a label without its `·` tail, its copy number, and a trailing hi, sdh or cc word ("Telugu 2" -> Telugu, "English Hi4" -> English). */
    private fun bareOf(label: String): String =
        label.replace(BARE_TAIL, "").replace(BARE_COPY, "").replace(BARE_HI, "").trim()

    /** Wave 2 W9 filesOnly: an .m3u or .m3u8 address (also after percent-decoding) is a playlist, not a subtitle file. */
    private fun playlistUrl(url: String): Boolean =
        PLAYLIST_FILE.containsMatchIn(url + " " + runCatching { java.net.URLDecoder.decode(url, "UTF-8") }.getOrDefault(""))

    /** Node firstOf: the first path whose value is set and not blank as a string. [default] when the spec names none. */
    private fun firstOf(obj: JsonElement, spec: JsonElement?, default: String?): JsonElement? {
        val paths: List<String?> = when (spec) {
            null -> listOfNotNull(default)
            is JsonArray -> spec.map { it.str() }
            else -> listOf(spec.str())
        }
        for (p in paths) {
            val v = Grammar.at(obj, p)
            if (v != null && v !is JsonNull && jsString(v).trim().isNotEmpty()) return v
        }
        return null
    }

    // ---- the host read: files ------------------------------------------------------

    private suspend fun readFiles(s: Run, found: Found, said: List<Said>, headers: Map<String, String>, pageRuntime: Int? = null,
                                  ev: Evidence? = null, sourceIndex: Int = 0): EngineResult {
        val rows = found.links.mapIndexed { i, l -> fileRow(s, l, said[i], found.subtitles, headers) }.toMutableList()
        if (rows.isEmpty()) return EngineResult.NotListed()
        // One head read proves the files are there and, for a film, the right one:
        // the best Telugu file first, else the best file (stable, as Node's sort).
        val pick = rows.sortedWith(compareByDescending<Resolved> { if (TELUGU in it.languages) 1 else 0 }.thenByDescending { heightOf(it) }).first()
        val head = try {
            s.read(pick.url, headers + ("Range" to "bytes=0-$HEAD_BYTES"), bytes = true, maxBytes = HEAD_BYTES + 1)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            throw EngineError("${s.label} file unreachable (${e.message.toString().take(60)})", cause = e)
        }
        throttleError(s, "file", head)?.let { throw it }
        if (head.status != 200 && head.status != 206) throw EngineError("${s.label} file HTTP ${head.status}")
        val bytes = head.bytes ?: ByteArray(0)
        if (!String(bytes, 0, minOf(64, bytes.size), Charsets.ISO_8859_1).contains("ftyp")) throw EngineError("${s.label} file not mp4")
        if (lengthCheckHere(s)) {
            // The app's mvhd reader (RowRace, rounded to 0.1 s) and its 0.82 rule (PlayPolicy).
            val seconds = com.chitram.app.player.RowRace.mp4DurationSec(bytes, bytes.size)
            val want = runtimeWanted(s) ?: pageRuntime
            val verdict = if (seconds == null) com.chitram.app.player.PlayPolicy.Runtime.UNKNOWN else lengthOf(s, want, seconds)
            if (verdict == com.chitram.app.player.PlayPolicy.Runtime.OK) ev?.lengthOk = true
            if (verdict == com.chitram.app.player.PlayPolicy.Runtime.MISMATCH) {
                android.util.Log.i("Chitram", "${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds!! / 60)}m vs TMDB ${want}m; rows dropped")
                return wrongFilm(s, sourceIndex)
            }
            if (verdict == com.chitram.app.player.PlayPolicy.Runtime.SHORTER) {
                val i = rows.indexOf(pick)
                rows[i] = markShorter(s, pick, seconds!!, want)
            }
        }
        // ENGINE 3: late rows. Node probes "Original" files for their audio tags later
        // (languagesLater); this app reads them after the first frame (FileTags.wants, Capabilities.readsFileTags).
        android.util.Log.i("Chitram", "${s.tag} ${s.desc}: ${rows.size} file(s)")
        return EngineResult.Rows(rows)
    }

    private fun fileRow(s: Run, link: Link, said: Said, subtitles: List<SubtitleRef>, headers: Map<String, String>): Resolved {
        val language = if (said.original) null else said.language?.let(Grammar::knownLanguage)
        val stated = QUALITY.find(if (truthy(link.quality)) jsString(link.quality) else "")?.groupValues?.get(1)?.toInt() ?: 0
        val codec = if (truthy(link.codec)) jsString(link.codec) else ""
        return Resolved(
            provider = s.rec.id,
            label = s.label,
            url = link.url,
            headers = headers,
            segmentToken = null,
            // tagged = true: the label comes from `language` only, never from the name, so
            // "Original" or "Unknown" is never read back as a language (Node fileRow).
            audio = listOf(AudioTrack(language?.let { com.chitram.app.data.Ranking.languageCode(it) ?: it }, said.audioName, isDefault = true, tagged = true)),
            levels = if (stated > 0) listOf(Level(height = stated, quality = "${stated}p")) else emptyList(),
            codecs = null,
            key = "${s.rec.id}-" + Integer.toHexString(link.url.hashCode()),
            subtitles = subtitles,
            languages = listOfNotNull(language),
            videoCodec = when { AVC.containsMatchIn(codec) -> "avc"; HEVC.containsMatchIn(codec) -> "hevc"; else -> null },
            progressive = true,
        )
    }

    private fun heightOf(r: Resolved): Int = r.levels.maxOfOrNull { it.height } ?: 0

    private fun runtimeOn(s: Run) = s.title.type == "movie" && s.rec.checksRuntime != false

    /**
     * The length check runs here: [runtimeOn] and not turned off for the device (wave 1 K14
     * `lengthProof.onDevice: false`). Runtime as proof (spec 6) still follows [runtimeOn] alone:
     * the record's length rule is checked on the server, and a row is never lost for it here.
     */
    private fun lengthCheckHere(s: Run) = runtimeOn(s) && Capabilities.lengthOnDevice(s.rec.source)

    /** A film's length by the record's rule (fault 1, [lengthVerdict]). */
    private fun lengthOf(s: Run, want: Int?, seconds: Double): com.chitram.app.player.PlayPolicy.Runtime =
        lengthVerdict(s.profile.lengthRule, want, seconds)

    /**
     * Spec 6: a shorter copy is kept and marked with its measured length (Node markShorter).
     * The answer's sameNameFilm and lengthSuspect and the player's strict rule decide; never dropped here.
     */
    private fun markShorter(s: Run, row: Resolved, seconds: Double, want: Int?): Resolved {
        android.util.Log.i("Chitram", "${s.tag} ${s.desc} shorter copy ${Math.round(seconds / 60)}m vs TMDB ${want}m: kept with durationSec")
        return row.copy(durationSec = Math.round(seconds * 10) / 10.0)
    }

    private suspend fun runtimeWanted(s: Run): Int? = runCatching { deps.runtimeMinutes(s.title.tmdbId) }
        .onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }.getOrNull()

    // ---- the host read: master -----------------------------------------------------

    /**
     * TaggedHls's row, adapted to Node rowFromMaster: the caller's subtitles, and every
     * tagged language kept in [Resolved.languages] (an unknown code such as "xx" stays as
     * Node's "Xx" instead of being dropped). Null when the master has no variant.
     */
    private fun masterRow(text: String, url: String, s: Run, headers: Map<String, String>, subtitles: List<SubtitleRef>, display: String = s.label): Resolved? {
        val row = TaggedHls.row(text, url, s.rec.id, display, headers) ?: return null
        val langs = row.audio.mapNotNull { a -> a.language?.let(Grammar::canonicalLanguage) }.distinct()
        return row.copy(subtitles = subtitles.filter { it.url.isNotEmpty() }, languages = langs)
    }

    /**
     * Node tagged.runtimeCheck: the smallest variant (Node order: height then bandwidth, an
     * unsized variant last) read once; its #EXTINF total in seconds, or null when unknown.
     */
    private suspend fun runtimeSeconds(s: Run, text: String, masterUrl: String, want: Int?, headers: Map<String, String>): Double? {
        if (want == null || want <= 0) return null
        val smallest = nodeLevels(text, masterUrl).lastOrNull()?.url ?: return null
        return try {
            val r = s.read(smallest, headers)
            if (r.status !in 200..299) null else EXTINF.findAll(r.text).sumOf { it.groupValues[1].toDoubleOrNull() ?: 0.0 }.takeIf { it > 0 }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null }
    }

    private class NodeLevel(val url: String?, val height: Int, val bandwidth: Long)

    /** hlsManifest.parseLevels order (best first), unsized variants kept: only the runtime check uses it. */
    private fun nodeLevels(text: String, base: String): List<NodeLevel> {
        val lines = text.split(Regex("\r?\n"))
        val out = ArrayList<NodeLevel>()
        for ((i, raw) in lines.withIndex()) {
            val line = raw.trim()
            if (!line.startsWith("#EXT-X-STREAM-INF:")) continue
            val a = com.chitram.app.resolve.Hls.attrs(line)
            val uri = lines.drop(i + 1).map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("#") }
            val res = a["RESOLUTION"].orEmpty()
            val h = if ('x' in res) res.substringAfter('x').toIntOrNull() ?: 0 else 0
            out += NodeLevel(uri?.let { resolveAgainst(base, it) ?: it }, h, a["BANDWIDTH"]?.toDoubleOrNull()?.toLong() ?: 0)
        }
        return out.sortedWith(compareByDescending<NodeLevel> { it.height }.thenByDescending { it.bandwidth })
    }

    // ---- one title (docs/provider-engine-spec.md sections 2 to 6; engine3 SPEC section 3) --------

    /** Per-title state: the ids and the values the steps took ({v.*}). */
    private inner class TitleState(val s: Run, val ids: Map<String, String?>, val move: MoveRef = MoveRef()) {
        val values = LinkedHashMap<String, String>()
        /** Engine 3 titleSearch: the spelling asked as {title} for this request. */
        var titleNow: String? = null
        /** Wave 3: the catalogue row the closest title search chose (seasonName, noRead's shown title). */
        @Volatile var searchItem: JsonElement? = null
        /** Engine 3 followMove: a candidate origin reached by the last find request, adopted once pick passes. */
        var pending: String? = null
        /** This source's proof (R6-a); a copy starts with none. */
        val ev = Evidence()
        /** Wave 1 K11: links this source dropped (pick.dropWhen then "drop"). */
        var dropped = 0
        /** A copy for one source (askEach): the values so far, and the same move. */
        fun copy(): TitleState = TitleState(s, ids, move).also { it.values.putAll(values); it.searchItem = searchItem }
        fun lookup(name: String): String? = when {
            name.startsWith("v.") -> values[name.substring(2)]
            // Secrets never fill text on the app (SourceSpec refuses {secret.*}); hooks read them through [hookCtx].
            name.startsWith("secret.") -> throw EngineError("${s.label} missing secret ${name.substring(7)}")
            name.startsWith("heal.") -> EngineSecrets.healValue(s.rec, name.substring(5), deps.config)
            name.startsWith("private.") -> EngineSecrets.privateValue(s.rec, name.substring(8))
                ?: throw EngineError("${s.label} private field ${name.substring(8)} has no value in this app")
            else -> when (name) {
                "base" -> move.base ?: s.source["base"].str()
                "tmdb" -> ids["tmdb"]
                "imdb" -> ids["imdb"]
                "season" -> if (s.title.type == "tv") s.title.season.toString() else null
                "episode" -> if (s.title.type == "tv") s.title.episode.toString() else null
                "timestamp" -> Math.floorDiv(deps.now(), 1000L).toString()
                "title" -> titleNow ?: ids["title"]
                "year" -> ids["year"]
                else -> null
            }
        }
    }

    /** Engine 3: the effective {base} of one title (a proven move), shared by its sources. */
    private class MoveRef { @Volatile var base: String? = null }

    /**
     * SPEC 10 R6 (R6-a): one source's proof. [moved] is the move this source adopted itself;
     * [lengthOk] a known length at full length (spec 6, 0.82; drift 13c: Node's name); [id] identity by id.
     * A move is kept only on proof from rows that came through that move.
     */
    private class Evidence {
        @Volatile var moved: String? = null
        @Volatile var lengthOk: Boolean = false
        @Volatile var id: Boolean = false
    }

    private fun quiet(s: Run, why: String): EngineResult {
        android.util.Log.i("Chitram", "${s.tag} not listed ${s.desc}: $why")
        return EngineResult.NotListed(why)
    }

    /**
     * Title start (fault 4: written once for every profile). gate.coolDown, then the ids:
     * ids.imdb when that block is on, else the IMDb id when accepts.id or a template needs it;
     * {title} and {year} when a template or find.titleSearch needs them. A [TitleState], or NotListed.
     */
    private suspend fun titleStart(s: Run, accepts: JsonObject?): Any {
        val c = s.caps
        // A proven move (SPEC 2.4): this title starts on the moved origin (drift 13b: the gate looks there too).
        // After an app start the move proven before (GoodHosts, while the record starts on the host it moved from).
        if (c?.followMove == true && s.state?.moved == null) GoodHosts.movedFrom(s.rec.id, s.baseOrigin)?.let { s.state?.moved = it }
        val moved = if (c?.followMove == true) s.state?.moved else null
        if (moved != null) s.startOrigin = moved
        // gate.coolDown (SPEC 2.1): before any request.
        if (c?.coolDownMaxSec != null) s.startOrigin?.let { o ->
            Capabilities.coolDownLeft(s.state!!, o, deps.now())?.let { left ->
                throw EngineError("${s.label} upstream cooldown", status = 429, throttled = true, retryAfterSec = left)
            }
        }
        val used = if (s.profile.idsFromTemplates) namesUsed(s.source) else emptySet()
        val ids = hashMapOf<String, String?>("tmdb" to s.title.tmdbId.toString(), "imdb" to null, "title" to null, "year" to null)
        val imdb = c?.imdb
        // Review 2: an optional IMDb id is asked only when this title's type uses {imdb} (a { movie, tv }
        // split counts only its own side), or accepts.id is imdb. A required one is always asked.
        val imdbUsed = imdb != null && (imdb.required || accepts?.get("id").str() == "imdb" ||
            "imdb" in namesUsed(s.source, skip = if (s.title.type == "movie") "tv" else "movie"))
        if (imdb != null && !imdbUsed) {
            // Not asked: {imdb} stays empty for this title.
        } else if (imdb != null) {
            val ask: suspend () -> String? = { orNull { deps.imdbOf(s.title.type, s.title.tmdbId) } }
            val got = if (imdb.waitMs != null) withTimeoutOrNull(imdb.waitMs) { ask() } else ask()
            val real = got?.takeIf { IMDB_ID.matches(it) }
            when {
                real != null -> ids["imdb"] = real
                imdb.required -> return quiet(s, "no imdb")
                else -> {
                    val fb = try {
                        Grammar.fillTemplate(imdb.fallback.orEmpty(), "raw") { n ->
                            when (n) {
                                "tmdb" -> ids["tmdb"]
                                "season" -> if (s.title.type == "tv") s.title.season.toString() else null
                                "episode" -> if (s.title.type == "tv") s.title.episode.toString() else null
                                else -> null
                            }
                        }
                    } catch (e: Grammar.TemplateValue) { null }
                    if (fb == null || !FALLBACK_ID.matches(fb)) return quiet(s, "no imdb")
                    android.util.Log.i("Chitram", "${s.tag} imdb fallback $fb")
                    ids["imdb"] = fb
                }
            }
        } else if (accepts?.get("id").str() == "imdb" || "imdb" in used) {
            ids["imdb"] = orNull { deps.imdbOf(s.title.type, s.title.tmdbId) }
            // Drift 13d: no `why`, as Node.
            if (ids["imdb"].isNullOrEmpty()) { android.util.Log.i("Chitram", "${s.tag} no IMDb id for ${s.desc}"); return EngineResult.NotListed() }
        }
        if ("title" in used || "year" in used || c?.titleSearch != null) {
            val info = orNull { deps.titleInfo(s.title.type, s.title.tmdbId) }
            ids["title"] = info?.first?.takeIf { it.isNotBlank() }
            ids["year"] = info?.second?.takeIf { YEAR.matches(it) }
            if (("title" in used || c?.titleSearch != null) && ids["title"] == null) return quiet(s, "no title")
            if ("year" in used && ids["year"] == null) return quiet(s, "no year")
        }
        val st = TitleState(s, ids)
        if (moved != null) { st.move.base = moved; s.moves.add(moved) }
        return st
    }

    /**
     * The one flow (Node resolveTitle), every profile: title start, the sources (one, or
     * sources.askEach), then, with engine 3 blocks on, the move kept and the row labels.
     */
    private suspend fun resolveTitle(s: Run, accepts: JsonObject?): EngineResult {
        val st = titleStart(s, accepts)
        if (st is EngineResult) return st
        st as TitleState
        val c = s.caps
        val start = st.move.base
        val ask = c?.askEach
        val result: EngineResult = if (ask == null) oneSource(s, st, 0, null, null) else {
            val steps = stepsOf(s.source)
            val from = steps.indexOfFirst { it["name"].str() == ask.fromStep }
            var root: JsonElement? = null
            var url: String? = null
            for (i in 0 until from) {
                val r = try { runStep(s, st, steps[i], last = false) } catch (e: Grammar.TemplateValue) {
                    if (e.code == "TEMPLATE_VALUE") EngineResult.NotListed("no ${e.placeholder.removePrefix("v.")}") else throw e
                }
                if (r is EngineResult) return quiet(s, (r as? EngineResult.NotListed)?.why ?: "not in its answer")
                r as StepOut
                root = r.root; url = r.url
                if (r.moved != null) st.pending = r.moved
            }
            val results = Capabilities.runSources(c!!.mode ?: "all", ask.list.size, c.afterMs, { i ->
                val one = st.copy().also { it.values[ask.name] = ask.list[i]; it.pending = st.pending }
                val r = asResult(s) { oneSource(s, one, from, root, url) }
                if (r is EngineResult.Rows) s.collected.addAll(r.rows)
                r
            }, firstErrorStops = c.firstErrorStops)
            val joined = Capabilities.join(results)
            val r = joined.result
            if (r is EngineResult.Rows && joined.partial) {
                android.util.Log.i("Chitram", "${s.tag} ${s.label}: some sources were unavailable")
                r.copy(rows = r.rows.map { it.copy(incomplete = true) })
            } else r
        }
        if (c == null) {
            // No engine 3 block on: the source's answer as it is.
            if (result is EngineResult.NotListed && result.why != null) android.util.Log.i("Chitram", "${s.tag} not listed ${s.desc}: ${result.why}")
            return result
        }
        if (result !is EngineResult.Rows) {
            // A wrong film that leaves as not listed (lengthProof.wrongFilm) leaves as it is.
            if (result is EngineResult.NotListed) return if (result.wrongFilm) result else quiet(s, result.why ?: "not in its answer")
            if (result is EngineResult.Failed) throw EngineError(result.message, result.status, result.throttled, result.retryAfterMs?.let { it / 1000 }, result.cause, titleEmpty = result.titleEmpty)
            return result
        }
        // A move proven by this title is kept for later titles (device: memory only). SPEC 10 R6:
        // proven = identity by id, or a known length at full length, from rows that came through
        // this move (R6-a: per source); else the move served this title only.
        val moved = st.move.base
        val proven = synchronized(s.evidence) { s.evidence.any { it.moved == moved && (it.id || it.lengthOk) } }
        if (c.followMove && moved != null && moved != start && !proven) android.util.Log.i("Chitram", "${s.tag} base move to $moved not kept: no id or full length proof")
        if (c.followMove && moved != null && moved != start && proven) {
            s.state!!.moved = moved
            GoodHosts.remember(s.rec.id, moved, s.baseOrigin, GoodHosts.How.MOVED)
            android.util.Log.i("Chitram", "${s.tag} base moved to $moved")
        }
        return finish3(s, result.rows, result.proof)
    }

    /** SPEC 2.14: every row gets its serverLabel; the answer carries providerGroup. */
    private fun finish3(s: Run, rows: List<Resolved>, proof: String?): EngineResult.Rows =
        EngineResult.Rows(rows, proof, rows.map { s.serverLabels[it.url] ?: s.label }, s.rec.group ?: s.label)

    /**
     * Wave 1 K1: the id value (tmdb, or imdb when accepts.id is imdb) equals one whole path segment
     * (percent-decoded, no suffix stripping) or one whole query value of [url]. Exact string equality.
     */
    private fun addressHoldsId(s: Run, st: TitleState, url: String?): Boolean {
        val id = st.ids[if ((s.source["accepts"] as? JsonObject)?.get("id").str() == "imdb") "imdb" else "tmdb"]?.takeIf { it.isNotEmpty() } ?: return false
        val u = url?.toHttpUrlOrNull() ?: return false
        if (u.pathSegments.any { it == id }) return true
        return (0 until u.querySize).any { u.queryParameterValue(it) == id }
    }

    /**
     * Wave 1 K5: the first pick.dropWhen entry that applies to [raw] for this source decides:
     * "skip" (the link is treated as absent), "drop" (removed and counted with its reason), or null (kept).
     * An entry applies when its onlyFor names this source (or it has none), its part exists
     * (`path`/`query` need a URL), and the match says so.
     */
    private fun dropVerdict(s: Run, st: TitleState, raw: String): Capabilities.DropRule? {
        val rules = s.caps?.dropWhen.orEmpty()
        if (rules.isEmpty()) return null
        val word = s.caps?.askEach?.let { st.values[it.name] }
        for (r in rules) {
            if (r.onlyFor != null && (word == null || word !in r.onlyFor)) continue
            val part = when (r.part) {
                "link" -> raw
                else -> {
                    val u = try { java.net.URI(raw.trim()) } catch (e: Exception) { null }
                    if (u == null || u.scheme == null || u.rawAuthority == null) null
                    else if (r.part == "path") u.rawPath.orEmpty().ifEmpty { "/" } else u.rawQuery?.takeIf { it.isNotEmpty() }?.let { "?$it" }.orEmpty()
                }
            } ?: continue
            val hit = Grammar.patternFinds(r.pattern, part)
            if (hit != r.notMatches) return r
        }
        return null
    }

    /** A source's outcome, never thrown (a provider failure becomes [EngineResult.Failed]). */
    private suspend fun asResult(s: Run, f: suspend () -> EngineResult): EngineResult = try { f() } catch (e: EngineError) {
        EngineResult.Failed(e.status, e.throttled, e.retryAfterSec?.let { it * 1000 }, e.message ?: "failed", e.cause, e.titleEmpty)
    } catch (e: Grammar.TemplateValue) {
        if (e.code == "TEMPLATE_VALUE") EngineResult.NotListed("no ${e.placeholder.removePrefix("v.")}") else EngineResult.NotListed("a path value holds a dot")
    } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
        EngineResult.Failed(null, false, null, "${s.label} ${e.message ?: e.javaClass.simpleName}", e)
    }

    /**
     * One source (SPEC 2.11): find (from step [start]), pick, proof, subtitles, label, read.
     * Throws on a broken answer. Engine 1 finds with one request ([findSingle]); later engines with steps.
     */
    private suspend fun oneSource(s: Run, st: TitleState, start: Int, root0: JsonElement?, url0: String?): EngineResult {
        val p = s.profile
        suspend fun findOnce(): Any = try {
            if (p.singleRequest) findSingle(s, st.ids) else findSteps(s, st, start, root0, url0)
        } catch (e: Grammar.TemplateValue) {
            if (e.code == "TEMPLATE_VALUE") EngineResult.NotListed("no ${e.placeholder.removePrefix("v.")}") else throw e
        }
        val found = findOnce()
        if (found is EngineResult) return (found as? EngineResult.NotListed)?.let { EngineResult.NotListed(it.why ?: p.notFoundWhy) } ?: found
        found as Found
        // Spec 6: no id and no runtime check = no proof; not listed. Wave 1 K1: with pageProof.idInAddress,
        // the id the request was made with, found in the last step's final address, is proof "address".
        if (found.proof == null && p.proofRequired) {
            if (s.caps?.idInAddress == true && addressHoldsId(s, st, found.answerUrl)) found.proof = "address"
            else if (runtimeOn(s)) found.proof = "runtime" else return EngineResult.NotListed("no id to prove the title")
        }
        found.subtitles = subtitleRequest(s, st, found)
        // After a move is adopted, {base} in playbackHeaders is the moved origin. Engine 1 sends them as written.
        // Wave 1 K6: a listed source with its own set (sources.askEach.playbackHeaders) uses it in place of source.playbackHeaders.
        val ownSet = s.caps?.askEach?.let { a -> st.values[a.name]?.let { a.playbackHeaders[it] } }
        val headers = if (p.singleRequest) stringMap(s.source["playbackHeaders"]) else fillHeaders(s, st, ownSet ?: s.source["playbackHeaders"], builtinsOnly = true)
        val refind: suspend () -> Any = {
            val f2 = findOnce()
            if (f2 is Found) f2.subtitles = subtitleRequest(s, st, f2)
            f2
        }
        // L7 media.readHeaders: master, variant and length reads send playbackHeaders with these
        // over them (a name compared without case); rows and thumbnails keep playbackHeaders only.
        val readHeaders: Map<String, String> = s.caps?.readHeaders?.let { rh ->
            val add = fillHeaders(s, st, rh, builtinsOnly = true)
            val names = add.keys.map { it.lowercase() }.toSet()
            headers.filterKeys { it.lowercase() !in names } + add
        } ?: headers
        // Its place in the askEach list (lengthProof.wrongFilm reads it); 0 without askEach.
        val at = s.caps?.askEach?.let { a -> a.list.indexOf(st.values[a.name]) } ?: 0
        // Wave 2 W26 hosts.relays.perHostHeaders: during a relay read {base} is the host read; the row keeps that host's headers.
        val perHost: ((String) -> Pair<Map<String, String>, Map<String, String>>)? = if (s.caps?.perHostHeaders != true || p.singleRequest) null else { host ->
            val rowH = fillHeaders(s, st, ownSet ?: s.source["playbackHeaders"], builtinsOnly = true, base = host)
            val readH = s.caps.readHeaders?.let { rh ->
                val add = fillHeaders(s, st, rh, builtinsOnly = true, base = host)
                val names = add.keys.map { it.lowercase() }.toSet()
                rowH.filterKeys { it.lowercase() !in names } + add
            } ?: rowH
            rowH to readH
        }
        val r = if (found.listed != null) listedRows(s, found, headers)
            else if (found.kind == "master") readMasters(s, found, headers, refind, readHeaders, st.ev, sourceIndex = at, perHost = perHost, pageHost = st.move.base)
            else readFiles(s, found, labels(s, found.links), headers, pageRuntime = found.pageRuntime, ev = st.ev, sourceIndex = at)
        if (r is EngineResult.Rows) { st.ev.id = found.proof == "id"; s.evidence.add(st.ev) }
        return if (r is EngineResult.Rows) r.copy(proof = found.proof) else r
    }

    /**
     * Master reads (spec 4 step 9; engine3 SPEC 2.5, 2.11, 2.12): every master at once, a failed
     * one dropped and logged. With engine 3 blocks on: each master through hosts.relays when set,
     * masters as sources by sources.mode, thumbnails, and length per source when lengthProof.perSource.
     */
    private suspend fun readMasters(s: Run, first: Found, headers: Map<String, String>, refind: suspend () -> Any,
                                    readHeaders: Map<String, String> = headers, ev: Evidence? = null, sourceIndex: Int = 0,
                                    perHost: ((String) -> Pair<Map<String, String>, Map<String, String>>)? = null, pageHost: String? = null): EngineResult {
        val c = s.caps
        val hosts = s.rec.hostRoutes.mapNotNull { it["host"].str() }
        val relayCfg = c?.relays
        val mode = if (c?.askEach == null) c?.mode ?: "all" else "all"
        val partialOn = c?.mode != null && c.askEach == null
        var found = first
        // Wave 1 follow-up K18 lengthProof.seriesRuntime "page": a series is checked against the page runtime alone (no TMDB ask).
        val series = c?.seriesRuntimePage == true && s.title.type != "movie" && s.rec.checksRuntime != false && Capabilities.lengthOnDevice(s.rec.source)
        val lengthHere = lengthCheckHere(s) || series
        // Wave 1 follow-up K17 lengthProof.waitInBudget: the TMDB runtime is waited for before the masters,
        // inside the title budget (its withTimeoutOrNull cancels the wait, and the title gives no row).
        // Without it fault 3 holds: the runtime is asked only after every master read.
        var tmdbAsked = false
        var tmdbWant: Int? = null
        suspend fun tmdbRuntime(): Int? { if (!tmdbAsked) { tmdbWant = runtimeWanted(s); tmdbAsked = true }; return tmdbWant }
        if (c?.waitInBudget == true && lengthHere && !series) tmdbRuntime()
        val relays: List<String> = when {
            relayCfg == null -> emptyList()
            relayCfg.list != null -> relayCfg.list
            else -> RelayHosts.relayOrigins(Grammar.at(found.root, relayCfg.from), relayCfg.max)
        }
        // Wave 2 W26 onlyListedOrigins: a master on another origin than the page host or a relay is read directly.
        val listed = (listOfNotNull(pageHost ?: found.answerUrl?.let(RelayHosts::originOf)) + relays).toSet()
        fun direct(l: Link) = relayCfg == null || l.also || (c?.onlyListedOrigins == true && RelayHosts.originOf(l.url) !in listed)
        suspend fun readAt(l: Link, u: String): Pair<Answer?, Throwable?> {
            val host = u.toHttpUrlOrNull()?.host
            if (hosts.isNotEmpty() && host !in hosts) android.util.Log.i("Chitram", "${s.tag} master on a new host $host for ${s.desc}")
            val k2 = c?.keys2
            // Wave 2 C7 media.timeoutMs: the master read's own time limit.
            suspend fun once(): Answer = k2?.mediaTimeoutMs?.let { ms ->
                kotlinx.coroutines.withTimeoutOrNull(ms) { s.read(u, readHeaders) } ?: throw EngineError("${s.label} master timeout after ${ms}ms")
            } ?: s.read(u, readHeaders)
            return try {
                (if (direct(l)) {
                    var a = once()
                    // Wave 2 W5 media.retry: a listed status is read again after delayMs, up to times.
                    var n = 0
                    while (k2?.retry != null && a.status in k2.retry.on && n < k2.retry.times) {
                        android.util.Log.i("Chitram", "${s.tag} master ${a.status}, read again")
                        kotlinx.coroutines.delay(k2.retry.delayMs); a = once(); n++
                    }
                    a
                } else readRelayed(s, s.state!!, u, relays, relayCfg!!.badHostMs, readHeaders, perHost?.let { f -> { h: String -> f(h).second } }))
                    .also { it.asked = u } to null
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null to e }
        }
        suspend fun readOne(l: Link): Pair<Answer?, Throwable?> {
            val first = readAt(l, l.url)
            val fb = l.fallback ?: return first
            // Wave 2 W24: the fallback address when the first gives no playlist with variants.
            val (a, e) = first
            if (e == null && a != null && a.status == 200 && com.chitram.app.resolve.Hls.parse(a.text, l.url).levels.isNotEmpty()) return first
            android.util.Log.i("Chitram", "${s.tag} master ${hostOf(l.url)} ${e?.message ?: "HTTP ${a?.status}"}: fallback")
            return readAt(l, fb)
        }
        // Review 2 F2: a plain-error throttle (gate.throttle) is not a provider throttle, so it does not stop the rest.
        fun stops(p: Pair<Answer?, Throwable?>) = (p.second as? EngineError)?.throttled == true ||
            (c?.plainThrottle != true && p.first?.let { isThrottleAnswer(s, it) } == true)
        var results: List<Pair<Answer?, Throwable?>?> = emptyList()
        for (attempt in 0..1) {
            val f = found
            results = if (mode == "inTurn") {
                val out = ArrayList<Pair<Answer?, Throwable?>?>()
                var stopped = false
                for (l in f.links) {
                    if (stopped) { out += null; continue }
                    val p = readOne(l)
                    out += p
                    if (stops(p)) stopped = true
                }
                out
            } else coroutineScope { f.links.map { l -> async { readOne(l) } }.awaitAll() }
            // An expired link from the finder: one fresh finder answer, then stop.
            val expired = relayCfg == null && results.any { p -> p?.first?.let { s.said(it.status, "expired") } == true }
            if (!expired || attempt == 1) break
            android.util.Log.i("Chitram", "${s.tag} master expired for ${s.desc}: finder read again for a fresh link")
            val again = refind()
            if (again !is Found) return EngineResult.NotListed()
            found = again
        }
        val fixed = Grammar.knownLanguage(((s.source["fields"] as? JsonObject)?.get("languageValue")).str())
        val rows = ArrayList<Resolved>()
        val texts = ArrayList<Pair<String, String>>()
        val failures = ArrayList<Throwable>()
        results.forEachIndexed { i, p ->
            if (p == null) return@forEachIndexed
            val (a, thrown) = p
            val link = found.links[i]
            var err: Throwable? = thrown
            if (err == null) err = throttleError(s, "master", a!!)
            if (err == null && a!!.status != 200) err = EngineError("${s.label} master HTTP ${a.status}", status = a.status)
            var row: Resolved? = null
            // With relays the row is built from the answer that worked: its final URL.
            val at = if (relayCfg != null && !direct(link)) a?.url ?: link.url else a?.asked ?: link.url
            if (err == null) {
                val display = link.label?.let { "${s.label} ${it.take(30)}" } ?: s.label
                // Wave 2 W26: a relay read keeps the headers of the host that answered.
                val rowHeaders = a!!.host?.let { h -> perHost?.invoke(h)?.first } ?: headers
                row = masterRow(a.text, at, s, rowHeaders, found.subtitles, display)
                // Wave 2 W18 mediaPlaylistRow: a media playlist is one Auto row.
                if (row == null && c?.keys2?.mediaPlaylistRow == true && MasterKeys.isMediaPlaylist(a.text))
                    row = MasterKeys.mediaRow(at, s.rec.id, display, rowHeaders).copy(subtitles = found.subtitles.filter { it.url.isNotEmpty() })
                if (row == null) err = EngineError("${s.label} master has no variants")
            }
            if (err != null) {
                failures += err
                if (found.links.size > 1) android.util.Log.i("Chitram", "${s.tag} master $i failed: ${err.message.toString().take(80)}")
                return@forEachIndexed
            }
            var r = if (c == null) stateLanguage(row!!, Grammar.knownLanguage(link.language) ?: fixed, link.label)
                else wave2Row(s, c, row!!, a!!.text, at, link, found.subtitles, fixed)
            link.thumbs?.let { (vtt, sprite) -> r = r.copy(thumbnails = com.chitram.app.data.Thumbnails(vtt, sprite, headers)) }
            s.serverLabels[r.url] = link.label?.let { "${s.label} / $it" } ?: s.label
            rows += r
            texts += a!!.text to at
        }
        // Engine 3 blocks on (SPEC 2.11): a provider throttle is the error; else the first failure.
        // Wave 1 review fault 3 holds here: the TMDB runtime is asked only below, after every master read.
        // Wave 1 gate 2 K26 sources.failedError 'generic': the last host 429, else a provider throttle,
        // else the title's own stop, else "<label> has no verified playable source" with no status.
        if (rows.isEmpty() && c?.failedGeneric == true) {
            failures.lastOrNull { (it as? EngineError)?.hostThrottle == true }?.let { throw it }
            failures.firstOrNull { (it as? EngineError)?.throttled == true }?.let { throw it }
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            throw EngineError("${s.label} has no verified playable source")
        }
        if (rows.isEmpty()) throw (if (c != null) failures.firstOrNull { (it as? EngineError)?.throttled == true } else null) ?: failures[0]
        val k2 = c?.keys2
        // Wave 2 W19 lengthProof.fromAnswerOnly and W6 verify.firstSegment (Node readMasters `one`): per master,
        // the length from its own finished playlist, then the byte check unless the length says another film.
        if (c != null && k2 != null && (k2.fromAnswerOnly && lengthHere && c.perSource || k2.firstSegment != null)) {
            val checked = checkMasters(s, k2, rows, texts, headers, lengthHere && c.perSource && k2.fromAnswerOnly) { tmdbRuntime() }
            val good = checked.filter { !it.placeholder }
            if (good.isEmpty()) {
                android.util.Log.i("Chitram", "${s.tag} ${s.desc}: every master is placeholder bytes - dropped")
                return EngineResult.Rows(emptyList(), droppedOnly = true)
            }
            if (k2.fromAnswerOnly && lengthHere && c.perSource) {
                val kept = good.filter { !it.mismatch }
                if (kept.isEmpty() && failures.isEmpty() && good.size == found.links.size) return EngineResult.NotListed("every master is another length")
                if (kept.isEmpty()) {
                    if (failures.isNotEmpty() && c.wrongFilmNotListed) {
                        failures.lastOrNull { (it as? EngineError)?.hostThrottle == true }?.let { throw it }
                        kotlinx.coroutines.currentCoroutineContext().ensureActive()
                        throw EngineError("${s.label} has no verified playable source")
                    }
                    return wrongFilm(s, sourceIndex, failed = failures.isNotEmpty())
                }
                if (kept.any { it.lengthOk }) ev?.lengthOk = true
                rows.clear(); rows.addAll(kept.map { it.row })
            } else { rows.clear(); rows.addAll(good.map { it.row }) }
        }
        if (lengthHere && !(k2?.fromAnswerOnly == true && c?.perSource == true)) {
            val want = if (series) found.pageRuntime else tmdbRuntime() ?: found.pageRuntime
            if (c?.perSource == true) {
                // SPEC 2.12: every master by the two-level rule; a wrong one dropped, a shorter one marked.
                val kept = ArrayList<Resolved>()
                for ((i, row) in rows.withIndex()) {
                    val (text, url) = texts[i]
                    val seconds = runtimeSeconds(s, text, url, want, readHeaders)
                    val verdict = if (seconds == null) com.chitram.app.player.PlayPolicy.Runtime.UNKNOWN else lengthOf(s, want, seconds)
                    if (verdict == com.chitram.app.player.PlayPolicy.Runtime.OK) ev?.lengthOk = true
                    when (verdict) {
                        com.chitram.app.player.PlayPolicy.Runtime.MISMATCH ->
                            android.util.Log.i("Chitram", "${s.tag} wrong film ${s.title.tmdbId}: master $i ${Math.round(seconds!! / 60)}m vs TMDB ${want}m; dropped")
                        com.chitram.app.player.PlayPolicy.Runtime.SHORTER -> kept += markShorter(s, row, seconds!!, want)
                        else -> kept += row
                    }
                }
                if (kept.isEmpty()) {
                    // lengthProof.wrongFilm 'notListed' (review 2 F4): no row, a wrong film and a failed master
                    // is an error, never "not listed": the host throttle when a master ended on one, the
                    // title's own stop when it fired, else "no verified playable source".
                    if (failures.isNotEmpty() && c?.wrongFilmNotListed == true) {
                        failures.lastOrNull { (it as? EngineError)?.hostThrottle == true }?.let { throw it }
                        kotlinx.coroutines.currentCoroutineContext().ensureActive()
                        throw EngineError("${s.label} has no verified playable source")
                    }
                    return wrongFilm(s, sourceIndex, failed = failures.isNotEmpty())
                }
                rows.clear(); rows.addAll(kept)
            } else {
                // One length read: the Telugu master, else the first.
                val iTel = rows.indexOfFirst { TELUGU in it.languages }
                val (text, url) = texts[if (iTel >= 0) iTel else 0]
                val seconds = runtimeSeconds(s, text, url, want, readHeaders)
                val verdict = if (seconds == null) com.chitram.app.player.PlayPolicy.Runtime.UNKNOWN else lengthOf(s, want, seconds)
                if (verdict == com.chitram.app.player.PlayPolicy.Runtime.OK) ev?.lengthOk = true
                if (verdict == com.chitram.app.player.PlayPolicy.Runtime.MISMATCH) {
                    android.util.Log.i("Chitram", "${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(seconds!! / 60)}m vs TMDB ${want}m; rows dropped")
                    return wrongFilm(s, sourceIndex)
                }
                if (verdict == com.chitram.app.player.PlayPolicy.Runtime.SHORTER) {
                    val i = if (iTel >= 0) iTel else 0
                    rows[i] = markShorter(s, rows[i], seconds!!, want)
                }
            }
        }
        // Wave 2 W21 sources.partialOn 'transient': only a 5xx, timeout or network error makes the answer partial.
        val counted = if (k2?.partialTransient == true) failures.filter { e ->
            MasterKeys.isTransient((e as? EngineError)?.status, e.message?.endsWith("has no variants") == true)
        } else failures
        val partial = (partialOn && counted.isNotEmpty()) || s.decodePartial
        if (partial) android.util.Log.i("Chitram", "${s.tag} ${s.label}: some sources were unavailable")
        android.util.Log.i("Chitram", "${s.tag} ${s.desc}: ${rows.size} master(s)")
        return EngineResult.Rows(if (partial) rows.map { it.copy(incomplete = true) } else rows)
    }

    private class MasterCheck(val row: Resolved, val mismatch: Boolean, val lengthOk: Boolean, val placeholder: Boolean)

    /**
     * Wave 2 W19 + W6, one master each, at once (Node readMasters `one`): [fromAnswer] = the film's length
     * from the master's own finished playlist (TMDB asked only when one needs it; another film below 0.82 is
     * a mismatch); then verify.firstSegment unless a mismatch: 'drop' = placeholder, 'mark' = kept and sinks.
     */
    private suspend fun checkMasters(s: Run, k2: MasterKeys.Opts, rows: List<Resolved>, texts: List<Pair<String, String>>, headers: Map<String, String>,
                                     fromAnswer: Boolean, want: suspend () -> Int?): List<MasterCheck> = coroutineScope {
        val wantOnce = kotlinx.coroutines.sync.Mutex()
        var wantAsked = false
        var wanted: Int? = null
        suspend fun wantMin(): Int? = wantOnce.withLock { if (!wantAsked) { wanted = want(); wantAsked = true }; wanted }
        rows.indices.map { i ->
            async {
                var row = rows[i]
                val (text, url) = texts[i]
                var mismatch = false
                var ok = false
                if (fromAnswer && s.title.type == "movie") MasterKeys.answerSeconds(text)?.let { sec ->
                    val w = wantMin()
                    val v = com.chitram.app.player.PlayPolicy.runtimeVerdict(w, (sec * 1000).toLong())
                    if (v == com.chitram.app.player.PlayPolicy.Runtime.MISMATCH) {
                        mismatch = true
                        android.util.Log.i("Chitram", "${s.tag} runtime mismatch ${s.title.tmdbId}: ${Math.round(sec / 60)}m vs ${w}m - row dropped")
                    } else if (v == com.chitram.app.player.PlayPolicy.Runtime.OK) ok = true
                }
                var placeholder = false
                val fs = k2.firstSegment
                if (fs != null && !mismatch) {
                    var v = segmentVerdict(s, url, headers)
                    if (k2.secondLook && FirstSegment.inconclusive(v)) {
                        val first = v.reason
                        v = segmentVerdict(s, url, headers)
                        android.util.Log.i("Chitram", "${s.tag} byte check $first, second look: ${if (v.ok) "ok" else v.reason}")
                    }
                    when (FirstSegment.kindOf(v)?.let { fs[it] }) {
                        "drop" -> { placeholder = true; android.util.Log.i("Chitram", "${s.tag} placeholder bytes (${v.reason}), dropped") }
                        "mark" -> { row = row.copy(segmentRefused = true); android.util.Log.i("Chitram", "${s.tag} ${v.reason}, kept and sinks") }
                    }
                }
                MasterCheck(row, mismatch, ok, placeholder)
            }
        }.awaitAll()
    }

    /** One verify.firstSegment attempt on a master already read: its lowest variant when it has variants, else itself. */
    private suspend fun segmentVerdict(s: Run, url: String, headers: Map<String, String>): FirstSegment.Verdict {
        suspend fun get(u: String, range: Boolean): FirstSegment.Got = try {
            val a = s.read(u, if (range) headers + ("Range" to "bytes=0-${FirstSegment.RANGE_BYTES - 1}") else headers, bytes = range, maxBytes = if (range) FirstSegment.RANGE_BYTES else Grammar.TEXT_MAX)
            FirstSegment.Got(a.status, a.bytes ?: a.text.toByteArray(Charsets.ISO_8859_1), "")
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            FirstSegment.Got(-1, ByteArray(0), "", if (e is java.io.InterruptedIOException) "timeout" else (e.message ?: e.javaClass.simpleName))
        }
        return kotlinx.coroutines.withTimeoutOrNull(FirstSegment.ATTEMPT_MS) {
            // segmentVerify.attempt reads the master again on its own (beside the row's read), as Node does.
            val first = get(url, range = false)
            if (first.error != null) return@withTimeoutOrNull FirstSegment.Verdict(false, if (first.error == "timeout") "timeout" else "network ${first.error.take(80)}")
            if (!first.ok) return@withTimeoutOrNull FirstSegment.Verdict(false, "http ${first.status}")
            val text = String(first.bytes, Charsets.UTF_8)
            if (!text.trimStart().startsWith("#EXTM3U")) return@withTimeoutOrNull FirstSegment.Verdict(false, "not-m3u8")
            var mediaText = text
            var mediaUrl = url
            val lowest = nodeLevels(text, url).lastOrNull()
            if (text.contains("#EXT-X-STREAM-INF")) {
                val lu = lowest?.url ?: return@withTimeoutOrNull FirstSegment.Verdict(false, "empty-master")
                val v = get(lu, range = false)
                if (v.error != null) return@withTimeoutOrNull FirstSegment.Verdict(false, if (v.error == "timeout") "timeout" else "network ${v.error.take(80)}")
                if (!v.ok) return@withTimeoutOrNull FirstSegment.Verdict(false, "variant http ${v.status}")
                mediaText = String(v.bytes, Charsets.UTF_8); mediaUrl = lu
                if (!mediaText.trimStart().startsWith("#EXTM3U")) return@withTimeoutOrNull FirstSegment.Verdict(false, "variant not-m3u8")
            }
            FirstSegment.attempt(mediaText, mediaUrl) { u -> get(u, range = true) }
        } ?: FirstSegment.Verdict(false, "timeout")
    }

    /**
     * SPEC 2.5: the master path on its own host, then each relay, in [RelayHosts.hostOrder].
     * A playlist wins (host unmarked, last good); a failure marks the host bad and the next is
     * asked; a 429 from a host that is not an own origin ([Run.own]) marks it and stops this
     * master; a 429 from an own origin is the provider throttle.
     */
    private suspend fun readRelayed(s: Run, state: Capabilities.State, masterUrl: String, relays: List<String>, badMs: Long, headers: Map<String, String>,
                                    hostHeaders: ((String) -> Map<String, String>)? = null): Answer {
        var last: Throwable? = null
        for (host in RelayHosts.hostOrder(state, masterUrl, relays, deps.now())) {
            val a = try { s.read(RelayHosts.on(host, masterUrl), hostHeaders?.invoke(host) ?: headers).also { it.host = host } } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                last = e
                // SPEC 10 R7: our own time limit (OkHttp call or socket timeout) says nothing about the host.
                // Wave 1 gate 2 K25 hosts.timeoutMarksBad: the step time limit does, while the title still runs
                // (the title budget end or a cancel still marks nothing).
                val stepTimeout = e is java.io.InterruptedIOException && s.caps?.relays?.timeoutMarksBad == true &&
                    kotlinx.coroutines.currentCoroutineContext().isActive
                if (e !is java.io.InterruptedIOException || stepTimeout) RelayHosts.markBad(state, host, badMs, deps.now())
                continue
            }
            val own = s.own(host) || s.own(RelayHosts.originOf(a.url))
            if (own) throttleError(s, "master", a)?.let { throw it }
            // SPEC 10 R17: another host's answer is a host throttle only on a literal 429, or with
            // gate.coolDown.fromBody a quota or rate-limit body (status 429). gate.throttle 'plainError':
            // no host throttle; the answer fails like any other.
            if (!own && s.caps?.plainThrottle != true && (a.status == 429 || bodyThrottle(s, a))) {
                val sec = throttleWait(s, a) ?: jsNumber(a.retryAfter?.let { JsonPrimitive(it) })?.takeIf { it.isFinite() && it > 0 }?.toLong() ?: 60L
                RelayHosts.markBad(state, host, minOf(sec, 86_400L) * 1000, deps.now())
                throw EngineError("${s.label} master HTTP 429", status = 429, hostThrottle = true)
            }
            if (a.status == 200 && RelayHosts.isPlaylist(a.text)) {
                RelayHosts.markGood(state, host, a.url)
                return a
            }
            last = if (a.status != 200) EngineError("${s.label} master HTTP ${a.status}", status = a.status) else EngineError("${s.label} master is not a playlist")
            RelayHosts.markBad(state, host, badMs, deps.now())
        }
        throw last ?: EngineError("${s.label} master is not a playlist")
    }

    private suspend fun <T> orNull(f: suspend () -> T?): T? = try { f() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null }

    /** The steps: `requests`, or the engine 1 single GET (`requestUrls`). */
    private fun stepsOf(src: JsonObject): List<JsonObject> = (src["requests"] as? JsonArray)?.mapNotNull { it as? JsonObject }
        ?: listOf(JsonObject(buildMap {
            put("name", JsonPrimitive("request")); put("method", JsonPrimitive("GET"))
            src["requestUrls"]?.let { put("url", it) }; src["requestHeaders"]?.let { put("headers", it) }; src["extract"]?.let { put("extract", it) }
        }))

    /** A [Found] with its proof, or [EngineResult.NotListed]. Throws on a broken answer. */
    private suspend fun findSteps(s: Run, st: TitleState, start: Int = 0, root0: JsonElement? = null, url0: String? = null): Any {
        val walk = s.caps?.walk
        return if (walk != null && start == 0) walkHosts(s, st, walk) else findStepsOn(s, st, start, root0, url0)
    }

    /**
     * Wave 2 W12 hosts.walk: the find steps and the pick on source.base, then each listed host, with
     * {base} = that host. A host fails on a transport error, a timeout, a status that is not 200 or a
     * changed answer; a host whose answer says not here (W13) moves on too. The first host with an
     * answer wins and stays {base} for rows and headers. End: every host not here = not listed; not
     * here mixed with failures = the joined error marked titleEmpty; else the joined error.
     */
    private suspend fun walkHosts(s: Run, st: TitleState, list: List<String>): Any {
        val base = s.source["base"].str()?.let(RelayHosts::originOf)
        // The host that worked last (State.walked) goes first, then base and the list, as the device did before the engine.
        // After an app start the listed host that worked before (GoodHosts) stands in for State.walked.
        val walked = s.state?.walked ?: GoodHosts.firstOf(s.rec.id, (listOfNotNull(base) + list).distinct())
        val order = (listOfNotNull(walked?.takeIf { it in list || it == base }, base) + list).distinct()
        val errors = ArrayList<String>()
        var notHere = 0
        var status: Int? = null
        for (host in order) {
            st.move.base = host
            st.values.clear()
            val msg: String = try {
                val r = findStepsOn(s, st, 0, null, null)
                when {
                    r is EngineResult.NotListed && r.why == NOT_HERE -> { notHere++; NOT_HERE }
                    // A status the record calls not listed (404) is a failed host here (old: any status but 200).
                    r is EngineResult.NotListed && r.why?.contains(" HTTP ") == true -> r.why
                    else -> {
                        if (r is Found) {
                            s.state?.walked = if (host == (base ?: order.first())) null else host
                            GoodHosts.remember(s.rec.id, host, base ?: list.firstOrNull(), GoodHosts.How.LISTED)
                        }
                        return r
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Grammar.TemplateValue) { throw e } catch (e: Exception) {
                (e as? EngineError)?.status?.let { status = it }
                e.message ?: e.javaClass.simpleName
            }
            if (msg != NOT_HERE) errors += "$host: ${msg.take(80)}"
            android.util.Log.i("Chitram", "${s.tag} host $host ${if (msg == NOT_HERE) "not-listed" else "failed"} for ${s.desc}: $msg")
        }
        st.move.base = null
        if (notHere == order.size) return EngineResult.NotListed(NOT_HERE)
        // Node: the failed hosts only, no status; a not-here host makes it titleEmpty.
        throw EngineError("${s.label}: every host failed for ${s.title.tmdbId}: ${errors.joinToString("; ")}".take(300), titleEmpty = notHere > 0)
    }

    private suspend fun findStepsOn(s: Run, st: TitleState, start: Int, root0: JsonElement?, url0: String?): Any {
        val steps = stepsOf(s.source)
        var root: JsonElement? = root0
        var answerUrl: String? = url0
        for ((i, step) in steps.withIndex()) {
            if (i < start) continue
            val r = runStep(s, st, step, last = i == steps.size - 1)
            if (r is EngineResult) return r
            r as StepOut
            root = r.root
            answerUrl = r.url
            if (r.moved != null) st.pending = r.moved
        }
        val decoded = decodeRoot(s, st, root ?: return EngineResult.NotListed())
        // Wave 3 media.noRead: the listed links are the rows; no pick, no read.
        val nr = s.w3?.noRead
        val found = if (nr != null) listedFound(s, st, nr, decoded, answerUrl) else pickSteps(s, st, decoded, answerUrl)
        if (found !is Found) return found
        // Engine 3 followMove (SPEC 2.4): the candidate is {base} for the rest of the title once pick passed there.
        st.pending?.let { st.move.base = it; st.ev.moved = it; st.pending = null }
        // Spec 2.6: links present but none usable is a changed answer, not "not listed".
        if (found.links.isEmpty()) return EngineResult.NotListed()
        val usable = found.links.filter { Grammar.httpsUrl(it.url) != null }
        if (usable.isEmpty()) throw shapeError(s)
        val proof = found.proof ?: if (chooseProves(s.source)) "id" else null
        return Found(found.kind, usable, found.subtitles, proof, answerUrl, root, found.pageRuntime, found.listed)
    }

    /** One request step's answer: its root, final URL, and (engine 3 followMove) the candidate origin it reached. */
    private class StepOut(val root: JsonElement, val url: String, val moved: String? = null)

    /** One request step (or the subtitle request): (root, final url), or NotListed. Throws on a broken answer. */
    private suspend fun runStep(s: Run, st: TitleState, step: JsonObject, last: Boolean, find: Boolean = true): Any {
        val type = s.title.type
        val name = step["name"].str() ?: "request"
        val urlT = pathFor(step["url"], type).str() ?: return EngineResult.NotListed("$name has no $type address")
        val method = step["method"].str() ?: "GET"
        val ts = s.caps?.titleSearch
        if (find && ts != null && ts.step == name) return titleSearchStep(s, st, step, ts, urlT, method)
        val headers = LinkedHashMap(fillHeaders(s, st, step["headers"]))
        var body: ByteArray? = null
        var contentType: String? = null
        val b = step["body"] as? JsonObject
        if (b != null) {
            val fields = (b["fields"] as? JsonObject).orEmpty()
            fun filled(v: JsonElement): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.let { Grammar.fillTemplate(it.content, "raw", st::lookup) }
            if (b["type"].str() == "json") {
                // JSON.stringify: keys in record order, no spaces; strings filled raw, numbers and booleans literal.
                body = jsKeyOrder(fields).joinToString(",", "{", "}") { (k, v) ->
                    JsonPrimitive(k).toString() + ":" + (filled(v)?.let { JsonPrimitive(it).toString() } ?: jsonLiteral(v))
                }.toByteArray(Charsets.UTF_8)
                contentType = "application/json"
            } else {
                body = Grammar.formEncode(jsKeyOrder(fields).map { (k, v) -> k to (filled(v) ?: jsString(v)) }).toByteArray(Charsets.UTF_8)
                contentType = "application/x-www-form-urlencoded"
            }
            headers["Content-Type"] = contentType
        }
        val url = Grammar.fillTemplate(urlT, "url", st::lookup)
        val (res, moved) = if (s.caps == null || !find) s.read(url, headers, method = method, body = body, contentType = contentType) to null
            else findRead(s, st, url, name, method, body, contentType) { base ->
                if (base == null) headers else LinkedHashMap(fillHeaders(s, st, step["headers"], base = base)).also { h -> contentType?.let { h["Content-Type"] = it } }
            }
        // SPEC 2.4: a candidate's 404 is an error, never not listed.
        if (moved != null && s.said(res.status, "notListed")) throw EngineError("${s.label} $name HTTP ${res.status}", status = res.status)
        // A throttle answer first (review 2: the old quota test ran before any status rule).
        throttleError(s, name, res)?.let { throw it }
        if (s.said(res.status, "notListed")) return EngineResult.NotListed(if (name == "request") null else "$name HTTP ${res.status}")
        if (res.status != 200) throw EngineError("${s.label} $name HTTP ${res.status}", status = res.status)
        // Wave 1 K16 (review fault 4, Node stepAt): with extract.unreadable "notListed" (blocks on), a JSON
        // answer that does not parse, or is not an object or list, is "not listed" at this step.
        val ex = step["extract"] as? JsonObject
        val unreadableAs = ex?.get("unreadable").str()?.takeIf { it == "notListed" || it == "dropped" }
        val unreadable = s.caps != null && unreadableAs != null && (pathFor(ex?.get("from"), type).str() ?: "json") !in listOf("text", "script")
        val root = try { extract(s, if (find) decodeBody(s, st, res.text) else res.text, ex) } catch (e: EngineError) {
            // Wave 2 C5 'dropped': a parse drop (no rows, no error, not "not listed").
            if (unreadable && e.message?.endsWith("answer shape changed") == true) return if (unreadableAs == "dropped") EngineResult.Rows(emptyList(), droppedOnly = true)
                else EngineResult.NotListed("$name answer unreadable") else throw e
        } ?: return EngineResult.NotListed(if (last) null else "$name has no data")
        var from: JsonElement? = root
        val choose = step["choose"] as? JsonObject
        val episodeAt = s.w3?.absoluteEpisode?.takeIf { find && it.step == name }
        if (episodeAt != null) {
            // Wave 3 ids.absoluteEpisode: the episode item of this step's list.
            val picked = pickEpisode(s, st, episodeAt, root)
            if (picked is EngineResult) return picked
            from = picked as JsonElement
        } else if (choose != null) {
            val list = Grammar.at(root, choose["list"].str())
            if (list !is JsonArray) throw shapeError(s)
            val want = (choose["where"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
                .map { w -> w["path"].str() to Grammar.fillTemplate(w["equals"].str().orEmpty(), "raw", st::lookup) }
            from = list.firstOrNull { item -> want.all { (p, v) -> sameText(Grammar.str(Grammar.at(item, p)), v) } }
                ?: return EngineResult.NotListed("no match in $name")
        }
        for ((n, p) in (step["take"] as? JsonObject).orEmpty()) {
            st.values[n] = Grammar.str(Grammar.at(from, p.str())) ?: return EngineResult.NotListed("$name has no $n")
        }
        return StepOut(root, res.url, moved)
    }

    /**
     * Engine 3 find request read (SPEC 2.3, 2.4): followMove for a request on the base origin,
     * and a connection reset tried again after delayMs, at most `times` more. Each try is a
     * request of its own (address guard again on every hop).
     */
    private suspend fun findRead(s: Run, st: TitleState, url: String, name: String, method: String, body: ByteArray?, contentType: String?,
                                 headersFor: (String?) -> Map<String, String>): Pair<Answer, String?> {
        val c = s.caps!!
        // Wave 3 find.retry with a list in `on`, and find.cacheMs (Node jsonSourceSearch.stepAnswer).
        val w3 = s.w3
        if (w3 != null && (w3.retry != null || w3.cacheMs != null)) {
            val keep = w3.cacheMs?.takeIf { name in it.steps && method == "GET" }
            val key = keep?.let {
                val secrets = ((s.source["decode"] as? JsonObject)?.get("secrets") as? JsonArray).orEmpty().mapNotNull { n -> n.str() }
                    .takeIf { w3.bodyDecode }.orEmpty().map { n -> EngineSecrets.secretValue(s.rec, n, deps.config) }
                SearchSteps.cacheKey(s.rec.id, url, secrets)
            }
            if (key != null) answers.get(key, deps.now(), keep.ms)?.let { return it }
            val base = st.lookup("base")
            val read: suspend () -> Pair<Answer, String?> = {
                if (c.followMove && base != null && sameOrigin(url, base)) s.readFollowingMove(url, headersFor, name, method, body, contentType)
                else s.read(url, headersFor(null), method = method, body = body, contentType = contentType) to null
            }
            val res = w3.retry?.let { r -> SearchSteps.retrying(r, { it.first.status }, { m -> android.util.Log.w("Chitram", "${s.tag} $name $m") }, { it.first.text.isBlank() }, read) } ?: read()
            // Only an answer that decodes is kept.
            if (key != null && res.first.status == 200 && runCatching { decodeBody(s, st, res.first.text) }.isSuccess) answers.put(key, deps.now(), res)
            return res
        }
        suspend fun <T> tried(f: suspend () -> T): T {
            var left = c.retry?.times ?: 0
            while (true) {
                try {
                    return f()
                } catch (e: IOException) {
                    if (left-- <= 0 || e.message?.contains("reset", ignoreCase = true) != true) throw e
                    android.util.Log.i("Chitram", "${s.tag} $name reset, tried again")
                    delay(c.retry!!.delayMs)
                }
            }
        }
        val base = st.lookup("base")
        if (!(c.followMove && base != null && sameOrigin(url, base)))
            return tried { s.read(url, headersFor(null), method = method, body = body, contentType = contentType) to null }
        // Wave 1 gate 2 K24 find.retry.per 'hop': only the redirect hop that reset is read again.
        if (c.retry?.perHop == true) return s.readFollowingMove(url, headersFor, name, method, body, contentType, hopTried = { f -> tried(f) })
        return tried { s.readFollowingMove(url, headersFor, name, method, body, contentType) }
    }

    /**
     * Engine 3 find.titleSearch + pageProof.sameTitle (SPEC 2.6): the step asked once per
     * spelling until its list has items; the first row naming the title (SameTitle) is the
     * chosen item for take. Not listed when no spelling finds rows or none names the title.
     */
    private suspend fun titleSearchStep(s: Run, st: TitleState, step: JsonObject, ts: Capabilities.TitleSearch, urlT: String, method: String): Any {
        // Wave 3 find.titleSearch.match 'closest'.
        s.w3?.match?.let { return closestSearchStep(s, st, step, ts, urlT, method, it) }
        val name = step["name"].str() ?: "request"
        val title = st.ids["title"] ?: return EngineResult.NotListed("no title")
        val year = st.ids["year"]?.toIntOrNull()
        val spellings = if (!ts.spellings) listOf(title) else com.chitram.app.resolve.TitleMatch.spellings(title, if (ts.withYear) year else null)
        var found: Triple<JsonArray, StepOut, JsonElement>? = null
        for (sp in spellings) {
            // {title} is this spelling for the request (headers, url, and a move's headers).
            st.titleNow = sp
            val (res, moved) = try {
                val headers = fillHeaders(s, st, step["headers"])
                val url = Grammar.fillTemplate(urlT, "url", st::lookup)
                findRead(s, st, url, name, method, null, null) { base -> if (base == null) headers else fillHeaders(s, st, step["headers"], base = base) }
            } finally { st.titleNow = null }
            if (moved != null && s.said(res.status, "notListed")) throw EngineError("${s.label} $name HTTP ${res.status}", status = res.status)
            throttleError(s, name, res)?.let { throw it }
            if (s.said(res.status, "notListed")) continue
            if (res.status != 200) throw EngineError("${s.label} $name HTTP ${res.status}", status = res.status)
            val root = extract(s, decodeBody(s, st, res.text), step["extract"] as? JsonObject) ?: continue
            val list = Grammar.at(root, ts.list)
            if (list != null && list !is JsonNull && list !is JsonArray) throw shapeError(s)
            if (list is JsonArray && list.isNotEmpty()) { found = Triple(list, StepOut(root, res.url, moved), root); break }
        }
        val (list, out, _) = found ?: return EngineResult.NotListed("no search results")
        val now = deps.now()
        val rows: List<JsonElement?> = list.map { if (truthy(it)) it else null }
        val hit = SameTitle.match(rows, title, year, ts.yearSlack, { r -> Grammar.str(Grammar.at(r, ts.title)) ?: "" },
            { r -> ts.year?.let { SameTitle.year(Grammar.at(r, it), now) } }) ?: return EngineResult.NotListed("no same title in $name")
        val item = list[hit.indexes[0]]
        android.util.Log.i("Chitram", "${s.tag} same title \"${Grammar.str(Grammar.at(item, ts.title)).orEmpty()}\" by pass ${hit.pass}")
        for ((n, p) in (step["take"] as? JsonObject).orEmpty()) {
            st.values[n] = Grammar.str(Grammar.at(item, p.str())) ?: return EngineResult.NotListed("$name has no $n")
        }
        return out
    }

    /**
     * Wave 3 find.titleSearch.match 'closest' (Node jsonSourceSearch.titleSearch): the step once per
     * spelling (seasonWord first for season n > 1); a spelling whose answer has no close row, or whose
     * status is in emptyOn, moves to the next one. Then pageProof.idCrossCheck.
     */
    private suspend fun closestSearchStep(s: Run, st: TitleState, step: JsonObject, ts: Capabilities.TitleSearch, urlT: String, method: String, m: SearchSteps.Match): Any {
        val name = step["name"].str() ?: "request"
        val first = st.ids["title"] ?: return EngineResult.NotListed("no title")
        val out = closestSearchFor(s, st, step, ts, urlT, method, m, first)
        if (out !is EngineResult.NotListed) return out
        // Not found by the first title: once more by the other title the app knows (TMDB's own), when it differs.
        val other = orNull { deps.otherTitle(s.title.type, s.title.tmdbId) }?.takeIf { it.isNotBlank() && com.chitram.app.resolve.TitleMatch.normalize(it) != com.chitram.app.resolve.TitleMatch.normalize(first) } ?: return out
        android.util.Log.i("Chitram", "${s.tag} ${out.why ?: "not listed"} for \"${first.take(60)}\"; asking by \"${other.take(60)}\"")
        return closestSearchFor(s, st, step, ts, urlT, method, m, other)
    }

    private suspend fun closestSearchFor(s: Run, st: TitleState, step: JsonObject, ts: Capabilities.TitleSearch, urlT: String, method: String, m: SearchSteps.Match, title: String): Any {
        val name = step["name"].str() ?: "request"
        val year = st.ids["year"]?.toIntOrNull()
        val season = if (s.title.type == "tv") s.title.season.coerceAtLeast(1) else 1
        for (sp in SearchSteps.spellings(title, year, ts.spellings, ts.withYear, s.w3?.seasonWord, s.title.type, season)) {
            val kwYear = if (sp != title && season > 1) null else year
            st.titleNow = sp
            val (res, moved) = try {
                val headers = fillHeaders(s, st, step["headers"])
                val url = Grammar.fillTemplate(urlT, "url", st::lookup)
                findRead(s, st, url, name, method, null, null) { base -> if (base == null) headers else fillHeaders(s, st, step["headers"], base = base) }
            } finally { st.titleNow = null }
            if (moved != null && s.said(res.status, "notListed")) throw EngineError("${s.label} $name HTTP ${res.status}", status = res.status)
            throttleError(s, name, res)?.let { throw it }
            if (s.said(res.status, "notListed")) return EngineResult.NotListed("$name HTTP ${res.status}")
            if (res.status != 200) {
                if (res.status in m.emptyOn) continue
                throw EngineError("${s.label} $name HTTP ${res.status}", status = res.status)
            }
            val root = extract(s, decodeBody(s, st, res.text), step["extract"] as? JsonObject) ?: return EngineResult.NotListed("$name has no data")
            val list = (Grammar.at(root, ts.list) as? JsonArray).orEmpty()
            val item = SearchSteps.closest(list, m, s.title.type, ts.title, ts.year, sp, kwYear, ts.yearSlack) ?: continue
            for ((n, p) in (step["take"] as? JsonObject).orEmpty()) {
                st.values[n] = Grammar.str(Grammar.at(item, p.str())) ?: return EngineResult.NotListed("$name has no $n")
            }
            st.searchItem = item
            android.util.Log.i("Chitram", "${s.tag} closest title \"${Grammar.str(Grammar.at(item, ts.title)).orEmpty().take(60)}\" for \"${sp.take(60)}\"")
            if (s.w3?.idCrossCheck == true) {
                val (rowTitle, titleYear) = SearchSteps.splitTitleYear(Grammar.at(item, ts.title)?.let { jsString(it) }.orEmpty())
                val rowYear = ts.year?.let { SearchSteps.parseIntOf(Grammar.at(item, it)) }?.takeIf { it != 0 } ?: titleYear
                val resolved = orNull { deps.titleIdOf(rowTitle, rowYear, s.title.type) }
                if (resolved != null && resolved != s.title.tmdbId) return EngineResult.NotListed("id cross-check: the row is $resolved, not ${s.title.tmdbId}")
            }
            return StepOut(root, res.url, moved)
        }
        return EngineResult.NotListed("no search results")
    }

    /** Wave 3 ids.absoluteEpisode (Node pickEpisode): the episode item of the step's list, or NotListed. A film takes the first item. */
    private suspend fun pickEpisode(s: Run, st: TitleState, a: SearchSteps.AbsoluteEpisode, root: JsonElement): Any {
        val list = Grammar.at(root, a.list) as? JsonArray
        if (list == null || list.isEmpty()) return EngineResult.NotListed("no episodes in ${a.step}")
        if (s.title.type == "movie") return list[0].takeIf { it !is JsonNull } ?: EngineResult.NotListed("no episode")
        val season = s.title.season.coerceAtLeast(1)
        val episode = s.title.episode.coerceAtLeast(1)
        val ts = s.caps?.titleSearch
        val rowTitle = st.searchItem?.let { item -> ts?.let { Grammar.at(item, it.title)?.let { v -> jsString(v) } } }.orEmpty()
        val (forSeason, why) = SearchSteps.seasonVerdict(rowTitle, s.w3?.seasonName == true, s.w3?.seasonWord, season)
        if (why != null) return EngineResult.NotListed(why)
        val item = if (forSeason) SearchSteps.episodeOf(list, a, episode) else {
            val imdb = st.ids["imdb"]?.takeIf { it.startsWith("tt") } ?: orNull { deps.imdbOf(s.title.type, s.title.tmdbId) }?.takeIf { it.startsWith("tt") }
            val counts = if (imdb == null || season <= 1) null else orNull {
                val r = s.read(SearchSteps.EPISODE_COUNTS + imdb + ".json", mapOf("User-Agent" to SearchSteps.EPISODE_COUNTS_UA))
                if (r.status == 200) SearchSteps.episodeCounts(r.text) else null
            }
            val abs = if (imdb == null) null else SearchSteps.absoluteNumber(counts, season, episode)
            abs?.let { SearchSteps.episodeOf(list, a, it) }
        }
        return item ?: EngineResult.NotListed("episode not found (S${season}E$episode)")
    }

    /**
     * Wave 3 media.noRead (Node listedFound): the found answer as rows, no read. Each listed item with
     * a url is a row (first of a url kept); the subtitles are the listed items with both url and label.
     * The title proof is the closest search (with pageProof.idCrossCheck, SearchSteps.idProves).
     */
    private fun listedFound(s: Run, st: TitleState, nr: SearchSteps.NoRead, root: JsonElement, answerUrl: String?): Any {
        val type = s.title.type
        val fields = s.source["fields"] as? JsonObject
        val (links, subs) = SearchSteps.listed(root, nr, pathFor(fields?.get("list"), type).str(), pathFor(fields?.get("url"), type).str(), pathFor(fields?.get("quality"), type).str())
        if (links.isEmpty()) return EngineResult.NotListed()
        val ts = s.caps?.titleSearch
        val shown = st.searchItem?.takeIf { ts != null }?.let { Grammar.at(it, ts!!.title)?.let { v -> jsString(v) } } ?: s.label
        return Found("files", links.map { Link(it.url, JsonPrimitive(it.quality), kind = it.kind?.let(::JsonPrimitive), label = it.label) }, subs,
            proof = "title", answerUrl = answerUrl, root = root, listed = shown)
    }

    /** The rows of a [listedFound] answer: playbackHeaders, the listed quality and kind, no language claimed. */
    private fun listedRows(s: Run, found: Found, headers: Map<String, String>): EngineResult {
        val rows = found.links.mapIndexed { i, l ->
            val quality = l.quality?.let { jsString(it) } ?: "Auto"
            val kind = l.kind?.let { jsString(it) }
            Resolved(
                provider = s.rec.id, label = "${found.listed}\n$quality · ${(kind ?: "HLS").uppercase()}", url = l.url,
                headers = headers, segmentToken = null, audio = emptyList(), levels = emptyList(), codecs = null,
                key = "${s.rec.id}-$i", subtitles = found.subtitles, languages = emptyList(),
                progressive = (kind ?: "hls").lowercase() != "hls", quality = quality,
            )
        }
        android.util.Log.i("Chitram", "${s.tag} ${s.desc}: ${rows.size} listed row(s)")
        return EngineResult.Rows(rows)
    }

    // ---- decode hooks (engine3 SPEC 2.8; Node jsonSource3.decodeRoot, jsonSourceSearch.bodyDecoded) ----

    /** What a decode hook gets: only the names decode.secrets lists, each read from the served config. */
    private fun hookCtx(s: Run, st: TitleState, spec: JsonObject, config: (String, String) -> JsonElement? = deps.config): com.chitram.app.engine.hooks.HookCtx {
        val names = (spec["secrets"] as? JsonArray).orEmpty().mapNotNull { it.str() }
        return com.chitram.app.engine.hooks.HookCtx(s.label, names,
            secret = { n -> if (n in names) EngineSecrets.secretValue(s.rec, n, config) else null },
            maxIterations = Grammar.int(spec["maxIterations"]), values = HashMap(st.values))
    }

    /**
     * General rule for private settings: a served secret that does not open the answer ([e] a key error)
     * is tried once more with the values this APK ships ([EngineDeps.builtInConfig]), when they differ.
     * Null when there is nothing else to try or the shipped values fail too: the caller throws [e].
     */
    private inline fun <T> withShippedSecrets(s: Run, st: TitleState, spec: JsonObject, e: Exception, run: (com.chitram.app.engine.hooks.HookCtx) -> T): T? {
        if (e !is com.chitram.app.engine.hooks.HookError || !e.keyError) return null
        val names = (spec["secrets"] as? JsonArray).orEmpty().mapNotNull { it.str() }
        if (names.none { n -> EngineSecrets.secretValue(s.rec, n, deps.builtInConfig).let { it != null && it != EngineSecrets.secretValue(s.rec, n, deps.config) } }) return null
        return runCatching { run(hookCtx(s, st, spec, deps.builtInConfig)) }.getOrNull()
            ?.also { android.util.Log.w("Chitram", "${s.tag} served secret does not open answers; the shipped one does") }
    }

    /** decode.body: the hook turns each find answer's body into JSON; the answer then reads as that JSON. */
    private fun decodeBody(s: Run, st: TitleState, text: String): String {
        val spec = s.source["decode"] as? JsonObject ?: return text
        if (!spec.containsKey("body") || versionOf(s.source) < 3) return text
        val hook = com.chitram.app.engine.hooks.DecodeHooks.of(spec["hook"].str()) as? com.chitram.app.engine.hooks.BodyHook
            ?: throw EngineError("${s.rec.id}: decode hook \"${spec["hook"].str()}\" is not registered")
        return try { hook.decode(text, hookCtx(s, st, spec)).toString() } catch (e: com.chitram.app.engine.hooks.HookError) {
            withShippedSecrets(s, st, spec, e) { hook.decode(text, it).toString() } ?: throw EngineError("${s.rec.id}: ${e.message.orEmpty().take(120)}")
        }
    }

    /** decode with a root hook: its value goes into root[decode.into]; partial marks the rows incomplete. */
    /** SPEC 7.2: a fields.list path whose first segment is decode.into is read on the root. */
    private fun listRoot(s: Run, root: JsonElement, item: JsonElement?, path: String?): JsonElement? {
        val into = (s.source["decode"] as? JsonObject)?.takeIf { versionOf(s.source) >= 3 && !it.containsKey("body") && !it.containsKey("field") }?.let { it["into"].str() ?: "decoded" }
        return if (into != null && path?.substringBefore('.') == into) root else item
    }

    private suspend fun decodeRoot(s: Run, st: TitleState, root: JsonElement): JsonElement {
        val spec = s.source["decode"] as? JsonObject ?: return root
        if (spec.containsKey("body") || spec.containsKey("field") || versionOf(s.source) < 3) return root
        val hook = com.chitram.app.engine.hooks.DecodeHooks.of(spec["hook"].str()) as? com.chitram.app.engine.hooks.RootHook
            ?: throw EngineError("${s.rec.id}: decode hook \"${spec["hook"].str()}\" is not registered")
        val into = spec["into"].str() ?: "decoded"
        if (root !is JsonObject || root.containsKey(into)) throw shapeError(s)
        val out = try { hook.decode(root, hookCtx(s, st, spec)) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            withShippedSecrets(s, st, spec, e) { hook.decode(root, it) } ?: throw EngineError("${s.label} hook decode \"${spec["hook"].str()}\" failed: ${e.message.orEmpty().take(80)}")
        }
        if (out.partial) s.decodePartial = true
        return JsonObject(root + (into to out.value))
    }

    private fun fillHeaders(s: Run, st: TitleState, h: JsonElement?, builtinsOnly: Boolean = false, base: String? = null): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for ((k, v) in (h as? JsonObject).orEmpty()) {
            val t = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: continue
            val filled = if ('{' in t) Grammar.fillTemplate(t, "raw") { n -> if (builtinsOnly && '.' in n) null else if (n == "base" && base != null) base else st.lookup(n) } else t
            if (!Grammar.headerValueOk(filled)) throw EngineError("${s.label} header $k has a line break")
            // Spec 9 F4: each run of non-ASCII characters is sent percent-encoded (UTF-8); ASCII as is.
            out[k] = NON_ASCII.replace(filled) { m -> Grammar.encodeURIComponent(m.value) }
        }
        return out
    }

    /** A pick path with {tmdb} {imdb} {season} {episode} filled (a value holding '.' throws PATH_VALUE). */
    private fun fillPath(s: Run, st: TitleState, p: String?): String? {
        if (p == null || '{' !in p) return p
        return Grammar.fillTemplate(p, "path") { n ->
            when (n) {
                "tmdb" -> st.ids["tmdb"]; "imdb" -> st.ids["imdb"]
                "season" -> if (s.title.type == "tv") s.title.season.toString() else null
                "episode" -> if (s.title.type == "tv") s.title.episode.toString() else null
                else -> null
            }
        }
    }

    private class PickedLink(val raw: JsonElement?, val url: String?, val quality: JsonElement?, val language: JsonElement?, val codec: JsonElement?,
                     val mode: JsonElement?, val kind: JsonElement?, val label: JsonElement?, val thumbs: Pair<String, String?>? = null)

    /** K19: a whole number above 0 as text or number (Node counted()). */
    private fun counted(v: JsonElement?): Boolean {
        val t = ((v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: "").trim()
        return t.isNotEmpty() && t.all { it in '0'..'9' } && (t.toBigIntegerOrNull()?.signum() ?: 0) > 0
    }

    /** K19: the final address path ends in two numbers (season, episode) that are not this title's. */
    private fun sentElsewhere(url: String?, season: Int?, episode: Int?): Boolean {
        val path = try { java.net.URI(url ?: return false).rawPath ?: return false } catch (_: Exception) { return false }
        val at = SENT_ELSEWHERE.find(path) ?: return false
        return at.groupValues[1].toBigInteger() != (season ?: 0).toBigInteger() || at.groupValues[2].toBigInteger() != (episode ?: 0).toBigInteger()
    }

    /** The default pick (engine 2 on): a [Found] with proof "id" or null, or NotListed. */
    private fun pickSteps(s: Run, st: TitleState, root: JsonElement, answerUrl: String?): Any {
        val src = s.source
        val type = s.title.type
        val p = src["pick"] as? JsonObject ?: JsonObject(emptyMap())
        val fields = src["fields"] as? JsonObject ?: JsonObject(emptyMap())
        val c = s.caps
        // Wave 1 K4: {season} {episode} in a fields path are filled as in pick.item (engine 3 only: validation refuses them before).
        fun fp(k: String): String? = fillPath(s, st, pathFor(fields[k], type).str())
        fun f(k: String): String? = fp(k)?.takeIf { it.isNotEmpty() }
        // Engine 3 pick.answerOk (SPEC 2.9): read on the root first; anything but JSON true is a changed answer.
        c?.answerOk?.let { ok -> if ((Grammar.at(root, ok) as? JsonPrimitive)?.let { !it.isString && it.content == "true" } != true) throw shapeError(s) }
        // Wave 2 W13: the answer says the title is not here; then none of the stream paths there is a changed answer.
        c?.notHere?.let { nh ->
            if (Grammar.at(root, nh.path) is JsonNull && nh.unlessAny.all { blank(Grammar.at(root, it)) }) return EngineResult.NotListed(NOT_HERE)
        }
        if (c != null && c.answerHasOne.isNotEmpty() && c.answerHasOne.none { Grammar.at(root, it).let { v -> v != null && v !is JsonNull } }) throw shapeError(s)
        var item: JsonElement? = try { Grammar.at(root, fillPath(s, st, pathFor(p["item"], type).str()).orEmpty()) } catch (e: Exception) {
            return EngineResult.NotListed("a path value holds a dot")
        }
        val idPath = pathFor(p["titleId"], type).str()?.takeIf { it.isNotEmpty() }
        val want = st.ids[(src["accepts"] as? JsonObject)?.get("id").str()].takeUnless { it.isNullOrEmpty() } ?: st.ids["tmdb"]
        var proof: String? = null
        fun compareId(o: JsonElement?): String? {
            val id = idPath?.let { Grammar.str(Grammar.at(o, it)) } ?: return null
            return if (id == want) "id" else "page is for $id"
        }
        // Engine 3 pageProof (SPEC 2.10), on the picked item before the engine 2 pick.
        var pageRuntime: Int? = null
        if (c != null && (item is JsonObject || item is JsonArray)) {
            // Wave 1 follow-up K19 pageProof.mismatch "error": a page for another title is an error, not "not listed".
            fun miss(reason: String, text: String): EngineResult =
                if (c.mismatchError) throw EngineError("${s.label} $text") else EngineResult.NotListed(reason)
            c.idOnPage?.let { io ->
                val id = Grammar.str(Grammar.at(item, io.path))
                if (id == null) { if (io.required) return miss("page has no id", "title identity mismatch") }
                else if (id != want) return miss("page is for $id", "title identity mismatch")
                else proof = "id"
                for (wp in io.whenPresent) {
                    val other = Grammar.str(Grammar.at(item, wp)) ?: continue
                    if (other != want) return miss("page is for $other", "contradictory title identity")
                }
            }
            c.episodeOnPage?.let { ep ->
                val se = Grammar.at(item, ep.season)
                val en = Grammar.at(item, ep.episode)
                if (type == "tv") {
                    if (!Grammar.seasonMatch(se, JsonPrimitive(s.title.season)) || !Grammar.seasonMatch(en, JsonPrimitive(s.title.episode))) {
                        // K19: the site sent us to another real episode (the final address ends in its numbers, no host move).
                        if (c.otherEpisodeInPath && c.mismatchError && counted(se) && counted(en) && st.pending == null && st.move.base == null && sentElsewhere(answerUrl, s.title.season, s.title.episode))
                            return EngineResult.NotListed("page is for another episode")
                        return miss("page is for another episode", "episode identity mismatch")
                    }
                } else {
                    val numbered = listOf(se, en).any { v -> Grammar.int(v)?.let { it > 0 } == true }
                    val kind = ep.kind?.let { Grammar.str(Grammar.at(item, it)) }
                    if (numbered || (kind != null && !sameText(kind, ep.filmKind))) return miss("page is not a film", "media type mismatch")
                }
            }
            // SPEC 2.12 pageRuntime: the first value that is a number above 0 and below 1440.
            // Wave 1 follow-up K18: with lengthProof.seriesRuntime "page" a series reads it too.
            if (type == "movie" || c.seriesRuntimePage) pageRuntime = c.pageRuntime.firstNotNullOfOrNull { rp ->
                (Grammar.at(item, rp) as? JsonPrimitive)?.takeIf { !it.isString && it !is JsonNull }?.content?.toDoubleOrNull()
                    ?.takeIf { it > 0 && it < 1440 }?.let { Math.round(it).toInt() }
            }
        }
        val e = p["episodes"] as? JsonObject
        if (type == "tv" && e != null) {
            fun ep(k: String): String? = try { fillPath(s, st, e[k].str()) } catch (x: Exception) { null }
            val seasons = Grammar.at(item, ep("seasons"))
            if (!truthy(item) || seasons !is JsonArray) return EngineResult.NotListed()
            val r = compareId(item)
            if (r != null && r != "id") return EngineResult.NotListed(r)
            proof = r ?: proof
            val se = seasons.firstOrNull { Grammar.seasonMatch(Grammar.at(it, ep("seasonNumber")), JsonPrimitive(s.title.season)) }
            val list = se?.let { Grammar.at(it, ep("list")) }
            item = (list as? JsonArray)?.firstOrNull { Grammar.seasonMatch(Grammar.at(it, ep("episodeNumber")), JsonPrimitive(s.title.episode)) }
            val ready = ep("ready")
            if (!truthy(item) || (!ready.isNullOrEmpty() && (Grammar.at(item, ready) as? JsonPrimitive)?.let { !it.isString && it.booleanOrNull == false } == true)) return EngineResult.NotListed()
        } else if (idPath != null && (item is JsonObject || item is JsonArray)) {
            val r = compareId(item)
            if (r != null && r != "id") return EngineResult.NotListed(r)
            proof = r
        }
        if (item !is JsonObject && item !is JsonArray) return EngineResult.NotListed()
        val base = urlBaseOf(st, fields["urlBase"], answerUrl)
        val subSpec = src["subtitles"] as? JsonObject
        val subtitles = subtitlesOf(Grammar.at(item, pathFor(subSpec?.get("list"), type).str()), subSpec, urlBaseOf(st, subSpec?.get("urlBase"), answerUrl))
        val parent = fields["parent"] as? JsonObject
        val urlPaths = (fields["url"] as? JsonArray)?.mapNotNull { it.str() }
        fun linkOf(o: JsonElement, par: JsonElement?): PickedLink {
            fun own(k: String): JsonElement? = f(k)?.let { Grammar.at(o, it) }
            fun up(k: String): JsonElement? = if (par == null || parent == null) null else pathFor(parent[k], type).str()?.takeIf { it.isNotEmpty() }?.let { Grammar.at(par, it) }
            fun pickV(k: String): JsonElement? = own(k).let { v -> if (blank(v) && par != null) up(k) else v }
            // Wave 2 W25: fields.url may list 1 to 3 paths; the first non-blank wins.
            val raw = urlPaths?.let { ps -> ps.asSequence().map { Grammar.at(o, it) }.firstOrNull { !blank(it) } } ?: own("url")
            // Engine 3 fields.thumbs (SPEC 2.12): an https vtt link, never fetched.
            val th = c?.thumbs?.let { t -> Grammar.httpsLink(Grammar.at(o, t.vtt))?.let { v -> v to t.sprite?.let { sp -> Grammar.httpsLink(Grammar.at(o, sp)) } } }
            return PickedLink(raw, resolveLink((raw as? JsonPrimitive)?.takeIf { it.isString }?.content, base), pickV("quality"), pickV("language"),
                pickV("codec"), pickV("mode"), if (fields["kind"] != null) own("kind") else null, own("label"), th)
        }
        if (src["output"].str() == "master") {
            val ent = c?.keys2?.entries
            val links: List<PickedLink> = if (fields.containsKey("list")) {
                val list = Grammar.at(listRoot(s, root, item, fp("list")), fp("list"))
                if (list != null && list !is JsonNull && list !is JsonArray) throw shapeError(s)
                (list as? JsonArray).orEmpty().filter { it is JsonObject || it is JsonArray }.map { linkOf(it, null) }
            } else if (ent != null) {
                // Wave 2 W1 fields.entries: each object under a key is a link; the key is a field.
                // noneIs 'dropped' (C5): no keyed object, or no entry at all, is a parse drop.
                val ents = MasterKeys.entriesOf(if (ent.at != null) Grammar.at(item, ent.at) else item, ent.keyAs)
                if (ents == null && ent.noneDropped) return EngineResult.Rows(emptyList(), droppedOnly = true)
                if (ents == null) throw shapeError(s)
                if (ents.isEmpty() && ent.noneDropped) return EngineResult.Rows(emptyList(), droppedOnly = true)
                ents.map { linkOf(it, null) }
            } else listOf(linkOf(item, null))
            val links2 = decodeLinks(s, st, links, base)
            val present = keepAfterDrops(s, st, links2.filter { !blank(it.raw) })
            // Wave 2 W25: with fields.kind a link of another kind is not read (a blank kind counts as wanted).
            val kindWanted = (src["fileKind"].str() ?: "mp4").lowercase()
            val wanted = if (c != null && fields["kind"] != null) present.filter { (if (truthy(it.kind)) jsString(it.kind) else kindWanted).lowercase() == kindWanted } else present
            val lang = c?.takeIf { it.statedText != null || it.aliases.isNotEmpty() || it.oneClaimWins != null }
            var mapped = wanted.filter { it.url != null }.distinctBy { it.url }
                .map { Link(it.url!!, language = Grammar.str(it.language)?.let(::JsonPrimitive), codec = it.codec, label = Grammar.str(it.label), thumbs = it.thumbs,
                    stated = lang?.let { l -> statedOf(l, Grammar.str(it.language)) }, statedSet = lang != null) }
            // Wave 2 W14: of two or more links stating that language, only the last keeps it (failed reads count too).
            c?.oneClaimWins?.let { want ->
                val claims = mapped.indices.filter { mapped[it].stated == want }
                if (claims.size >= 2) {
                    val w = claims.last()
                    mapped = mapped.mapIndexed { i, l ->
                        if (i in claims && i != w) {
                            android.util.Log.i("Chitram", "${s.tag} claim dropped: link $i listed $want, kept link $w")
                            Link(l.url, l.quality, l.language, l.codec, l.mode, l.kind, l.label, l.thumbs, stated = null, statedSet = true)
                        } else l
                    }
                }
            }
            // Spec 4: at most MASTERS_MAX; Telugu first, then one per language, as for files (Node keepFiles).
            val kept = keepFiles(s, mapped, c?.keys2?.mastersMax ?: MASTERS_MAX, s.tag, "masters")
            // Wave 2 W24: one more master from scalar fields of the picked item, after the list.
            val also = (fields["alsoLink"] as? JsonObject)?.takeIf { c != null }?.let { a -> alsoLinkOf(s, st, a, item, kept, subSpec, answerUrl) }
            val ok = if (also != null) kept + also else kept
            // Wave 1 K11: every link dropped is no rows and no error (Node `[]` with droppedBy), not "not listed".
            if (present.isEmpty() && also == null) return if (st.dropped > 0) EngineResult.Rows(emptyList(), droppedOnly = true) else EngineResult.NotListed()
            if (ok.isEmpty()) throw shapeError(s)
            return Found("master", ok, subtitles, proof, pageRuntime = pageRuntime)
        }
        val list = Grammar.at(listRoot(s, root, item, fp("list")), fp("list"))
        if (list != null && list !is JsonNull && list !is JsonArray) throw shapeError(s)
        val entries = ArrayList<PickedLink>()
        for (t in (list as? JsonArray).orEmpty()) {
            if (t !is JsonObject && t !is JsonArray) continue
            if (fields.containsKey("each")) {
                val inner = Grammar.at(t, fp("each"))
                if (inner == null || inner is JsonNull) continue
                if (inner !is JsonArray) throw shapeError(s)
                for (x in inner) if (x is JsonObject || x is JsonArray) entries += linkOf(x, t)
            } else entries += linkOf(t, null)
        }
        val kept = keepAfterDrops(s, st, entries.filter { !blank(it.raw) }).toSet()
        entries.retainAll { blank(it.raw) || it in kept }
        val kindWanted = (src["fileKind"].str() ?: "mp4").lowercase()
        // Same rule as engine 1: items there but none usable (no https link of the wanted kind)
        // is a changed answer; no item at all is not listed.
        val links = entries.filter { it.url != null && (if (truthy(it.kind)) jsString(it.kind) else kindWanted).lowercase() == kindWanted }
            .distinctBy { it.url }
            .map { t -> Link(t.url!!, qualityWord(t.quality), t.language, t.codec, t.mode, t.kind) }
        if (links.isEmpty()) { if (entries.isNotEmpty()) throw shapeError(s); return if (st.dropped > 0) EngineResult.Rows(emptyList(), droppedOnly = true) else EngineResult.NotListed() }
        return Found("files", keepFiles(s, links, FILES_MAX, s.tag), subtitles, proof, pageRuntime = pageRuntime)
    }

    /**
     * Wave 2 W24 fields.alsoLink: an absolute https `url` (else `fallback`) on the picked item, tried
     * then `fallback` with the same headers; never relayed; no stated language. Its `subtitles` go on its
     * row only, after the page's. Null when neither address is there or it repeats a listed link.
     */
    private fun alsoLinkOf(s: Run, st: TitleState, a: JsonObject, item: JsonElement, listed: List<Link>, subSpec: JsonObject?, answerUrl: String?): Link? {
        val urls = listOf("url", "fallback").mapNotNull { k -> a[k].str()?.let { Grammar.httpsLink(Grammar.at(item, it)) } }.distinct()
        val url = urls.firstOrNull() ?: return null
        if (listed.any { it.url == url }) return null
        val subs = a["subtitles"].str()?.let { p ->
            subtitlesOf(Grammar.at(item, p), subSpec, urlBaseOf(st, subSpec?.get("urlBase"), answerUrl), idPrefix = "${subSpec?.get("idPrefix").str() ?: "sub"}-also")
        }.orEmpty()
        return Link(url, codec = a["codec"].str()?.let { Grammar.at(item, it) }, label = a["label"].str(), fallback = urls.getOrNull(1),
            also = true, alsoSubs = subs, statedSet = true)
    }

    /**
     * Wave 2 W15: the stated language of a link value. The part after the last `after`, a trailing
     * `(...)` dropped; a `none` word, und/unk/mul/zxx, or (noSubtitleWords) a word ending sub/subs/subbed/
     * subtitle(s) states none; then aliases, then the known names; keepUnknown keeps any other word as written.
     */
    private fun statedOf(c: Capabilities.Settings, value: String?): String? {
        var t = value?.trim() ?: return null
        val st = c.statedText
        if (st?.after != null) t = t.substringAfterLast(st.after).trim()
        if (st?.dropParenthesis == true) t = t.replace(Regex("\\s*\\(.*\\)\\s*$"), "").trim()
        if (t.isEmpty()) return null
        if (t.lowercase() in st?.none.orEmpty() || NO_LANGUAGE_WORD.matches(t)) return null
        if (st?.noSubtitleWords == true && SUBTITLE_WORD.containsMatchIn(t)) return null
        c.aliases[t.lowercase()]?.let { return it }
        Grammar.knownLanguage(t)?.let { return it }
        return if (st?.keepUnknown == true) t else null
    }

    /**
     * Wave 1 K5: [present] links with pick.dropWhen applied, before the https check. A skipped link
     * is treated as absent; a dropped one is removed and counted in the drop account. A source
     * with a drop rule counts each present link as found (lib/selfheal/dropAccount.js found).
     */
    private fun keepAfterDrops(s: Run, st: TitleState, present: List<PickedLink>): List<PickedLink> {
        val rules = s.caps?.dropWhen.orEmpty()
        if (rules.isEmpty()) return present
        val word = s.caps?.askEach?.let { st.values[it.name] }
        if (rules.any { it.drop && (it.onlyFor == null || (word != null && word in it.onlyFor)) } && present.isNotEmpty()) {
            s.drops.found(present.size); s.dropsCounted = true
        }
        return present.filter { l ->
            val raw = Grammar.str(l.raw) ?: return@filter true
            val r = dropVerdict(s, st, raw) ?: return@filter true
            if (r.drop) {
                android.util.Log.i("Chitram", "${s.tag} ${word ?: "link"} link not playable for ${s.title.tmdbId} (${r.reason}) - dropped")
                s.drops.drop(r.reason ?: "shape"); s.dropsCounted = true
                st.dropped++
            }
            false
        }
    }

    /** Engine 2 quality: a bare "720" (string or number) is "720p"; else the value as written. */
    private fun qualityWord(q: JsonElement?): JsonElement? {
        val t = Grammar.str(q) ?: return q  // the bare form must equal the number exactly (spec 9): " 720 " stays as written
        return if (QUALITY_WORD.matches(t)) JsonPrimitive("${t}p") else q
    }

    /** fields.urlBase / subtitles.urlBase: "answer" = the final URL of the last request; else a filled template. Null when unusable. */
    private fun urlBaseOf(st: TitleState, spec: JsonElement?, answerUrl: String?): String? {
        val t = spec.str() ?: return null
        if (t == "answer") return answerUrl?.takeIf { Grammar.httpsUrl(it) != null }
        val u = try { Grammar.fillTemplate(t, "url", st::lookup) } catch (e: Exception) { return null }
        return u.takeIf { Grammar.httpsUrl(it) != null }
    }

    /** Spec 2.5: the subtitle request. Never fails the title; its failure is logged. */
    private suspend fun subtitleRequest(s: Run, st: TitleState, found: Found): List<SubtitleRef> {
        val spec = s.source["subtitles"] as? JsonObject ?: return found.subtitles
        val req = spec["request"] as? JsonObject ?: return found.subtitles
        return try {
            val r = runStep(s, st, JsonObject(req + ("name" to JsonPrimitive("subtitles"))), last = true, find = false)
            if (r is EngineResult) throw EngineError((r as? EngineResult.NotListed)?.why ?: "not listed")
            r as StepOut
            // Wave 2 W9 rootList: the answer root is the list.
            val list = if (spec["rootList"] == JsonPrimitive(true)) r.root else Grammar.at(r.root, pathFor(spec["list"], s.title.type).str())
            subtitlesOf(list, spec, urlBaseOf(st, spec["urlBase"], r.url), found.subtitles)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            android.util.Log.i("Chitram", "${s.tag} subtitles failed: ${e.message.toString().take(80)}")
            found.subtitles
        }
    }

    /** Spec 5 default label: the stated language, else languageValue (engine 2 on), else Unknown; originalAudio wins. */
    private fun labels(s: Run, links: List<Link>): List<Said> {
        val originals = (s.source["originalAudio"] as? JsonArray).orEmpty().map { jsString(it).trim().lowercase() }
        val fixed = Grammar.knownLanguage(((s.source["fields"] as? JsonObject)?.get("languageValue")).str())
        return links.map { l ->
            val original = originals.isNotEmpty() && listOf(l.mode, l.language).any { v -> (if (truthy(v)) jsString(v) else "").trim().lowercase() in originals }
            val stated = (if (truthy(l.language)) jsString(l.language) else "").trim()
            val name = stated.ifEmpty { fixed ?: "Unknown" }
            if (original) Said(true, "Original", null) else Said(false, name.take(40), Grammar.knownLanguage(name))
        }
    }

    /**
     * Spec 4 step 10: a master with no language tag takes the link's stated language
     * (fields.language, else languageValue). Nothing is removed. Several untagged
     * renditions: the row keeps the stated language, but no track gets it (which one is
     * which is not known; review I3, CLAUDE.md rule 1).
     */
    private fun stateLanguage(row: Resolved, lang: String?, label: String?): Resolved {
        if (lang == null || row.languages.isNotEmpty()) return row
        if (row.audio.size > 1) return row.copy(languages = listOf(lang))
        val code = com.chitram.app.data.Ranking.languageCode(lang) ?: lang
        // Spec 9 F1: the audio name is the master's label (fields.label) when it has one, else the language.
        val name = label?.trim()?.take(40)?.takeIf { it.isNotEmpty() }
        val audio = if (row.audio.size == 1) listOf(row.audio[0].copy(language = code, name = name ?: row.audio[0].name ?: lang))
            else listOf(AudioTrack(code, name ?: lang, isDefault = true, tagged = true))
        return row.copy(audio = audio, languages = listOf(lang))
    }

    /**
     * Wave 2 row (W4 oneRendition, W16, W22 languageOnly, W24, W27). With no wave 2 key on, today's [stateLanguage].
     * Nothing is dropped: an untagged rendition keeps its NAME; a tagged one that disagrees with the stated language wins.
     */
    private fun wave2Row(s: Run, c: Capabilities.Settings, row0: Resolved, text: String, url: String, link: Link,
                         pageSubs: List<SubtitleRef>, fixed: String?): Resolved {
        if (!c.wave2Rows) return stateLanguage(row0, Grammar.knownLanguage(link.language) ?: fixed, link.label)
        var row = row0
        fun named(l: String?): Boolean { val k = l?.trim().orEmpty(); return k.isNotEmpty() && !UNTAGGED.matches(k) && !SUBTITLE_WORD.containsMatchIn(k) }
        // W22 languageOnly: an untagged rendition whose NAME is only a language gets it.
        var audio = if (c.trackName == "languageOnly") row.audio.map { a ->
            if (named(a.language)) a else com.chitram.app.data.Ranking.trackNameLanguage(a.name)?.let { a.copy(language = it) } ?: a
        } else if (c.trackName == "raw") MasterKeys.rawAudio(text, url) else row.audio
        val stated = if (link.statedSet) link.stated else Grammar.knownLanguage(link.language) ?: fixed
        var languages: List<String>
        // W22 raw: an untagged rendition keeps its NAME as its language (Node masterRow raw).
        fun langsOf(a: List<AudioTrack>) = a.mapNotNull { t -> t.language?.let { Grammar.canonicalLanguage(it) ?: if (c.trackName == "raw") it else null } }.distinct()
        if (c.stated == "hint") {
            // W4 hint: the link's language only when a rendition names it (Node jsonSourceKeys.statedHint).
            row = MasterKeys.statedHint(row.copy(audio = audio, languages = langsOf(audio)), Grammar.str(link.language))
        } else if (c.stated == "oneRendition") {
            if (audio.size == 1 && stated != null) {
                val own = audio[0].language
                if (!named(own)) audio = listOf(audio[0].copy(language = stated))
                else if (Grammar.canonicalLanguage(own) != stated) android.util.Log.i("Chitram", "${s.tag} stated $stated, master says $own for ${link.label} - master wins")
            }
            languages = audio.mapNotNull { a -> a.language?.let(Grammar::canonicalLanguage) }.distinct()
            // Audio muxed (no rendition): the stated language names the stream.
            if (audio.isEmpty()) languages = listOfNotNull(stated)
            row = row.copy(audio = audio, languages = languages)
        } else {
            row = row.copy(audio = audio, languages = audio.mapNotNull { a -> a.language?.let(Grammar::canonicalLanguage) }.distinct())
            row = stateLanguage(row, stated, link.label)
        }
        // W27 fromMaster first, then the page list, then this link's own (W24), no url twice after the master ones.
        val subSpec = s.source["subtitles"] as? JsonObject
        val fromMaster = if (subSpec?.get("fromMaster") == JsonPrimitive(true)) masterSubtitles(text, url, subSpec["idPrefix"].str() ?: "sub") else emptyList()
        val seen = fromMaster.map { it.url }.toHashSet()
        val rest = (pageSubs + link.alsoSubs).filter { it.url.isNotEmpty() && seen.add(it.url) }
        row = row.copy(subtitles = fromMaster + rest)
        // W16: the master's CODECS family, else hevc in the address, else the link's codec value.
        val fields = s.source["fields"] as? JsonObject
        if (fields?.containsKey("codec") == true || (link.also && (fields?.get("alsoLink") as? JsonObject)?.containsKey("codec") == true)) {
            row = row.copy(videoCodec = codecOf(row.codecs, url, if (truthy(link.codec)) jsString(link.codec) else null))
        }
        return row
    }

    /** Wave 2 W2 decode.field: each link value through the record's value hook (hooks.FieldDecode). */
    private fun decodeLinks(s: Run, st: TitleState, links: List<PickedLink>, base: String?): List<PickedLink> {
        val spec = s.source["decode"] as? JsonObject ?: return links
        if (!spec.containsKey("field") || versionOf(s.source) < 3) return links
        val hook = com.chitram.app.engine.hooks.DecodeHooks.of(spec["hook"].str()) as? com.chitram.app.engine.hooks.ValueHook
            ?: throw EngineError("${s.rec.id}: decode hook \"${spec["hook"].str()}\" is not registered")
        val raws = links.map { l -> (l.raw as? JsonPrimitive)?.takeIf { it.isString }?.content ?: l.raw?.takeIf { !blank(it) }?.let(::jsString) }
        val out = try {
            com.chitram.app.engine.hooks.FieldDecode.run(hook, raws, hookCtx(s, st, spec)) { resolveLink(it, base) }
        } catch (e: com.chitram.app.engine.hooks.HookError) {
            withShippedSecrets(s, st, spec, e) { c -> com.chitram.app.engine.hooks.FieldDecode.run(hook, raws, c) { resolveLink(it, base) } } ?: throw EngineError("${s.label} hook decode \"${spec["hook"].str()}\" ${e.message.orEmpty().take(120)}")
        }
        out.notes.forEach { android.util.Log.i("Chitram", "${s.tag} $it") }
        return links.mapIndexed { i, l ->
            if (blank(l.raw)) l else {
                val v = out.values[i]
                PickedLink(v?.let(::JsonPrimitive), v?.let { resolveLink(it, base) }, l.quality, l.language, l.codec, l.mode, l.kind, l.label, l.thumbs)
            }
        }
    }

    /** W27: master SUBTITLES renditions whose URI is a file, not a playlist. */
    private fun masterSubtitles(text: String, url: String, prefix: String): List<SubtitleRef> =
        text.lines().map { it.trim() }.filter { it.startsWith("#EXT-X-MEDIA:") }.map { com.chitram.app.resolve.Hls.attrs(it) }
            .filter { it["TYPE"] == "SUBTITLES" }.mapNotNull { a -> a["URI"]?.let { com.chitram.app.resolve.Hls.resolve(it, url) to a } }
            .filterNot { (u, _) -> PLAYLIST_FILE.containsMatchIn(u + " " + runCatching { java.net.URLDecoder.decode(u, "UTF-8") }.getOrDefault("")) }
            .distinctBy { it.first }
            // Node masterRow: canonicalLanguage(LANGUAGE) || NAME || "Subtitle n".
            .mapIndexed { i, (u, a) -> SubtitleRef(u, Grammar.canonicalLanguage(a["LANGUAGE"]) ?: a["NAME"]?.takeIf { it.isNotEmpty() } ?: "Subtitle ${i + 1}", "$prefix-m$i") }

    /** W16 codec rule (Node videoCodecOf). */
    private fun codecOf(codecs: String?, url: String, value: String?): String? {
        val family = codecs?.split(',')?.map { it.trim().lowercase() }?.firstNotNullOfOrNull {
            when { it.startsWith("hvc1") || it.startsWith("hev1") -> "hevc"; it.startsWith("avc1") || it.startsWith("avc3") -> "avc"; it.startsWith("av01") -> "av1"; it.startsWith("vp09") -> "vp9"; else -> null }
        }
        if (family != null) return family
        if (HEVC_WORD.containsMatchIn(url + " " + runCatching { java.net.URLDecoder.decode(url, "UTF-8") }.getOrDefault(""))) return "hevc"
        val v = value?.trim().orEmpty()
        return when { HEVC_VALUE.matches(v) -> "hevc"; AVC_VALUE.matches(v) -> "avc"; else -> null }
    }

    /** Spec 3.4: an absolute https link as written; else resolved against [base] (WHATWG), https with no user or password. */
    private fun resolveLink(raw: String?, base: String?): String? {
        if (raw == null || raw.isBlank()) return null
        if (Grammar.httpsLink(JsonPrimitive(raw)) != null) return raw
        if (base == null) return null
        val href = base.toHttpUrlOrNull()?.resolve(raw.trim())?.toString() ?: return null
        return Grammar.httpsUrl(href)
    }

    /**
     * Wave 1 K15 (review fault 2, Node jsonSource3.js throttleWait): seconds a throttle answer asks us
     * to wait when gate.coolDown is on: its Retry-After (a number above 0); else, with dailyLimit, to the
     * next 00:00 UTC for a daily plan limit answer (Node lib/selfheal/classify.js isDailyQuota); else
     * defaultSec (60 when absent). Null with gate.coolDown off: the caller keeps its own rule.
     */
    private fun throttleWait(s: Run, res: Answer): Long? {
        val c = s.caps?.takeIf { it.coolDownMaxSec != null }
        if (c == null) {
            val ra = jsNumber(res.retryAfter?.let { JsonPrimitive(it) })?.takeIf { it.isFinite() && it > 0 }
            return ra?.toLong()
        }
        val now = deps.now()
        // With gate.coolDown a Retry-After is whole seconds or an HTTP date (Node upstreamFailure.retryAfterSeconds).
        retryAfterSeconds(res.retryAfter, now)?.let { return it }
        val failed = res.status !in 200..299
        val body = "\n" + res.text.take(65_536)
        if (c.coolDownDailyLimit && failed && DAILY_LIMIT.containsMatchIn(body)) {
            val midnight = (Math.floorDiv(now, DAY_MS) + 1) * DAY_MS
            return maxOf(1L, (midnight - now + 999) / 1000)
        }
        // Wave 1 follow-up K15: a failed answer that names a quota waits quotaSec (Node classify rule 'quota').
        if (c.coolDownQuotaSec != null && failed && QUOTA.containsMatchIn(body)) return c.coolDownQuotaSec
        return c.coolDownDefaultSec
    }

    /**
     * A wrong film by length. lengthProof.wrongFilm 'notListed' (review 2 F4): not listed, marked
     * as a wrong film, so the caller sees "not in its catalogue". A later askEach source
     * ([sourceIndex] > 0) and a title where another master [failed] stay a plain wrong film.
     */
    private fun wrongFilm(s: Run, sourceIndex: Int, failed: Boolean = false): EngineResult {
        if (s.caps?.wrongFilmNotListed != true || failed || sourceIndex > 0) return EngineResult.WrongFilm
        android.util.Log.i("Chitram", "${s.tag} not listed ${s.desc}: wrong film by length")
        return EngineResult.NotListed("wrong film by length", wrongFilm = true)
    }

    private fun throttled(s: Run, what: String, res: Answer): EngineError {
        val sec = throttleWait(s, res) ?: jsNumber(res.retryAfter?.let { JsonPrimitive(it) })?.takeIf { it.isFinite() && it != 0.0 }?.toLong() ?: 60L
        s.coolDownOn(res.url, sec)
        // A body throttle (gate.coolDown.fromBody) carries status 429, as the old quota error did.
        val status = if (s.said(res.status, "throttled")) res.status else 429
        return EngineError("${s.label} $what HTTP ${res.status}", status = status, throttled = true, retryAfterSec = sec)
    }

    /**
     * Review 2 F1, gate.coolDown.fromBody: a non-2xx answer (not a statuses.throttled one) whose
     * body names a quota or a rate limit (Node lib/selfheal/classify explain rule quota or throttle).
     */
    private fun bodyThrottle(s: Run, res: Answer): Boolean {
        val c = s.caps ?: return false
        if (c.coolDownMaxSec == null || !c.coolDownFromBody || s.said(res.status, "throttled")) return false
        if (res.status in 200..299) return false
        val body = "\n" + res.text.take(65_536)
        if (QUOTA.containsMatchIn(body)) return true
        if (BLOCKED.containsMatchIn(body) || res.status == 403) return false
        return res.status == 429 || RATE_LIMIT.containsMatchIn(body)
    }

    /** A throttle answer: a statuses.throttled status, or (gate.coolDown.fromBody) a quota or rate-limit body. */
    private fun isThrottleAnswer(s: Run, res: Answer): Boolean = s.said(res.status, "throttled") || bodyThrottle(s, res)

    /**
     * The error for a throttle answer, or null when [res] is none. gate.throttle 'plainError'
     * (review 2 F2): a plain error that names the status in its text only: no status, no wait,
     * not throttled, so nothing is parked.
     */
    private fun throttleError(s: Run, what: String, res: Answer): EngineError? {
        if (!isThrottleAnswer(s, res)) return null
        if (s.caps?.plainThrottle == true) return EngineError("${s.label} $what HTTP ${res.status}")
        return throttled(s, what, res)
    }

    companion object {
        /** Node lib/selfheal/classify.js DAILY_RE: a plan limit that resets at 00:00 UTC (Cloudflare 1027, "daily"). */
        private val DAILY_LIMIT = Regex("\\b(?:error|code)\\s*[:#]?\\s*1027\\b|owner has reached (?:their|the) plan limits|daily.{0,20}(?:limit|quota)", RegexOption.IGNORE_CASE)
        private const val DAY_MS = 86_400_000L
        private val SENT_ELSEWHERE = Regex("(\\d+)\\D+(\\d+)/?$")
        /** Node lib/selfheal/classify.js QUOTA_RE. */
        /** Node lib/selfheal/classify.js BLOCKED_RE and the explain throttle text. */
        private val BLOCKED = Regex("Just a moment|cf-mitigated|\"?rateLimited\"?\\s*:\\s*true", RegexOption.IGNORE_CASE)
        private val RATE_LIMIT = Regex("rate.?limit|throttl", RegexOption.IGNORE_CASE)
        private val QUOTA = Regex("\\bquota\\b|\\b(?:error|code)\\s*[:#]?\\s*1027\\b|owner has reached (?:their|the) plan limits|daily.{0,20}limit|limit.{0,10}exceed", RegexOption.IGNORE_CASE)

        /** Node upstreamFailure.retryAfterSeconds: whole seconds, or an HTTP date as seconds from [now] (ceil); > 0 only. */
        internal fun retryAfterSeconds(value: String?, now: Long): Long? {
            val text = value?.trim().orEmpty()
            if (text.isEmpty()) return null
            val sec = if (text.all { it in '0'..'9' }) text.toLongOrNull() else try {
                val at = java.time.ZonedDateTime.parse(text, java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli()
                Math.floorDiv(at - now + 999, 1000L)
            } catch (_: java.time.format.DateTimeParseException) { null }
            return sec?.takeIf { it > 0 }
        }
        const val HEAD_BYTES = 65_535
        const val FILES_MAX = 40
        const val MASTERS_MAX = 8
        private val IPV4 = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")
        private val YEAR = Regex("^\\d{4}$")
        private val IMDB_ID = Regex("^tt\\d{1,10}$")
        private val FALLBACK_ID = Regex("^[A-Za-z0-9._-]{1,40}$")
        private val QUALITY_WORD = Regex("^(2160|1440|1080|720|480|360)$")
        private val NON_ASCII = Regex("[^\\x00-\\x7f]+")
        private val NAME_TOKEN = Regex("""\{([^{}]*)\}""")

        // Spec 3.4 address guard for engine records (fix brief R4): Node lib/net/addressGuard.js
        // isPublicAddress, range for range. A code resolver's own guard is unchanged.
        private val V4_BLOCKED: List<Pair<ByteArray, Int>> = listOf(
            "0.0.0.0" to 8, "10.0.0.0" to 8, "100.64.0.0" to 10, "127.0.0.0" to 8, "169.254.0.0" to 16,
            "172.16.0.0" to 12, "192.0.0.0" to 24, "192.0.2.0" to 24, "192.88.99.0" to 24, "192.168.0.0" to 16,
            "198.18.0.0" to 15, "198.51.100.0" to 24, "203.0.113.0" to 24, "224.0.0.0" to 4, "240.0.0.0" to 4,
        ).map { (a, p) -> java.net.InetAddress.getByName(a).address to p }
        // IPv6: only global unicast (2000::/3) can be public, minus these (6to4 2002::/16 among them).
        private val V6_BLOCKED: List<Pair<ByteArray, Int>> = listOf("2001::" to 23, "2001:db8::" to 32, "2002::" to 16, "3fff::" to 20)
            .map { (a, p) -> java.net.InetAddress.getByName(a).address to p }

        private fun inPrefix(b: ByteArray, net: ByteArray, bits: Int): Boolean {
            for (i in 0 until bits) {
                val mask = 0x80 ushr (i % 8)
                if ((b[i / 8].toInt() and mask) != (net[i / 8].toInt() and mask)) return false
            }
            return true
        }

        private fun publicV4(b: ByteArray): Boolean = V4_BLOCKED.none { (net, bits) -> inPrefix(b, net, bits) }

        /** True only for a public unicast address; an IPv4-mapped or NAT64 (64:ff9b::/96) address is judged by the IPv4 address inside. */
        internal fun publicAddress(address: java.net.InetAddress): Boolean {
            val b = address.address
            if (b.size == 4) return publicV4(b)
            if (b.size != 16) return false
            val g = IntArray(8) { ((b[2 * it].toInt() and 0xff) shl 8) or (b[2 * it + 1].toInt() and 0xff) }
            val zeroTo = { n: Int -> (0 until n).all { g[it] == 0 } }
            if (zeroTo(5) && g[5] == 0xffff) return publicV4(b.copyOfRange(12, 16))
            if (g[0] == 0x64 && g[1] == 0xff9b && (2..5).all { g[it] == 0 }) return publicV4(b.copyOfRange(12, 16))
            if ((g[0] and 0xe000) != 0x2000) return false
            return V6_BLOCKED.none { (net, bits) -> inPrefix(b, net, bits) }
        }

        /** The engine version a record needs (the stored key `source.engine`; absent = 1). */
        internal fun versionOf(source: JsonObject): Int = Grammar.int(source["engine"])?.toInt() ?: 1

        /** Blank (spec 3.2): missing, null, or a string empty after trim. */
        private fun blank(v: JsonElement?): Boolean = v == null || v is JsonNull || (v is JsonPrimitive && v.isString && v.content.trim().isEmpty())

        /** choose compare: both sides as strings, trimmed, ASCII case-insensitive. */
        private fun sameText(a: String?, b: String?): Boolean = a != null && b != null && asciiLower(a.trim()) == asciiLower(b.trim())
        private fun asciiLower(t: String) = String(CharArray(t.length) { i -> t[i].let { if (it in 'A'..'Z') it + 32 else it } })

        /** A JSON number or boolean as JSON.stringify writes it. */
        private fun jsonLiteral(v: JsonElement): String = when {
            v is JsonNull -> "null"
            v is JsonPrimitive && v.booleanOrNull != null -> v.content
            v is JsonPrimitive -> v.content.toDoubleOrNull()?.takeIf { it.isFinite() }?.let(Grammar::jsNumber) ?: "null"
            else -> v.toString()
        }

        /** Spec 6: a choose.where that compares with {tmdb} or {imdb} proves the title. */
        private fun chooseProves(src: JsonObject): Boolean = (src["requests"] as? JsonArray).orEmpty().any { st ->
            (((st as? JsonObject)?.get("choose") as? JsonObject)?.get("where") as? JsonArray).orEmpty().any { w ->
                ((w as? JsonObject)?.get("equals")).str()?.let { e -> "{tmdb}" in e || "{imdb}" in e } == true
            }
        }

        /** Node templatesOf + namesUsed: every placeholder name the source's templates use. */
        /**
         * The {names} the source's templates use (Node jsonSource2 namesUsed). [skip]: a template
         * whose place ends in that key is left out (Node namesFor: a { movie, tv } split counts
         * only its own side, so skip is the other type).
         */
        internal fun namesUsed(src: JsonObject, skip: String? = null): Set<String> {
            val ts = ArrayList<String>()
            fun each(v: JsonElement?, key: String?) {
                when (v) {
                    is JsonPrimitive -> if (v.isString && key != skip) ts += v.content
                    is JsonObject -> v.forEach { (k, x) -> if (x is JsonPrimitive && x.isString && k != skip) ts += x.content }
                    else -> {}
                }
            }
            fun eachOf(o: JsonObject?) = o?.forEach { (k, x) -> each(x, k) }
            fun step(o: JsonObject?) {
                if (o == null) return
                each(o["url"], "url")
                eachOf(o["headers"] as? JsonObject)
                eachOf((o["body"] as? JsonObject)?.get("fields") as? JsonObject)
                (((o["choose"] as? JsonObject)?.get("where")) as? JsonArray)?.forEach { w -> each((w as? JsonObject)?.get("equals"), "equals") }
            }
            (src["requestUrls"] as? JsonObject)?.let { each(it, "requestUrls") }
            eachOf(src["requestHeaders"] as? JsonObject)
            (src["requests"] as? JsonArray)?.forEach { step(it as? JsonObject) }
            (src["subtitles"] as? JsonObject)?.let { sub ->
                step(sub["request"] as? JsonObject)
                sub["urlBase"].str()?.takeIf { it != "answer" && skip != "urlBase" }?.let { ts += it }
            }
            ((src["fields"] as? JsonObject)?.get("urlBase")).str()?.takeIf { it != "answer" && skip != "urlBase" }?.let { ts += it }
            eachOf(src["playbackHeaders"] as? JsonObject)
            (src["pick"] as? JsonObject)?.let { pk ->
                each(pk["item"], "item")
                eachOf(pk["episodes"] as? JsonObject)
            }
            return ts.flatMap { t -> NAME_TOKEN.findAll(t).map { it.groupValues[1] } }.toSet()
        }
        private const val MAX_REDIRECTS = 5
        private val ARRAY_INDEX = Regex("^(0|[1-9][0-9]{0,9})$")
        /**
         * JS object key order (review N2): integer-like keys (array indexes, below 2^32 - 1)
         * ascending, then the others as written. Node holds a record's body fields in this
         * order, so a body built here has the bytes Node sends.
         */
        internal fun <V> jsKeyOrder(m: Map<String, V>): List<Map.Entry<String, V>> {
            val (index, rest) = m.entries.partition { ARRAY_INDEX.matches(it.key) && it.key.toLong() < 4_294_967_295L }
            return index.sortedBy { it.key.toLong() } + rest
        }
        /** Headers that never follow a redirect to another origin (review I1; Node safeFetch). */
        private val CREDENTIAL_HEADER = Regex("^(authorization|proxy-authorization|cookie)$", RegexOption.IGNORE_CASE)
        /** Header names Node safeFetch calls secret-looking (SECRET_NAME there): dropped on a hop to another origin. */
        private val SECRET_NAME = Regex("key|token|secret|passw|session|signature|auth|cookie|bearer|credential", RegexOption.IGNORE_CASE)
        /** WHATWG host (Node `new URL(u).host`): name, [IPv6], and the port when it is not the default. */
        internal fun hostOf(u: String): String {
            val x = u.toHttpUrlOrNull() ?: return "?"
            val h = if (':' in x.host) "[${x.host}]" else x.host
            return if (x.port == okhttp3.HttpUrl.defaultPort(x.scheme)) h else "$h:${x.port}"
        }
        /** Same scheme, host and port (WHATWG origin). */
        internal fun sameOrigin(a: String, b: String): Boolean {
            val x = a.toHttpUrlOrNull() ?: return false
            val y = b.toHttpUrlOrNull() ?: return false
            return x.scheme == y.scheme && x.host == y.host && x.port == y.port
        }
        private const val TELUGU = "Telugu"
        private val BARE_TAIL = Regex("\\s*·.*$")
        private val BARE_COPY = Regex("\\s*\\d+$")
        private val BARE_HI = Regex("\\s+(hi|sdh|cc)$", RegexOption.IGNORE_CASE)
        private val PLAYLIST_FILE = Regex("\\.m3u8?(?=$|[?#&\\s])", RegexOption.IGNORE_CASE)
        /** Wave 2 W13: the why of a host whose answer says the title is not there. */
        internal const val NOT_HERE = "the answer says not here"
        /** Wave 2 W15: values that state no language. */
        private val NO_LANGUAGE_WORD = Regex("^(und|unk|mul|zxx)$", RegexOption.IGNORE_CASE)
        private val SUBTITLE_WORD = Regex("\\bsub(s|bed|titles?)?$", RegexOption.IGNORE_CASE)
        /** Wave 2 W22: a LANGUAGE that names none (the rendition counts as untagged). */
        private val UNTAGGED = Regex("^(und|unk|mul|zxx|original)$", RegexOption.IGNORE_CASE)
        private val HEVC_WORD = Regex("(h265|hevc|x265|hvc1|hev1)", RegexOption.IGNORE_CASE)
        private val HEVC_VALUE = Regex("^(h265|hevc|x265|hvc1|hev1)$", RegexOption.IGNORE_CASE)
        private val AVC_VALUE = Regex("^(h264|avc|avc1|x264)$", RegexOption.IGNORE_CASE)
        private val DEFAULT_STATUSES = mapOf("notListed" to listOf(404), "throttled" to listOf(429), "expired" to emptyList())
        private val QUALITY = Regex("""\b(2160|1440|1080|720|480|360)p\b""", RegexOption.IGNORE_CASE)
        private val AVC = Regex("^(h264|avc)", RegexOption.IGNORE_CASE)
        private val HEVC = Regex("^(h265|hevc)", RegexOption.IGNORE_CASE)
        private val EXTINF = Regex("""#EXTINF:([\d.]+)""")
        private val TOKEN = Regex("""\{([^{}]*)\}""")
        private const val RSC_OPEN = "self.__next_f.push([1,\""

        /**
         * The string literals of `self.__next_f.push([1,"..."])`, as the pattern
         * `self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)` finds them (Node json-source), scanned in
         * one pass: java.util.regex recurses once per character there and overflows the stack on a
         * large page chunk (silverline film page, wave 1 replay). A backslash before a line end
         * ends the try, as `.` does not match one.
         */
        internal fun rscLiterals(html: String): List<String> {
            val out = ArrayList<String>()
            var from = 0
            while (true) {
                val at = html.indexOf(RSC_OPEN, from)
                if (at < 0) return out
                val q = at + RSC_OPEN.length - 1
                var i = q + 1
                var end = -1
                while (i < html.length) {
                    val c = html[i]
                    if (c == '\\') {
                        val n = html.getOrNull(i + 1) ?: break
                        if (n == '\n' || n == '\r' || n == '\u0085' || n == '\u2028' || n == '\u2029') break
                        i += 2; continue
                    }
                    if (c == '"') { end = i; break }
                    i++
                }
                if (end >= 0 && html.startsWith("])", end + 1)) { out += html.substring(q, end + 1); from = end + 3 }
                else from = at + 1
            }
        }

        /** Body size rule per request: cut (bytes) or refuse (text over the cap). */
        internal class Limit(val max: Int, val cut: Boolean)
        /** Refuses a plain-http or private-IP address, on every call and every hop OkHttp follows (Node fetchPublic). */
        private val PUBLIC_ONLY = Interceptor { chain ->
            val u = chain.request().url
            if (!u.isHttps) throw IOException("refused address: https only")
            if ((IPV4.matches(u.host) || ':' in u.host) && !publicAddress(java.net.InetAddress.getByName(u.host)))
                throw IOException("refused address: private address")
            chain.proceed(chain.request())
        }

        /**
         * The engine's guard for a sub-run's own reads (HandOverRun, CatalogueRun, PhasedRun, StepPartsRun), as
         * Node fetchPublic: https only and public addresses on every hop (IP literal checked, names through a
         * DNS guard), and every body bounded at [Grammar.TEXT_MAX] unless the request sets its own Limit.
         * [cutBodies]: a longer body is cut at the bound (media reads); otherwise it is an error (pages, JSON).
         */
        internal fun guarded(client: OkHttpClient, cutBodies: Boolean = false): OkHttpClient {
            val defaultLimit = Interceptor { chain ->
                val r = chain.request()
                chain.proceed(if (r.tag(Limit::class.java) != null) r else r.newBuilder().tag(Limit::class.java, Limit(Grammar.TEXT_MAX, cut = cutBodies)).build())
            }
            return client.newBuilder()
                .dns(object : okhttp3.Dns {
                    override fun lookup(hostname: String): List<java.net.InetAddress> {
                        val all = client.dns.lookup(hostname)
                        if (all.any { !publicAddress(it) }) throw UnknownHostException("engine private address rejected")
                        return all
                    }
                })
                .apply { interceptors().add(0, BOUND); interceptors().add(0, defaultLimit); interceptors().add(0, PUBLIC_ONLY) }
                .addNetworkInterceptor(PUBLIC_ONLY)
                .build()
        }

        private val BOUND = Interceptor { chain ->
            val limit = chain.request().tag(Limit::class.java)
            val response = chain.proceed(chain.request())
            val body = response.body
            if (limit == null || body == null) return@Interceptor response
            val buf = Buffer()
            body.use { b ->
                val src = b.source()
                val want = limit.max.toLong() + 1
                while (buf.size < want) { if (src.read(buf, want - buf.size) == -1L) break }
            }
            if (!limit.cut && buf.size > limit.max) throw IOException("answer larger than ${limit.max} bytes")
            val bytes = buf.readByteArray(minOf(buf.size, limit.max.toLong()))
            response.newBuilder().body(bytes.toResponseBody(body.contentType())).build()
        }

        /** Node template.fill: {base} as written without a trailing /, every other value URL-encoded; a blank value throws. */
        internal fun fill(template: String, values: Map<String, String?>): String = TOKEN.replace(template) { m ->
            val name = m.groupValues[1]
            val v = values[name]
            if (v.isNullOrEmpty()) throw IOException("template needs {$name}: $template")
            if (name == "base") v.trimEnd('/') else encodeURIComponent(v)
        }

        /** JS encodeURIComponent: UTF-8, everything but A-Z a-z 0-9 - _ . ! ~ * ' ( ) escaped. */
        internal fun encodeURIComponent(v: String): String {
            val sb = StringBuilder()
            for (b in v.toByteArray(Charsets.UTF_8)) {
                val c = b.toInt() and 0xff
                val ch = c.toChar()
                if (c < 0x80 && (ch.isLetterOrDigit() || ch in "-_.!~*'()")) sb.append(ch) else sb.append('%').append("%02X".format(c))
            }
            return sb.toString()
        }

        /** The page's RSC text (all self.__next_f.push string records joined), or null. */
        internal fun rscText(html: String): String? {
            val sb = StringBuilder()
            var any = false
            for (lit in rscLiterals(html)) {
                val s = runCatching { (Json.parseToJsonElement(lit) as? JsonPrimitive)?.takeIf { it.isString }?.content }.getOrNull() ?: continue
                sb.append(s); any = true
            }
            return if (any) sb.toString() else null
        }

        /** The JSON object that starts at text[i0] ('{'), parsed, or null. */
        internal fun objectAt(text: String, i0: Int): JsonElement? {
            if (i0 >= text.length || text[i0] != '{') return null
            var depth = 0
            var inStr = false
            var i = i0
            while (i < text.length) {
                val c = text[i]
                if (inStr) { if (c == '\\') i++ else if (c == '"') inStr = false; i++; continue }
                if (c == '"') inStr = true
                else if (c == '{') depth++
                else if (c == '}' && --depth == 0) return runCatching { Json.parseToJsonElement(text.substring(i0, i + 1)) }.getOrNull()
                i++
            }
            return null
        }

        /** A path spec for this title type: a string, or { movie, tv }. */
        internal fun pathFor(spec: JsonElement?, type: String): JsonElement? = if (spec is JsonObject) spec[type] else spec

        private fun JsonElement?.str(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun JsonElement?.bool(): Boolean? = (this as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull

        private fun stringMap(v: JsonElement?): Map<String, String> =
            (v as? JsonObject)?.entries?.associate { (k, x) -> k to (if (x is JsonPrimitive) x.content else x.toString()) }.orEmpty()

        /** JS truthiness of a JSON value (absent = undefined = false). */
        internal fun truthy(v: JsonElement?): Boolean = when (v) {
            null, JsonNull -> false
            is JsonPrimitive -> if (v.isString) v.content.isNotEmpty() else v.booleanOrNull ?: v.doubleOrNull?.let { it != 0.0 && !it.isNaN() } ?: true
            else -> true
        }

        /** JS String(v) of a JSON value. */
        internal fun jsString(v: JsonElement?): String = when (v) {
            null -> "undefined"
            JsonNull -> "null"
            is JsonPrimitive -> if (v.isString || v.booleanOrNull != null) v.content else jsNumberText(v.content)
            is JsonArray -> v.joinToString(",") { if (it is JsonNull) "" else jsString(it) }
            is JsonObject -> "[object Object]"
        }
        private fun jsStringOrNull(v: JsonElement?): String? = if (v == null || v is JsonNull) null else jsString(v)

        private fun jsNumberText(raw: String): String = raw.toDoubleOrNull()?.takeIf { it.isFinite() }?.let(Grammar::jsNumber) ?: raw

        /** JS Number(v); null for NaN. */
        internal fun jsNumber(v: JsonElement?): Double? {
            val d = when (v) {
                null -> Double.NaN
                JsonNull -> 0.0
                is JsonPrimitive -> when {
                    !v.isString && v.booleanOrNull != null -> if (v.booleanOrNull == true) 1.0 else 0.0
                    !v.isString -> v.content.toDoubleOrNull() ?: Double.NaN
                    else -> v.content.trim().let { t ->
                        when {
                            t.isEmpty() -> 0.0
                            t.startsWith("0x", true) -> t.substring(2).toLongOrNull(16)?.toDouble() ?: Double.NaN
                            Regex("""[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?|[+-]?Infinity""").matches(t) -> t.toDouble()
                            else -> Double.NaN
                        }
                    }
                }
                is JsonArray -> when (v.size) { 0 -> 0.0; 1 -> jsNumber(JsonPrimitive(jsString(v[0]))) ?: Double.NaN; else -> Double.NaN }
                is JsonObject -> Double.NaN
            }
            return d.takeUnless { it.isNaN() }
        }
        private fun jsNumberEq(v: JsonElement?, want: Double): Boolean = jsNumber(v)?.let { it == want } == true
    }
}
