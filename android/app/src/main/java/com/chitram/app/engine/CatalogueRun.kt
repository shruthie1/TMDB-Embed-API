package com.chitram.app.engine

import com.chitram.app.data.Level
import com.chitram.app.data.SubtitleRef
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.FilmIdentity
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.TitleMatch
import com.chitram.app.resolve.TmdbNames
import com.chitram.app.resolve.fetch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * The title facts a catalogue source searches by (Node api.titleDetails): the title, its year,
 * other spellings the catalogue may list it under ([alternates], e.g. the original title), our
 * film's facts for a same-title tie ([want], films only) and, asked only when the title finds
 * no row, its TMDB names ([names]: TMDB's title and its other names).
 */
class TitleFacts(
    val title: String,
    val year: Int?,
    val alternates: List<String> = emptyList(),
    val want: FilmIdentity.Want? = null,
    val names: (suspend () -> TmdbNames?)? = null,
)

/**
 * Runs a catalogue source ([CatalogueParts.runs]) on the device. The order (Node steps 1asks.js,
 * 2catalogue.js, 3proof.js, 4rows.js; the app's compiled catalogue resolver did the same):
 * 1. session: one request per title on the first host that answers (config seed hosts, then
 *    source.base; a cross-origin redirect is a move to follow). Its value opens every answer
 *    (decode body hook, key part from one config field).
 * 2. find: the search step in every spelling of the title until a row names it; then the title's
 *    TMDB name and other names (films, each must prove itself on runtime or language); several
 *    equal rows are scored on their details (pageProof.tieBreak).
 * 3. the details step: a series follows its season entry to that season's item; the episode by
 *    number (films: the first). Its language items (askEach.listPath).
 * 4. the ask step once per language item and resolution (askEach.times), all at once, until the
 *    budget ends (sources.untilDeadline). No rows: once more without the item field
 *    (fallbackWithout), named by the default item's language.
 * 5. rows: gated answers dropped (pick.gated); every file of an answer (fields.files); one row per
 *    file (pick.sameFile) naming every language item that gave it (languages.fromItems; a label
 *    that is no language names nothing); the answer's subtitles; playback headers.
 * Values never logged: the session value, the key part, private fields. No server names here.
 */
class CatalogueRun(client: OkHttpClient, private val deps: EngineDeps) {
    /** Catalogue and title pages: read only through the engine guard (https, public address, bounded body). */
    private val base = JsonSourceEngine.guarded(client)
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    /** A failed ask: [status] when the host answered, else null. */
    private class AskFail(val status: Int?, message: String, val retryAfterMs: Long? = null) : Exception(message)
    /** One catalogue row: its id, title, year and countries. */
    private class Row(val id: String, val title: String, val year: Int?, val countries: List<String>)
    private class Track(val id: String?, val label: String?, val default: Boolean)
    /** One file an answer gave: the language item's label, url, quality and the answer's subtitles. */
    private class Hit(val label: String?, val url: String, val quality: String, val subtitles: List<SubtitleRef>)
    private class Ctx(val rec: EngineRecord, val t: EngineTitle, val tag: String, val http: OkHttpClient, var origin: String, val session: Map<String, String>, var keyPart: String)

    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun text(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { v !is JsonNull }?.contentOrNull?.takeIf { it.isNotEmpty() }
    private fun list(v: JsonElement?): List<JsonObject> = (v as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
    private fun firstText(o: JsonElement?, spec: JsonElement?): String? = when (spec) {
        is JsonArray -> spec.firstNotNullOfOrNull { p -> str(p)?.let { text(Grammar.at(o, it)) } }
        else -> str(spec)?.let { text(Grammar.at(o, it)) }
    }
    private fun num(o: JsonElement?, path: String?): Int? = (Grammar.at(o, path) as? JsonPrimitive)?.let { it.intOrNull ?: it.contentOrNull?.toIntOrNull() }
    private fun log(m: String) = runCatching { android.util.Log.i("Chitram", m) }

    suspend fun resolve(rec: EngineRecord, t: EngineTitle): EngineResult {
        val tag = "[engine ${rec.id}]"
        return try {
            (withTimeoutOrNull(rec.limits.budgetMs) { run(rec, t, tag) } ?: EngineResult.Failed(null, false, null, "${rec.label} budget ${rec.limits.budgetMs}ms spent"))
                .also { out -> if (out is EngineResult.Rows && out.rows.isNotEmpty()) rememberHost(rec) }
        } catch (e: CancellationException) { throw e } catch (e: AskFail) {
            EngineResult.Failed(e.status, e.status == 429, e.retryAfterMs, "${rec.label} ${e.message}", e)
        } catch (e: Exception) {
            EngineResult.Failed(null, false, null, "${rec.label} ${e.message ?: e.javaClass.simpleName}", e)
        }
    }

    private suspend fun run(rec: EngineRecord, t: EngineTitle, tag: String): EngineResult {
        val src = rec.source
        val started = System.nanoTime()
        val series = t.type == "tv"
        val facts = try { deps.titleFacts(t.type, t.tmdbId) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        val title = facts?.title?.trim().orEmpty()
        if (facts == null || title.isEmpty()) return notListed(tag, t, "no title")
        val http = base.newBuilder().callTimeout(rec.limits.stepTimeoutMs, TimeUnit.MILLISECONDS)
            // Rev-app recheck 3: first, before any other interceptor, and on each redirect hop.
            .apply { interceptors().add(0, EngineSecrets.privateGuard(rec)) }.addNetworkInterceptor(EngineSecrets.privateGuard(rec)).build()
        val ctx = session(rec, t, tag, http)
        val find = obj(src["find"])!!
        val ts = obj(find["titleSearch"])!!
        val cat = obj(ts["catalogue"])!!
        val tie = obj(obj(src["pageProof"])?.get("tieBreak"))
        val tieOn = tie != null && !(series && tie["movieOnly"] == JsonPrimitive(true))
        val other = obj(ts["otherNames"])
        val otherOn = other != null && !(series && other["movieOnly"] == JsonPrimitive(true))
        val unwrapName = str(cat["unwrap"])
        val yearPath = str(cat["yearPath"])
        val idPaths = (cat["idPaths"] as JsonArray).mapNotNull { str(it) }
        val countriesPath = str(tie?.get("countriesPath"))
        val searchStep = str(ts["step"])!!
        val detailsStep = str(cat["details"])!!

        fun unwrap(v: JsonElement?): JsonElement? = if (unwrapName != null && obj(v)?.get(unwrapName) is JsonObject) obj(v)!![unwrapName] else v
        fun rowsOf(root: JsonElement): List<Row> = list(Grammar.at(unwrap(root), str(ts["list"]))).mapNotNull { o ->
            val id = idPaths.firstNotNullOfOrNull { text(Grammar.at(o, it)) } ?: return@mapNotNull null
            Row(id, text(Grammar.at(o, str(ts["title"]))) ?: text(o["name"]) ?: "", yearPath?.let { CatalogueParts.publishYear(text(Grammar.at(o, it))) },
                (Grammar.at(o, countriesPath) as? JsonArray).orEmpty().mapNotNull { text(it)?.trim()?.takeIf(String::isNotEmpty) })
        }
        suspend fun search(word: String): List<Row> {
            val q = "&" + str(cat["keyword"])!! + "=" + java.net.URLEncoder.encode(word, "UTF-8").replace("*", "%2A")
            return rowsOf(ask(ctx, searchStep, mapOf(str(cat["keyword"])!! to q)))
        }
        suspend fun details(id: String): Pair<JsonElement, JsonObject> {
            val raw = ask(ctx, detailsStep, mapOf("item" to id))
            return raw to (unwrap(raw) as? JsonObject ?: JsonObject(emptyMap()))
        }

        // Find: every spelling until a row names the title (year guard for films only).
        val guardYear = if (series) null else facts.year
        var rows: List<Row> = emptyList()
        var matches: List<Row> = emptyList()
        val asked = HashSet<String>()
        suspend fun byTitle(name: String) {
            for (kw in TitleMatch.spellings(name, facts.year)) {
                if (!asked.add(kw)) continue
                val got = search(kw)
                if (got.isEmpty()) { log("$tag no search results for \"$kw\""); continue }
                rows = got
                matches = TitleMatch.findAll(got, name, facts.alternates, guardYear, { it.year }) { it.title }
                if (matches.isNotEmpty()) break
            }
        }
        byTitle(title)
        var match = matches.firstOrNull()
        var chosen: Pair<Row, Pair<JsonElement, JsonObject>>? = null
        suspend fun pickSameTitle(cands0: List<Row>, want: FilmIdentity.Want, requireEvidence: Boolean): Pair<Row, Pair<JsonElement, JsonObject>>? {
            val cands = cands0.take(tie!!["max"].let { (it as JsonPrimitive).content.toInt() })
            var failed: Exception? = null
            val got = coroutineScope {
                cands.map { r -> async { try { details(r.id) } catch (e: CancellationException) { throw e } catch (e: Exception) { failed = e; null } } }.awaitAll()
            }
            if (requireEvidence && got.all { it == null }) throw failed ?: AskFail(null, "no details answered")
            if (got.all { it == null }) return null.also { log("$tag same-title \"${cands[0].title}\": no details answered, kept catalogue order") }
            val facts2 = cands.mapIndexed { i, r ->
                val d = got[i]?.second
                val countries = (Grammar.at(d, countriesPath) as? JsonArray)?.mapNotNull { text(it)?.trim()?.takeIf(String::isNotEmpty) }?.takeIf { it.isNotEmpty() } ?: r.countries
                FilmIdentity.Candidate((Grammar.at(d, str(tie["durationPath"])) as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull(), countries, d?.let { text(Grammar.at(it, str(tie["languagePath"]))) })
            }
            val pick = FilmIdentity.pick(facts2, want)
            val i = if (pick.tie) 0 else pick.best
            if (requireEvidence && !(pick.scores[i].score >= 1 && pick.scores[i].why.any { it == "runtime" || it == "language" })) {
                failed?.let { throw it }
                return null
            }
            log("$tag same-title \"${cands[0].title}\": ${if (pick.tie) "tie, kept catalogue order" else "picked ${cands[i].id}"}")
            return cands[i] to (got[i] ?: details(cands[i].id))
        }
        if (match == null && facts.names != null) {
            val n = try { facts.names.invoke() } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            val main = n?.title?.trim().orEmpty()
            if (main.isNotEmpty() && TitleMatch.normalize(main) != TitleMatch.normalize(title)) {
                matches = TitleMatch.findAll(rows, main, facts.alternates, guardYear, { it.year }) { it.title }
                match = matches.firstOrNull()
                if (match == null) { byTitle(main); match = matches.firstOrNull() }
            }
            if (match == null && otherOn && !n?.others.isNullOrEmpty()) {
                val hit = otherNames(n!!.others, facts.year) { name -> search(name) }
                if (hit != null) {
                    val want = facts.want
                    chosen = (if (tieOn && want != null) pickSameTitle(hit.second, want, requireEvidence = true) else null)
                        ?: return notListed(tag, t, "other name \"${hit.first}\" matched, but no runtime or language evidence")
                    match = chosen.first
                    matches = listOf(chosen.first)
                }
            }
        }
        if (rows.isEmpty() && match == null) return notListed(tag, t, "no search results for \"$title\"")
        if (match == null) return notListed(tag, t, "no confident match for \"$title\" (saw: ${rows.take(6).joinToString(" | ") { it.title }})")
        val picked = chosen ?: if (tieOn && facts.want != null && matches.size > 1) pickSameTitle(matches, facts.want, requireEvidence = false) else null
        if (picked != null) match = picked.first
        var (raw, item) = picked?.second ?: details(match.id)
        var activeId = match.id

        // Season and episode (find.seasonAsItem).
        val sa = obj(find["seasonAsItem"])!!
        val e = obj(sa["episodes"])!!
        if (series) {
            val seasons = list(Grammar.at(item, str(sa["list"])))
            val entry = seasons.firstOrNull { num(it, str(sa["number"])) == t.season.coerceAtLeast(1) }
            if (seasons.isNotEmpty() && entry == null) return notListed(tag, t, "season ${t.season} not listed")
            val sid = entry?.let { text(Grammar.at(it, str(sa["itemField"]))) }
            if (sid != null && sid != match.id) { val d = details(sid); raw = d.first; item = d.second; activeId = sid }
        }
        val episodes = list(Grammar.at(item, str(e["list"])))
        val ep = if (series) episodes.firstOrNull { num(it, str(e["number"])) == t.episode.coerceAtLeast(1) } else episodes.firstOrNull()
        val episodeId = ep?.let { text(Grammar.at(it, str(e["id"]))) } ?: return notListed(tag, t, "no episode ${t.season}/${t.episode}")

        // Language items (askEach.listPath) and the asks.
        val sv = obj(src["sources"])!!
        val ae = obj(sv["askEach"])!!
        val lp = obj(ae["listPath"])!!
        val values = mapOf("item" to activeId, "episode" to episodeId)
        val lang = obj(obj(src["languages"])?.get("fromItems"))
        val itemsRoot = if (unwrapName != null) JsonObject(mapOf(unwrapName to item)) else item
        val tracks = list(listAt(itemsRoot, str(lp["path"])!!, values)).map { o ->
            Track(firstText(o, lp["idPath"]), firstText(o, lp["label"]), str(lang?.get("defaultFlag"))?.let { (Grammar.at(o, it) as? JsonPrimitive)?.booleanOrNull } == true)
        }
        val asName = str(ae["as"])!!
        val times = obj(ae["times"])!!
        val timesAs = str(times["as"])!!
        val resList = (times["list"] as JsonArray).mapNotNull { str(it) }
        val askStep = str(ae["fromStep"])!!
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val errors = java.util.concurrent.CopyOnWriteArrayList<String>()
        val gates = java.util.concurrent.CopyOnWriteArrayList<String>()
        val deadline = started + rec.limits.budgetMs * 1_000_000L - CUT_MARGIN_MS * 1_000_000L
        val untilDeadline = sv["untilDeadline"] == JsonPrimitive(true)
        suspend fun hits(trackId: String?, label: String?, res: String): List<Hit> {
            return try {
                val v = values + (timesAs to res) + (if (trackId != null) mapOf(asName to trackId) else emptyMap())
                filesOf(rec, ask(ctx, askStep, v, without = if (trackId == null) str(obj(ae["fallbackWithout"])?.get("field")) else null), label, res, gates)
            } catch (x: CancellationException) { throw x } catch (x: Exception) {
                // An ask cut at the deadline fails with the cancelled call's own error: counted once, as "cut".
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                errors += (x.message ?: x.javaClass.simpleName)
                emptyList()
            }
        }
        suspend fun askAll(jobs: List<Pair<String?, String?>>): List<Hit> = coroutineScope {
            val all = jobs.flatMap { (id, label) -> resList.map { res -> async { hits(id, label, res) } } }
            // Every ask counts as a call when made, so one cut before it started still counts once.
            calls.addAndGet(all.size)
            if (!untilDeadline) return@coroutineScope all.awaitAll().flatten()
            // sources.untilDeadline: answers until the budget ends; an ask still out then is cut.
            val left = ((deadline - System.nanoTime()) / 1_000_000).coerceAtLeast(1)
            val done = withTimeoutOrNull(left) { all.awaitAll() }
            if (done != null) return@coroutineScope done.flatten()
            val got = all.map { d -> if (d.isCompleted) d.await() else { d.cancel(); errors += "cut at the deadline"; emptyList() } }
            got.flatten()
        }
        var hits = askAll(tracks.filter { it.id != null }.map { it.id to it.label })
        val fw = obj(ae["fallbackWithout"])
        if (hits.isEmpty() && fw != null) {
            // One shared file: named by the default item's language only, never the others.
            val label = (tracks.firstOrNull { it.default } ?: tracks.firstOrNull())?.label
            hits = askAll(listOf(null to label))
        }
        if (hits.isEmpty() && errors.isNotEmpty() && errors.size == calls.get())
            throw AskFail(null, "every ${askStep} call failed (${errors.size}): ${errors.distinct().take(3).joinToString("; ")}")
        if (errors.isNotEmpty()) log("$tag ${errors.size} of ${calls.get()} $askStep call(s) failed for ${t.type}:${t.tmdbId}")
        if (hits.isEmpty()) {
            val gated = obj(obj(src["pick"])?.get("gated"))
            val why = if (gated?.get("notListedWhenAll") == JsonPrimitive(true) && gates.isNotEmpty()) "every answer gated (${gates.distinct().joinToString(",")})" else "no playable file"
            return notListed(tag, t, why)
        }
        val rows2 = rowsOf(rec, hits, partial = errors.isNotEmpty())
        log("$tag got ${rows2.size} row(s) for ${t.type}:${t.tmdbId} from ${hits.size} file(s)")
        return EngineResult.Rows(rows2, "title", rows2.map { rec.label }, rec.group ?: rec.label)
    }

    private fun notListed(tag: String, t: EngineTitle, why: String): EngineResult {
        log("$tag not listed ${t.type}:${t.tmdbId}: $why")
        return EngineResult.NotListed(why)
    }

    // ---- session and asks (part A) -----------------------------------------------------------

    /** Hosts in order: the served seed field (heal.startHost.seedField), the record's own copy, then source.base. */
    private fun hostsOf(rec: EngineRecord): List<String> {
        val seed = str(obj(obj(rec.source["heal"])?.get("startHost"))?.get("seedField"))
        val bare = Regex("^https://[A-Za-z0-9.-]+(:\\d{1,5})?$")
        val served = seed?.let { f -> runCatching { deps.config(rec.id, f) }.getOrNull() ?: rec.config?.get(f) }
        val listed = when (served) { is JsonArray -> served.mapNotNull { str(it) }; is JsonPrimitive -> listOfNotNull(str(served)); else -> emptyList() }
        return (listed.map { it.trimEnd('/') } + listOfNotNull(str(rec.source["base"])?.trimEnd('/')))
            .filter { bare.matches(it) && RelayHosts.publicOrigin(it) == it }.distinct()
    }

    /** The session's host this run, once it answered (GoodHosts after rows). */
    @Volatile private var sessionOrigin: String? = null

    /** Rows came: the session's host is the good host (a listed one, or a redirect target from the first host: a move). */
    private fun rememberHost(rec: EngineRecord) {
        val o = sessionOrigin ?: return
        val list = hostsOf(rec)
        GoodHosts.remember(rec.id, o, list.firstOrNull(), if (o in list) GoodHosts.How.LISTED else GoodHosts.How.MOVED)
    }

    /** The session request on the first host that answers (the good host first); a cross-origin redirect is tried next (at most 2). */
    private suspend fun session(rec: EngineRecord, t: EngineTitle, tag: String, http: OkHttpClient): Ctx {
        val set = obj(obj(rec.source["session"])?.get("request"))!!
        val probe = http.newBuilder().followRedirects(false).followSslRedirects(false).build()
        val listed = hostsOf(rec)
        val queue = ArrayDeque(GoodHosts.firstOf(rec.id, listed)?.let { g -> listOf(g) + (listed - g) } ?: listed)
        val seen = queue.toMutableSet()
        var extra = 0
        var last: Exception = AskFail(null, "session: no host")
        while (queue.isNotEmpty()) {
            val origin = queue.removeFirst()
            val look: (String) -> String? = { n -> if (n == "base") origin else null }
            val url = Grammar.fillTemplate(str(set["url"])!!, "url", look)
            val b = Request.Builder().url(url)
            headersOf(set["headers"], look).forEach { (k, v) -> b.header(k, v) }
            try {
                val r = probe.fetch(b.build())
                if (r.code in 300..399) {
                    val moved = r.location()?.let { originOf(url, it) }
                    if (moved != null && moved != origin && seen.add(moved) && extra++ < 2) { queue.addFirst(moved); continue }
                    throw AskFail(r.code, "session redirect without a new host")
                }
                if (!r.ok) throw AskFail(r.code, "session HTTP ${r.code}", retryAfter(r.headers))
                val root = try { json.parseToJsonElement(r.body) } catch (e: Exception) { throw AskFail(null, "session answer is not JSON") }
                val okPath = str(set["okPath"])
                if (okPath != null && !sameValue(Grammar.at(root, okPath), set["okValue"])) throw AskFail(if (str(set["badAnswer"]) == "noStatus") null else 502, "session answer $okPath is not ${set["okValue"]}")
                val values = obj(set["value"])!!.mapNotNull { (k, p) -> text(Grammar.at(root, str(p)))?.let { k to it } }.toMap()
                val marker = obj(set["markerWithoutValue"])
                if (values.isEmpty() && marker != null && Grammar.patternFinds(str(marker["pattern"])!!, r.body))
                    throw AskFail(if (str(set["badAnswer"]) == "noStatus") null else (marker["status"] as JsonPrimitive).content.toInt(), "session marker without a value")
                if (values.isEmpty()) throw AskFail(null, "session gave no value")
                if (origin != queue.firstOrNull() && origin != hostsOf(rec).firstOrNull()) log("$tag using $origin")
                sessionOrigin = origin
                return Ctx(rec, t, tag, http, origin, values, keyPartOf(rec))
            } catch (e: CancellationException) { throw e } catch (e: AskFail) { last = e } catch (e: Exception) { last = AskFail(null, "session ${e.message ?: e.javaClass.simpleName}") }
            log("$tag session on $origin failed: ${last.message}")
        }
        throw last
    }

    private fun sameValue(a: JsonElement?, b: JsonElement?): Boolean {
        val x = a as? JsonPrimitive ?: return false
        val y = b as? JsonPrimitive ?: return false
        return if (x.isString || y.isString) x.isString == y.isString && x.content == y.content else x.content.toDoubleOrNull() == y.content.toDoubleOrNull()
    }

    /** decode.keyPart: the served config field, else the record's own config (never logged). */
    private fun keyPartOf(rec: EngineRecord): String {
        val field = str(obj(obj(rec.source["decode"])?.get("keyPart"))?.get("field")) ?: return ""
        return str(runCatching { deps.config(rec.id, field) }.getOrNull()) ?: str(rec.config?.get(field)) ?: ""
    }

    /** {config.<field>.<key>}: the served (else record) value when its rule accepts it, else the fallback. */
    private fun configValue(rec: EngineRecord, name: String): String? {
        val (field, key) = name.split('.').let { if (it.size == 2) it[0] to it[1] else return null }
        val spec = obj(obj(obj(rec.source["configFields"])?.get(field))?.get(key)) ?: return null
        val v = (runCatching { deps.config(rec.id, field) }.getOrNull() as? JsonObject ?: rec.config?.get(field) as? JsonObject)?.get(key)
        val s = str(v)
        return if (s != null && s.length <= 64 && Regex(str(spec["rule"])!!).matches(s)) s else str(spec["fallback"])
    }

    private fun headersOf(set: JsonElement?, look: (String) -> String?): Map<String, String> =
        obj(set).orEmpty().mapNotNull { (k, v) -> str(v)?.let { k to Grammar.fillTemplate(it, "raw", look) } }.toMap()

    /** One step: its answer opened by the decode hook (JSON). [without]: a body field left out. */
    private suspend fun ask(c: Ctx, name: String, values: Map<String, String>, without: String? = null): JsonElement {
        val rec = c.rec
        val step = (rec.source["requests"] as JsonArray).map { it as JsonObject }.first { str(it["name"]) == name }
        val look: (String) -> String? = { n ->
            when {
                n == "base" -> c.origin
                n.startsWith("config.") -> configValue(rec, n.removePrefix("config."))
                n.startsWith("private.") -> EngineSecrets.privateValue(rec, n.removePrefix("private."))
                n.startsWith("v.") -> values[n.removePrefix("v.")]
                else -> null
            }
        }
        val url = address(str(step["url"])!!, look)
        val b = Request.Builder().url(url)
        headersOf(step["headers"], look).forEach { (k, v) -> b.header(k, v) }
        val body = obj(step["body"])
        if (body != null) {
            val fields = obj(body["fields"])!!.filterKeys { it != without }.mapValues { (_, v) -> JsonPrimitive(Grammar.fillTemplate(str(v)!!, "raw", look)) }
            b.post(JsonObject(fields).toString().toRequestBody("application/json".toMediaType()))
        }
        val r = try { c.http.fetch(b.build()) } catch (e: CancellationException) { throw e } catch (e: Exception) { throw AskFail(null, "$name ${e.message ?: e.javaClass.simpleName}") }
        val statuses = obj(rec.source["statuses"])
        if (!r.ok) throw AskFail(r.code, "$name HTTP ${r.code}", retryAfter(r.headers).takeIf { (statuses?.get("throttled") as? JsonArray)?.any { (it as? JsonPrimitive)?.content == r.code.toString() } == true || r.code == 429 })
        if (r.body.trim().isEmpty()) throw AskFail(r.code, "$name empty body")
        return decode(c, r.body, name)
    }

    /** The decode body hook; the record's own key part is tried once when a served one does not open the answer. */
    private fun decode(c: Ctx, body: String, name: String): JsonElement {
        val spec = obj(c.rec.source["decode"])!!
        val hook = com.chitram.app.engine.hooks.DecodeHooks.of(str(spec["hook"])) as com.chitram.app.engine.hooks.BodyHook
        val field = str(obj(spec["keyPart"])?.get("field"))
        fun run(part: String) = hook.decode(body, com.chitram.app.engine.hooks.HookCtx(c.rec.label, emptyList(), { null }, config = { f -> if (f == field) part else null },
            values = c.session, spec = spec))
        return try { run(c.keyPart) } catch (e: com.chitram.app.engine.hooks.HookError) {
            // The record's own value, else the one this APK ships (general rule for private settings).
            val own = field?.let { str(c.rec.config?.get(it)) ?: str(runCatching { deps.builtInConfig(c.rec.id, it) }.getOrNull()) }
            if (e.keyError && own != null && own != c.keyPart) {
                val again = runCatching { run(own) }.getOrNull()
                if (again != null) { log("${c.tag} served key part does not open answers; the record's own does"); c.keyPart = own; return again }
            }
            throw AskFail(null, "$name ${e.message.orEmpty().take(120)}")
        }
    }

    /** Fills an address: {v.<name>?} is query text a part gives (blank = nothing), filled raw. */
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

    private fun retryAfter(h: okhttp3.Headers): Long? = h["Retry-After"]?.trim()?.toLongOrNull()?.takeIf { it in 0..86_400 }?.times(1000)

    private fun originOf(url: String, location: String): String? {
        val u = okhttp3.HttpUrl.run { url.toHttpUrlOrNull() }?.resolve(location) ?: return null
        val port = if (u.port == okhttp3.HttpUrl.defaultPort(u.scheme)) "" else ":${u.port}"
        return "${u.scheme}://${u.host}$port"
    }

    /** A listPath: dotted names; a segment `name[key={v.x}]` takes the list item whose key is value x. */
    private fun listAt(root: JsonElement?, path: String, values: Map<String, String>): JsonElement? {
        var cur = root
        for (seg in CatalogueParts.segments(path)) {
            val m = CatalogueParts.SELECT.matchEntire(seg)
            cur = if (m == null) Grammar.at(cur, seg) else {
                val want = values[m.groupValues[3]] ?: return null
                list(Grammar.at(cur, m.groupValues[1])).firstOrNull { text(Grammar.at(it, m.groupValues[2])) == want }
            }
            if (cur == null) return null
        }
        return cur
    }

    /**
     * Other names (films): every name asked at once; exact forms only among rows that state a year,
     * exact year first, then one off. A failed search with no match throws (not "not listed").
     */
    private suspend fun otherNames(names: List<String>, year: Int?, search: suspend (String) -> List<Row>): Pair<String, List<Row>>? {
        if (names.isEmpty() || year == null || year == 0) return null
        var failed: Exception? = null
        val found = coroutineScope {
            names.map { n -> async { try { search(n) } catch (e: CancellationException) { throw e } catch (e: Exception) { failed = e; emptyList() } } }.awaitAll()
        }
        fun near(d: Int) = { r: Row -> r.year != null && kotlin.math.abs(r.year - year) <= d }
        for ((i, n) in names.withIndex()) {
            val hits = TitleMatch.findExact(found[i].filter(near(0)), n) { it.title }.ifEmpty { TitleMatch.findExact(found[i].filter(near(1)), n) { it.title } }
            if (hits.isNotEmpty()) return n to hits
        }
        failed?.let { throw it }
        return null
    }

    // ---- rows (part B) ---------------------------------------------------------------------

    /** The files of one ask answer (pick.item, pick.gated, fields.files, fields.subtitles). */
    private fun filesOf(rec: EngineRecord, raw: JsonElement, label: String?, res: String, gates: MutableList<String>): List<Hit> {
        val src = rec.source
        val pick = obj(src["pick"])
        val wrap = str(pick?.get("item"))
        val item = (if (wrap != null && obj(raw)?.get(wrap) is JsonObject) obj(raw)!![wrap] else raw) as? JsonObject ?: return emptyList()
        val gated = obj(pick?.get("gated"))
        if (gated != null) {
            (gated["flags"] as? JsonArray).orEmpty().mapNotNull { str(it) }.firstOrNull { (item[it] as? JsonPrimitive)?.booleanOrNull == true }?.let { gates += it; return emptyList() }
            val urls = (gated["urls"] as? JsonArray).orEmpty().mapNotNull { str(it) }.flatMap { p ->
                val m = Regex("^([A-Za-z0-9_]+)\\[\\]\\.([A-Za-z0-9_]+)$").matchEntire(p)
                if (m != null) list(item[m.groupValues[1]]).mapNotNull { text(it[m.groupValues[2]]) } else listOfNotNull(text(item[p]))
            }
            val pattern = str(gated["urlPattern"])
            if (urls.isEmpty()) return emptyList()
            if (pattern != null && urls.all { Grammar.patternFinds(pattern, it) }) { gates += "preview-url"; return emptyList() }
        }
        val fields = obj(src["fields"])!!
        val files = obj(fields["files"])!!
        val urlPath = str(files["url"]) ?: "url"
        val rankPath = str(files["rank"])
        val descPath = str(files["description"])
        val readers = (files["qualityFrom"] as? JsonArray).orEmpty().mapNotNull { str(it) }
        val d = files["qualityDefault"]
        val fallback = if (d is JsonObject) entryTier(res) ?: "${res}p" else str(d) ?: "Auto"
        fun quality(o: JsonObject, url: String): String =
            if (readers.isEmpty()) fallback else qualityFrom(readers, url, descPath?.let { text(Grammar.at(o, it)) }, rankPath?.let { text(Grammar.at(o, it)) }) ?: fallback
        val best = LinkedHashMap<String, Pair<Int, JsonObject>>()
        for (e in list(Grammar.at(item, str(files["path"])))) {
            val u = text(Grammar.at(e, urlPath)) ?: continue
            val n = rankPath?.let { num(e, it) } ?: 0
            if ((best[u]?.first ?: -1) >= n) continue
            best[u] = n to e
        }
        val subs = subtitlesOf(rec, item)
        val out = best.map { (u, p) -> Hit(label, u, quality(p.second, u), subs) }
        if (out.isNotEmpty()) return out
        val single = str(files["else"])?.let { text(Grammar.at(item, it)) } ?: return emptyList()
        return listOf(Hit(label, single, quality(item, single), subs))
    }

    private fun subtitlesOf(rec: EngineRecord, item: JsonObject): List<SubtitleRef> {
        val s = obj(obj(rec.source["fields"])?.get("subtitles")) ?: return emptyList()
        val urlNames = (s["url"] as? JsonArray).orEmpty().mapNotNull { str(it) }.ifEmpty { listOf("url") }
        val urlString = s["urlString"] == JsonPrimitive(true)
        val kept = list(Grammar.at(item, str(s["path"]))).mapNotNull { e ->
            val raw = if (urlString) (e[urlNames[0]] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
            else urlNames.firstNotNullOfOrNull { text(Grammar.at(e, it)) }
            raw?.let { it to e }
        }
        return kept.mapIndexed { i, (raw, e) ->
            val lang = firstText(e, s["lang"]) ?: str(s["langDefault"])?.takeIf { it != "numbered" } ?: "Subtitle ${i + 1}"
            val idPart = s["id"]?.let { firstText(e, it) } ?: i.toString()
            SubtitleRef(if (s["spaces"] == JsonPrimitive(true)) raw.replace(" ", "%20") else raw, lang, "${str(s["idPrefix"]) ?: "sub"}-$idPart")
        }
    }

    /** One row per file (pick.sameFile), naming every language item that gave it; Telugu rows first, then by height. */
    private fun rowsOf(rec: EngineRecord, hits: List<Hit>, partial: Boolean): List<Resolved> {
        val src = rec.source
        val sf = obj(obj(src["pick"])?.get("sameFile"))
        val suffix = str(sf?.get("suffixPattern"))?.let { Regex(it, RegexOption.IGNORE_CASE) }
        fun keyOf(url: String): String {
            val path = url.substringBefore('?').replace(Regex("^https?://[^/]+", RegexOption.IGNORE_CASE), "")
            return suffix?.replace(path) { m -> val g = m.groups[1]; if (g == null) m.value else m.value.replaceFirst(g.value, "") } ?: path
        }
        val groups = LinkedHashMap<String, Pair<Hit, MutableList<String>>>()
        for (h in hits) {
            val g = groups.getOrPut(keyOf(h.url)) { h to mutableListOf() }
            val l = languageOf(h.label) ?: continue
            if (g.second.none { it.equals(l, true) || com.chitram.app.data.Ranking.sameLanguage(it, l) }) g.second += l
        }
        val preferred = com.chitram.app.resolve.OnDeviceResolver.PREFERRED_DEFAULT
        val provider = str(obj(obj(src["fields"])?.get("rowText"))?.get("provider"))?.replace("{label}", rec.label) ?: rec.label
        val playback = headersOf(obj(src["playback"])?.get("headers")) { n -> if (n == "base") str(src["base"]) else null }
        return groups.values.map { (h, langs0) ->
            val langs = langs0.sortedBy { if (com.chitram.app.data.Ranking.sameLanguage(it, preferred)) 0 else 1 }
            val height = heightOf(h.quality)
            Resolved(provider = provider, label = rec.label, url = h.url, headers = playback, segmentToken = null,
                audio = langs.mapIndexed { i, l -> AudioTrack(null, l, i == 0) },
                levels = if (height > 0) listOf(Level(height = height, quality = h.quality)) else emptyList(),
                codecs = null, muxed = langs.size > 1, subtitles = h.subtitles, incomplete = partial, quality = h.quality)
        }.sortedWith(compareBy<Resolved> { r -> if (r.audio.any { com.chitram.app.data.Ranking.sameLanguage(it.name, preferred) }) 0 else 1 }.thenByDescending { heightOf(it.quality ?: "") })
    }

    /** A language item's label as a language the app knows, or null (a label that names none: unknown beats wrong). */
    private fun languageOf(label: String?): String? = label?.let { com.chitram.app.data.Ranking.trackLanguage(null, it) }
        ?.takeIf { com.chitram.app.data.Ranking.languageCode(it) != null }

    private fun heightOf(q: String): Int = if (q.equals("4K", true)) 2160 else Regex("(\\d{3,4})").find(q)?.value?.toIntOrNull() ?: 0

    private fun entryTier(n: String?): String? = mapOf("1" to "480p", "2" to "720p", "3" to "1080p", "4" to "4K")[n?.trim()?.toDoubleOrNull()?.toInt()?.toString()]

    /** Node rowsQuality readers: description, pathHeight, entryNumber, urlTokens; the first that names a quality. */
    private fun qualityFrom(readers: List<String>, url: String, description: String?, entryNumber: String?): String? {
        for (r in readers) {
            val q = when (r) {
                "description" -> description?.let { d ->
                    Regex("(?:SD|HD|FHD|UHD|4K)?\\s*(\\d{3,4})\\s*p?", RegexOption.IGNORE_CASE).find(d.trim())?.groupValues?.get(1)?.toIntOrNull()?.takeIf { it in KNOWN_HEIGHTS }?.let { "${it}p" }
                        ?: if (Regex("4k|uhd", RegexOption.IGNORE_CASE).containsMatchIn(d)) "4K" else null
                }
                "pathHeight" -> Regex("/(\\d{3,4})/[^/]*$").find(url.substringBefore('?'))?.groupValues?.get(1)?.toIntOrNull()?.takeIf { it in KNOWN_HEIGHTS }?.let { "${it}p" }
                "entryNumber" -> entryTier(entryNumber)
                "urlTokens" -> Regex("[^/a-z](?:(\\d{3,4})\\s*p?)[^a-z]", RegexOption.IGNORE_CASE).findAll(url)
                    .firstNotNullOfOrNull { m -> Regex("(\\d{3,4})").find(m.value)?.value?.toIntOrNull()?.takeIf { it in KNOWN_HEIGHTS }?.let { "${it}p" } }
                else -> null
            }
            if (q != null) return q
        }
        return null
    }

    private companion object {
        val KNOWN_HEIGHTS = setOf(240, 360, 480, 540, 576, 720, 1080, 1440, 2160)
        /** The deadline cut leaves this much of the budget to build the rows. */
        const val CUT_MARGIN_MS = 300L
    }
}
