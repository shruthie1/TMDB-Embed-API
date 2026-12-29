package com.chitram.app.resolve

import com.chitram.app.data.Level
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * CastleTV, resolved on the device (port of providers/castletv.js). The chain:
 * security key, search by title spellings, strict title match, details (episode
 * and language tracks), then getVideo2 per language at resolutions 3/2/1. Every
 * answer is AES-128-CBC with key = iv = the first 16 bytes of
 * base64(secKey) + "T!BgJB".
 *
 * Languages that resolve to the same media file are one row naming each
 * language (the file is muxed: [TsAudioSwap] picks the viewer's track).
 * Preview clips and permission-denied answers are never rows.
 */
class CastleResolver(
    client: OkHttpClient,
    base: String = BASE,
    /** Remembers the API host that last answered (7 days); a throwaway book when null. */
    hosts: HostBook? = null,
    /** Host list (VM heal first) and key suffix from resolve-config; [base] alone by default. */
    private val config: () -> CastleConfig = { CastleConfig(bases = listOf(base)) },
) {
    private val http = client.newBuilder().callTimeout(STEP_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    /** The key call is the host probe: a cross-origin 3xx is a move to follow, not a page to read. */
    private val probeHttp = http.newBuilder().followRedirects(false).followSslRedirects(false).build()
    private val hosts = hosts ?: HostBook(com.chitram.app.data.MemoryKeyValue())
    /** Tried after the config hosts, so a config list without it never removes it (review I2). */
    private val builtIn = listOf(base)

    /** The session on one API host: its base, its security key and the suffix that decrypts. */
    private class Session(val base: String, val sec: String, @Volatile var suffix: String, val versions: CastleApiVersions)

    /** null: Castle has no confident match. Throws when the chain failed. */
    /**
     * [want]: our film's TMDB facts (runtime, countries, original language). With
     * it, several same-named film rows are scored ([pickSameTitle]); without it the
     * first match stands, as before.
     */
    /**
     * [names]: the title's TMDB names ([TmdbNames]), asked only when [title] finds no row.
     * TMDB's title is the server's main title and gets the same passes; the other names
     * get exact forms and need runtime or language evidence (server castletv.js).
     */
    suspend fun resolve(type: String, title: String, year: Int?, season: Int, episode: Int, preferred: String, alternates: List<String> = emptyList(),
                        want: FilmIdentity.Want? = null, names: (suspend () -> TmdbNames?)? = null): Resolved? {
        if (title.isBlank()) return null
        val series = type == "tv" || type == "series"
        val cfg = config()
        val (base, key) = hosts.heal(NAME, cfg.bases, builtIn) { b -> keyProbe(b) }
        val sec = Session(base, key, cfg.keySuffix, cfg.apiVersions)
        // Year guard for films only: a series row can carry a later season's date.
        val guardYear = if (series) null else year
        var rows: List<Row> = emptyList()
        var match: Row? = null
        var matches: List<Row> = emptyList()
        // Next spelling while rows come back but none is the title: "Mirayi 2025"
        // returns 30 unrelated rows, "Mirayi" returns Castle's "Mirai" (live, 2026-11-21).
        val asked = mutableSetOf<String>()
        suspend fun byTitle(name: String) {
            for (kw in TitleMatch.spellings(name, year)) {
                if (!asked.add(kw)) continue
                val got = rows(search(sec, kw))
                if (got.isEmpty()) continue
                rows = got
                matches = TitleMatch.findAll(got, name, alternates, guardYear, { it.year }) { it.title }
                if (matches.isNotEmpty()) break
            }
        }
        byTitle(title)
        match = matches.firstOrNull()
        var chosen: Pair<Row, JsonObject>? = null
        if (match == null && names != null) {
            val n = names()
            // The server's main title is TMDB's; the catalog title can be another name.
            val main = n?.title?.trim().orEmpty()
            if (main.isNotEmpty() && TitleMatch.normalize(main) != TitleMatch.normalize(title)) {
                matches = TitleMatch.findAll(rows, main, alternates, guardYear, { it.year }) { it.title }
                match = matches.firstOrNull()
                if (match == null) { byTitle(main); match = matches.firstOrNull() }
                if (match != null) log("\"$title\" found by its TMDB title \"$main\"")
            }
            // Then its other names: weaker evidence, so the row must prove itself on
            // runtime or original language (server pickSameTitle requireEvidence).
            if (match == null && !series && !n?.others.isNullOrEmpty()) {
                val hit = matchByOtherNames(n!!.others, year) { name -> rows(search(sec, name)) }
                if (hit != null) {
                    chosen = want?.let { pickSameTitle(sec, hit.second, it, requireEvidence = true) }
                        ?: return null.also { log("\"$title\": other name \"${hit.first}\" matched, but no runtime or language evidence - skipping") }
                    log("\"$title\" found by its other name \"${hit.first}\"")
                    match = chosen.first
                    matches = listOf(chosen.first)
                }
            }
        }
        if (rows.isEmpty() && match == null) return null.also { log("no search results for \"$title\"") }
        if (match == null) return null.also { log("no confident match for \"$title\" (saw: ${rows.take(6).joinToString(" | ") { it.title }})") }
        // Two films of one name and year (Leo 2023): score them, as the server does.
        val picked = chosen ?: if (!series && want != null && matches.size > 1) pickSameTitle(sec, matches, want) else null
        if (picked != null) match = picked.first
        var details = picked?.second ?: unwrap(parse(details(sec, match.id)))
        var activeId = match.id
        val s = season.coerceAtLeast(1)
        val e = episode.coerceAtLeast(1)
        if (series) {
            val seasons = (details["seasons"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
            val entry = seasons.firstOrNull { num(it, "number") == s }
            if (seasons.isNotEmpty() && entry == null) return null.also { log("season $s missing") }
            val sid = entry?.let { str(it, "movieId") }
            if (sid != null && sid != match.id) { details = unwrap(parse(details(sec, sid))); activeId = sid }
        }
        val episodes = (details["episodes"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
        val ep = if (series) episodes.firstOrNull { num(it, "number") == e } else episodes.firstOrNull()
        val episodeId = ep?.let { str(it, "id") } ?: return null.also { log("no episode $s/$e") }
        val tracks = (ep["tracks"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }.map { t ->
            Track(str(t, "languageId") ?: str(t, "id"), str(t, "languageName") ?: str(t, "name") ?: str(t, "abbreviate"), (t["isDefault"] as? JsonPrimitive)?.booleanOrNull == true)
        }
        // 1.2.67: a failed video call is counted, never a silent empty (server twin castletv.js:709/:713).
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val errors = java.util.concurrent.CopyOnWriteArrayList<String>()
        suspend fun videoHits(trackId: String?, name: String, res: Int): List<Hit> {
            calls.incrementAndGet()
            return try { hitsOf(video(sec, activeId, episodeId, trackId, res), name, res) } catch (x: Exception) {
                if (x is kotlinx.coroutines.CancellationException) throw x
                errors += x.message ?: x.javaClass.simpleName
                emptyList()
            }
        }
        val hits = coroutineScope {
            tracks.filter { it.id != null }.flatMap { t ->
                RESOLUTIONS.map { res -> async { videoHits(t.id, t.name ?: "Unknown", res) } }
            }.awaitAll().flatten()
        }.ifEmpty {
            // One shared file: label it with the default track only, never claim the others.
            val name = (tracks.firstOrNull { it.default } ?: tracks.firstOrNull())?.name ?: "Unknown"
            coroutineScope {
                RESOLUTIONS.map { res -> async { videoHits(null, name, res) } }.awaitAll().flatten()
            }
        }
        if (hits.isEmpty() && errors.isNotEmpty() && errors.size == calls.get())
            throw StepException("castletv video", 0, "every video call failed (${errors.size}): ${errors.distinct().take(3).joinToString("; ")}")
        val partial = errors.isNotEmpty()
        if (partial) log("${errors.size} of ${calls.get()} video call(s) failed for \"$title\": ${errors.distinct().take(3).joinToString("; ")}")
        val best = group(hits, preferred).firstOrNull() ?: return null.also { log("no playable video for \"$title\"") }
        log("${match.title}: ${best.quality} [${best.languages.joinToString("/")}] from ${hits.size} answers")
        val height = Regex("(\\d{3,4})p").find(best.quality)?.groupValues?.get(1)?.toIntOrNull() ?: 0
        return Resolved(
            provider = "CastleTV",
            label = "CastleTV",
            url = best.url,
            headers = PLAYBACK_HEADERS,
            segmentToken = null,
            // 1.2.65: API track names that name no language ("Ost") are left out: unknown beats wrong.
            audio = labels(best.languages).mapIndexed { i, l -> AudioTrack(null, l, i == 0) },
            levels = if (height > 0) listOf(Level(height = height, quality = best.quality)) else emptyList(),
            codecs = null,
            muxed = labels(best.languages).size > 1,
            incomplete = partial,
            // No durationSec: Castle's catalogue length is not the played file's
            // (Leo: catalogue 9688 s, Telugu file 8126 s; Krack: 9051 s vs 6150 s).
            // It only scores same-title candidates (pickSameTitle). No playlist is read here.
        )
    }

    /**
     * Several rows match equally well (two films of one name and year: Leo 2023,
     * Vijay's and Netflix's animated one; the animated row came first). Castle rows
     * carry no TMDB id, so read each candidate's details (at most [SAME_TITLE_MAX],
     * at once) and score runtime, country and original language against TMDB
     * ([FilmIdentity.pick], server pickSameTitle). A tie keeps catalogue order.
     * Returns the row and its details (reused), or null when no details answered.
     */
    private suspend fun pickSameTitle(sec: Session, matches: List<Row>, want: FilmIdentity.Want, requireEvidence: Boolean = false): Pair<Row, JsonObject>? {
        val cands = matches.take(SAME_TITLE_MAX)
        var failed: Exception? = null
        val got: List<JsonObject?> = coroutineScope {
            cands.map { r -> async { try { unwrap(parse(details(sec, r.id))) } catch (x: Exception) {
                if (x is kotlinx.coroutines.CancellationException) throw x
                failed = x
                null
            } } }.awaitAll()
        }
        // Evidence not read is not "not listed" (server: a failed read with no evidence throws).
        if (requireEvidence && got.all { it == null }) throw failed ?: StepException("castle details", 0, "no details answered")
        if (got.all { it == null }) return null.also { log("same-title \"${cands[0].title}\": no details answered, kept catalogue order (${cands[0].id})") }
        val facts = cands.mapIndexed { i, r ->
            val d = got[i]
            val ep = (d?.get("episodes") as? JsonArray)?.firstOrNull() as? JsonObject
            val countries = (d?.get("countries") as? JsonArray)?.let(::strings)?.takeIf { it.isNotEmpty() } ?: r.countries
            FilmIdentity.Candidate(ep?.let { seconds(it, "duration") }, countries, d?.let { str(it, "firstLanguage") })
        }
        val pick = FilmIdentity.pick(facts, want)
        val line = cands.indices.joinToString(" | ") { i ->
            "${cands[i].id}:${facts[i].durationSec?.let { Math.round(it) } ?: "?"}s/${facts[i].countries.joinToString("+").ifEmpty { "?" }} score=${pick.scores[i].score}[${pick.scores[i].why.joinToString(",")}]"
        }
        val i = if (pick.tie) 0 else pick.best
        // requireEvidence (other-name hits): score 1 or more with a runtime or language reason.
        if (requireEvidence && !(pick.scores[i].score >= 1 && pick.scores[i].why.any { it == "runtime" || it == "language" })) {
            log("other-name \"${cands[0].title}\": $line -> no runtime or language evidence")
            failed?.let { throw it }
            return null
        }
        log("same-title \"${cands[0].title}\": $line -> ${if (pick.tie) "tie, kept catalogue order (${cands[0].id})" else "picked ${cands[i].id}"}")
        return got[i]?.let { cands[i] to it } ?: (cands[i] to unwrap(parse(details(sec, cands[i].id))))
    }

    private class Track(val id: String?, val name: String?, val default: Boolean)

    private fun req(base: String, url: String) = Request.Builder().url(url).apply { API_HEADERS.forEach { (k, v) -> header(k, v) } }.header("Referer", base)

    private suspend fun cipher(r: Request, step: String): String {
        val reply = http.fetch(r)
        if (!reply.ok) throw StepException("castle $step", reply.code, "HTTP ${reply.code}")
        val text = reply.body.trim()
        if (text.isEmpty()) throw StepException("castle $step", reply.code, "empty body")
        return runCatching { ((Json.parseToJsonElement(text) as? JsonObject)?.get("data") as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim() }
            .getOrNull() ?: text
    }

    /** getSecurityKey on [base]: Ok(key), Moved(origin) on a cross-origin redirect, Dead otherwise. */
    private suspend fun keyProbe(base: String): HostBook.Probe<String> {
        val url = "$base/v0.1/system/getSecurityKey/1?channel=$CHANNEL&clientType=$CLIENT&lang=$LANG"
        val reply = probeHttp.fetch(req(base, url).build())
        if (reply.code in 300..399) {
            val origin = reply.location()?.let { originOf(url, it) }
            return if (origin != null && origin != base) HostBook.Probe.Moved(origin)
            else HostBook.Probe.Dead(StepException("castle key", reply.code, "redirect without a new host"))
        }
        if (!reply.ok) return HostBook.Probe.Dead(StepException("castle key", reply.code, "HTTP ${reply.code}"))
        val o = MappleResolver.obj(reply.body)
        if (o == null || num(o, "code") != 200) return HostBook.Probe.Dead(StepException("castle key", reply.code, "bad answer"))
        val key = str(o, "data") ?: return HostBook.Probe.Dead(StepException("castle key", reply.code, "no key"))
        return HostBook.Probe.Ok(key)
    }

    private suspend fun search(sec: Session, keyword: String): String {
        val q = "channel=$CHANNEL&clientType=$CLIENT&keyword=${enc(keyword)}&lang=$LANG&mode=1&packageName=$PKG&page=1&size=30"
        return open(sec, cipher(req(sec.base, "${sec.base}/film-api/${sec.versions.search}/movie/searchByKeyword?$q").build(), "search"))
    }

    private suspend fun details(sec: Session, id: String): String =
        open(sec, cipher(req(sec.base, "${sec.base}/film-api/${sec.versions.details}/movie?channel=$CHANNEL&clientType=$CLIENT&lang=$LANG&movieId=$id&packageName=$PKG").build(), "details"))

    /**
     * The getVideo2 body. The engine reads the record's private field apkSignKey from here
     * (PrivateConstants, EngineSecrets.privateValues); it is never served or logged.
     */
    internal object VideoBody {
        fun of(movieId: String, episodeId: String, languageId: String?, resolution: Int): JsonObject = buildJsonObject {
            put("mode", "1"); put("appMarket", "GuanWang"); put("clientType", CLIENT); put("woolUser", "false")
            put("apkSignKey", "ED0955EB04E67A1D9F3305B95454FED485261475"); put("androidVersion", "13")
            put("movieId", movieId); put("episodeId", episodeId)
            if (languageId != null) put("languageId", languageId)
            put("isNewUser", "true"); put("resolution", resolution.toString()); put("packageName", PKG)
        }
    }

    private suspend fun video(sec: Session, movieId: String, episodeId: String, languageId: String?, resolution: Int): JsonObject {
        val body = VideoBody.of(movieId, episodeId, languageId, resolution).toString().toRequestBody("application/json".toMediaType())
        val url = "${sec.base}/film-api/${sec.versions.video}/movie/getVideo2?clientType=$CLIENT&packageName=$PKG&channel=$CHANNEL&lang=$LANG"
        return unwrap(parse(open(sec, cipher(req(sec.base, url).post(body).build(), "video"))))
    }

    /**
     * Decrypts with the session suffix. When a config suffix fails (bad padding or
     * a non-JSON plaintext), the built-in [KEY_SUFFIX] is tried once; if it works
     * the session keeps it. Otherwise the first failure stands (review I2).
     */
    private fun open(sec: Session, cipherText: String): String {
        val suffix = sec.suffix
        val first = runCatching { decrypt(cipherText, sec.sec, suffix) }
        if (suffix == KEY_SUFFIX) return first.getOrThrow()
        first.getOrNull()?.takeIf(::looksJson)?.let { return it }
        val retry = runCatching { decrypt(cipherText, sec.sec, KEY_SUFFIX) }.getOrNull()?.takeIf(::looksJson)
        if (retry != null) {
            log("config keySuffix does not decrypt; built-in suffix does, using it")
            sec.suffix = KEY_SUFFIX
            return retry
        }
        return first.getOrThrow()
    }

    private fun looksJson(s: String) = s.trimStart().let { it.startsWith("{") || it.startsWith("[") }

    /** `year` from publishTime (epoch ms, UTC); null when absent. */
    data class Row(val id: String, val title: String, val year: Int? = null, val countries: List<String> = emptyList())
    data class Hit(val lang: String, val url: String, val quality: String)
    data class Group(val url: String, val languages: List<String>, val quality: String)

    companion object {
        const val BASE = "https://api.hlowb.com"
        /** HostBook name; the same key the backend heals under. */
        const val NAME = "castletv"
        /** Appended to base64(secKey) before the 16-byte AES key is cut (providers/castletv.js). */
        const val KEY_SUFFIX = "T!BgJB"
        private const val PKG = "com.external.castle"
        private const val CHANNEL = "IndiaA"
        private const val CLIENT = "1"
        private const val LANG = "en-US"
        private const val STEP_TIMEOUT_MS = 12_000L
        private val RESOLUTIONS = listOf(3, 2, 1)
        /** Same-named film rows read and scored at most (server SAME_TITLE_MAX). */
        private const val SAME_TITLE_MAX = 4
        private val KNOWN_HEIGHTS = setOf(240, 360, 480, 540, 576, 720, 1080, 1440, 2160)
        private val json = Json { ignoreUnknownKeys = true; isLenient = true }

        private val API_HEADERS = mapOf(
            "User-Agent" to "okhttp/4.9.3",
            "Accept" to "application/json",
            "Accept-Language" to "en-US,en;q=0.9",
        )
        val PLAYBACK_HEADERS = mapOf(
            "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
            "Accept-Language" to "en-US,en;q=0.9",
            "Sec-Fetch-Dest" to "video",
            "Sec-Fetch-Mode" to "no-cors",
            "Sec-Fetch-Site" to "cross-site",
        )

        private fun log(m: String) = android.util.Log.i("Chitram", "[castle] $m")

        /**
         * First other name with a match: (name, rows) or null. Port of providers/castletv.js
         * matchByOtherNames over utils/titleMatch.js: no lookup without a TMDB year; every
         * name asked at once; exact forms only ([TitleMatch.findExact]) among rows that
         * state a year, exact year first, then one off. A failed search with no match
         * throws: a failed search is not "not listed".
         */
        suspend fun matchByOtherNames(names: List<String>, year: Int?, search: suspend (String) -> List<Row>): Pair<String, List<Row>>? {
            if (names.isEmpty() || year == null || year == 0) return null
            var failed: Exception? = null
            val found = coroutineScope {
                names.map { n -> async { try { search(n) } catch (x: Exception) {
                    if (x is kotlinx.coroutines.CancellationException) throw x
                    failed = x
                    emptyList()
                } } }.awaitAll()
            }
            fun near(d: Int) = { r: Row -> r.year != null && kotlin.math.abs(r.year - year) <= d }
            for ((i, n) in names.withIndex()) {
                val rows = found[i]
                val hits = TitleMatch.findExact(rows.filter(near(0)), n) { it.title }.ifEmpty { TitleMatch.findExact(rows.filter(near(1)), n) { it.title } }
                if (hits.isNotEmpty()) return n to hits
            }
            failed?.let { throw it }
            return null
        }
        private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

        /** scheme://host[:port] of [location] resolved against [url]; null when unreadable. */
        internal fun originOf(url: String, location: String): String? {
            val u = url.toHttpUrlOrNull()?.resolve(location) ?: return null
            val port = if (u.port == okhttp3.HttpUrl.defaultPort(u.scheme)) "" else ":${u.port}"
            return "${u.scheme}://${u.host}$port"
        }

        fun decrypt(cipherText: String, secKey: String, suffix: String = KEY_SUFFIX): String {
            val k = Base64.getDecoder().decode(secKey) + suffix.toByteArray()
            val key = k.copyOf(16)
            val c = Cipher.getInstance("AES/CBC/PKCS5Padding")
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(key))
            return String(c.doFinal(Base64.getMimeDecoder().decode(cipherText)), Charsets.UTF_8)
        }

        /** Quotes 16+ digit numbers before parsing, like castleSafeParse: ids overflow a double. */
        fun parse(plain: String): JsonObject =
            json.parseToJsonElement(plain.replace(Regex("""([:{\[,]\s*)(\d{16,})"""), "$1\"$2\"")) as? JsonObject ?: JsonObject(emptyMap())

        private fun unwrap(o: JsonObject): JsonObject = o["data"] as? JsonObject ?: o

        /** API track names that are languages; "Ost", "Original" and the like are dropped. */
        fun labels(names: List<String>): List<String> =
            names.mapNotNull { com.chitram.app.data.Ranking.trackLanguage(null, it)?.takeIf { l -> com.chitram.app.data.Ranking.languageCode(l) != null } }
                .distinctBy { it.lowercase() }

        private fun str(o: JsonObject, k: String): String? = (o[k] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() }
        private fun strings(a: JsonArray): List<String> = a.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
        private fun seconds(o: JsonObject, k: String): Double? = (o[k] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
        private fun num(o: JsonObject, k: String): Int? = (o[k] as? JsonPrimitive)?.let { it.intOrNull ?: it.contentOrNull?.toIntOrNull() }

        /** Search rows of a decrypted searchByKeyword answer. */
        fun rows(plain: String): List<Row> = (unwrap(parse(plain))["rows"] as? JsonArray).orEmpty().mapNotNull { el: JsonElement ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val id = str(o, "id") ?: str(o, "redirectId") ?: str(o, "redirectIdStr") ?: return@mapNotNull null
            val year = publishYear((o["publishTime"] as? JsonPrimitive)?.contentOrNull)
            Row(id, str(o, "title") ?: str(o, "name") ?: "", year, (o["countries"] as? JsonArray)?.let(::strings).orEmpty())
        }

        private fun utcYear(ms: Long) = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply { timeInMillis = ms }.get(java.util.Calendar.YEAR)
        private val NUMBER = Regex("""^\d+(\.\d+)?$""")
        private val ISO_DATE = Regex("""^(\d{4})-\d{2}-\d{2}""")

        /**
         * publishTime as a year (server castleYear): epoch ms, epoch seconds, a
         * 4-digit year or an ISO date. Outside 1900..now+2 is unknown (null, so the
         * title alone matches): a format change can never make every film 1970.
         * ISO is read from its date part (minSdk 25 has no java.time).
         */
        fun publishYear(raw: String?, now: Long = System.currentTimeMillis()): Int? {
            val text = raw?.trim().orEmpty()
            val y: Int? = when {
                text.isEmpty() -> null
                text.length == 4 && text.all(Char::isDigit) -> text.toInt()
                NUMBER.matches(text) -> text.toDouble().toLong().takeIf { it > 0 }?.let { n -> utcYear(if (n < 100_000_000_000L) n * 1000 else n) }
                else -> ISO_DATE.find(text)?.groupValues?.get(1)?.toInt()
            }
            return y?.takeIf { it in 1900..(utcYear(now) + 2) }
        }

        private fun isPreview(url: String) = Regex("""/index_preview_\d+\.m3u8""", RegexOption.IGNORE_CASE).containsMatchIn(url)

        private fun quality(url: String, description: String?, resNum: Int, resolution: Int): String {
            if (description != null) {
                Regex("""(?:SD|HD|FHD|UHD|4K)?\s*(\d{3,4})\s*p?""", RegexOption.IGNORE_CASE).find(description.trim())
                    ?.groupValues?.get(1)?.toIntOrNull()?.takeIf { it in KNOWN_HEIGHTS }?.let { return "${it}p" }
                if (Regex("4k|uhd", RegexOption.IGNORE_CASE).containsMatchIn(description)) return "4K"
            }
            Regex("""/(\d{3,4})/[^/]*$""").find(url.substringBefore('?'))?.groupValues?.get(1)?.toIntOrNull()
                ?.takeIf { it in KNOWN_HEIGHTS }?.let { return "${it}p" }
            mapOf(1 to "480p", 2 to "720p", 3 to "1080p", 4 to "4K")[resNum]?.let { return it }
            return mapOf(1 to "480p", 2 to "720p", 3 to "1080p")[resolution] ?: "${resolution}p"
        }

        /** Playable files in one getVideo2 answer (buildCastleStreams). */
        internal fun hitsOf(data: JsonObject, lang: String, resolution: Int): List<Hit> {
            fun flag(k: String) = (data[k] as? JsonPrimitive)?.booleanOrNull == true
            if (flag("permissionDenied") || flag("isPreview")) return emptyList()
            val videos = (data["videos"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
            val videoUrl = str(data, "videoUrl")
            val urls = listOfNotNull(videoUrl) + videos.mapNotNull { str(it, "url") }
            if (urls.isEmpty() || urls.all(::isPreview)) return emptyList()
            val out = LinkedHashMap<String, Pair<Int, Hit>>()
            for (v in videos) {
                val u = str(v, "url") ?: continue
                val n = num(v, "resolution") ?: 0
                if ((out[u]?.first ?: -1) >= n) continue
                out[u] = n to Hit(lang, u, quality(u, str(v, "resolutionDescription"), n, resolution))
            }
            if (out.isEmpty() && videoUrl != null) return listOf(Hit(lang, videoUrl, quality(videoUrl, str(data, "resolutionDescription"), 0, resolution)))
            return out.values.map { it.second }
        }

        /** Castle signs URLs and rotates an index_N suffix: the path without it names the file. */
        fun mediaIdentity(url: String): String =
            url.substringBefore('?').replace(Regex("^https?://[^/]+", RegexOption.IGNORE_CASE), "").replace(Regex("_(\\d+)(\\.m3u8)$", RegexOption.IGNORE_CASE), "$2")

        private fun height(q: String) = if (q.equals("4K", true)) 2160 else Regex("(\\d{3,4})").find(q)?.value?.toIntOrNull() ?: 0

        /**
         * One row per distinct file, naming every language it serves (preferred
         * first). Rows with the preferred language come first, then by quality.
         */
        fun group(hits: List<Hit>, preferred: String): List<Group> {
            val by = LinkedHashMap<String, Pair<Hit, MutableList<String>>>()
            for (h in hits) {
                val e = by.getOrPut(mediaIdentity(h.url)) { h to mutableListOf() }
                if (e.second.none { it.equals(h.lang, true) || com.chitram.app.data.Ranking.sameLanguage(it, h.lang) }) e.second += h.lang
            }
            return by.values.map { (h, langs) ->
                Group(h.url, langs.sortedBy { if (com.chitram.app.data.Ranking.sameLanguage(it, preferred)) 0 else 1 }, h.quality)
            }.sortedWith(compareBy<Group> { g -> if (g.languages.any { com.chitram.app.data.Ranking.sameLanguage(it, preferred) }) 0 else 1 }.thenByDescending { height(it.quality) })
        }
    }
}
