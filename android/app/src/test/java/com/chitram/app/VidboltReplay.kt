package com.chitram.app

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import java.io.File
import java.net.URL
import java.net.URLClassLoader
import java.util.zip.GZIPInputStream

/**
 * Harness for the VidBolt (record `multimovies`) replay: the 114 recorded cases in
 * ~/.chitram-fixtures/w4-multimovies/cases (list: work/vidbolt/lists-all.txt), each run in a fresh
 * class loader through [VidboltCaseRun] on one side ("compiled" or "engine"), and the diff of two runs.
 * Raw cassettes never enter the repo.
 */
object VidboltReplay {
    val home: File = File(System.getProperty("user.home"), ".chitram-fixtures")
    val list = File(home, "work/vidbolt/lists-all.txt")
    /** The recorded cases. Absent on a clean checkout (raw cassettes never enter the repo). */
    val recordings = File(home, "w4-multimovies/cases")

    fun cases(): List<File> = list.readLines().map { it.trim() }.filter { it.isNotEmpty() }.map(::File)

    fun cassette(dir: File): JsonObject =
        Json.parseToJsonElement(GZIPInputStream(File(dir, "cassette.json.gz").inputStream().buffered(1 shl 16)).readBytes().toString(Charsets.UTF_8)).jsonObject

    fun spec(dir: File): JsonObject = Json.parseToJsonElement(File(dir, "spec.json").readText()).jsonObject

    /** Child-first for com.chitram.* (fresh statics per run); everything else from the test loader. */
    class Isolated(urls: Array<URL>, parent: ClassLoader) : URLClassLoader(urls, parent) {
        override fun loadClass(name: String, resolve: Boolean): Class<*> = synchronized(this) {
            if (!name.startsWith("com.chitram.")) return super.loadClass(name, resolve)
            val c = findLoadedClass(name) ?: try { findClass(name) } catch (e: ClassNotFoundException) { super.loadClass(name, false) }
            if (resolve) resolveClass(c)
            c
        }
    }

    private val urls: Array<URL> = System.getProperty("java.class.path").split(File.pathSeparator).filter { it.isNotBlank() }.map { File(it).toURI().toURL() }.toTypedArray()

    /** One side of one case in its own loader. */
    fun run(side: String, cassette: JsonObject, spec: JsonObject, record: JsonObject): JsonObject {
        Isolated(urls, VidboltReplay::class.java.classLoader).use { cl ->
            val k = cl.loadClass("com.chitram.app.VidboltCaseRun")
            check(k.classLoader === cl) { "isolation failed: VidboltCaseRun came from ${k.classLoader}" }
            check(cl.loadClass("com.chitram.app.resolve.MultiMoviesResolver").classLoader === cl) { "isolation failed: MultiMoviesResolver shared" }
            check(cl.loadClass("com.chitram.app.engine.PhasedRun").classLoader === cl) { "isolation failed: PhasedRun shared" }
            val m = k.getMethod("run", String::class.java, JsonObject::class.java, JsonObject::class.java, JsonObject::class.java)
            return try { m.invoke(null, side, cassette, spec, record) as JsonObject }
            catch (e: java.lang.reflect.InvocationTargetException) { throw e.targetException }
        }
    }

    data class Row(val key: String, val url: String, val label: String, val qualities: Set<String>, val languages: Set<String>,
                   val subtitles: Set<String>, val headers: Map<String, String>, val progressive: Boolean, val dash: Boolean,
                   val sinks: Boolean, val incomplete: Boolean, val late: Boolean) {
        val telugu get() = languages.any { it.equals("Telugu", true) || it.equals("tel", true) || it.equals("te", true) }
    }
    class Phase(val name: String, val outcome: String, val message: String?, val rows: List<Row>, val healed: Boolean, val ms: Long)
    class Ran(val side: String, val phases: List<Phase>, val misses: List<String>, val requests: Int, val reused: Int, val notes: List<String>, val timeline: List<String> = emptyList()) {
        val outcomes get() = phases.joinToString(">") { it.outcome }
        val rowCounts get() = phases.joinToString(">") { it.rows.size.toString() }
        val refused get() = phases.any { it.outcome == "refused" }
        val ran get() = phases.any { it.outcome != "skipped" && it.outcome != "refused" }
    }

    private fun strs(a: Any?) = (a as? JsonArray).orEmpty().map { (it as JsonPrimitive).content }
    private fun row(o: JsonObject) = Row((o["key"] as JsonPrimitive).content, (o["url"] as JsonPrimitive).content, (o["label"] as JsonPrimitive).content,
        strs(o["qualities"]).toSet(), strs(o["languages"]).toSet(), strs(o["subtitles"]).toSet(),
        (o["headers"] as JsonObject).mapValues { (it.value as JsonPrimitive).content },
        b(o, "progressive"), b(o, "dash"), b(o, "sinks"), b(o, "incomplete"), b(o, "late"))
    private fun clean(l: String) = l.replace(Regex("https?://\\S+"), "<url>").take(80)
    private fun b(o: JsonObject, k: String) = (o[k] as? JsonPrimitive)?.booleanOrNull == true

    fun parse(o: JsonObject): Ran = Ran((o["side"] as JsonPrimitive).content,
        (o["phases"] as JsonArray).map { it as JsonObject }.map { p ->
            // A late row (onLate) counts beside the returned rows: keyed apart, so a row that is late on one side and returned on the other shows.
            Phase((p["phase"] as JsonPrimitive).content, (p["outcome"] as JsonPrimitive).content, (p["message"] as? JsonPrimitive)?.contentOrNull,
                (p["rows"] as JsonArray).map { row(it as JsonObject) } + (p["late"] as? JsonArray).orEmpty().map { row(it as JsonObject) },
                b(p, "healed"), (p["ms"] as? JsonPrimitive)?.content?.toLongOrNull() ?: 0)
        }, strs(o["misses"]), (o["requests"] as JsonPrimitive).content.toInt(), (o["reused"] as JsonPrimitive).content.toInt(), strs(o["notes"]), strs(o["timeline"]))

    /** Old against new over every phase: what new lost, changed and gained. Rows match by master key plus late flag. */
    class Diff(old: Ran, new: Ran) {
        /** Every call whose outcome differs; split below by row count (engine fewer = lost, more = gained, same = changed). */
        val outcomeDiffs = mutableListOf<String>()
        val outcomeLost = mutableListOf<String>(); val outcomeGained = mutableListOf<String>(); val outcomeSame = mutableListOf<String>()
        val lostRows = mutableListOf<String>(); val lostLanguages = mutableListOf<String>(); val lostSubtitles = mutableListOf<String>()
        val lostQualities = mutableListOf<String>(); val lostHeaders = mutableListOf<String>(); val changed = mutableListOf<String>()
        val gained = mutableListOf<String>(); val lostTelugu = mutableListOf<String>()
        /** Label wording per change: "compiled" -> "engine" (labels are names and qualities; any URL is cut). */
        val labelChanges = mutableListOf<Pair<String, String>>()
        init {
            for ((i, o) in old.phases.withIndex()) {
                val n = new.phases.getOrNull(i)
                if (n == null || n.outcome != o.outcome) {
                    val t = "${o.name} ${o.outcome}/${n?.outcome} rows ${o.rows.size}/${n?.rows?.size ?: 0}"
                    outcomeDiffs += t
                    val nn = n?.rows?.size ?: 0
                    when { nn < o.rows.size -> outcomeLost += t; nn > o.rows.size -> outcomeGained += t; else -> outcomeSame += t }
                }
                val nRows = n?.rows.orEmpty()
                val byKey = nRows.associateBy { it.key to it.late }
                for (r in o.rows) {
                    val m = byKey[r.key to r.late]
                    if (m == null) { lostRows += "${o.name} ${r.key.takeLast(60)}${if (r.late) " (late)" else ""}"; if (r.telugu) lostTelugu += "${o.name} row ${r.key.takeLast(40)}"; continue }
                    (r.languages - m.languages).forEach { lostLanguages += "${o.name} $it" }
                    if (r.telugu && !m.telugu) lostTelugu += "${o.name} lang ${r.key.takeLast(40)}"
                    (r.subtitles - m.subtitles).forEach { lostSubtitles += "${o.name} $it" }
                    (r.qualities - m.qualities).forEach { lostQualities += "${o.name} $it" }
                    r.headers.filter { (k, v) -> m.headers[k] != v }.forEach { (k, _) -> lostHeaders += "${o.name} $k" }
                    if (r.label != m.label) labelChanges += clean(r.label) to clean(m.label)
                    listOf("label" to (r.label != m.label), "kind" to (r.progressive != m.progressive || r.dash != m.dash),
                        "sinks" to (r.sinks != m.sinks), "incomplete" to (r.incomplete != m.incomplete)).filter { it.second }.forEach { changed += "${o.name} ${it.first}" }
                    (m.languages - r.languages).forEach { gained += "${o.name} lang $it" }
                    (m.subtitles - r.subtitles).forEach { _ -> gained += "${o.name} subtitle" }
                    (m.headers.keys - r.headers.keys).forEach { gained += "${o.name} header $it" }
                }
                val oKeys = o.rows.map { it.key to it.late }.toSet()
                nRows.filter { (it.key to it.late) !in oKeys }.forEach { gained += "${o.name} row" }
                if (o.healed != (n?.healed ?: false)) changed += "${o.name} healed"
            }
        }
        /** Real losses: facts the new side does not have (Telugu is inside rows and langs, counted apart too). */
        val lost get() = outcomeLost.size + lostRows.size + lostLanguages.size + lostSubtitles.size + lostQualities.size + lostHeaders.size
        /** Same row, a flag or the label differs (label, kind, sinks, incomplete, healed). */
        fun changedBy(kind: String) = changed.count { it.endsWith(" $kind") }
        /** Any difference at all (for compiled against compiled). */
        val any get() = lost + outcomeGained.size + outcomeSame.size + changed.size + gained.size
    }
}
