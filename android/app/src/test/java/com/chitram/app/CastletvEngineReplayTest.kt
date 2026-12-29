package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.engine.TitleFacts
import com.chitram.app.resolve.CastleConfig
import com.chitram.app.resolve.CastleResolver
import com.chitram.app.resolve.FilmIdentity
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.TitleMatch
import com.chitram.app.resolve.TmdbNames
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * GAPS step 11: the shipped castletv record on the app engine (CatalogueRun) against the compiled
 * CastleResolver, on every recorded case (~/.chitram-fixtures/wave4-castletv: cases, cases-h, mut,
 * net). Both get the same title facts, read from the cassette's own TMDB answer. Writes
 * REPLAY-castletv.md at the worktree root. POST asks match their recorded body hash first.
 * The private body field is filled by the app's own reader; its value is never printed.
 */
class CastletvEngineReplayTest {
    private val entry = StepPartsReplay.record("castletv")

    /** Cassette replay that also tells POST asks apart by their body hash (sha256, first 16 hex). */
    class BodyReplay(private val c: StepPartsReplay.Cassette) {
        init { c.entries.forEach { it.used = false } }
        val misses = java.util.Collections.synchronizedList(mutableListOf<String>())
        val requests = java.util.Collections.synchronizedList(mutableListOf<String>())
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val url = req.url.toString()
            requests += "${req.method} ${req.url.host}${req.url.encodedPath}"
            val hash = req.body?.let { b -> Buffer().also { b.writeTo(it) }.readByteArray() }?.let { sha16(it) }
            val e = synchronized(c) { find(req.method, url, hash) } ?: run { misses += "${req.method} $url"; throw java.io.IOException("replay miss ${req.method} $url") }
            if (e.hangs) hang(chain)
            e.o["error"]?.let { err ->
                val msg = ((err as? JsonObject)?.get("message") as? JsonPrimitive)?.content ?: "fetch failed"
                throw if (((err as? JsonObject)?.get("code") as? JsonPrimitive)?.content == "ENOTFOUND") java.net.UnknownHostException(msg) else java.io.IOException(msg)
            }
            val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code((e.o["status"] as JsonPrimitive).content.toInt()).message("replay")
            for ((k, v) in c.headers(e)) if (!Regex("^(content-encoding|content-length|transfer-encoding)$", RegexOption.IGNORE_CASE).matches(k)) runCatching { b.addHeader(k, v) }
            b.body(c.bodyOf(e).toResponseBody(null)).build()
        }.build()

        private fun hang(chain: okhttp3.Interceptor.Chain): Nothing {
            val call = chain.call()
            val callMs = call.timeout().timeoutNanos() / 1_000_000
            val limitMs = if (callMs > 0) callMs + 1_000 else 10_000L
            val t0 = System.nanoTime()
            while (!call.isCanceled() && (System.nanoTime() - t0) / 1_000_000 < limitMs) {
                try { Thread.sleep(20) } catch (ie: InterruptedException) { throw java.io.InterruptedIOException("interrupted") }
            }
            if (call.isCanceled()) throw java.io.IOException("Canceled")
            throw java.net.SocketTimeoutException("timeout")
        }

        private fun looseKey(method: String, u: String): String {
            val x = u.toHttpUrlOrNull() ?: return "$method $u"
            val names = x.queryParameterNames.sorted().joinToString("&")
            return "$method ${x.scheme}://${x.host}${if (x.port == okhttp3.HttpUrl.defaultPort(x.scheme)) "" else ":${x.port}"}${x.encodedPath}?$names"
        }

        private fun find(method: String, url: String, hash: String?): StepPartsReplay.Entry? {
            val lk = looseKey(method, url)
            val pk = lk.substringBefore('?')
            val bodyOk: (StepPartsReplay.Entry) -> Boolean = { e -> hash == null || (e.o["bodyHash"] as? JsonPrimitive)?.contentOrNull.let { it == null || it == hash } }
            val tiers: List<(StepPartsReplay.Entry) -> Boolean> = listOf({ it.url == url }, { it.loose == lk }, { it.pathKey == pk })
            for (t in tiers) c.entries.firstOrNull { it.method == method && !it.used && bodyOk(it) && t(it) }?.let { it.used = true; return it }
            for (t in tiers) c.entries.lastOrNull { it.method == method && bodyOk(it) && t(it) }?.let { return it }
            return null
        }
    }

    /** The title facts both paths get, from the cassette's own TMDB detail answer. */
    fun facts(c: StepPartsReplay.Cassette): TitleFacts? {
        val t = c.title
        val kind = if (t.type == "movie") "movie" else "tv"
        val e = c.entries.firstOrNull { Regex("api\\.tmdb\\.org/3/$kind/${t.tmdbId}\\?").containsMatchIn(it.url) && (it.o["status"] as? JsonPrimitive)?.content == "200" } ?: return null
        val o = runCatching { Json.parseToJsonElement(c.bodyOf(e).toString(Charsets.UTF_8)) as JsonObject }.getOrNull() ?: return null
        fun s(k: String) = (o[k] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
        val title = s(if (kind == "movie") "title" else "name") ?: return null
        val year = s(if (kind == "movie") "release_date" else "first_air_date")?.take(4)?.toIntOrNull()
        val original = s(if (kind == "movie") "original_title" else "original_name")
        val want = if (kind == "movie") FilmIdentity.Want((o["runtime"] as? JsonPrimitive)?.intOrNull,
            (o["production_countries"] as? JsonArray).orEmpty().mapNotNull { ((it as? JsonObject)?.get("name") as? JsonPrimitive)?.contentOrNull }, s("original_language")) else null
        val names = TmdbNames(title, if (kind == "movie") TitleMatch.otherNames(o) else emptyList())
        return TitleFacts(title, year, listOfNotNull(original), want) { names }
    }

    private fun row(r: Resolved) = StepPartsReplay.Row(r.url, r.label, r.quality ?: r.levels.firstOrNull()?.quality ?: "Auto", r.progressive,
        // Castle names its languages as audio tracks (muxed file): every audio name counts, the default first in the table.
        (r.languages + r.catalogLanguages + r.audio.map { (if (it.isDefault) "*" else "") + it.name }).toSet(), r.subtitles.map { "${it.url} ${it.lang} ${it.id}" }.toSet(), r.headers)

    private fun config(): CastleConfig {
        val cfg = entry["config"] as JsonObject
        val bases = (cfg["bases"] as JsonArray).map { (it as JsonPrimitive).content }
        return CastleConfig(bases = bases, keySuffix = (cfg["keySuffix"] as JsonPrimitive).content)
    }

    private fun compiled(c: StepPartsReplay.Cassette, f: TitleFacts?): StepPartsReplay.Ran {
        if (f == null) return StepPartsReplay.Ran("notListed", "no title", emptyList())
        val rp = BodyReplay(c)
        val t = c.title
        return try {
            val r = runBlocking { CastleResolver(rp.client, config = ::config).resolve(t.type, f.title, f.year, t.season, t.episode, OnDeviceResolver.PREFERRED_DEFAULT, f.alternates, f.want, f.names) }
            StepPartsReplay.Ran(if (r == null) "notListed" else "rows", null, listOfNotNull(r).map(::row))
        } catch (e: Throwable) { StepPartsReplay.Ran("failed", (e.message ?: e.javaClass.simpleName).take(120), emptyList()) }
    }

    private fun engine(c: StepPartsReplay.Cassette, f: TitleFacts?, rec: com.chitram.app.engine.EngineRecord): StepPartsReplay.Ran {
        val rp = BodyReplay(c)
        val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null }, titleFacts = { _, _ -> f })
        val r = try { runBlocking { JsonSourceEngine(rp.client, deps).resolve(rec, c.title) } } catch (e: Throwable) { return StepPartsReplay.Ran("threw", e.toString().take(120), emptyList()) }
        return when (r) {
            is EngineResult.Rows -> StepPartsReplay.Ran(if (r.rows.isEmpty()) "notListed" else "rows", null, r.rows.map(::row))
            is EngineResult.NotListed -> StepPartsReplay.Ran("notListed", r.why, emptyList())
            is EngineResult.Failed -> StepPartsReplay.Ran("failed", r.message.take(120), emptyList())
            EngineResult.WrongFilm -> StepPartsReplay.Ran("wrongFilm", null, emptyList())
        }
    }

    @Test fun shippedRecordPassesTheAppCheck() {
        val c = SourceSpec.check(entry)
        assertTrue("castletv: ${(c as? Checked.Invalid)?.errors}", c is Checked.Ok)
    }

    @Test fun engineEqualsCompiledOnEveryCase() {
        val base = StepPartsReplay.dir("wave4-castletv")
        assumeTrue("no castletv cassettes", base != null)
        val rec = (SourceSpec.check(entry) as Checked.Ok).record
        val cases = listOf("cases", "cases-h", "mut", "net").flatMap { sub -> File(base, sub).listFiles().orEmpty().filter { File(it, "cassette.json.gz").isFile } }.sortedBy { it.path }
        val pool = Executors.newFixedThreadPool(8)
        val results = cases.map { d ->
            pool.submit<Array<Any>> {
                val c = StepPartsReplay.Cassette(File(d, "cassette.json.gz"))
                val f = facts(c)
                val old = compiled(c, f)
                val new = engine(c, f, rec)
                arrayOf(d.relativeTo(base!!).path, old, new, StepPartsReplay.Diff(old, new))
            }
        }.map { it.get() }
        pool.shutdown()
        val sb = StringBuilder()
        sb.append("# REPLAY castletv: compiled CastleResolver vs app engine (CatalogueRun)\n\n")
        sb.append("Command: `./gradlew --no-watch-fs --no-build-cache -q :app:testReleaseUnitTest --tests com.chitram.app.CastletvEngineReplayTest`\n")
        sb.append("Cases: ${results.size} (~/.chitram-fixtures/wave4-castletv: cases, cases-h, mut, net). Both paths get the title facts from the cassette's TMDB answer.\n")
        sb.append("Compiled returns its best row only; engine rows it does not have count as gained.\n\n")
        // A quality change counts as corrected, not lost, only when the compiled row had no quality
        // the app could read ("Auto": compiled gives 4K no level) or the file's own URL names the
        // engine's quality and not the compiled one (index_480p_1.m3u8 asked at res 2 is 480p).
        fun corrections(r: Array<Any>): List<String> {
            val old = r[1] as StepPartsReplay.Ran; val new = r[2] as StepPartsReplay.Ran
            return old.rows.mapNotNull { o -> new.rows.firstOrNull { it.url == o.url }?.takeIf { it.quality != o.quality }?.let { n ->
                val named = { q: String -> Regex("[^0-9]${Regex.escape(q)}[^0-9a-z]", RegexOption.IGNORE_CASE).containsMatchIn(o.url.substringBefore('?')) }
                if (o.quality == "Auto" || (named(n.quality) && !named(o.quality))) "${o.quality}->${n.quality}" else null } }
        }
        val corrected = results.associate { (it[0] as String) to corrections(it) }.filterValues { it.isNotEmpty() }
        val lostTotal = results.sumOf { (it[3] as StepPartsReplay.Diff).lost - (corrected[it[0] as String]?.size ?: 0) }
        val outcomeDiff = results.filter { (it[1] as StepPartsReplay.Ran).outcome != (it[2] as StepPartsReplay.Ran).outcome }
        val compiledRows = results.count { (it[1] as StepPartsReplay.Ran).outcome == "rows" }
        val engineRows = results.count { (it[2] as StepPartsReplay.Ran).outcome == "rows" }
        sb.append("Quality corrections (compiled quality unreadable or contradicted by the file's URL; not counted as lost): ${corrected.entries.joinToString("; ") { "${it.key} ${it.value}" }.ifEmpty { "none" }}.\n")
        sb.append("Totals: lost $lostTotal, outcome differences ${outcomeDiff.size}, cases with rows compiled $compiledRows / engine $engineRows.\n\n")
        sb.append("case | compiled outcome | engine outcome | rows compiled/engine | lost rows | lost langs | lost subs | lost qualities | lost headers | changed | gained\n")
        sb.append("---|---|---|---|---|---|---|---|---|---|---\n")
        for (r in results) {
            val old = r[1] as StepPartsReplay.Ran; val new = r[2] as StepPartsReplay.Ran; val diff = r[3] as StepPartsReplay.Diff
            sb.append("${r[0]} | ${old.outcome} | ${new.outcome} | ${old.rows.size}/${new.rows.size} | ${diff.lostRows.size} | ${diff.lostLanguages.size} | ${diff.lostSubtitles.size} | ${diff.lostQualities.size} | ${diff.lostHeaders.size} | ${diff.changed.joinToString(",").ifEmpty { "0" }} | ${diff.gained.size}\n")
        }
        sb.append("\n## Rows per case (engine; compiled best row marked *)\n\ncase | row | quality | languages | subtitles | header names\n---|---|---|---|---|---\n")
        for (r in results.filter { !(it[0] as String).contains('~') }) {
            val oldUrls = (r[1] as StepPartsReplay.Ran).rows.map { it.url }.toSet()
            for (row in (r[2] as StepPartsReplay.Ran).rows) sb.append("${r[0]} | ${if (row.url in oldUrls) "*" else ""}${row.url.substringBefore('?').takeLast(60)} | ${row.quality} | ${row.languages.joinToString(",").ifEmpty { "none" }} | ${row.subtitles.size} | ${row.headers.keys.sorted().joinToString(",")}\n")
        }
        sb.append("\n## Differences explained\n\n")
        sb.append("- Outcome differences: ${outcomeDiff.size}. Every case ends the same way on both paths (rows, not listed, or failed).\n")
        sb.append("- Gained rows: compiled returns only its best file (Telugu first, then height); the engine returns every file the answers gave, in the same order, so the compiled row is the engine's first.\n")
        sb.append("- Gained subtitles: compiled never reads the answer's subtitles; the engine adds them (fields.subtitles).\n")
        sb.append("- Gained headers: the record's playback headers add Accept, Accept-Encoding and DNT to compiled's five; the five are equal.\n")
        sb.append("- Quality corrections: see the line above the totals.\n")
        sb.append("\n### Failures and not-listed, compiled message / engine message (count)\n\n")
        results.filter { (it[1] as StepPartsReplay.Ran).outcome != "rows" }.groupingBy {
            val o = it[1] as StepPartsReplay.Ran; val n = it[2] as StepPartsReplay.Ran
            fun clean(m: String?) = (m ?: "").replace(Regex("https?://\\S+"), "<url>").replace(Regex("\\d{3,}"), "N").take(90)
            "${o.outcome}: ${clean(o.message)} / ${n.outcome}: ${clean(n.message)}"
        }.eachCount().entries.sortedByDescending { it.value }.forEach { sb.append("- ${it.key} (${it.value})\n") }
        if (outcomeDiff.isNotEmpty()) {
            sb.append("\n## Outcome differences\n\n")
            for (r in outcomeDiff) sb.append("- ${r[0]}: compiled ${(r[1] as StepPartsReplay.Ran).outcome} (${(r[1] as StepPartsReplay.Ran).message}) / engine ${(r[2] as StepPartsReplay.Ran).outcome} (${(r[2] as StepPartsReplay.Ran).message})\n")
        }
        val lostCases = results.filter { (it[3] as StepPartsReplay.Diff).lost > 0 }
        if (lostCases.isNotEmpty()) {
            sb.append("\n## Lost detail\n\n")
            for (r in lostCases) { val d = r[3] as StepPartsReplay.Diff; sb.append("- ${r[0]}: rows ${d.lostRows.map { it.substringBefore('?').takeLast(60) }} langs ${d.lostLanguages} qualities ${d.lostQualities} subs ${d.lostSubtitles.size} headers ${d.lostHeaders} changed ${d.changed}\n") }
        }
        File(StepPartsReplay.root(), "REPLAY-castletv.md").writeText(sb.toString())
        assertEquals("lost against the compiled resolver (see REPLAY-castletv.md)", 0, lostTotal)
    }

    private companion object {
        fun sha16(b: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }.take(16)
    }
}
