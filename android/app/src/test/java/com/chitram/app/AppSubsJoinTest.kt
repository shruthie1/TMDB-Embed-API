package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.data.SubtitleRef
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.LateSubtitles
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/**
 * The answer's own subtitle list and the side list (subtitles.request) join, no file twice, as the server
 * does since 66f8c52 (steps/4rows.js askSubtitles { late }, languagesLater.lateSubsFor). The ShowSST record
 * (finish.subtitles onlyWhenNone) on its RRR case: the answer has 103 subtitles of its own. Before, the side
 * list was never asked when the answer had its own. The rows never wait for it: a list already in joins now,
 * a later one lands through LateSubtitles. A side list that fails or hangs keeps the rows and the own list.
 * The recorded case has no side call (the old resolver never made it): the side answer here is served by a
 * local interceptor in front of the replay.
 */
class AppSubsJoinTest {
    @After fun clear() { LateSubtitles.clear() }

    private val showsst by lazy { (SourceSpec.check(StepPartsReplay.record("showsst")) as Checked.Ok).record }
    private val noDeps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null })
    private val dupUrl = "https://cache.vdrk.site/v1/vtt/movie/579974/Arabic.vtt"
    private val teUrl = "https://subs.example.net/te-side.vtt"
    private val sideBody = """[{"label":"Telugu","file":"$teUrl"},{"label":"Arabic","file":"$dupUrl"}]"""

    private fun rrr(): StepPartsReplay.Cassette {
        val dir = StepPartsReplay.dir("w4-showsst/cases/base-rrr")
        assumeTrue("no showsst base-rrr cassette", dir != null)
        return StepPartsReplay.Cassette(File(dir!!, "cassette.json.gz"))
    }

    /** The side call answered by [answer] (null: passed on to the replay, which has no recording of it). */
    private fun side(answer: ((okhttp3.Request) -> Response)?) = okhttp3.Interceptor { chain ->
        val req = chain.request()
        if ("/subtitles/" in req.url.encodedPath && answer != null) answer(req) else chain.proceed(req)
    }

    private fun ok(req: okhttp3.Request, body: String, code: Int = 200) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1)
        .code(code).message("x").body(body.toResponseBody(null)).build()

    private fun run(c: StepPartsReplay.Cassette, i: okhttp3.Interceptor): Pair<List<Resolved>, Long> = runBlocking {
        val t0 = System.nanoTime()
        val r = JsonSourceEngine(StepPartsReplay.Replay(c, i).client, noDeps).resolve(showsst, c.title)
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue("rows: $r", r is EngineResult.Rows)
        (r as EngineResult.Rows).rows to ms
    }

    /** The own list: the rows when the side call has no recording (a replay miss fails it at once). */
    private fun ownRows(c: StepPartsReplay.Cassette): List<Resolved> = run(c, side(null)).first

    private fun src(id: String, url: String, subs: List<SubtitleRef>) = Source(id = id, provider = "p", label = "P", url = url, progressive = false,
        quality = "Auto", levels = emptyList(), languages = emptyList(), selectableAudio = false, hybrid = false, subtitles = subs,
        videoCodec = null, codecString = null, unsupported = false)
    private fun source(r: Resolved, subs: List<SubtitleRef>) = src(r.key ?: r.url, r.url, subs)

    /** Telugu files first (the own Telugu, then the side one), then English, then the rest (streamSchema order). */
    private fun teluguFirst(subs: List<SubtitleRef>) {
        val te = subs.takeWhile { it.lang == "Telugu" }
        assertTrue("the side Telugu file is with the Telugu ones: ${te.map { it.url }}", te.any { it.url == teUrl })
        assertTrue("no Telugu after the first block", subs.drop(te.size).none { it.lang == "Telugu" })
        assertTrue("English next", subs.drop(te.size).takeWhile { it.lang == "English" }.size == subs.count { it.lang == "English" })
    }

    @Test fun bothListsJoinNoFileTwiceTeluguFirst() {
        val c = rrr()
        val own = ownRows(c)
        val ownSubs = own.first().subtitles
        assertEquals("the answer's own list", 103, ownSubs.size)
        assertTrue("the case's own list holds the shared file", ownSubs.any { it.url == dupUrl })

        val landed = CompletableDeferred<Pair<Set<String>, List<SubtitleRef>>>()
        LateSubtitles.listen { urls, subs -> landed.complete(urls to subs) }
        val (rows, _) = run(c, side { ok(it, sideBody) })
        assertEquals("same rows", own.map { it.url }, rows.map { it.url })
        // A side answer already in when the rows are built joins at once; else it lands right after (no wait).
        val final = rows.map { r ->
            if (r.subtitles.any { it.url == teUrl }) r.subtitles
            else {
                val got = runBlocking { withTimeoutOrNull(5_000) { landed.await() } }
                assertNotNull("the side list never reached the rows", got)
                assertTrue(r.url in got!!.first)
                LateSubtitles.join(source(r, r.subtitles)).subtitles
            }
        }
        for (subs in final) {
            assertEquals("own 103 + the new Telugu file; the shared file once", 104, subs.size)
            assertEquals("no file twice", subs.size, subs.map { it.url }.toSet().size)
            teluguFirst(subs)
            assertTrue("every own file kept", ownSubs.all { o -> subs.any { it == o } })
        }
    }

    @Test fun slowSideListDoesNotHoldTheRowsAndJoinsLate() {
        val c = rrr()
        val (ownRun, baseMs) = run(c, side(null))
        val landed = CompletableDeferred<Pair<Set<String>, List<SubtitleRef>>>()
        LateSubtitles.listen { urls, subs -> landed.complete(urls to subs) }
        val lateMs = 3_000L
        val (rows, ms) = run(c, side { Thread.sleep(lateMs); ok(it, sideBody) })
        println("subs-join slow: rows=${rows.size} in $ms ms (side call fails at once: $baseMs ms; side answers after $lateMs ms)")
        assertTrue("the rows did not wait for the side list ($ms ms)", ms < lateMs)
        assertEquals("rows and own list as with no side list", ownRun.map { it.url to it.subtitles }, rows.map { it.url to it.subtitles })
        val got = runBlocking { withTimeoutOrNull(lateMs + 7_000) { landed.await() } }
        assertNotNull("the late side list was dropped", got)
        assertEquals(rows.map { it.url }.toSet(), got!!.first)
        val joined = LateSubtitles.join(source(rows.first(), rows.first().subtitles)).subtitles
        assertEquals(104, joined.size)
        assertEquals(joined.size, joined.map { it.url }.toSet().size)
        teluguFirst(joined)
    }

    @Test fun failedSideListKeepsTheRowsAndTheOwnList() {
        val c = rrr()
        val own = ownRows(c)
        val landed = CompletableDeferred<Unit>()
        LateSubtitles.listen { _, _ -> landed.complete(Unit) }
        for (fail in listOf<(okhttp3.Request) -> Response>({ ok(it, "down", 500) }, { throw java.io.IOException("reset") }, { ok(it, "not json") })) {
            val (rows, _) = run(c, side(fail))
            assertEquals(own.map { it.url to it.subtitles }, rows.map { it.url to it.subtitles })
        }
        assertNull("nothing lands from a failed side list", runBlocking { withTimeoutOrNull(1_000) { landed.await() } })
    }

    @Test fun lateListJoinsAfterARowsOwnSubtitles() {
        val own = listOf(SubtitleRef("https://s/own.vtt", "Hindi", "a"), SubtitleRef("https://s/te.vtt", "Telugu", "b"))
        val late = listOf(SubtitleRef("https://s/te.vtt", "Telugu", "x"), SubtitleRef("https://s/en.vtt", "English", "y"))
        LateSubtitles.landed(listOf("https://x/row.m3u8"), late)
        val row = src("r", "https://x/row.m3u8", own)
        // The server's lateSubtitles test: Telugu (own), English (late), Hindi (own); the late Telugu file not twice.
        assertEquals(listOf("https://s/te.vtt", "https://s/en.vtt", "https://s/own.vtt"), LateSubtitles.join(row).subtitles.map { it.url })
        assertEquals("b", LateSubtitles.join(row).subtitles.first().id)
        LateSubtitles.landed(listOf("https://x/same.m3u8"), listOf(own[0].copy(id = "z")))
        assertEquals("nothing new: the row keeps its list", own, LateSubtitles.join(row.copy(url = "https://x/same.m3u8")).subtitles)
        assertEquals("a row with none takes the late list", late, LateSubtitles.join(row.copy(subtitles = emptyList())).subtitles)
    }
}
