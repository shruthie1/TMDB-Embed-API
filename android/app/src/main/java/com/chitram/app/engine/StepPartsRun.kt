package com.chitram.app.engine

import com.chitram.app.data.SubtitleRef
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.fetch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * Runs a source whose rows are built from its answer without a read ([StepParts.runs]): the
 * step-part keys of Node steps/1asks.js (askEach.plain/query, readInTurn, noRowsError,
 * hosts.pairs, hosts.walk failStatus/goneCheck, throttle.challenge) and steps/4rows.js
 * (fields.files, pick.dropCodecs, fields.subtitles, fields.rowText, media.containerProbe,
 * media.route.inlinePlaylist, playback, finish.subtitles). No server names here.
 *
 * Order of asks: the first listed ask walks every host; its 2xx answer names the answering host.
 * When it is not here, the rest are asked together on that host and read in list order; the first
 * here answer gives the rows. A later ask that fails is skipped. With noRowsError 'firstSource'
 * only the first ask's failure is the run's failure.
 */
class StepPartsRun(client: OkHttpClient, private val deps: EngineDeps) {
    /** The engine guard (https, public address); media reads cut at the bound, not refused. */
    private val base = JsonSourceEngine.guarded(client, cutBodies = true)
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    private class Host(val origin: String, val front: String?)
    /** One ask: its list word (null for the plain ask), its name and its query text. */
    private class Ask(val word: String?, val name: String, val query: String)
    private class Answer(val ask: Ask, val host: Host, val root: JsonElement)
    private class HostFail(val status: Int?, message: String, val notHere: Boolean = false) : Exception(message)
    private class Shape(message: String) : Exception(message)

    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun text(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { v !is JsonNull }?.content?.takeIf { it.isNotBlank() }
    private fun firstText(o: JsonElement?, spec: JsonElement?): String? = when (spec) {
        is JsonArray -> spec.firstNotNullOfOrNull { p -> str(p)?.let { text(Grammar.at(o, it)) } }
        else -> str(spec)?.let { text(Grammar.at(o, it)) }
    }
    private fun log(m: String) = runCatching { android.util.Log.i("Chitram", m) }

    suspend fun resolve(rec: EngineRecord, t: EngineTitle): EngineResult {
        val tag = "[engine ${rec.id}]"
        return try {
            withTimeoutOrNull(rec.limits.budgetMs) { run(rec, t, tag) } ?: EngineResult.Failed(null, false, null, "${rec.label} budget ${rec.limits.budgetMs}ms spent")
        } catch (e: CancellationException) { throw e } catch (e: Shape) {
            EngineResult.Failed(null, false, null, "${rec.label} answer shape changed: ${e.message}")
        } catch (e: HostFail) {
            if (e.notHere) EngineResult.NotListed(e.message) else EngineResult.Failed(e.status, false, null, "${rec.label} ${e.message}", e)
        } catch (e: Exception) {
            EngineResult.Failed(null, false, null, "${rec.label} ${e.message ?: e.javaClass.simpleName}", e)
        }
    }

    private suspend fun run(rec: EngineRecord, t: EngineTitle, tag: String): EngineResult = coroutineScope {
        val src = rec.source
        val listed = hostsOf(rec)
        // The listed host that gave rows before (GoodHosts, also over an app start) goes first, as on every engine path.
        val hosts = GoodHosts.firstOf(rec.id, listed.map { it.origin })?.let { g -> listed.filter { it.origin == g } + listed.filter { it.origin != g } } ?: listed
        val asks = asksOf(src)
        val stepMs = rec.limits.stepTimeoutMs
        val http = base.newBuilder().callTimeout(stepMs, TimeUnit.MILLISECONDS).build()
        val firstStops = obj(src["sources"])?.get("firstErrorStops") == JsonPrimitive(true) ||
            str(obj(src["sources"])?.get("noRowsError")) == "firstSource"

        // The first ask walks every host (hosts.walk failStatus / goneCheck on a full failure).
        val first = asks.first()
        val errors = ArrayList<HostFail>()
        var answer: Answer? = null
        for (h in hosts) {
            try { answer = Answer(first, h, ask(http, rec, t, first, h)); break } catch (e: HostFail) {
                errors += e
                log("$tag ${h.origin} ${first.name} failed for ${t.tmdbId}: ${e.message}")
            }
        }
        if (answer == null) throw walkFailed(rec, http, hosts, errors, firstStops)
        var chosen: Answer = answer
        if (notHere(src, chosen.root) && asks.size > 1) {
            val on = chosen.host
            val rest: List<Pair<Ask, Deferred<Result<JsonElement>>>> = asks.drop(1).map { a ->
                a to async { try { Result.success(ask(http, rec, t, a, on)) } catch (e: CancellationException) { throw e } catch (e: Exception) { Result.failure(e) } }
            }
            // readInTurn: read in list order; the first here answer wins.
            for ((a, job) in rest) {
                val r = job.await()
                val e = r.exceptionOrNull()
                if (e != null) { log("$tag ${on.origin} ${a.name} failed for ${t.tmdbId}: ${e.message}"); continue }
                chosen = Answer(a, on, r.getOrThrow())
                if (!notHere(src, chosen.root)) break
            }
            rest.forEach { it.second.cancel() }
        }
        if (notHere(src, chosen.root)) {
            log("$tag not listed ${t.type}:${t.tmdbId}: not here")
            return@coroutineScope EngineResult.NotListed("not here")
        }
        val rows = rowsOf(rec, t, chosen, http, tag)
        // The host that gave rows (a listed host: hosts.pairs or hosts.walk) for the heal hint (GoodHosts).
        if (rows.isNotEmpty()) GoodHosts.remember(rec.id, chosen.host.origin, listed.firstOrNull()?.origin, GoodHosts.How.LISTED)
        EngineResult.Rows(rows, "address", rows.map { rec.label }, rec.group ?: rec.label)
    }

    // ---- asks and hosts (part A) -----------------------------------------------------------

    /** hosts.pairs (from the served config field when it lists usable pairs), then hosts.walk; else base alone. */
    private fun hostsOf(rec: EngineRecord): List<Host> {
        val h = obj(rec.source["hosts"])
        val pairs = obj(h?.get("pairs"))
        val bare = Regex("^https://[A-Za-z0-9.-]+(:\\d{1,5})?$")
        val listed: List<Host> = pairs?.let { p ->
            val fc = obj(p["fromConfig"])
            val fromConfig = fc?.let { c ->
                (rec.config?.get(str(c["field"]) ?: "") as? JsonArray).orEmpty().mapNotNull { e ->
                    val o = obj(e) ?: return@mapNotNull null
                    val host = str(o[str(c["host"]) ?: ""])?.trimEnd('/')
                    val front = str(o[str(c["front"]) ?: ""])?.trimEnd('/')
                    if (host != null && front != null && bare.matches(host) && bare.matches(front)) Host(host, front) else null
                }
            }.orEmpty()
            fromConfig.ifEmpty { (p["list"] as? JsonArray).orEmpty().mapNotNull { e -> obj(e)?.let { Host(str(it["host"])!!.trimEnd('/'), str(it["front"])!!.trimEnd('/')) } } }
        }.orEmpty()
        val frontFor: (String) -> String? = { o -> listed.firstOrNull { it.origin == o }?.front ?: listed.firstOrNull()?.front }
        val out = ArrayList<Host>()
        if (listed.isEmpty()) str(rec.source["base"])?.trimEnd('/')?.let { out += Host(it, null) }
        out += listed
        for (w in (obj(h?.get("walk"))?.get("list") as? JsonArray).orEmpty()) {
            val o = str(w)?.trimEnd('/') ?: continue
            if (out.none { it.origin == o }) out += Host(o, frontFor(o))
        }
        return out
    }

    /** askEach.list with the plain ask in place, each with its query text (Node asksPlan.valuesFor). */
    private fun asksOf(src: JsonObject): List<Ask> {
        val a = obj(obj(src["sources"])?.get("askEach")) ?: return listOf(Ask(null, "default", ""))
        val asName = str(a["as"]).orEmpty()
        val q = obj(a["query"])
        val extra = obj(q?.get("extra"))
        val words = (a["list"] as? JsonArray).orEmpty().mapNotNull { str(it) }
        val listed = words.map { w ->
            val each = str(q?.get("each"))
            Ask(w, w, if (each == null) "" else each.split("{v.$asName}").joinToString(Grammar.encodeURIComponent(w)) + (str(extra?.get(w)) ?: ""))
        }
        val plain = obj(a["plain"]) ?: return listed
        val p = Ask(null, StepParts.plainLabel(plain), "")
        return if (str(plain["at"]) == "first") listOf(p) + listed else listed + p
    }

    private fun lookup(rec: EngineRecord, t: EngineTitle, a: Ask, h: Host): (String) -> String? {
        val asName = str(obj(obj(rec.source["sources"])?.get("askEach"))?.get("as"))
        return { n ->
            when (n) {
                "base" -> h.origin
                "tmdb" -> t.tmdbId.toString()
                "season" -> t.season.coerceAtLeast(1).toString()
                "episode" -> t.episode.coerceAtLeast(1).toString()
                "v.front" -> h.front
                "v.query" -> a.query
                else -> if (asName != null && n == "v.$asName") a.word else null
            }
        }
    }

    /** Fills a request address: {v.<name>?} is query text a step part gives, blank = nothing, filled raw. */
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

    private fun headersOf(set: JsonElement?, look: (String) -> String?): Map<String, String> =
        obj(set).orEmpty().mapNotNull { (k, v) -> str(v)?.let { k to Grammar.fillTemplate(it, "raw", look) } }.toMap()

    /** One ask on one host: the answer's JSON, or [HostFail] (a status, a challenge page, a broken answer). */
    private suspend fun ask(http: OkHttpClient, rec: EngineRecord, t: EngineTitle, a: Ask, h: Host): JsonElement {
        val step = (rec.source["requests"] as JsonArray)[0] as JsonObject
        val look = lookup(rec, t, a, h)
        val u = step["url"].let { if (it is JsonObject) str(it[if (t.type == "tv") "tv" else "movie"]) else str(it) } ?: throw HostFail(null, "no address for ${t.type}")
        val url = address(u, look)
        val b = Request.Builder().url(url)
        headersOf(step["headers"], look).forEach { (k, v) -> b.header(k, v) }
        val r = try { http.fetch(b.build()) } catch (e: CancellationException) { throw e } catch (e: Exception) { throw HostFail(null, e.message ?: e.javaClass.simpleName) }
        challenged(rec.source, r.code, r.body, r.headers)?.let { throw HostFail(r.code, "blocked: $it") }
        val statuses = obj(rec.source["statuses"])
        if ((statuses?.get("notListed") as? JsonArray)?.any { (it as? JsonPrimitive)?.content == r.code.toString() } == true) throw HostFail(r.code, "not here (HTTP ${r.code})", notHere = true)
        if (!r.ok) throw HostFail(r.code, "HTTP ${r.code} from ${h.origin}")
        return try { json.parseToJsonElement(r.body) } catch (e: Exception) { throw HostFail(r.code, "not JSON") }
    }

    /** throttle.challenge: a reply that is not JSON and names the challenge (header or pattern) is blocked. */
    private fun challenged(src: JsonObject, status: Int, body: String, headers: okhttp3.Headers): String? {
        val c = obj(obj(src["throttle"])?.get("challenge")) ?: return null
        if (runCatching { json.parseToJsonElement(body) }.isSuccess) return null
        val header = str(c["header"])
        if (header != null && headers[header] != null) return header
        val p = str(c["pattern"]) ?: return null
        return if (Grammar.patternFinds("(?i)$p", body.take(16_384))) header ?: "challenge page" else null
    }

    /** All hosts failed: the error to report (failStatus 'rank': 403 over 429 over one shared status; goneCheck 410). */
    private suspend fun walkFailed(rec: EngineRecord, http: OkHttpClient, hosts: List<Host>, errors: List<HostFail>, firstStops: Boolean): Exception {
        val walk = obj(obj(rec.source["hosts"])?.get("walk"))
        if (errors.isNotEmpty() && errors.all { it.notHere }) return HostFail(errors.first().status, "not here on any host", notHere = true)
        val st = errors.map { it.status }
        val status = if (str(walk?.get("failStatus")) == "rank") when {
            403 in st -> 403
            429 in st -> 429
            st.isNotEmpty() && st.all { it != null && it == st[0] } -> st[0]
            else -> null
        } else errors.lastOrNull()?.status
        var why = "every host failed: ${errors.joinToString("; ") { it.message.orEmpty() }}".take(300)
        if ((walk?.get("goneCheck") as? JsonPrimitive)?.content == "410" && status == 410) {
            val gone = coroutineScope {
                hosts.map { h -> async { try { http.newBuilder().callTimeout(4_000, TimeUnit.MILLISECONDS).build().fetch(Request.Builder().url("${h.origin}/").build()).code == 410 } catch (e: CancellationException) { throw e } catch (e: Exception) { false } } }.map { it.await() }
            }
            if (gone.isNotEmpty() && gone.all { it }) why = "every host and its root are gone (410)"
        }
        if (!firstStops) log("[engine ${rec.id}] $why")
        return HostFail(status, why)
    }

    private fun notHere(src: JsonObject, root: JsonElement): Boolean {
        val nh = obj(obj(src["pick"])?.get("notHereWhen")) ?: return false
        val path = str(nh["path"]) ?: return false
        val unless = (nh["unlessAny"] as? JsonArray).orEmpty().mapNotNull { str(it) }
        return Grammar.at(root, path) is JsonNull && unless.all { text(Grammar.at(root, it)) == null }
    }

    // ---- rows (part B) ---------------------------------------------------------------------

    private suspend fun rowsOf(rec: EngineRecord, t: EngineTitle, a: Answer, http: OkHttpClient, tag: String): List<Resolved> = coroutineScope {
        val src = rec.source
        val fields = obj(src["fields"])!!
        val files = obj(fields["files"])!!
        val item = a.root
        val look = lookup(rec, t, a.ask, a.host)
        val sourceUrl = firstText(item, fields["url"]) ?: throw Shape("no ${str(fields["url"]) ?: "url"} in a here answer")

        // Subtitles: the answer's own, joined by the subtitle request on the answering host (no file twice), asked now.
        // The rows wait for it at most finish.subtitles.waitMs once they are built; with onlyWhenNone and an answer
        // that has its own, they do not wait at all: a list already in joins now, a later one joins late (keepLate).
        // Twin of the server's steps/4rows.js askSubtitles { late } and jsonSourceFind.subtitlesFinish.
        val own = subtitlesOf(Grammar.at(item, str(obj(fields["subtitles"])?.get("path")) ?: "subtitles"), obj(fields["subtitles"])?.get("url"),
            obj(fields["subtitles"])?.get("lang"), str(obj(fields["subtitles"])?.get("idPrefix")) ?: rec.id)
        val fin = obj(obj(src["finish"])?.get("subtitles"))
        val subReq = obj(obj(src["subtitles"])?.get("request"))
        // finish.subtitles.keepLate (rev-app recheck 6): the ask runs outside this title's scope, so the rows
        // still return at waitMs, and a late answer reaches the rows through LateSubtitles.
        val keepLate = fin?.get("keepLate") == JsonPrimitive(true)
        val noWait = own.isNotEmpty() && fin?.get("onlyWhenNone") == JsonPrimitive(true)
        val asked: Deferred<List<SubtitleRef>>? = if (subReq != null)
            (if (keepLate) LateSubtitles.scope else this).async {
                try { subtitleRequest(http, src, subReq, t, look) } catch (e: CancellationException) { throw e } catch (e: Exception) { log("$tag subtitles failed: ${e.message}"); emptyList() }
            } else null

        val playback = headersOf(obj(src["playback"])?.get("headers"), look)
        val entries = (Grammar.at(item, str(files["path"])!!) as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
        val listed = entries.isNotEmpty()
        val drop = obj(obj(src["pick"])?.get("dropCodecs"))
        val dropCodecs = (drop?.get("codecs") as? JsonArray).orEmpty().mapNotNull { str(it) }.toSet()
        val urlPath = str(files["url"])!!
        val qualityPath = str(files["quality"])
        val codecPath = str(files["codec"])
        val withUrl = entries.filter { text(Grammar.at(it, urlPath)) != null }
        val kept = withUrl.filter { e -> drop == null || text(Grammar.at(e, str(drop["path"]) ?: codecPath ?: "codec")) !in dropCodecs }
        if (withUrl.size != kept.size) log("$tag dropped ${withUrl.size - kept.size} file(s) by codec")

        // media.route.inlinePlaylist: the answer's own playlist text, served on the device, when no files are listed.
        val route = obj(obj(obj(src["media"])?.get("route"))?.get("inlinePlaylist"))
        val inline = route?.let { r -> str(r["path"])?.let { p -> (Grammar.at(item, p) as? JsonPrimitive)?.takeIf { it.isString }?.content } }?.takeIf { !listed }
        val inlineUrl = inline?.let { InlinePlaylists.urlFor(rec.id, t, a.ask.word ?: a.ask.name, str(route["names"])!!, it) }
        if (inline != null && inlineUrl == null) log("$tag inline playlist not usable for ${t.type}:${t.tmdbId} (${a.ask.name}); playing the stated url")
        val height = str(files["height"])?.let { (Grammar.at(item, it) as? JsonPrimitive)?.content?.toDoubleOrNull() }
        val variants: List<Pair<String, String>> = (if (listed) kept.map { e -> text(Grammar.at(e, urlPath))!! to (qualityPath?.let { text(Grammar.at(e, it)) } ?: "Auto") }
            else listOf((inlineUrl ?: sourceUrl) to if (inline != null) tierOf(height) ?: "Auto" else str(files["qualityDefault"]) ?: "Auto"))
            .ifEmpty { if (drop != null && str(drop["allDroppedRow"]) == "sourceUrl") listOf(sourceUrl to "Auto") else emptyList() }
        if (variants.isEmpty()) throw Shape("no file url")

        val probe = obj(obj(src["media"])?.get("containerProbe"))
        val container = if (probe == null) "hls" else probeContainer(variants.first().first, playback,
            if (listed) str(probe["fallbackWhenListed"]) ?: str(probe["fallback"])!! else str(probe["fallback"])!!, (probe["timeoutMs"] as JsonPrimitive).content.toLong())
        val rowText = obj(fields["rowText"])
        val linkLabel = str(rowText?.get("labelPath"))?.let { text(Grammar.at(item, it)) }
        val label = str(rowText?.get("title"))?.let { tt ->
            Regex("\\{linkLabel(?:\\|([^{}|]*))?\\}").replace(tt) { m -> linkLabel ?: m.groupValues[1] }
        } ?: rec.label
        log("$tag got ${variants.size} stream(s) for ${t.tmdbId} ($label, $container, ${a.host.origin})")
        val waitMs = (fin?.get("waitMs") as? JsonPrimitive)?.content?.toLongOrNull() ?: 0L
        val inTime = asked?.let { if (noWait) it.takeIf { d -> d.isCompleted }?.await() else withTimeoutOrNull(waitMs) { it.await() } }
        val subtitles = inTime?.let { LateSubtitles.joined(own, it) } ?: own
        if (keepLate && asked != null && inTime == null) {
            val urls = variants.map { it.first }
            log("$tag ${t.tmdbId} subtitles: not answered within ${if (noWait) 0 else waitMs} ms; kept for the rows when they land")
            LateSubtitles.scope.launch { LateSubtitles.landed(urls, asked.await()) }
        } else asked?.cancel()
        variants.mapIndexed { i, (url, quality) ->
            Resolved(provider = rec.id, label = label, url = url, headers = playback, segmentToken = null, audio = emptyList(), levels = emptyList(),
                codecs = null, key = "${rec.id}-$i-$quality", subtitles = subtitles, languages = emptyList(), progressive = container != "hls", quality = quality)
        }
    }

    private fun subtitlesOf(list: JsonElement?, urlSpec: JsonElement?, labelSpec: JsonElement?, prefix: String): List<SubtitleRef> =
        (list as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
            .mapNotNull { s -> firstText(s, urlSpec ?: JsonArray(listOf(JsonPrimitive("url"))))?.let { it to s } }
            .mapIndexed { i, (url, s) -> SubtitleRef(url, firstText(s, labelSpec ?: JsonArray(listOf(JsonPrimitive("label")))) ?: "Subtitle ${i + 1}", "$prefix-$i") }

    /** subtitles.request on the answering host; rootList: the answer is the list; asListed: every entry as written. */
    private suspend fun subtitleRequest(http: OkHttpClient, src: JsonObject, req: JsonObject, t: EngineTitle, look: (String) -> String?): List<SubtitleRef> {
        val s = obj(src["subtitles"])!!
        val u = req["url"].let { if (it is JsonObject) str(it[if (t.type == "tv") "tv" else "movie"]) else str(it) } ?: return emptyList()
        val b = Request.Builder().url(Grammar.fillTemplate(u, "url", look))
        headersOf(req["headers"], look).forEach { (k, v) -> b.header(k, v) }
        val r = http.fetch(b.build())
        if (!r.ok) throw java.io.IOException("HTTP ${r.code}")
        val root = json.parseToJsonElement(r.body)
        val list = if (s["rootList"] == JsonPrimitive(true)) root else Grammar.at(root, str(s["list"]) ?: "")
        return subtitlesOf(list, s["url"], s["label"], str(s["idPrefix"]) ?: "sub")
    }

    /** "hls", "mp4" or "mkv": by extension, else 16 bytes from the host, else [fallback]. */
    private suspend fun probeContainer(url: String, headers: Map<String, String>, fallback: String, timeoutMs: Long): String {
        if (Regex("""\.m3u8(\?|$)""", RegexOption.IGNORE_CASE).containsMatchIn(url)) return "hls"
        if (Regex("""\.(mp4|mkv)(\?|$)""", RegexOption.IGNORE_CASE).containsMatchIn(url)) return "mp4"
        try {
            val b = Request.Builder().url(url).header("Range", "bytes=0-15")
            headers.forEach { (k, v) -> b.header(k, v) }
            val r = base.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build().fetch(b.build(), asBytes = true)
            val type = (r.headers["Content-Type"] ?: "").lowercase()
            val head = (r.bytes ?: ByteArray(0)).let { it.copyOf(minOf(16, it.size)) }
            val text = String(head, Charsets.ISO_8859_1)
            if (text.startsWith("#EXTM3U") || "mpegurl" in type) return "hls"
            if ((text.length >= 8 && text.substring(4, 8) == "ftyp") || "video/mp4" in type) return "mp4"
            if ("matroska" in type || "x-mkv" in type) return "mkv"
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            log("container probe failed: ${e.message}; assuming $fallback")
        }
        return fallback
    }

    private val tiers = listOf(2160, 1440, 1080, 720, 480, 360, 240)
    /** Nearest tier (the server's heightToTier). */
    private fun tierOf(height: Double?): String? = height?.takeIf { it > 0 }?.let { h -> "${tiers.minByOrNull { kotlin.math.abs(it - h) }}p" }
}
