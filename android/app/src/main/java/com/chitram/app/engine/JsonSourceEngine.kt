package com.chitram.app.engine

import com.chitram.app.data.Level
import com.chitram.app.data.SubtitleRef
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.TaggedHls
import com.chitram.app.resolve.fetch
import com.chitram.app.resolve.resolveAgainst
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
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
)

/** One engine run's answer. Only [Failed] is a provider failure; the rest never count toward a breaker. */
sealed class EngineResult {
    /** [proof] (engine 2, spec 6 / E7): "id" or "runtime"; null for engine 1. */
    data class Rows(val rows: List<Resolved>, val proof: String? = null) : EngineResult()
    data class NotListed(val why: String? = null) : EngineResult()
    /** [status] is null where Node's error carries none. [cause]: the network error, for the offline check. */
    data class Failed(val status: Int?, val throttled: Boolean, val retryAfterMs: Long?, val message: String, val cause: Throwable? = null) : EngineResult()
    /** The film length check said another film: every row dropped (Node titleMiss, a policy drop, no breaker miss). */
    object WrongFilm : EngineResult()
}

/**
 * Engine 1 for the device: the Kotlin twin of providers/types/json-source.js.
 * One fixed flow, every rule from the record's `source`:
 *   accepts -> request -> fetch -> extract -> pick -> files | master -> label -> checks -> rows.
 * No hooks run here: a record that names one is not runnable on this app (SourceSpec).
 * Rows are the app's [Resolved]; TaggedHls builds a master row, as for the code resolvers.
 * Shared truth: test/fixtures/engine-shared/records.json (EngineSharedRecordsTest).
 */
class JsonSourceEngine(private val client: OkHttpClient, private val deps: EngineDeps) {

    private class EngineError(message: String, val status: Int? = null, val throttled: Boolean = false, val retryAfterSec: Long? = null, cause: Throwable? = null) : Exception(message, cause)

    /** [proof] and [answerUrl]: engine 2 only (spec 6; the final URL of the last request). */
    private class Found(val kind: String, val links: List<Link>, var subtitles: List<SubtitleRef>, var proof: String? = null, val answerUrl: String? = null)
    /** [label]: engine 2 several-masters label (fields.label). */
    private class Link(val url: String, val quality: JsonElement? = null, val language: JsonElement? = null, val codec: JsonElement? = null,
                       val mode: JsonElement? = null, val kind: JsonElement? = null, val label: String? = null)
    private class Said(val original: Boolean, val audioName: String, val language: String?)

    /** One resolve's state: the record, its limits, and the guarded reader. */
    private inner class Run(val rec: EngineRecord, val title: EngineTitle, stepMs: Long) {
        val source: JsonObject = rec.source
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
            .build()

        fun said(status: Int, what: String) = statuses[what].orEmpty().contains(status)

        /**
         * Node `s.read`: https only, redirects followed by hand (every hop checked, the
         * address guard on each), text capped at TEXT_MAX (an error), bytes cut at [maxBytes].
         * A POST keeps its method and body on 307/308; on any other redirect it turns into a
         * GET with no body, Content-Type or Content-Length, as Node safeFetch does. A hop to
         * another origin drops credential headers (Authorization, Proxy-Authorization, Cookie;
         * review I1) and secret-looking header names, and a 307/308 that would resend a body
         * there is refused (fix brief C3). Header values are sent as written (spec 3.3: raw text), non-ASCII
         * included, Content-Type on a GET too (engine 1 records may set it, review M1).
         * [Answer.url] is the final address after redirects.
         */
        suspend fun read(url: String, headers: Map<String, String>, bytes: Boolean = false, maxBytes: Int = TEXT_MAX,
                         method: String = "GET", body: ByteArray? = null, contentType: String? = null): Answer {
            var at = url
            var m = method
            var b = body
            var hs = headers
            for (hop in 0..MAX_REDIRECTS) {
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
                val r = http.fetch(req, asBytes = bytes)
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
    }

    internal class Answer(val status: Int, val text: String, val bytes: ByteArray?, val retryAfter: String?, val url: String = "")

    /** Never throws but for cancellation. */
    suspend fun resolve(rec: EngineRecord, title: EngineTitle): EngineResult {
        val source = rec.source
        val type = if (title.type == "movie") "movie" else "tv"
        val t = title.copy(type = type)
        val accepts = source["accepts"] as? JsonObject
        if (accepts?.get("movie").bool() != true && type == "movie" || accepts?.get("tv").bool() != true && type == "tv") return EngineResult.NotListed()
        if (type == "tv" && (title.season == 0 || title.episode == 0)) return EngineResult.NotListed()
        // Engine defaults, then source.budgetMs / stepTimeoutMs, then record limits (SourceSpec.limits).
        val budget = rec.limits.budgetMs
        val step = rec.limits.stepTimeoutMs
        val s = Run(rec, t, step)
        return try {
            withTimeoutOrNull(budget) { if (engineOf(source) >= 2) run2(s, accepts) else run(s, accepts) } ?: EngineResult.Failed(null, false, null, "${s.label} budget ${budget}ms spent")
        } catch (e: EngineError) {
            EngineResult.Failed(e.status, e.throttled, e.retryAfterSec?.let { it * 1000 }, e.message ?: "failed", e.cause)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            EngineResult.Failed(null, false, null, "${s.label} ${e.message ?: e.javaClass.simpleName}", e)
        }
    }

    private suspend fun run(s: Run, accepts: JsonObject?): EngineResult {
        val ids = HashMap<String, String?>()
        ids["tmdb"] = s.title.tmdbId.toString()
        ids["imdb"] = null
        if (accepts?.get("id").str() == "imdb") {
            ids["imdb"] = runCatching { deps.imdbOf(s.title.type, s.title.tmdbId) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }.getOrNull()
            if (ids["imdb"].isNullOrEmpty()) { android.util.Log.i("Chitram", "${s.tag} no IMDb id for ${s.desc}"); return EngineResult.NotListed("no IMDb id") }
        }
        val found = find(s, ids)
        if (found is EngineResult) {
            (found as? EngineResult.NotListed)?.why?.let { android.util.Log.i("Chitram", "${s.tag} not listed ${s.desc}: $it") }
            return found
        }
        found as Found
        return if (found.kind == "master") readMaster(s, found) { find(s, ids) } else readFiles(s, found)
    }

    // ---- the finder -----------------------------------------------------------------

    /** A [Found], or [EngineResult.NotListed]. Throws on a broken or throttled answer. */
    private suspend fun find(s: Run, ids: Map<String, String?>): Any {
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
        if (s.said(res.status, "notListed")) return EngineResult.NotListed()
        if (s.said(res.status, "throttled")) throw throttled(s, "request", res)
        if (res.status != 200) throw EngineError("${s.label} request HTTP ${res.status}", status = res.status)
        val root = extract(s, res.text, s.source["extract"] as? JsonObject) ?: return EngineResult.NotListed()
        val picked = pick(s, root, ids)
        if (picked !is Found) return picked
        val links = picked.links.filter { Grammar.httpsUrl(it.url) != null }
        if (links.isEmpty()) return EngineResult.NotListed()
        return Found(picked.kind, links, picked.subtitles)
    }

    private fun shapeError(s: Run) = EngineError("${s.label} answer shape changed")

    private fun extract(s: Run, text: String, ex: JsonObject?): JsonElement? {
        val from = ex?.get("from").str() ?: "json"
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

    private fun pick(s: Run, root: JsonElement, ids: Map<String, String?>): Any {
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
    private fun subtitlesOf(list: JsonElement?, spec: JsonObject?, base: String? = null, start: List<SubtitleRef> = emptyList()): List<SubtitleRef> {
        val out = ArrayList<SubtitleRef>(start)
        val prefix = spec?.get("idPrefix").str() ?: "sub"
        for (s in (list as? JsonArray).orEmpty()) {
            if (s !is JsonObject && s !is JsonArray) continue
            val raw = firstOf(s, spec?.get("url"), "url")?.let(::jsString)
            val url = Grammar.httpsUrl(raw) ?: resolveLink(raw, base) ?: continue
            if (out.any { it.url == url }) continue
            val code = firstOf(s, spec?.get("language"), null)?.let(::jsString)
            val hint = firstOf(s, spec?.get("languageHint"), null)?.let(::jsString)
            val label = firstOf(s, spec?.get("label"), "label")?.let(::jsString)?.trim()?.takeIf { it.isNotEmpty() }
            val lang = code?.let(Grammar::canonicalLanguage) ?: Grammar.knownLanguage(hint) ?: Grammar.knownLanguage(label) ?: label
                ?: code?.takeIf { it.isNotEmpty() } ?: "Subtitle ${out.size + 1}"
            out += SubtitleRef(url = url, lang = lang, id = "$prefix-${out.size}", label = label ?: lang)
        }
        return out
    }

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

    private fun label(s: Run, link: Link): Said {
        val originals = (s.source["originalAudio"] as? JsonArray).orEmpty().map { jsString(it).trim().lowercase() }
        val original = originals.isNotEmpty() && listOf(link.mode, link.language).any { v -> (if (truthy(v)) jsString(v) else "").trim().lowercase() in originals }
        val audioName = if (original) "Original" else (if (truthy(link.language)) jsString(link.language) else "").trim().ifEmpty { "Unknown" }
        return Said(original, audioName.take(40), if (original) null else Grammar.knownLanguage(audioName))
    }

    private suspend fun readFiles(s: Run, found: Found, said: List<Said> = found.links.map { label(s, it) },
                                  headers: Map<String, String> = stringMap(s.source["playbackHeaders"]), v2: Boolean = false): EngineResult {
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
        if (s.said(head.status, "throttled")) throw throttled(s, "file", head)
        if (head.status != 200 && head.status != 206) throw EngineError("${s.label} file HTTP ${head.status}")
        val bytes = head.bytes ?: ByteArray(0)
        if (!String(bytes, 0, minOf(64, bytes.size), Charsets.ISO_8859_1).contains("ftyp")) throw EngineError("${s.label} file not mp4")
        if (runtimeOn(s)) {
            // The app's mvhd reader (RowRace, rounded to 0.1 s) and its 0.82 rule (PlayPolicy).
            val seconds = com.chitram.app.player.RowRace.mp4DurationSec(bytes, bytes.size)
            val want = runtimeWanted(s)
            val verdict = if (seconds == null) com.chitram.app.player.PlayPolicy.Runtime.UNKNOWN else lengthOf(want, seconds, v2)
            if (verdict == com.chitram.app.player.PlayPolicy.Runtime.MISMATCH) {
                android.util.Log.i("Chitram", "${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds!! / 60)}m vs TMDB ${want}m; rows dropped")
                return EngineResult.WrongFilm
            }
            if (verdict == com.chitram.app.player.PlayPolicy.Runtime.SHORTER) {
                val i = rows.indexOf(pick)
                rows[i] = markShorter(s, pick, seconds!!, want)
            }
        }
        // ENGINE 3: late rows. Node probes "Original" files for their audio tags later
        // (languagesLater); this app reads file tags from the VM (FileTags) instead.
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
     * Engine 1: one level (0.82). Engine 2 (spec 6): two levels for a film, as the app's
     * resolvers ([com.chitram.app.player.PlayPolicy.resolverDrops]): 0.6 to 0.82 is SHORTER.
     */
    private fun lengthOf(want: Int?, seconds: Double, v2: Boolean): com.chitram.app.player.PlayPolicy.Runtime {
        val ms = (seconds * 1000).toLong()
        return if (v2) com.chitram.app.player.PlayPolicy.lengthVerdict(want, ms, movie = true)
        else com.chitram.app.player.PlayPolicy.runtimeVerdict(want, ms)
    }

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

    private suspend fun readMaster(s: Run, first: Found, refind: suspend () -> Any): EngineResult {
        val headers = stringMap(s.source["playbackHeaders"])
        val hosts = s.rec.hostRoutes.mapNotNull { it["host"].str() }
        var found = first
        var master: Answer? = null
        for (attempt in 0..1) {
            val url = found.links[0].url
            val host = url.toHttpUrlOrNull()?.host
            if (hosts.isNotEmpty() && host !in hosts) android.util.Log.i("Chitram", "${s.tag} master on a new host $host for ${s.desc}")
            master = s.read(url, headers)
            // An expired link from the finder: one fresh finder answer, then stop.
            if (!s.said(master.status, "expired") || attempt == 1) break
            android.util.Log.i("Chitram", "${s.tag} master ${master.status} for ${s.desc}: finder read again for a fresh link")
            val again = refind()
            if (again !is Found) return EngineResult.NotListed()
            found = again
        }
        val m = master!!
        if (s.said(m.status, "throttled")) throw throttled(s, "master", m)
        if (m.status != 200) throw EngineError("${s.label} master HTTP ${m.status}", status = m.status)
        val masterUrl = found.links[0].url
        val row = masterRow(m.text, masterUrl, s, headers, found.subtitles) ?: throw EngineError("${s.label} master has no variants")
        if (runtimeOn(s)) {
            val want = runtimeWanted(s)
            val seconds = runtimeSeconds(s, m.text, masterUrl, want, headers)
            if (seconds != null && com.chitram.app.player.PlayPolicy.runtimeVerdict(want, (seconds * 1000).toLong()) == com.chitram.app.player.PlayPolicy.Runtime.MISMATCH) {
                android.util.Log.i("Chitram", "${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(seconds / 60)}m vs TMDB ${want}m; row dropped")
                return EngineResult.WrongFilm
            }
        }
        // ENGINE 3: late rows (a record's preferred-language row after the first answer).
        return EngineResult.Rows(listOf(row))
    }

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

    // ---- engine 2 (docs/provider-engine-spec.md sections 2 to 4; Node jsonSource2.js) ---------

    /** Per-title state: the ids and the values the steps took ({v.*}). */
    private inner class St(val s: Run, val ids: Map<String, String?>) {
        val values = LinkedHashMap<String, String>()
        fun lookup(name: String): String? = when {
            name.startsWith("v.") -> values[name.substring(2)]
            // Secrets are server only: SourceSpec refuses such a record on the app, so none is here.
            name.startsWith("secret.") -> throw EngineError("${s.label} missing secret ${name.substring(7)}")
            else -> when (name) {
                "base" -> s.source["base"].str()
                "tmdb" -> ids["tmdb"]
                "imdb" -> ids["imdb"]
                "season" -> if (s.title.type == "tv") s.title.season.toString() else null
                "episode" -> if (s.title.type == "tv") s.title.episode.toString() else null
                "timestamp" -> Math.floorDiv(deps.now(), 1000L).toString()
                "title" -> ids["title"]
                "year" -> ids["year"]
                else -> null
            }
        }
    }

    private suspend fun run2(s: Run, accepts: JsonObject?): EngineResult {
        val used = namesUsed(s.source)
        val ids = hashMapOf<String, String?>("tmdb" to s.title.tmdbId.toString(), "imdb" to null, "title" to null, "year" to null)
        fun quiet(why: String): EngineResult { android.util.Log.i("Chitram", "${s.tag} not listed ${s.desc}: $why"); return EngineResult.NotListed(why) }
        if (accepts?.get("id").str() == "imdb" || "imdb" in used) {
            ids["imdb"] = orNull { deps.imdbOf(s.title.type, s.title.tmdbId) }
            if (ids["imdb"].isNullOrEmpty()) { android.util.Log.i("Chitram", "${s.tag} no IMDb id for ${s.desc}"); return EngineResult.NotListed("no IMDb id") }
        }
        if ("title" in used || "year" in used) {
            val info = orNull { deps.titleInfo(s.title.type, s.title.tmdbId) }
            ids["title"] = info?.first?.takeIf { it.isNotBlank() }
            ids["year"] = info?.second?.takeIf { YEAR.matches(it) }
            if ("title" in used && ids["title"] == null) return quiet("no title")
            if ("year" in used && ids["year"] == null) return quiet("no year")
        }
        val st = St(s, ids)
        suspend fun findOnce(): Any = try { find2(s, st) } catch (e: Grammar.TemplateValue) {
            if (e.code == "TEMPLATE_VALUE") EngineResult.NotListed("no ${e.placeholder.removePrefix("v.")}") else throw e
        }
        val found = findOnce()
        if (found is EngineResult) return quiet((found as? EngineResult.NotListed)?.why ?: "not in its answer")
        found as Found
        // Spec 6: no id and no runtime check = no proof; not listed.
        if (found.proof == null) {
            if (runtimeOn(s)) found.proof = "runtime" else return quiet("no id to prove the title")
        }
        found.subtitles = subtitleRequest(s, st, found)
        val headers = fillHeaders(s, st, s.source["playbackHeaders"], builtinsOnly = true)
        val refind: suspend () -> Any = {
            val f2 = findOnce()
            if (f2 is Found) f2.subtitles = subtitleRequest(s, st, f2)
            f2
        }
        val r = if (found.kind == "master") readMasters(s, found, headers, refind) else readFiles(s, found, labels2(s, found.links), headers, v2 = true)
        return if (r is EngineResult.Rows) r.copy(proof = found.proof) else r
    }

    private suspend fun <T> orNull(f: suspend () -> T?): T? = try { f() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null }

    /** The steps: `requests`, or the engine 1 single GET (`requestUrls`). */
    private fun stepsOf(src: JsonObject): List<JsonObject> = (src["requests"] as? JsonArray)?.mapNotNull { it as? JsonObject }
        ?: listOf(JsonObject(buildMap {
            put("name", JsonPrimitive("request")); put("method", JsonPrimitive("GET"))
            src["requestUrls"]?.let { put("url", it) }; src["requestHeaders"]?.let { put("headers", it) }; src["extract"]?.let { put("extract", it) }
        }))

    /** A [Found] with its proof, or [EngineResult.NotListed]. Throws on a broken answer. */
    private suspend fun find2(s: Run, st: St): Any {
        val steps = stepsOf(s.source)
        var root: JsonElement? = null
        var answerUrl: String? = null
        for ((i, step) in steps.withIndex()) {
            val r = runStep(s, st, step, last = i == steps.size - 1)
            if (r is EngineResult) return r
            val (rt, url) = r as Pair<*, *>
            root = rt as JsonElement
            answerUrl = url as String
        }
        val found = pick2(s, st, root ?: return EngineResult.NotListed(), answerUrl)
        if (found !is Found) return found
        // Spec 2.6: links present but none usable is a changed answer, not "not listed".
        if (found.links.isEmpty()) return EngineResult.NotListed()
        val usable = found.links.filter { Grammar.httpsUrl(it.url) != null }
        if (usable.isEmpty()) throw shapeError(s)
        val proof = found.proof ?: if (chooseProves(s.source)) "id" else null
        return Found(found.kind, usable, found.subtitles, proof, answerUrl)
    }

    /** One request step (or the subtitle request): (root, final url), or NotListed. Throws on a broken answer. */
    private suspend fun runStep(s: Run, st: St, step: JsonObject, last: Boolean): Any {
        val type = s.title.type
        val name = step["name"].str() ?: "request"
        val urlT = pathFor(step["url"], type).str() ?: return EngineResult.NotListed("$name has no $type address")
        val method = step["method"].str() ?: "GET"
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
        val res = s.read(url, headers, method = method, body = body, contentType = contentType)
        if (s.said(res.status, "notListed")) return EngineResult.NotListed(if (name == "request") null else "$name HTTP ${res.status}")
        if (s.said(res.status, "throttled")) throw throttled(s, name, res)
        if (res.status != 200) throw EngineError("${s.label} $name HTTP ${res.status}", status = res.status)
        val root = extract(s, res.text, step["extract"] as? JsonObject) ?: return EngineResult.NotListed(if (last) null else "$name has no data")
        var from: JsonElement? = root
        val choose = step["choose"] as? JsonObject
        if (choose != null) {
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
        return root to res.url
    }

    private fun fillHeaders(s: Run, st: St, h: JsonElement?, builtinsOnly: Boolean = false): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for ((k, v) in (h as? JsonObject).orEmpty()) {
            val t = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: continue
            val filled = if ('{' in t) Grammar.fillTemplate(t, "raw") { n -> if (builtinsOnly && '.' in n) null else st.lookup(n) } else t
            if (!Grammar.headerValueOk(filled)) throw EngineError("${s.label} header $k has a line break")
            // Spec 9 F4: each run of non-ASCII characters is sent percent-encoded (UTF-8); ASCII as is.
            out[k] = NON_ASCII.replace(filled) { m -> Grammar.encodeURIComponent(m.value) }
        }
        return out
    }

    /** A pick path with {tmdb} {imdb} {season} {episode} filled (a value holding '.' throws PATH_VALUE). */
    private fun fillPath(s: Run, st: St, p: String?): String? {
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

    private class L2(val raw: JsonElement?, val url: String?, val quality: JsonElement?, val language: JsonElement?, val codec: JsonElement?,
                     val mode: JsonElement?, val kind: JsonElement?, val label: JsonElement?)

    /** The default pick (engine 2): a [Found] with proof "id" or null, or NotListed. */
    private fun pick2(s: Run, st: St, root: JsonElement, answerUrl: String?): Any {
        val src = s.source
        val type = s.title.type
        val p = src["pick"] as? JsonObject ?: JsonObject(emptyMap())
        val fields = src["fields"] as? JsonObject ?: JsonObject(emptyMap())
        fun f(k: String): String? = pathFor(fields[k], type).str()?.takeIf { it.isNotEmpty() }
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
        val e = p["episodes"] as? JsonObject
        if (type == "tv" && e != null) {
            fun ep(k: String): String? = try { fillPath(s, st, e[k].str()) } catch (x: Exception) { null }
            val seasons = Grammar.at(item, ep("seasons"))
            if (!truthy(item) || seasons !is JsonArray) return EngineResult.NotListed()
            val r = compareId(item)
            if (r != null && r != "id") return EngineResult.NotListed(r)
            proof = r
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
        fun linkOf(o: JsonElement, par: JsonElement?): L2 {
            fun own(k: String): JsonElement? = f(k)?.let { Grammar.at(o, it) }
            fun up(k: String): JsonElement? = if (par == null || parent == null) null else pathFor(parent[k], type).str()?.takeIf { it.isNotEmpty() }?.let { Grammar.at(par, it) }
            fun pickV(k: String): JsonElement? = own(k).let { v -> if (blank(v) && par != null) up(k) else v }
            val raw = own("url")
            return L2(raw, resolveLink((raw as? JsonPrimitive)?.takeIf { it.isString }?.content, base), pickV("quality"), pickV("language"),
                pickV("codec"), pickV("mode"), if (fields["kind"] != null) own("kind") else null, own("label"))
        }
        if (src["output"].str() == "master") {
            val links: List<L2> = if (fields.containsKey("list")) {
                val list = Grammar.at(item, pathFor(fields["list"], type).str())
                if (list != null && list !is JsonNull && list !is JsonArray) throw shapeError(s)
                (list as? JsonArray).orEmpty().filter { it is JsonObject || it is JsonArray }.map { linkOf(it, null) }
            } else listOf(linkOf(item, null))
            val present = links.filter { !blank(it.raw) }
            // Spec 4: at most MASTERS_MAX; Telugu first, then one per language, as for files (Node keepFiles).
            val ok = present.filter { it.url != null }.distinctBy { it.url }
                .map { Link(it.url!!, language = Grammar.str(it.language)?.let(::JsonPrimitive), label = Grammar.str(it.label)) }
                .let { keepFiles(s, it, MASTERS_MAX, s.tag, "masters") }
            if (present.isEmpty()) return EngineResult.NotListed()
            if (ok.isEmpty()) throw shapeError(s)
            return Found("master", ok, subtitles, proof)
        }
        val list = Grammar.at(item, pathFor(fields["list"], type).str())
        if (list != null && list !is JsonNull && list !is JsonArray) throw shapeError(s)
        val entries = ArrayList<L2>()
        for (t in (list as? JsonArray).orEmpty()) {
            if (t !is JsonObject && t !is JsonArray) continue
            if (fields.containsKey("each")) {
                val inner = Grammar.at(t, pathFor(fields["each"], type).str())
                if (inner == null || inner is JsonNull) continue
                if (inner !is JsonArray) throw shapeError(s)
                for (x in inner) if (x is JsonObject || x is JsonArray) entries += linkOf(x, t)
            } else entries += linkOf(t, null)
        }
        val kindWanted = (src["fileKind"].str() ?: "mp4").lowercase()
        // Same rule as engine 1: items there but none usable (no https link of the wanted kind)
        // is a changed answer; no item at all is not listed.
        val links = entries.filter { it.url != null && (if (truthy(it.kind)) jsString(it.kind) else kindWanted).lowercase() == kindWanted }
            .distinctBy { it.url }
            .map { t -> Link(t.url!!, qualityWord(t.quality), t.language, t.codec, t.mode, t.kind) }
        if (links.isEmpty()) { if (entries.isNotEmpty()) throw shapeError(s); return EngineResult.NotListed() }
        return Found("files", keepFiles(s, links, FILES_MAX, s.tag), subtitles, proof)
    }

    /** Engine 2 quality: a bare "720" (string or number) is "720p"; else the value as written. */
    private fun qualityWord(q: JsonElement?): JsonElement? {
        val t = Grammar.str(q) ?: return q  // the bare form must equal the number exactly (spec 9): " 720 " stays as written
        return if (QUALITY_WORD.matches(t)) JsonPrimitive("${t}p") else q
    }

    /** fields.urlBase / subtitles.urlBase: "answer" = the final URL of the last request; else a filled template. Null when unusable. */
    private fun urlBaseOf(st: St, spec: JsonElement?, answerUrl: String?): String? {
        val t = spec.str() ?: return null
        if (t == "answer") return answerUrl?.takeIf { Grammar.httpsUrl(it) != null }
        val u = try { Grammar.fillTemplate(t, "url", st::lookup) } catch (e: Exception) { return null }
        return u.takeIf { Grammar.httpsUrl(it) != null }
    }

    /** Spec 2.5: the subtitle request. Never fails the title; its failure is logged. */
    private suspend fun subtitleRequest(s: Run, st: St, found: Found): List<SubtitleRef> {
        val spec = s.source["subtitles"] as? JsonObject ?: return found.subtitles
        val req = spec["request"] as? JsonObject ?: return found.subtitles
        return try {
            val r = runStep(s, st, JsonObject(req + ("name" to JsonPrimitive("subtitles"))), last = true)
            if (r is EngineResult) throw EngineError((r as? EngineResult.NotListed)?.why ?: "not listed")
            val (root, url) = r as Pair<*, *>
            subtitlesOf(Grammar.at(root as JsonElement, pathFor(spec["list"], s.title.type).str()), spec, urlBaseOf(st, spec["urlBase"], url as String), found.subtitles)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            android.util.Log.i("Chitram", "${s.tag} subtitles failed: ${e.message.toString().take(80)}")
            found.subtitles
        }
    }

    /** Spec 5 default label (engine 2): the stated language, else languageValue, else Unknown; originalAudio wins. */
    private fun labels2(s: Run, links: List<Link>): List<Said> {
        val originals = (s.source["originalAudio"] as? JsonArray).orEmpty().map { jsString(it).trim().lowercase() }
        val fixed = Grammar.knownLanguage(((s.source["fields"] as? JsonObject)?.get("languageValue")).str())
        return links.map { l ->
            val original = originals.isNotEmpty() && listOf(l.mode, l.language).any { v -> (if (truthy(v)) jsString(v) else "").trim().lowercase() in originals }
            val stated = (if (truthy(l.language)) jsString(l.language) else "").trim()
            val name = stated.ifEmpty { fixed ?: "Unknown" }
            if (original) Said(true, "Original", null) else Said(false, name.take(40), Grammar.knownLanguage(name))
        }
    }

    /** Spec 4 step 9: every master read in parallel within the budget; a failed one is dropped and logged. */
    private suspend fun readMasters(s: Run, first: Found, headers: Map<String, String>, refind: suspend () -> Any): EngineResult {
        val hosts = s.rec.hostRoutes.mapNotNull { it["host"].str() }
        var found = first
        var results: List<Pair<Answer?, Throwable?>> = emptyList()
        for (attempt in 0..1) {
            val f = found
            results = coroutineScope {
                f.links.map { l ->
                    async {
                        val host = l.url.toHttpUrlOrNull()?.host
                        if (hosts.isNotEmpty() && host !in hosts) android.util.Log.i("Chitram", "${s.tag} master on a new host $host for ${s.desc}")
                        try { s.read(l.url, headers) to null } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null to e }
                    }
                }.awaitAll()
            }
            val expired = results.any { (a, _) -> a != null && s.said(a.status, "expired") }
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
        results.forEachIndexed { i, (a, thrown) ->
            val link = found.links[i]
            var err: Throwable? = thrown
            if (err == null && s.said(a!!.status, "throttled")) err = throttled(s, "master", a)
            else if (err == null && a!!.status != 200) err = EngineError("${s.label} master HTTP ${a.status}", status = a.status)
            var row: Resolved? = null
            if (err == null) {
                val display = link.label?.let { "${s.label} ${it.take(30)}" } ?: s.label
                row = masterRow(a!!.text, link.url, s, headers, found.subtitles, display)
                if (row == null) err = EngineError("${s.label} master has no variants")
            }
            if (err != null) {
                failures += err
                if (found.links.size > 1) android.util.Log.i("Chitram", "${s.tag} master $i failed: ${err.message.toString().take(80)}")
                return@forEachIndexed
            }
            rows += stateLanguage(row!!, Grammar.knownLanguage(link.language) ?: fixed, link.label)
            texts += a!!.text to link.url
        }
        if (rows.isEmpty()) throw failures[0]
        if (runtimeOn(s)) {
            val want = runtimeWanted(s)
            val iTel = rows.indexOfFirst { TELUGU in it.languages }
            val (text, url) = texts[if (iTel >= 0) iTel else 0]
            val seconds = runtimeSeconds(s, text, url, want, headers)
            val verdict = if (seconds == null) com.chitram.app.player.PlayPolicy.Runtime.UNKNOWN else lengthOf(want, seconds, v2 = true)
            if (verdict == com.chitram.app.player.PlayPolicy.Runtime.MISMATCH) {
                android.util.Log.i("Chitram", "${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(seconds!! / 60)}m vs TMDB ${want}m; rows dropped")
                return EngineResult.WrongFilm
            }
            if (verdict == com.chitram.app.player.PlayPolicy.Runtime.SHORTER) {
                val i = if (iTel >= 0) iTel else 0
                rows[i] = markShorter(s, rows[i], seconds!!, want)
            }
        }
        // ENGINE 3: late rows (a record's preferred-language row after the first answer).
        android.util.Log.i("Chitram", "${s.tag} ${s.desc}: ${rows.size} master(s)")
        return EngineResult.Rows(rows)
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

    /** Spec 3.4: an absolute https link as written; else resolved against [base] (WHATWG), https with no user or password. */
    private fun resolveLink(raw: String?, base: String?): String? {
        if (raw == null || raw.isBlank()) return null
        if (Grammar.httpsLink(JsonPrimitive(raw)) != null) return raw
        if (base == null) return null
        val href = base.toHttpUrlOrNull()?.resolve(raw.trim())?.toString() ?: return null
        return Grammar.httpsUrl(href)
    }

    private fun throttled(s: Run, what: String, res: Answer) = EngineError("${s.label} $what HTTP ${res.status}", status = res.status, throttled = true,
        retryAfterSec = jsNumber(res.retryAfter?.let { JsonPrimitive(it) })?.takeIf { it.isFinite() && it != 0.0 }?.toLong() ?: 60L)

    companion object {
        const val HEAD_BYTES = 65_535
        const val TEXT_MAX = 1024 * 1024
        const val FILES_MAX = 40
        const val MASTERS_MAX = 8
        private val IPV4 = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")
        private val YEAR = Regex("^\\d{4}$")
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

        /** The engine a record needs (source.engine; absent = 1). */
        internal fun engineOf(source: JsonObject): Int = Grammar.int(source["engine"])?.toInt() ?: 1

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
        internal fun namesUsed(src: JsonObject): Set<String> {
            val ts = ArrayList<String>()
            fun each(v: JsonElement?) {
                when (v) {
                    is JsonPrimitive -> if (v.isString) ts += v.content
                    is JsonObject -> v.values.forEach { x -> if (x is JsonPrimitive && x.isString) ts += x.content }
                    else -> {}
                }
            }
            fun step(o: JsonObject?) {
                if (o == null) return
                each(o["url"])
                (o["headers"] as? JsonObject)?.values?.forEach(::each)
                ((o["body"] as? JsonObject)?.get("fields") as? JsonObject)?.values?.forEach(::each)
                (((o["choose"] as? JsonObject)?.get("where")) as? JsonArray)?.forEach { w -> each((w as? JsonObject)?.get("equals")) }
            }
            (src["requestUrls"] as? JsonObject)?.let(::each)
            (src["requestHeaders"] as? JsonObject)?.values?.forEach(::each)
            (src["requests"] as? JsonArray)?.forEach { step(it as? JsonObject) }
            (src["subtitles"] as? JsonObject)?.let { sub ->
                step(sub["request"] as? JsonObject)
                sub["urlBase"].str()?.takeIf { it != "answer" }?.let { ts += it }
            }
            ((src["fields"] as? JsonObject)?.get("urlBase")).str()?.takeIf { it != "answer" }?.let { ts += it }
            (src["playbackHeaders"] as? JsonObject)?.values?.forEach(::each)
            (src["pick"] as? JsonObject)?.let { pk ->
                each(pk["item"])
                (pk["episodes"] as? JsonObject)?.values?.forEach(::each)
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
        private val DEFAULT_STATUSES = mapOf("notListed" to listOf(404), "throttled" to listOf(429), "expired" to emptyList())
        private val QUALITY = Regex("""\b(2160|1440|1080|720|480|360)p\b""", RegexOption.IGNORE_CASE)
        private val AVC = Regex("^(h264|avc)", RegexOption.IGNORE_CASE)
        private val HEVC = Regex("^(h265|hevc)", RegexOption.IGNORE_CASE)
        private val EXTINF = Regex("""#EXTINF:([\d.]+)""")
        private val TOKEN = Regex("""\{([^{}]*)\}""")
        private val RSC = Regex("""self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)""")

        /** Body size rule per request: cut (bytes) or refuse (text over the cap). */
        internal class Limit(val max: Int, val cut: Boolean)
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
            for (m in RSC.findAll(html)) {
                val s = runCatching { (Json.parseToJsonElement(m.groupValues[1]) as? JsonPrimitive)?.takeIf { it.isString }?.content }.getOrNull() ?: continue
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
