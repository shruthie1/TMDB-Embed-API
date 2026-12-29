package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Compiled resolver against the served engine record, replayed from saved cassettes
 * (Wave1Replay cassette, interceptor and Diff). The record and its config section come from
 * the served document (web/public/resolve-config.json); no VM host is asked.
 */
object AppServersReplay {
    val doc: JsonObject by lazy {
        Json.parseToJsonElement(listOf(File("../web/public/resolve-config.json"), File("../../web/public/resolve-config.json")).first { it.exists() }.readText()).jsonObject
    }
    fun served(id: String): JsonObject = doc.getValue("providers").jsonArray.map { it.jsonObject }.first { (it["id"] as JsonPrimitive).content == id }
    fun section(id: String): JsonObject = doc[id] as? JsonObject ?: JsonObject(emptyMap())
    fun record(id: String): EngineRecord = when (val r = SourceSpec.check(served(id))) {
        is Checked.Ok -> r.record
        is Checked.Invalid -> error("$id served record refused: ${r.errors}")
        is Checked.Newer -> error("$id needs engine ${r.needs}")
    }
    /** The worktree root (REPLAY-<server>.md goes there). */
    val root: File = listOf(File("../.."), File("..")).first { File(it, "lib/providers/records.json").exists() }

    fun deps(c: Wave1Replay.Cassette) = EngineDeps(imdbOf = { _, _ -> c.imdb }, runtimeMinutes = { c.runtime }, now = { c.startMs },
        titleInfo = { _, _ -> c.titleYear }, config = { id, f -> section(id)[f] })

    fun runEngine(c: Wave1Replay.Cassette, rec: EngineRecord): Wave1Replay.Ran {
        val rp = Wave1Replay.Replay(c)
        val r = try { runBlocking { JsonSourceEngine(rp.client, deps(c)).resolve(rec, c.title) } }
            catch (e: Throwable) { return Wave1Replay.Ran("threw", e.toString().take(200), emptyList(), rp.requests, rp.misses) }
        return when (r) {
            is EngineResult.Rows -> Wave1Replay.Ran("rows", null, r.rows.map(Wave1Replay::project), rp.requests, rp.misses, r.proof)
            is EngineResult.NotListed -> Wave1Replay.Ran("notListed", r.why, emptyList(), rp.requests, rp.misses)
            is EngineResult.Failed -> Wave1Replay.Ran("failed", r.message, emptyList(), rp.requests, rp.misses)
            EngineResult.WrongFilm -> Wave1Replay.Ran("wrongFilm", null, emptyList(), rp.requests, rp.misses)
        }
    }

    /** The saved answer of the app's former compiled HubcloudResolver for [case] of [suite] (SavedRows), called as OnDevice did. */
    fun runHubcloud(suite: String, case: String, @Suppress("UNUSED_PARAMETER") c: Wave1Replay.Cassette): Wave1Replay.Ran = Wave1Replay.ran(SavedRows.load(suite, case))

    class Table(val markdown: String, val lost: Int, val threw: Boolean, val vmAsked: Int)

    /** Every case folder under [dirs] whose name starts with [prefix]: compiled ([old]) against engine. */
    fun table(server: String, dirs: List<File>, prefix: String, old: (suite: String, case: String, c: Wave1Replay.Cassette) -> Wave1Replay.Ran): Table {
        val rec = record(server)
        val out = StringBuilder("# $server: compiled resolver against the served engine record (cassette replay, JVM)\n\n" +
            "| case | compiled outcome | engine outcome | rows compiled/engine | lost rows | lost langs | lost subs | lost qualities | lost headers | gained |\n|---|---|---|---|---|---|---|---|---|---|\n")
        val detail = StringBuilder()
        var lost = 0; var threw = false; var vm = 0
        val pool = Executors.newFixedThreadPool(8)
        try {
            val cases = dirs.flatMap { d -> d.listFiles { f -> f.isDirectory && f.name.startsWith(prefix) }.orEmpty().toList() }.sortedBy { it.name }
            val jobs = cases.mapNotNull { case ->
                val file = File(case, "cassette.json.gz").takeIf { it.isFile } ?: return@mapNotNull null
                case.name to pool.submit<Triple<Wave1Replay.Ran, Wave1Replay.Ran, Wave1Replay.Diff>> {
                    val c = Wave1Replay.Cassette(file)
                    val a = old(case.parentFile.name, case.name, c); val b = runEngine(c, rec)
                    Triple(a, b, Wave1Replay.Diff(a, b))
                }
            }
            for ((name, j) in jobs) {
                val (a, b, d) = j.get(10, TimeUnit.MINUTES)
                lost += d.lost
                threw = threw || a.outcome == "threw" || b.outcome == "threw"
                vm += b.requests.count { VM.containsMatchIn(it) }
                fun n(x: List<Any>) = "${x.size}"
                out.append("| $name | ${a.outcome} | ${b.outcome} | ${a.rows.size}/${b.rows.size} | ${n(d.lostRows)} | ${n(d.lostLanguages)} | ${n(d.lostSubtitles)} | ${n(d.lostQualities)} | ${n(d.lostHeaders)} | ${d.gained.size} |\n")
                detail.append("\n### $name\n- compiled: ${a.outcome} ${clean(a.message)}\n- engine: ${b.outcome} ${clean(b.message)}\n")
                for (x in a.rows) detail.append("- compiled row langs=${x.languages} audio=${x.audio} q=${x.qualities} subs=${x.subtitles.size} headers=${x.headers.keys.sorted()}\n")
                for (x in b.rows) detail.append("- engine row langs=${x.languages} audio=${x.audio} q=${x.qualities} subs=${x.subtitles.size} headers=${x.headers.keys.sorted()}\n")
                if (d.lost > 0) detail.append("- LOST: rows=${d.lostRows.size} langs=${d.lostLanguages} subs=${d.lostSubtitles.size} q=${d.lostQualities} headers=${d.lostHeaders.map { it.substringBefore('=') }}\n")
                if (d.gained.isNotEmpty()) detail.append("- gained: ${d.gained.map { g -> g.substringBefore('?').replace(Regex("https://[^/ ]+"), "<host>") }}\n")
            }
        } finally { pool.shutdownNow() }
        out.append("\nTotal lost: $lost. Engine requests to our server (VM or Vercel): $vm.\n\n## Per row (languages, subtitle count, header names)\n").append(detail)
        return Table(out.toString(), lost, threw, vm)
    }

    private val VM = Regex("sslip\\.io|chtrm2?\\.vercel\\.app")
    /** No query strings or tokens in a report line. */
    private fun clean(m: String?) = m.orEmpty().replace(Regex("https?://\\S+"), "<url>").take(160)
}
