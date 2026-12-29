package com.chitram.app.engine

import com.chitram.app.data.SubtitleRef
import com.chitram.app.resolve.TitleMatch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 wave 3 steps on the device: a title found through a catalogue search API whose
 * answers are sealed bodies. Twin of Node providers/types/jsonSourceSearch.js (run) and
 * jsonSourceSearchCheck.js (checks, settings). Each step is general and opt-in per record;
 * no server name belongs here. JsonSourceEngine calls these.
 *
 *   find.retry.on [list]   'reset', 'network', '5xx', 'empty' (an HTTP 200 with an empty body): the try again rule per find request
 *   find.cacheMs           good answers of the named steps are kept per address
 *   find.titleSearch.match 'closest': one search per spelling, the closest row of the wanted kinds
 *   find.titleSearch.seasonWord   "<title> <word> <n>" is asked first for season n > 1
 *   pageProof.idCrossCheck the chosen row's title and year must name this title (EngineDeps.titleIdOf)
 *   pageProof.seasonName   a row whose title names another season is not this title
 *   ids.absoluteEpisode    the episode item of a step's list, by absolute number for a whole-series row
 *   media.noRead           rows are the listed links as they are: no master or file read
 *   late.lastGood          an answer status (404) serves the title's last good rows, else one more ask
 */
object SearchSteps {
    val RETRY_ON = listOf("reset", "network", "5xx", "empty")
    private val KIND_WORD = Regex("^[a-z0-9 _-]{1,20}$")
    private val SEASON_WORD = Regex("^[A-Za-z]{1,20}$")
    /** Episodes per season by IMDb id (Node utils/cinemetaEpisodes.js; the app's compiled resolvers ask the same host). */
    const val EPISODE_COUNTS = "https://v3-cinemeta.strem.io/meta/series/"
    const val EPISODE_COUNTS_UA = "Stremio Addon"

    class Retry(val on: List<String>, val times: Int, val delayMs: Long, val linear: Boolean)
    class CacheMs(val ms: Long, val steps: List<String>)
    class Match(val kind: String?, val kinds: Map<String, List<String>>?, val emptyOn: List<Int>)
    class AbsoluteEpisode(val step: String, val list: String, val number: String)
    class SubtitleSpec(val list: String, val url: String, val label: String)
    class NoRead(val label: String?, val kind: String?, val subtitles: SubtitleSpec?)
    class LastGood(val ms: Long, val max: Int, val retryMs: Long, val on: List<Int>)

    /** The wave 3 settings of one source as the device runs it (blocks whose `on` is "server" already gone). */
    class Settings(
        val retry: Retry?, val cacheMs: CacheMs?, val match: Match?, val seasonWord: String?, val idCrossCheck: Boolean,
        val seasonName: Boolean, val absoluteEpisode: AbsoluteEpisode?, val noRead: NoRead?, val lastGood: LastGood?, val bodyDecode: Boolean,
    )

    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun whole(v: JsonElement?): Long? = (v as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toBigDecimalOrNull()
        ?.let { d -> try { d.toBigIntegerExact().toLong() } catch (_: ArithmeticException) { null } }
    private fun has(o: JsonObject?, k: String) = o?.containsKey(k) == true
    private val PATH = Regex("^[A-Za-z0-9_$-]+(\\.[A-Za-z0-9_$-]+)*$")
    private fun pathOk(v: JsonElement?) = str(v)?.let { PATH.matches(it) } == true

    /** Node settingsOf for one side: null when no wave 3 setting is on. */
    fun settingsOf(source: JsonObject): Settings? {
        val find = obj(source["find"]); val decode = obj(source["decode"]); val pageProof = obj(source["pageProof"])
        val ids = obj(source["ids"]); val media = obj(source["media"]); val late = obj(source["late"])
        val retry = obj(find?.get("retry"))?.takeIf { it["on"] is JsonArray }?.let { r ->
            Retry((r["on"] as JsonArray).mapNotNull { str(it) }, whole(r["times"])?.toInt() ?: 0, whole(r["delayMs"]) ?: 100L, str(r["growth"]) == "linear")
        }
        val cacheMs = obj(find?.get("cacheMs"))?.let { c -> CacheMs(whole(c["ms"]) ?: 0L, (c["steps"] as? JsonArray).orEmpty().mapNotNull { str(it) }) }
        val ts = obj(find?.get("titleSearch"))
        val match = obj(ts?.get("match"))?.let { m ->
            Match(str(m["kind"]), obj(m["kinds"])?.mapValues { (_, v) -> (v as? JsonArray).orEmpty().mapNotNull { str(it) } },
                (m["emptyOn"] as? JsonArray).orEmpty().mapNotNull { whole(it)?.toInt() })
        }
        val seasonWord = ts?.let { str(it["seasonWord"]) }
        val abs = obj(ids?.get("absoluteEpisode"))?.let { a -> AbsoluteEpisode(str(a["step"]).orEmpty(), str(a["list"]).orEmpty(), str(a["number"]).orEmpty()) }
        val noRead = obj(media?.get("noRead"))?.let { n ->
            NoRead(str(n["label"]), str(n["kind"]), obj(n["subtitles"])?.let { s -> SubtitleSpec(str(s["list"]).orEmpty(), str(s["url"]).orEmpty(), str(s["label"]).orEmpty()) })
        }
        val lastGood = obj(late?.get("lastGood"))?.let { lg ->
            LastGood(whole(lg["ms"]) ?: 0L, whole(lg["max"])?.toInt() ?: 500, whole(lg["retryMs"]) ?: 1000L, (lg["on"] as? JsonArray).orEmpty().mapNotNull { whole(it)?.toInt() })
        }
        val out = Settings(retry, cacheMs, match, seasonWord, obj(pageProof?.get("idCrossCheck")) != null, obj(pageProof?.get("seasonName")) != null,
            abs, noRead, lastGood, decode?.get("body") == JsonPrimitive(true))
        val any = retry != null || cacheMs != null || match != null || seasonWord != null || out.idCrossCheck || out.seasonName || abs != null ||
            noRead != null || lastGood != null || out.bodyDecode
        return out.takeIf { any }
    }

    /** pageProof.idCrossCheck with a closest title search proves the chosen row by id (Node idProves, spec 6). */
    fun idProves(source: JsonObject): Boolean = obj(obj(source["pageProof"])?.get("idCrossCheck")) != null &&
        obj(obj(obj(source["find"])?.get("titleSearch"))?.get("match")) != null

    /** Node jsonSourceSearchCheck.checkKeys, the parts Capabilities does not check. [err] is SourceSpec's checker. */
    fun check(source: JsonObject, err: (String, String) -> Unit) {
        val f = { k: String -> "source.$k" }
        val names = (source["requests"] as? JsonArray).orEmpty().mapNotNull { str(obj(it)?.get("name")) }
        fun inner(field: String, v: JsonObject, keys: List<String>) { for (k in v.keys) if (k !in keys) err("$field.$k", "unknown field") }
        val find = obj(source["find"]); val pageProof = obj(source["pageProof"]); val ids = obj(source["ids"]); val media = obj(source["media"]); val late = source["late"]
        val decode = obj(source["decode"])
        if (has(decode, "body")) {
            if (decode!!["body"] != JsonPrimitive(true)) err(f("decode.body"), "true")
            if (has(decode, "field")) err(f("decode.body"), "not with decode.field")
        }
        val retry = obj(find?.get("retry"))
        if (retry != null && retry["on"] is JsonArray) {
            val on = (retry["on"] as JsonArray).map { str(it) }
            if (on.isEmpty() || on.any { it !in RETRY_ON }) err(f("find.retry.on"), "'reset' or a list of ${RETRY_ON.joinToString(", ")}")
            if (has(retry, "growth") && str(retry["growth"]) != "linear") err(f("find.retry.growth"), "only 'linear'")
            if (has(retry, "per")) err(f("find.retry.per"), "not with a list in on")
        } else if (retry != null && has(retry, "growth")) err(f("find.retry.growth"), "only with a list in on")
        if (has(find, "cacheMs")) {
            val cm = obj(find!!["cacheMs"])
            if (cm == null) err(f("find.cacheMs"), "an object { ms, steps }")
            else {
                inner(f("find.cacheMs"), cm, listOf("ms", "steps"))
                if (whole(cm["ms"])?.let { it in 1000..3_600_000 } != true) err(f("find.cacheMs.ms"), "whole milliseconds 1000 to 3600000")
                val steps = cm["steps"] as? JsonArray
                if (steps == null || steps.isEmpty() || steps.any { str(it) !in names }) err(f("find.cacheMs.steps"), "names of steps in requests")
            }
        }
        val ts = obj(find?.get("titleSearch"))
        if (has(ts, "match")) {
            val mf = f("find.titleSearch.match")
            val m = obj(ts!!["match"])
            if (m == null) err(mf, "an object { rule: 'closest', kind, kinds, emptyOn }")
            else {
                inner(mf, m, listOf("rule", "kind", "kinds", "emptyOn"))
                if (str(m["rule"]) != "closest") err("$mf.rule", "only 'closest'")
                if (has(m, "kind") && !pathOk(m["kind"])) err("$mf.kind", "a dotted path")
                if (has(m, "kinds")) {
                    val k = obj(m["kinds"])
                    if (k == null || !has(m, "kind")) err("$mf.kinds", "{ movie, tv } lists of kind words, with kind")
                    else for ((t, v) in k) {
                        if (t !in listOf("movie", "tv")) err("$mf.kinds.$t", "unknown field")
                        else if (v !is JsonArray || v.isEmpty() || v.size > 8 || v.any { w -> str(w)?.let { KIND_WORD.matches(it) } != true }) err("$mf.kinds.$t", "1 to 8 lower case kind words")
                    }
                }
                if (has(m, "emptyOn") && ((m["emptyOn"] as? JsonArray)?.all { whole(it)?.let { n -> n in 400..499 } == true } != true)) err("$mf.emptyOn", "a list of 4xx statuses")
            }
        }
        if (has(ts, "seasonWord") && str(ts!!["seasonWord"])?.let { SEASON_WORD.matches(it) } != true) err(f("find.titleSearch.seasonWord"), "one word of letters")
        for (k in listOf("idCrossCheck", "seasonName")) {
            if (!has(pageProof, k)) continue
            val v = obj(pageProof!![k])
            if (v == null || v.isNotEmpty()) err(f("pageProof.$k"), "an empty object")
            if (!has(ts, "match")) err(f("pageProof.$k"), "needs find.titleSearch.match")
        }
        if (has(ids, "absoluteEpisode")) {
            val af = f("ids.absoluteEpisode")
            val a = obj(ids!!["absoluteEpisode"])
            if (a == null) err(af, "an object { step, list, number }")
            else {
                inner(af, a, listOf("step", "list", "number"))
                val step = str(a["step"])
                if (step == null || step !in names) err("$af.step", "names a step in requests")
                else if ((source["requests"] as JsonArray).mapNotNull { obj(it) }.first { str(it["name"]) == step }["choose"] is JsonObject) err("$af.step", "that step has choose: absoluteEpisode picks the item")
                if (!pathOk(a["list"])) err("$af.list", "a dotted path")
                if (!pathOk(a["number"])) err("$af.number", "a dotted path")
            }
        }
        if (has(media, "noRead")) {
            val nf = f("media.noRead")
            val n = obj(media!!["noRead"])
            if (n == null) err(nf, "an object { label, kind, subtitles }")
            else {
                inner(nf, n, listOf("label", "kind", "subtitles"))
                for (k in listOf("label", "kind")) if (has(n, k) && !pathOk(n[k])) err("$nf.$k", "a dotted path")
                if (has(n, "subtitles")) {
                    val s = obj(n["subtitles"])
                    if (s == null) err("$nf.subtitles", "an object { list, url, label }")
                    else {
                        inner("$nf.subtitles", s, listOf("list", "url", "label"))
                        for (k in listOf("list", "url", "label")) if (!pathOk(s[k])) err("$nf.subtitles.$k", "a dotted path")
                    }
                }
                if (str(source["output"]) != "files") err(nf, "only with output files")
                for (k in listOf("readHeaders", "retry", "mediaPlaylistRow")) if (has(media, k)) err(nf, "not with media.$k")
            }
        }
        val lg = obj(obj(late)?.get("lastGood"))
        if (obj(late)?.containsKey("lastGood") == true) {
            val lf = f("late.lastGood")
            if (lg == null) err(lf, "an object { ms, max, retryMs, on }")
            else {
                inner(lf, lg, listOf("ms", "max", "retryMs", "on"))
                if (whole(lg["ms"])?.let { it in 1000..86_400_000 } != true) err("$lf.ms", "whole milliseconds 1000 to 86400000")
                if (has(lg, "max") && whole(lg["max"])?.let { it in 1..2000 } != true) err("$lf.max", "1 to 2000")
                if (has(lg, "retryMs") && whole(lg["retryMs"])?.let { it in 0..5000 } != true) err("$lf.retryMs", "whole milliseconds 0 to 5000")
                val on = lg["on"] as? JsonArray
                if (on == null || on.isEmpty() || on.any { whole(it)?.let { n -> n in 400..599 } != true }) err("$lf.on", "a list of statuses")
            }
        }
    }

    // ---- find.retry.on (list) ---------------------------------------------------------------

    /**
     * One find read with the list rule (Node stepAnswer): an error is tried again when `network`
     * is listed (a reset also with `reset`), an answer of 500 or more when `5xx` is listed, an HTTP 200
     * with an empty body ([emptyOf]) when `empty` is listed; at most `times` more, `delayMs` apart
     * (times the try number with growth 'linear').
     */
    suspend fun <T> retrying(r: Retry, statusOf: (T) -> Int, log: (String) -> Unit, emptyOf: (T) -> Boolean = { false }, read: suspend () -> T): T {
        var n = 0
        while (true) {
            val res: T = try { read() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Grammar.TemplateValue) { throw e } catch (e: Exception) {
                val reset = generateSequence<Throwable>(e) { it.cause }.any { it.message?.contains("reset", ignoreCase = true) == true }
                val again = n < r.times && ("network" in r.on || (reset && "reset" in r.on))
                if (!again) throw e
                log("try ${n + 1} failed: ${(e.message ?: e.javaClass.simpleName).replace(Regex("https?://\\S+"), "<url>").take(80)}")
                kotlinx.coroutines.delay(r.delayMs * (if (r.linear) n + 1 else 1)); n++
                continue
            }
            val status = statusOf(res)
            if (n < r.times && status == 200 && "empty" in r.on && emptyOf(res)) {
                log("try ${n + 1} failed: empty answer")
                kotlinx.coroutines.delay(r.delayMs * (if (r.linear) n + 1 else 1)); n++
                continue
            }
            if (n < r.times && status >= 500 && "5xx" in r.on) {
                log("try ${n + 1} failed: HTTP $status")
                kotlinx.coroutines.delay(r.delayMs * (if (r.linear) n + 1 else 1)); n++
                continue
            }
            return res
        }
    }

    // ---- find.cacheMs -----------------------------------------------------------------------

    /** Good find answers per address (one per engine instance; Node ANSWERS). [T] is the engine's answer type. */
    class Answers<T>(private val max: Int = 500) {
        private class Kept<T>(val at: Long, val res: T)
        private val map = LinkedHashMap<String, Kept<T>>()
        fun get(key: String, now: Long, ms: Long): T? = synchronized(map) {
            val hit = map[key] ?: return null
            if (now - hit.at <= ms) hit.res else { map.remove(key); null }
        }
        fun put(key: String, now: Long, res: T) = synchronized(map) {
            if (map.size >= max && !map.containsKey(key)) map.remove(map.keys.first())
            map[key] = Kept(now, res)
        }
    }

    fun cacheKey(recId: String, url: String, secrets: List<String?>): String =
        java.security.MessageDigest.getInstance("SHA-256").digest((listOf(recId, url) + secrets.map { it ?: "" }).joinToString("\u0000").toByteArray())
            .joinToString("") { "%02x".format(it) }

    // ---- find.titleSearch.match 'closest', seasonWord ----------------------------------------

    private val TITLE_YEAR = Regex("""^(.*\S)\s+\((\d{4})\)\s*$""")
    /** "RRR (2022)" -> ("RRR", 2022); no trailing "(YYYY)" -> (title, null). */
    fun splitTitleYear(t: String): Pair<String, Int?> = TITLE_YEAR.find(t)?.let { it.groupValues[1] to it.groupValues[2].toInt() } ?: (t to null)

    /** JS parseInt of a JSON value: leading digits after optional space and sign; null for NaN. */
    fun parseIntOf(v: JsonElement?): Int? {
        val t = (v as? JsonPrimitive)?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.content?.trimStart() ?: return null
        return Regex("^[+-]?\\d+").find(t)?.value?.toBigIntegerOrNull()?.toInt()
    }

    /** The spellings asked, in order: "<title> <seasonWord> <n>" first for season n > 1 of a series. */
    fun spellings(title: String, year: Int?, spellings: Boolean, withYear: Boolean, seasonWord: String?, type: String, season: Int): List<String> {
        val out = (if (spellings) TitleMatch.spellings(title, if (withYear) year else null) else listOf(title)).toMutableList()
        if (seasonWord != null && type == "tv" && season > 1) out.add(0, "$title $seasonWord $season")
        return out
    }

    /**
     * The closest row of the wanted kinds (Node closest over utils/titleMatch findBestMatch; the
     * app's TitleMatch): the kind filter, a "(YYYY)" in the row title more than [yearSlack] off
     * [year] rejects, then rows of the same year (or none) first, then the shared title match.
     */
    fun closest(list: List<JsonElement>, m: Match, type: String, titlePath: String, yearPath: String?, keyword: String, year: Int?, yearSlack: Int): JsonElement? {
        val kinds = m.kinds?.get(type)
        val rows = list.filterIsInstance<JsonObject>().filter { r ->
            kinds == null || (Grammar.at(r, m.kind)?.let { v -> if (v is kotlinx.serialization.json.JsonNull) "" else JsonSourceEngine.jsString(v) } ?: "").lowercase() in kinds
        }
        class Cand(val raw: JsonObject, val title: String, val year: Int?)
        val cands = rows.map { r -> r to splitTitleYear(Grammar.at(r, titlePath)?.let { JsonSourceEngine.jsString(it) }.orEmpty()) }
            .filter { (_, s) -> s.second == null || year == null || kotlin.math.abs(s.second!! - year) <= yearSlack }
            .map { (r, s) -> Cand(r, s.first, yearPath?.let { parseIntOf(Grammar.at(r, it)) }?.takeIf { it != 0 }) }
        if (cands.isEmpty()) return null
        val sameYear = if (year == null) cands else cands.filter { it.year == null || it.year == year }
        return TitleMatch.find(sameYear.ifEmpty { cands }, keyword) { it.title }?.raw
    }

    // ---- ids.absoluteEpisode, pageProof.seasonName -------------------------------------------

    /** Episode count per season from an episode list answer (meta.videos): season -> highest episode. */
    fun episodeCounts(body: String): Map<Int, Int> {
        val videos = (obj(obj(runCatching { kotlinx.serialization.json.Json.parseToJsonElement(body) }.getOrNull())?.get("meta"))?.get("videos") as? JsonArray).orEmpty()
        val max = HashMap<Int, Int>()
        for (v in videos.mapNotNull { obj(it) }) {
            val sn = parseIntOf(v["season"]) ?: 0
            val ep = parseIntOf(v["number"]) ?: parseIntOf(v["episode"]) ?: 0
            if (sn > 0 && ep > 0) max[sn] = maxOf(max[sn] ?: 0, ep)
        }
        return max
    }

    /** The absolute number of [episode] in [season], or null when an earlier season's count is unknown. */
    fun absoluteNumber(counts: Map<Int, Int>?, season: Int, episode: Int): Int? {
        if (season <= 1) return episode
        val c = counts ?: return null
        var offset = 0
        for (n in 1 until season) offset += c[n]?.takeIf { it > 0 } ?: return null
        return offset + episode
    }

    /** What pickEpisode decides before any episode count: (forSeason, notListed why). */
    fun seasonVerdict(rowTitle: String, seasonName: Boolean, seasonWord: String?, season: Int): Pair<Boolean, String?> {
        var forSeason = season == 1
        if (seasonName) {
            val word = Regex.escape(seasonWord ?: "season")
            val any = Regex("\\b$word\\s+(\\d+)\\b", RegexOption.IGNORE_CASE).find(rowTitle)
            if (season > 1 && any != null && any.groupValues[1].toIntOrNull() != season) return false to "the row names another season"
            forSeason = forSeason || Regex("\\b$word\\s+$season\\b", RegexOption.IGNORE_CASE).containsMatchIn(rowTitle)
        }
        return forSeason to null
    }

    fun episodeOf(list: JsonArray, a: AbsoluteEpisode, number: Int): JsonElement? =
        list.firstOrNull { e -> e is JsonObject && parseIntOf(Grammar.at(e, a.number)) == number }

    // ---- media.noRead -----------------------------------------------------------------------

    fun qualityWord(q: String?): String {
        val t = q?.lowercase()?.takeIf { it.isNotEmpty() } ?: return "Auto"
        if (t == "auto") return "Auto"
        if ("2160" in t || "4k" in t || "uhd" in t) return "2160p"
        for (h in listOf("1440", "1080", "720", "480", "360")) if (h in t) return "${h}p"
        return "Auto"
    }

    class Listed(val url: String, val quality: String, val label: String?, val kind: String?)

    /** The listed links of the answer (first of a url kept) and its subtitles (items with both url and label). */
    fun listed(root: JsonElement, nr: NoRead, listPath: String?, urlPath: String?, qualityPath: String?): Pair<List<Listed>, List<SubtitleRef>> {
        fun text(v: JsonElement?) = v?.takeIf { JsonSourceEngine.truthy(it) }?.let { JsonSourceEngine.jsString(it) }
        val subs = ArrayList<SubtitleRef>()
        nr.subtitles?.let { sp ->
            for (t in (Grammar.at(root, sp.list) as? JsonArray).orEmpty()) {
                if (t !is JsonObject) continue
                val url = text(Grammar.at(t, sp.url)); val label = text(Grammar.at(t, sp.label))
                if (url != null && label != null) subs += SubtitleRef(url, label)
            }
        }
        val links = ArrayList<Listed>()
        for (src in (Grammar.at(root, listPath) as? JsonArray).orEmpty()) {
            if (src !is JsonObject) continue
            val url = text(Grammar.at(src, urlPath)) ?: continue
            if (links.any { it.url == url }) continue
            links += Listed(url, qualityWord(text(Grammar.at(src, qualityPath))), nr.label?.let { text(Grammar.at(src, it)) }, nr.kind?.let { text(Grammar.at(src, it)) })
        }
        return links to subs
    }

    // ---- late.lastGood ----------------------------------------------------------------------

    /** Good rows per title (one per engine instance; Node LAST_GOOD), each capped by its links' own expiry. */
    class LastGoodStore {
        private class Kept(val result: EngineResult.Rows, val until: Long)
        private val map = LinkedHashMap<String, Kept>()

        fun keep(key: String, r: EngineResult.Rows, lg: LastGood, now: Long) = synchronized(map) {
            if (r.rows.isEmpty()) return@synchronized
            map.remove(key)
            if (map.size >= lg.max) map.keys.firstOrNull()?.let { map.remove(it) }
            val expiry = r.rows.mapNotNull { com.chitram.app.resolve.UrlExpiry.at(it.url, now) }.minOrNull()
            map[key] = Kept(r, minOf(now + lg.ms, expiry ?: Long.MAX_VALUE))
        }

        fun hit(key: String, now: Long): EngineResult.Rows? = synchronized(map) {
            val k = map[key] ?: return null
            val expired = k.result.rows.any { row -> com.chitram.app.resolve.UrlExpiry.at(row.url, now)?.let { it <= now } == true }
            if (now > k.until || expired) { map.remove(key); null } else k.result
        }

        /**
         * late.lastGood around one title run (Node withLastGood). A run that fails with a status in
         * `on`: the kept rows if any, else one more run after retryMs; when that also fails with such a
         * status from the last request step, it is a title miss (titleEmpty: no breaker count).
         */
        suspend fun around(key: String, lg: LastGood, lastStep: String?, now: () -> Long, log: (String) -> Unit, run: suspend () -> EngineResult): EngineResult {
            val first = run()
            if (first is EngineResult.Rows) { keep(key, first, lg, now()); return first }
            if (first !is EngineResult.Failed || first.status !in lg.on) return first
            hit(key, now())?.let { log("last good served after HTTP ${first.status} (${it.rows.size} rows)"); return it }
            log("HTTP ${first.status}, no last good; asking once more in ${lg.retryMs}ms")
            kotlinx.coroutines.delay(lg.retryMs)
            val again = run()
            if (again is EngineResult.Rows) { keep(key, again, lg, now()); return again }
            if (again is EngineResult.Failed && again.status in lg.on && lastStep != null && again.message.contains(" $lastStep HTTP ${again.status}")) {
                log("$lastStep HTTP ${again.status} after the second ask: title miss")
                return again.copy(titleEmpty = true)
            }
            return again
        }
    }
}
