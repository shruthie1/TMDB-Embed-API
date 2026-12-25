package com.chitram.app

import androidx.media3.common.C
import com.chitram.app.data.Source
import com.chitram.app.player.RowRace
import com.chitram.app.player.RowRace.Verdict
import com.chitram.app.player.SourceJoin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

/**
 * Hedged start (RACE-SPEC-V2.md, 2026-12-24). The head plays at once and is never
 * probed. With no media bytes from it at HEDGE_START_MS, the next rows of its
 * language are probed; from HEDGE_SWITCH_MS the player moves once, to a proven row.
 *
 * Timings are scaled down here (start 100 ms, switch 300 ms, max 1000 ms, grace 50 ms)
 * so the flow runs in real time on one thread; the APK constants are checked apart.
 */
class HedgeStartTest {
    private val mainExec = Executors.newSingleThreadExecutor { Thread(it, "fake-main") }
    private val main = mainExec.asCoroutineDispatcher()
    @After fun stop() { main.close() }

    private fun row(id: String, provider: String, langs: List<String> = listOf("Telugu"), host: String = "$id.example", suspect: Boolean = false, durationSec: Double? = null) =
        Source(id, provider, provider, "https://vm/m3u8-proxy?url=https%3A%2F%2F$host%2Fm.m3u8", false, "1080p", emptyList(), langs, false, false,
            emptyList(), null, null, false, directUrl = "https://$host/m.m3u8", lengthSuspect = suspect, durationSec = durationSec)

    private val head = row("h", "vidrift")
    private val b = row("b", "castletv")
    private val c = row("c", "hubcloud")

    /** What a hedge told the player. */
    private class Seen {
        val probed = CopyOnWriteArrayList<String>()
        val switched = CopyOnWriteArrayList<RowRace.Outcome>()
        val ended = CopyOnWriteArrayList<RowRace.Outcome>()
        var switchedAt = -1L
    }

    private fun hedge(scope: kotlinx.coroutines.CoroutineScope, rows: List<Source>, seen: Seen, headBytes: () -> Boolean = { false },
                      runtimeMin: Int? = null, top: Source = head, probe: suspend (Source) -> RowRace.Result): RowRace.Hedge {
        val t0 = System.currentTimeMillis()
        return RowRace.Hedge(scope, top, rows, runtimeMin, movie = true, strict = false,
            startMs = 100, switchMs = 300, maxMs = 1_000, graceMs = 50, headBytesNow = headBytes,
            probe = { s -> seen.probed += s.id; probe(s) },
            onSwitch = { o -> seen.switched += o; seen.switchedAt = System.currentTimeMillis() - t0 },
            onEnd = { o -> seen.ended += o })
    }

    // ---- Rule 1 and 2: a healthy head is never slowed down ----

    @Test fun aHeadWithBytesBeforeTheStartIsNeverProbedOrLeft() = runBlocking(main) {
        val seen = Seen()
        val h = hedge(this, listOf(b, c), seen) { RowRace.Result(Verdict.PROVEN) }
        delay(40)
        h.headBytes()
        delay(500)
        assertEquals("no probe at all", emptyList<String>(), seen.probed)
        assertTrue(seen.switched.isEmpty())
        assertEquals(1, seen.ended.size)
        assertTrue(seen.ended.single().line.contains("head bytes@"))
        assertEquals(RowRace.Hedge.State.OVER, h.state)
    }

    @Test fun theHeadIsCheckedAgainAtTheStartTimeSoAMissedEventProbesNothing() = runBlocking(main) {
        val seen = Seen()
        hedge(this, listOf(b, c), seen, headBytes = { true }) { RowRace.Result(Verdict.PROVEN) }
        delay(500)
        assertEquals(emptyList<String>(), seen.probed)
        assertTrue(seen.switched.isEmpty())
    }

    // ---- Rule 2 and 4: a dead head ----

    @Test fun aDeadHeadIsLeftAtTheSwitchTimeForTheProvenRowOnce() = runBlocking(main) {
        val seen = Seen()
        val h = hedge(this, listOf(b, c), seen) { s -> if (s.id == "b") RowRace.Result(Verdict.PROVEN) else RowRace.Result(Verdict.REFUSED, "http 403") }
        delay(800)
        assertEquals(listOf("b", "c"), seen.probed.sorted())
        assertEquals(1, seen.switched.size)
        assertEquals("b", seen.switched.single().winner?.id)
        assertTrue("not before HEDGE_SWITCH_MS (${seen.switchedAt} ms)", seen.switchedAt >= 300)
        // Rule 6: the head left for no bytes is slow, not dead.
        assertEquals(Verdict.SLOW, seen.switched.single().results["h"]?.verdict)
        assertEquals(Verdict.REFUSED, seen.switched.single().results["c"]?.verdict)
        assertEquals(RowRace.Hedge.State.OVER, h.state)
        h.headFailed { _, _ -> error("over: the caller fails over as before") }.let { assertFalse(it) }
    }

    @Test fun aRowProvenAfterTheSwitchTimeIsMovedToOnItsProof() = runBlocking(main) {
        val seen = Seen()
        hedge(this, listOf(b), seen) { delay(400); RowRace.Result(Verdict.PROVEN) }
        delay(900)
        assertEquals("b", seen.switched.single().winner?.id)
        assertTrue(seen.switchedAt in 480..900)
    }

    @Test fun nobodyProvenByTheDeadlineLeavesTheHeadPlaying() = runBlocking(main) {
        val seen = Seen()
        val gate = CompletableDeferred<Unit>()
        hedge(this, listOf(b, c), seen) { gate.await(); RowRace.Result(Verdict.PROVEN) }
        delay(1_400)
        assertTrue(seen.switched.isEmpty())
        val end = seen.ended.single()
        assertEquals(Verdict.SLOW, end.results["b"]?.verdict)
        gate.complete(Unit)
        Unit
    }

    // ---- Rule 3: head bytes while probing ----

    @Test fun headBytesWhileProbingCancelThePendingProbesAndKeepTheFacts() = runBlocking(main) {
        val seen = Seen()
        val cancelled = CompletableDeferred<Boolean>()
        val h = hedge(this, listOf(b, c), seen) { s ->
            if (s.id == "c") RowRace.Result(Verdict.REFUSED, "image")
            else try { delay(5_000); RowRace.Result(Verdict.PROVEN) } catch (e: kotlinx.coroutines.CancellationException) { cancelled.complete(true); throw e }
        }
        delay(200)
        h.headBytes()
        delay(400)
        assertTrue("the pending probe was cancelled", cancelled.isCompleted)
        assertTrue(seen.switched.isEmpty())
        val end = seen.ended.single()
        assertEquals("the refused fact stays", Verdict.REFUSED, end.results["c"]?.verdict)
        assertNull("the cancelled probe leaves no verdict", end.results["b"])
    }

    // ---- Rule 5: the head fails outright ----

    @Test fun aHeadFailingBeforeTheStartProbesAtOnceAndTakesTheFirstProof() = runBlocking(main) {
        val seen = Seen()
        val h = hedge(this, listOf(b, c), seen) { s -> delay(if (s.id == "c") 30 else 200); RowRace.Result(Verdict.PROVEN) }
        delay(20)
        val got = CompletableDeferred<Pair<Source?, Long>>()
        val t = System.currentTimeMillis()
        assertTrue(h.headFailed { w, _ -> got.complete(w to System.currentTimeMillis() - t) })
        val (w, ms) = got.await()
        assertEquals("the first proof, not the switch time", "c", w?.id)
        assertTrue("at once ($ms ms)", ms < 250)
        assertTrue("a failed head is no switch", seen.switched.isEmpty())
    }

    @Test fun aFailedHeadWithNoProofGoesToNormalFailoverAtTheDeadline() = runBlocking(main) {
        val seen = Seen()
        val h = hedge(this, listOf(b), seen) { RowRace.Result(Verdict.REFUSED, "http 404") }
        delay(150)
        val got = CompletableDeferred<Source?>()
        h.headFailed { w, _ -> got.complete(w) }
        assertNull(withContext(Dispatchers.Default) { kotlinx.coroutines.withTimeout(2_000) { got.await() } })
    }

    // ---- Length (rule 6 of RACE-SPEC.md on proven rows) ----

    // ---- Review 2 (2026-12-24): no exit of the hedge may leave a held failure unanswered ----

    @Test fun headBytesAfterAHeldFailureAnswerTheContinuationOnceAsRecovered() = runBlocking(main) {
        val seen = Seen()
        val conts = CopyOnWriteArrayList<RowRace.Outcome>()
        val h = hedge(this, listOf(b, c), seen) { delay(800); RowRace.Result(Verdict.PROVEN) }
        delay(150)
        assertTrue(h.headFailed { w, o -> assertNull(w); conts += o })
        delay(50)
        h.headBytes() // media3 retried the segment and it landed
        delay(1_200)
        assertEquals("the held failure is answered once", 1, conts.size)
        assertTrue(conts.single().headRecovered)
        assertTrue("onEnd is not called beside it", seen.ended.isEmpty())
        assertEquals(RowRace.Hedge.State.OVER, h.state)
    }

    @Test fun cancellingDuringAHeldFailureAnswersTheContinuationAsCancelled() = runBlocking(main) {
        val seen = Seen()
        val conts = CopyOnWriteArrayList<RowRace.Outcome>()
        val h = hedge(this, listOf(b, c), seen) { delay(800); RowRace.Result(Verdict.PROVEN) }
        delay(150)
        h.headFailed { _, o -> conts += o }
        h.cancel()
        delay(1_000)
        assertEquals(1, conts.size)
        assertTrue(conts.single().cancelled)
        assertFalse(conts.single().headRecovered)
    }

    // ---- Review 3 (2026-12-25) ----

    @Test fun review1ANewerFailureOwnsTheHeldContinuation() = runBlocking(main) {
        val seen = Seen()
        val first = CopyOnWriteArrayList<Source?>()
        val second = CompletableDeferred<Source?>()
        val h = hedge(this, listOf(b), seen) { delay(400); RowRace.Result(Verdict.PROVEN) }
        delay(150)
        assertTrue(h.headFailed { w, _ -> first += w })   // direct head: a 404 segment, held
        assertTrue(h.headFailed { w, _ -> second.complete(w) }) // the fatal error of the same play follows
        assertEquals(b, withContext(Dispatchers.Default) { kotlinx.coroutines.withTimeout(2_000) { second.await() } })
        delay(100)
        assertTrue("the replaced continuation is never answered", first.isEmpty())
    }

    @Test fun review1ANewPlayOfTheSameRowReleasesTheHoldAndItsOwnFailureIsAnswered() = runBlocking(main) {
        val seen = Seen()
        val first = CopyOnWriteArrayList<Source?>()
        val second = CompletableDeferred<Source?>()
        val h = hedge(this, listOf(b), seen) { delay(400); RowRace.Result(Verdict.PROVEN) }
        delay(150)
        assertTrue(h.headFailed { w, _ -> first += w })
        h.release()                                        // a retry of the same row plays (vidout segment retry)
        assertTrue(h.headFailed { w, _ -> second.complete(w) }) // the retry fails too
        assertEquals(b, withContext(Dispatchers.Default) { kotlinx.coroutines.withTimeout(2_000) { second.await() } })
        delay(100)
        assertTrue(first.isEmpty())
        val play = body(vmText(), "play")
        assertTrue("play() of the hedge's head releases a hold of an older play",
            play.contains("raceRun?.takeIf { it.head.id == row.id }?.release()"))
    }

    @Test fun review2EveryViewerPickStopsTheHedgeAndASwitchNeverOverridesOne() {
        val vm = vmText()
        val ch = body(vm, "choose")
        val line = ch.lines().first { it.contains("raceRun?.cancel(); raceRun = null") }
        for (k in listOf("\"src\"", "\"lang\"", "\"trk\"", "\"q\"", "\"add\"", "\"pair\"")) assertTrue("$k cancels the hedge", line.contains(k))
        val sw = body(vm, "playChecked")
        assertTrue("onSwitch respects a viewer pick", sw.contains("!judged && !viewerChose && phase == Phase.Playing"))
        // A pick that keeps the failed head on screen (track, quality) hands it to today's handler after the pick.
        val held = body(vm, "hedgeHeld")
        assertTrue(held.contains("if (out.cancelled && !framedThisPlay) viewModelScope.launch { yield(); if (request === r && current?.id == s.id && playSeq == seq && !judged && !framedThisPlay && phase == Phase.Playing) rerun() }"))
    }

    @Test fun aFailedHeadTriesItsRetryBeforeTheHedgeHoldsAndBytesUnjudgeThePlay() {
        val vm = vmText()
        fun before(fn: String, first: String) {
            val b = body(vm, fn)
            val i = b.indexOf(first); val j = b.indexOf("hedgeHeld(")
            assertTrue("$fn: $first present", i >= 0); assertTrue("$fn: hedgeHeld present", j >= 0)
            assertTrue("$fn: $first runs before the hedge holds the failure", i < j)
        }
        before("onLoadFailed", "segmentRetryOnce(")
        assertFalse("onCertError has no proxy retry", body(vm, "onCertError").contains("FallBack("))
        assertFalse("handleError has no proxy retry", body(vm, "handleError").contains("FallBack("))
        assertFalse("onLoadFailed has no proxy retry", body(vm, "onLoadFailed").contains("FallBack("))
        assertFalse("onLoadFailed's cert branch goes to onCertError first", body(vm, "onLoadFailed").lines().any { it.contains("isCertError") && it.contains("hedgeHeld(") })
        val held = body(vm, "hedgeHeld")
        assertTrue("bytes, a frame or a cancel give the play back to its watchdogs", held.contains("if (out.headRecovered || out.cancelled || framedThisPlay) { judged = false"))
        assertTrue("a later play of the row is not touched", held.contains("playSeq == seq"))
    }

    // Review 2, item 3: the track and the arc are one ring. Since 2026-12-25 both live in one
    // drawable per size (res/drawable/loader_ring_<dp>.xml, PlayerUi.Loader): the track and the
    // tail stroke the same circle path, so they cannot drift apart at any size.
    @Test fun theSpinnerTrackSitsUnderThePlatformArcAtEverySize() {
        val ui = File(root(), "ui/common/PlayerScreen.kt").readText()
        val fn = ui.substring(ui.indexOf("private fun RenderThreadSpinner("))
        val body = fn.substring(0, fn.indexOf("\n}\n"))
        assertTrue(body.contains("PlayerUi.Loader.drawable(size)"))
        val res = File(root(), "../../../../res/drawable")
        for (dp in listOf(40, 44, 56)) {
            val xml = File(res, "loader_ring_$dp.xml").readText()
            val paths = Regex("""android:name="(track|tail)"[^>]*?android:pathData="([^"]+)"""").findAll(xml).map { it.groupValues[2] }.toList()
            assertEquals("track and tail at $dp dp", 2, paths.size)
            assertEquals("one ring at $dp dp", paths[0], paths[1])
        }
    }

    @Test fun aShorterCopyNeverReplacesAFullLengthHeadAndAWrongLengthNeverWins() = runBlocking(main) {
        val seen = Seen()
        val full = row("h", "vidrift", durationSec = 9_000.0)
        hedge(this, listOf(b, c), seen, runtimeMin = 150, top = full) { s ->
            if (s.id == "b") RowRace.Result(Verdict.PROVEN, durationSec = 7_000.0) else RowRace.Result(Verdict.PROVEN, durationSec = 600.0)
        }
        delay(800)
        assertTrue(seen.switched.isEmpty())
        assertEquals(RowRace.Length.SHORTER, seen.ended.single().results["b"]?.length)
        assertEquals(RowRace.Length.MISMATCH, seen.ended.single().results["c"]?.length)
    }

    // ---- Which rows are probed (RACE-SPEC.md, unchanged) ----

    @Test fun theHeadIsNeverProbedAndItsProviderAndHostAreNotProbedAgain() {
        val rows = listOf(head, row("h2", "vidrift", host = "z.example"), row("x", "mapple", host = "h.example"), b, c, row("d", "vidout"))
        val pick = RowRace.hedgeRows(rows, head, "Telugu", picked = false)
        assertEquals("RACE_ROWS - 1 rows", listOf("b", "c"), pick.rows.map { it.id })
    }

    @Test fun teluguFirstAndNeverAnotherLanguage() {
        val rows = listOf(head, row("hi", "mapple", listOf("Hindi")), row("u", "vidout", emptyList()), b)
        assertEquals(listOf("b"), RowRace.hedgeRows(rows, head, "Telugu", false).rows.map { it.id })
    }

    @Test fun suspectNetMirrorDeadAndPickedRowsStayOut() {
        val rows = listOf(head, row("s", "mapple", suspect = true), row("n", "netmirror"), row("v", "vaplayer"), row("dead", "vidout"), b)
        assertEquals(listOf("b"), RowRace.hedgeRows(rows, head, "Telugu", false, dead = setOf("dead")).rows.map { it.id })
        assertEquals("viewer-pick", RowRace.hedgeRows(rows, head, "Telugu", picked = true).why)
        assertEquals("one-row", RowRace.hedgeRows(listOf(head), head, "Telugu", false).why)
    }

    // ---- The head-bytes signal ----

    @Test fun onlyRealMediaOfThisPlayCountsAsHeadBytes() {
        val seg = 180_000L
        assertTrue(RowRace.headHasBytes(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_VIDEO, ours = true, bytesLoaded = seg))
        assertTrue("muxed TS", RowRace.headHasBytes(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_DEFAULT, ours = true, bytesLoaded = seg))
        assertFalse("init segment", RowRace.headHasBytes(C.DATA_TYPE_MEDIA_INITIALIZATION, C.TRACK_TYPE_VIDEO, true, seg))
        assertFalse("audio only", RowRace.headHasBytes(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_AUDIO, true, seg))
        assertFalse("an old row's late load", RowRace.headHasBytes(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_VIDEO, ours = false, bytesLoaded = seg))
        assertFalse("a 72 byte image with HTTP 200", RowRace.headHasBytes(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_VIDEO, true, 72))
        assertFalse("a playlist", RowRace.headHasBytes(C.DATA_TYPE_MANIFEST, C.TRACK_TYPE_UNKNOWN, true, seg))
        assertTrue("mp4: buffered data", RowRace.mp4HasBytes(progressive = true, bufferedMs = 40))
        assertFalse(RowRace.mp4HasBytes(progressive = true, bufferedMs = 0))
        assertFalse("HLS uses the load event", RowRace.mp4HasBytes(progressive = false, bufferedMs = 40))
    }

    // ---- Item 5: the hedge with joins, Back, a pick, a title change, low memory ----

    @Test fun aLateJoinDuringAProbeNeitherRestartsNorBlocksTheHedge() = runBlocking(main) {
        val seen = Seen()
        val joins = SourceJoin.Ordered<SourceJoin.Snap>()
        var list = listOf(head, b, c)
        var labels = emptyMap<String, String>()
        val h = hedge(this, RowRace.hedgeRows(list, head, "Telugu", false).rows, seen) { s -> delay(150); if (s.id == "b") RowRace.Result(Verdict.PROVEN) else RowRace.Result(Verdict.UNKNOWN) }
        delay(150)
        // The ?full=1 answer lands while the probes run: it adds a Telugu row and new languages on b.
        val late = row("late", "showsst")
        val joined = launch {
            joins.run(read = { SourceJoin.Snap(list, labels, emptyMap(), emptySet()) }, same = SourceJoin::same, alive = { true },
                compute = { s -> SourceJoin.prepare(s.sources.map { if (it.id == "b") it.copy(languages = listOf("Telugu", "Tamil")) else it } + late, s) },
                apply = { p -> list = p.sources; labels = p.labels })
        }
        joined.join()
        delay(700)
        assertEquals("late rows never join a running hedge", listOf("b", "c"), seen.probed.sorted())
        val w = seen.switched.single().winner!!
        // The switch plays the newest copy of the winner: languages from the join are kept.
        assertEquals(listOf("Telugu", "Tamil"), RowRace.freshCopy(list, w).languages)
        assertEquals(RowRace.Hedge.State.OVER, h.state)
    }

    @Test fun backAPickOrATitleChangeDuringAProbeStopsEverythingAndLateResultsAreIgnored() = runBlocking(main) {
        val seen = Seen()
        val cancelled = CompletableDeferred<Boolean>()
        val h = hedge(this, listOf(b, c), seen) {
            try { delay(5_000); RowRace.Result(Verdict.PROVEN) } catch (e: kotlinx.coroutines.CancellationException) { cancelled.complete(true); throw e }
        }
        delay(150)
        h.cancel()
        delay(600)
        assertTrue("the probe fetch was cut", cancelled.isCompleted)
        assertTrue(seen.switched.isEmpty())
        assertTrue("no callback after cancel", seen.ended.isEmpty())
        assertFalse("a failure after cancel is the caller's as before", h.headFailed { _, _ -> error("over") })
    }

    @Test fun playerWiringCancelsTheHedgeOnBackPickTitleChangeAndAnyOtherRow() {
        val vm = vmText()
        assertTrue("Back", body(vm, "leave").contains("raceRun?.cancel(); raceRun = null"))
        assertTrue("a viewer pick", Regex("""if \(p\[0] in setOf\([^)]*"src"[^)]*\)\) \{ raceRun\?\.cancel\(\); raceRun = null""").containsMatchIn(vm))
        assertTrue("a title change or a new resolve", body(vm, "resolve").contains("raceRun?.cancel(); raceRun = null"))
        assertTrue("another row on screen (lateSwitch, language pick, failover)", body(vm, "play").contains("stopHedgeUnless(row)"))
        // At most one switch per title, and the switch only from the head that is still on screen.
        assertTrue(vm.contains("hedgeSwitched = true"))
        assertTrue(body(vm, "playChecked").contains("!hedgeSwitched"))
    }

    @Test fun headBytesComeFromTheLoadEventAndTheBufferForMp4() {
        val vm = vmText()
        assertTrue(Regex("""RowRace\.headHasBytes\(mediaLoadData\.dataType, mediaLoadData\.trackType, playLoads\.ours\(""").containsMatchIn(vm))
        assertTrue(vm.contains("RowRace.mp4HasBytes("))
        assertFalse("v1 decide/settle are gone", vm.contains("run.decide()") || vm.contains("run.settle()"))
    }

    @Test fun theApkDeclaresBothHedgeTimingsAsConstVal() {
        val kt = File(root(), "player/RowRace.kt").readText()
        // web/test/raceGuard.test.js reads `const val NAME = <digits and _>L?`.
        for (n in listOf("RACE_ROWS", "RACE_GRACE_MS", "RACE_MAX_MS", "PROVEN_NO_FRAME_MS", "RACE_MP4_BYTES", "RACE_MIN_SEGMENT_BYTES", "HEDGE_START_MS", "HEDGE_SWITCH_MS"))
            assertTrue("$n", Regex("""const val $n\s*(?::\s*\w+)?\s*=\s*[\d_]+L?\s""").containsMatchIn(kt))
        assertEquals(1_500L, RowRace.HEDGE_START_MS)
        assertEquals(4_000L, RowRace.HEDGE_SWITCH_MS)
        assertEquals(262_144, RowRace.RACE_MP4_BYTES)
    }

    private fun root() = listOf(File("src/main/java/com/chitram/app"), File("app/src/main/java/com/chitram/app")).first { it.isDirectory }
    private fun vmText() = File(root(), "player/PlayerVm.kt").readText()
    private fun body(text: String, name: String): String {
        val at = Regex("""\n    (private |internal |override )?(suspend )?fun $name\(""").find(text)?.range?.first ?: error("$name not found")
        val end = Regex("""\n    (private |internal |override )?(suspend )?fun """).find(text, at + 10)?.range?.first ?: text.length
        return text.substring(at, end)
    }
}
