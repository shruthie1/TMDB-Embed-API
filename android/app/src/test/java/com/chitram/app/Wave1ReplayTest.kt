package com.chitram.app

import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Wave 1: old app path against the new record, replayed from the saved cassettes (no network).
 * silverline and atlantic: engine 1 record (old) against the engine 3 draft (new).
 * vidout: the compiled VidoutResolver (old) against the engine 3 draft (new).
 * Skips when the cassette folder is missing (set -Dchitram.wave1 or CHITRAM_WAVE1).
 * The table goes to build/wave1-kotlin-table.md.
 *
 * Report mode (env CHITRAM_WAVE1_REPORT=<label>, used for the mutated cassettes of the gate,
 * S/moves/tool/gate.sh): no assertion on lost rows; the table and a tab-separated file with full
 * row addresses go to <cassette folder>/_out/kotlin-<label>/ (private: signed URLs stay out of
 * the repo and S/moves). A mutated `hang` answer waits for the call's own time limit
 * ([Wave1Replay.Replay]), so cases run 8 at a time.
 */
class Wave1ReplayTest {
    private val servers = listOf("silverline", "atlantic", "vidout")

    private class One(val name: String, val old: Wave1Replay.Ran, val new: Wave1Replay.Ran, val d: Wave1Replay.Diff, val oldMs: Long, val newMs: Long)
    private class Pass(val table: String, val tsv: String, val lost: Int, val threw: Boolean)

    @Test fun oldAgainstNew() {
        val dir = Wave1Replay.fixturesDir()
        assumeTrue("no wave 1 cassettes", dir != null)
        val report = (System.getProperty("chitram.wave1.report") ?: System.getenv("CHITRAM_WAVE1_REPORT"))?.takeIf { it.matches(Regex("[A-Za-z0-9_.-]{1,40}")) }
        if (report != null) {
            // Report mode: the mutated set, and (CHITRAM_WAVE1_BASE) the unbroken cases it was made from.
            val o = File(dir, "_out/kotlin-$report").apply { mkdirs() }
            val p = pass(dir!!)
            File(o, "table.md").writeText(p.table)
            File(o, "rows.tsv").writeText(p.tsv)
            System.getenv("CHITRAM_WAVE1_BASE")?.let(::File)?.takeIf { it.isDirectory }?.let { b ->
                val q = pass(b)
                File(o, "base-table.md").writeText(q.table)
                File(o, "base-rows.tsv").writeText(q.tsv)
            }
            println("[wave1-replay] report ${o.path}: lost ${p.lost}, threw ${p.threw}")
            return
        }
        val p = pass(dir!!)
        File("build/wave1-kotlin-table.md").apply { parentFile?.mkdirs() }.writeText(p.table)
        println(p.table)
        assertEquals("a path threw (see build/wave1-kotlin-table.md)", false, p.threw)
        assertEquals("lost rows, languages, subtitles, qualities or headers (see build/wave1-kotlin-table.md)", 0, p.lost)
    }

    private fun pass(dir: File): Pass {
        val out = StringBuilder("| case | old | new | rows old/new | lost rows | lost langs | lost subs | lost qualities | lost headers | gained | requests old/new | misses old/new |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n")
        val detail = StringBuilder()
        val tsv = StringBuilder("case\told\tnew\toldMsg\tnewMsg\toldRows\tnewRows\tlost\tgained\toldReq\tnewReq\toldMs\tnewMs\n")
        var lost = 0
        var threw = false
        val pool = Executors.newFixedThreadPool(8)
        try {
            for (server in servers) {
                val (oldEntry, oldRec) = Wave1Replay.record(server, "old")
                val (_, newRec) = Wave1Replay.record(server, "new")
                assertNotNull("$server new record does not pass SourceSpec.check", newRec)
                val cases = dir.listFiles { f -> f.isDirectory && f.name.startsWith("$server-") }!!.sortedBy { it.name }
                val jobs = cases.mapNotNull { case ->
                    val file = File(case, "cassette.json.gz").takeIf { it.isFile } ?: return@mapNotNull null
                    pool.submit<One> {
                        val c = Wave1Replay.Cassette(file)
                        val a0 = System.nanoTime()
                        val old = if (server == "vidout") Wave1Replay.runVidout(c, oldEntry["config"] as? JsonObject, c.title)
                            else Wave1Replay.runEngine(c, assertNotNullR(oldRec, "$server old"), c.title)
                        val a1 = System.nanoTime()
                        val new = Wave1Replay.runEngine(c, newRec!!, c.title)
                        One(case.name, old, new, Wave1Replay.Diff(old, new), (a1 - a0) / 1_000_000, (System.nanoTime() - a1) / 1_000_000)
                    }
                }
                for (j in jobs) {
                    val r = j.get(10, TimeUnit.MINUTES)
                    val (old, new, d) = Triple(r.old, r.new, r.d)
                    lost += d.lost
                    threw = threw || old.outcome == "threw" || new.outcome == "threw"
                    fun n(x: List<Any>) = if (x.isEmpty()) "0" else "${x.size}"
                    out.append("| ${r.name} | ${old.outcome} | ${new.outcome} | ${old.rows.size}/${new.rows.size} | ${n(d.lostRows)} | ${n(d.lostLanguages)} | ${n(d.lostSubtitles)} | ${n(d.lostQualities)} | ${n(d.lostHeaders)} | ${d.gained.size} | ${old.requests.size}/${new.requests.size} | ${old.misses.size}/${new.misses.size} |\n")
                    detail.append("\n### ${r.name}\n- old: ${old.outcome} ${old.message.orEmpty()} proof=${old.proof}\n- new: ${new.outcome} ${new.message.orEmpty()} proof=${new.proof}\n")
                    for (x in old.rows) detail.append("- old row langs=${x.languages} audio=${x.audio} q=${x.qualities} subs=${x.subtitles.size} headers=${x.headers.keys.sorted()}\n")
                    for (x in new.rows) detail.append("- new row langs=${x.languages} audio=${x.audio} q=${x.qualities} subs=${x.subtitles.size} headers=${x.headers.keys.sorted()}\n")
                    if (d.lost > 0) detail.append("- LOST: rows=${d.lostRows.map(::hostOnly)} langs=${d.lostLanguages} subs=${d.lostSubtitles.size} q=${d.lostQualities} headers=${d.lostHeaders.map { it.substringBefore('=') }}\n")
                    if (d.gained.isNotEmpty()) detail.append("- gained: ${d.gained.map(::hostOnly)}\n")
                    for (m in old.misses) detail.append("- old miss: ${hostOnly(m)}\n")
                    for (m in new.misses) detail.append("- new miss: ${hostOnly(m)}\n")
                    fun clean(t: String?) = t.orEmpty().replace('\t', ' ').replace('\n', ' ')
                    tsv.append(listOf(r.name, old.outcome, new.outcome, clean(old.message), clean(new.message),
                        old.rows.joinToString(" ") { it.url }, new.rows.joinToString(" ") { it.url },
                        "${d.lost}:${d.lostRows.size}/${d.lostLanguages}/${d.lostSubtitles.size}/${d.lostQualities}/${d.lostHeaders.map { it.substringBefore('=') }}",
                        d.gained.joinToString(" ").let(::clean), old.requests.size, new.requests.size, r.oldMs, r.newMs).joinToString("\t")).append('\n')
                }
            }
        } finally { pool.shutdownNow() }
        return Pass("# Wave 1 Kotlin old against new (cassette replay)\n\n$out\n## Detail\n$detail", tsv.toString(), lost, threw)
    }

    /** A miss line without its query string (signed tokens stay out of the table). */
    private fun hostOnly(m: String) = m.substringBefore('?')

    private fun <T> assertNotNullR(v: T?, what: String): T { assertNotNull("$what record does not pass SourceSpec.check", v); return v!! }
}
