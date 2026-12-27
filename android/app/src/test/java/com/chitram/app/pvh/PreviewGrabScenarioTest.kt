package com.chitram.app.pvh

import androidx.media3.test.utils.robolectric.ShadowMediaCodecConfig
import com.chitram.app.player.FrameGrabber
import com.chitram.app.player.PlayerVm
import com.chitram.app.player.SeekPreviewRules
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The seek-preview decoder (FrameGrabber) on a HubCloud-shaped row: the real 579974 master shape
 * (12 audio, .css audio playlists, .js master, .html video, image-typed segments), played direct on
 * the device. The main player gets the trimmed master; the preview source (previewSourceFor) has no
 * playlist interceptor, so it gets the untrimmed one. Uncaught exceptions on any thread are collected
 * and must stay empty. Real time: out of the normal suite. Run:
 *   ./gradlew :app:testDebugUnitTest -Ppvh --rerun --no-watch-fs --no-build-cache --tests '*PreviewGrabScenarioTest*'
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class PreviewGrabScenarioTest {
    @get:Rule val codecs: ShadowMediaCodecConfig = ShadowMediaCodecConfig.forAllSupportedMimeTypes()
    @get:Rule val name = org.junit.rules.TestName()
    private lateinit var h: Harness
    private var hub: HubHost? = null
    private val uncaught = CopyOnWriteArrayList<String>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    @After fun done() {
        scope.cancel()
        hub?.let { hb -> if (::h.isInitialized) h.mark("hub responses:\n" + hb.log.joinToString("\n")) }
        if (::h.isInitialized) h.close()
        hub?.close()
    }

    private val vm get() = h.vm

    private fun start(bytesPerSec: Int) {
        OUT.mkdirs()
        val hb = HubHost(bytesPerSec = bytesPerSec, real = "579974").also { hub = it }
        val langs = listOf("Hindi", "English", "Tamil", "Telugu", "Kannada", "Malayalam")
        val dev = deviceRow("hubcloud", hb.host, "Telugu").copy(url = hb.masterUrl, headers = mapOf("Referer" to "http://hub.lan/"),
            audioTagsOnly = true, languages = langs, audioLanguages = langs)
        h = Harness(logFile = File(OUT, "${name.methodName}.log"), devices = listOf(Device("hubcloud", listOf(dev), delayMs = 300)))
        // After the harness: its own default handler only logs.
        Thread.setDefaultUncaughtExceptionHandler { t, e -> uncaught += "${t.name}: $e\n${e.stackTraceToString().take(2000)}"; h.mark("UNCAUGHT on ${t.name}: $e") }
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("silverline", "good.test", listOf("Hindi"))))
        h.begin(FILM)
        h.run(120_000) { vm.framed || vm.phase is PlayerVm.Phase.Failed }
        assertTrue("hubcloud must frame first: ${h.snapshot()}", vm.framed && vm.current?.provider == "hubcloud")
        assertTrue("the row must be grabbable", SeekPreviewRules.grabbable(vm.current))
    }

    private fun room() = SeekPreviewRules.mainHasRoom(vm.framed, vm.buffering, vm.positionMs, vm.bufferedMs, vm.durationMs)
    private fun grabber() = FrameGrabber(h.app, vm.previewSourceFor(vm.current!!), 160)
    private fun grabThreads() = Thread.getAllStackTraces().keys.count { it.isAlive && it.name == "chitram-previewgrab" }
    private fun playbackThreads() = Thread.getAllStackTraces().keys.count { it.isAlive && it.name == "ExoPlayer:Playback" }

    /** Waits for [d] while the main looper runs; returns its value, or "pending". */
    private fun <T> await(d: Deferred<T>, maxMs: Long): Any? { h.run(maxMs) { d.isCompleted }; return if (d.isCompleted) runCatching { d.getCompleted() }.fold({ it }, { "threw $it" }) else "pending" }

    private fun record(line: String) { h.mark("RESULT $line"); File(OUT, "previewgrab-results.tsv").appendText("${name.methodName}\t$line\n") }

    /** 30 quick grabs, each cancelled by the next after 100 ms (a held key or a drag), then one awaited grab. */
    @Test fun thirtyQuickGrabsThenOne() {
        start(2_000_000)
        h.run(30_000) { vm.durationMs > 0 && vm.bufferedMs >= vm.durationMs - 1_000 }
        val threads0 = grabThreads(); val players0 = playbackThreads()
        val bytes0 = hub!!.bytesSent.get(); val asked0 = hub!!.requested.size
        val g = grabber()
        var prev: kotlinx.coroutines.Job? = null
        var cancelled = 0
        for (i in 0 until 30) {
            prev?.let { if (it.isActive) { it.cancel(); cancelled++ } }
            prev = scope.async { g.grab(i * 1_000L) }
            h.run(100)
        }
        val last = scope.async { g.grab(20_000L) }
        val got = await(last, 20_000)
        val bytes = hub!!.bytesSent.get() - bytes0
        val asked = hub!!.requested.toList().drop(asked0)
        record("lastGrab=${got?.let { it::class.simpleName }} dead=${g.dead} cancelled=$cancelled previewBytes=$bytes perGrab=${bytes / 31} " +
            "previewChildren=${asked.size} audioPlaylists=${asked.count { it.startsWith("audio:") }} $asked")
        g.release()
        h.run(3_000) { grabThreads() == threads0 && playbackThreads() == players0 }
        record("afterRelease grabThreads=${grabThreads()} (was $threads0) playbackThreads=${playbackThreads()} (was $players0)")
        assertEquals("uncaught: $uncaught", 0, uncaught.size)
        assertEquals("the preview must load no audio playlist: $asked", 0, asked.count { it.startsWith("audio:") })
        // The lowest variant is asked first. Robolectric's codec shadow refuses its avc1.4d001f profile, so media3
        // moves on to 720p here; a device that decodes Main profile stays on the first playlist.
        assertEquals("the preview must ask the lowest variant first: $asked", "video:480p", asked.firstOrNull { it.startsWith("video:") })
        assertEquals("grab thread left after release", threads0, grabThreads())
        assertEquals("preview player left after release", players0, playbackThreads())
        assertTrue("main must still play hubcloud: ${h.snapshot()}", vm.framed && vm.current?.provider == "hubcloud")
    }

    /**
     * Room lost while a grab waits (still preparing). The waiting grab ends at once; every load stops,
     * playlists too; the preview outlives the 4 s media3 stuck-buffering window (it used to go dead with
     * "Playback stuck buffering and not loading"); once room is back a later grab loads again.
     */
    @Test fun roomLostMidGrab() {
        start(2_000_000)
        h.run(30_000) { vm.durationMs > 0 && vm.bufferedMs >= vm.durationMs - 1_000 }
        val g = grabber()
        val first = scope.async { g.grab(10_000L) }
        h.run(50)
        g.room = false
        val lostAt = System.currentTimeMillis()
        val r1 = await(first, FrameGrabber.READY_MS + 2_000)
        val endMs = System.currentTimeMillis() - lostAt
        h.run(300)
        val bytesAtLoss = hub!!.bytesSent.get()
        h.run(6_000) { g.dead }
        val bytesNoRoom = hub!!.bytesSent.get() - bytesAtLoss
        val deadAfterWait = g.dead
        val r2 = await(scope.async { g.grab(12_000L) }, 2_000)
        g.room = true
        val bytesBack = hub!!.bytesSent.get()
        val again = scope.async { g.grab(14_000L) }
        val r3 = await(again, 15_000)
        val bytesAfterRoom = hub!!.bytesSent.get() - bytesBack
        record("midGrab=$r1 endedInMs=$endMs noRoomGrab=$r2 bytesWhileNoRoom=$bytesNoRoom deadAfter6s=$deadAfterWait " +
            "afterRoom=${r3?.let { it::class.simpleName }} bytesAfterRoom=$bytesAfterRoom dead=${g.dead}")
        g.release(); h.run(1_000)
        assertEquals("uncaught: $uncaught", 0, uncaught.size)
        assertNull("the waiting grab ends empty", r1)
        assertTrue("the waiting grab must end at once on lost room, took $endMs ms", endMs < 1_000)
        assertNull("a grab without room must not run", r2)
        assertEquals("no load, playlists included, while room is off", 0L, bytesNoRoom)
        assertFalse("lost room must not end the preview for the row", deadAfterWait)
        assertTrue("a grab after room is back loads again", bytesAfterRoom > 0)
    }

    /** Release while a grab waits: the grab ends empty at once, nothing throws, nothing is left. */
    @Test fun releaseMidGrab() {
        start(2_000_000)
        h.run(30_000) { vm.durationMs > 0 && vm.bufferedMs >= vm.durationMs - 1_000 }
        val threads0 = grabThreads(); val players0 = playbackThreads()
        val g = grabber()
        val first = scope.async { g.grab(10_000L) }
        h.run(50)
        g.release()
        val relAt = System.currentTimeMillis()
        val r1 = await(first, FrameGrabber.READY_MS + 2_000)
        val endMs = System.currentTimeMillis() - relAt
        val r2 = await(scope.async { g.grab(12_000L) }, 2_000)
        h.run(3_000) { grabThreads() == threads0 && playbackThreads() == players0 }
        record("midGrab=$r1 endedInMs=$endMs afterRelease=$r2 grabThreads=${grabThreads()} (was $threads0) playbackThreads=${playbackThreads()} (was $players0)")
        assertEquals("uncaught: $uncaught", 0, uncaught.size)
        assertNull(r1); assertNull(r2)
        assertTrue("the waiting grab must end at once on release, took $endMs ms", endMs < 1_000)
        assertEquals(threads0, grabThreads())
        assertEquals(players0, playbackThreads())
    }

    /** Grabs while the viewer seeks, then a server switch (choose src) which releases the preview (stopPreviews). */
    @Test fun seekThenServerSwitch() {
        start(2_000_000)
        h.run(30_000) { vm.durationMs > 0 && vm.bufferedMs >= vm.durationMs - 1_000 }
        val threads0 = grabThreads(); val players0 = playbackThreads()
        val g = grabber()
        val stop: () -> Unit = { g.release() }
        vm.addPreviewStop(stop)
        val grabs = (0 until 5).map { i -> scope.async { g.grab(i * 5_000L) }.also { vm.seekTo(i * 5_000L); h.run(200) } }
        val other = vm.sources.firstOrNull { it.provider == "silverline" }
        h.mark("switch to ${other?.id}")
        if (other != null) vm.choose("src:${other.id}")
        grabs.forEach { await(it, 6_000) }
        h.run(20_000) { vm.framed && vm.current?.provider == "silverline" }
        vm.removePreviewStop(stop)
        h.run(3_000) { grabThreads() == threads0 && playbackThreads() == players0 }
        record("switchedTo=${vm.current?.provider} framed=${vm.framed} grabResults=${grabs.map { if (it.isCompleted) runCatching { it.getCompleted()?.let { b -> b::class.simpleName } }.getOrElse { e -> "threw $e" } else "pending" }} " +
            "grabThreads=${grabThreads()} (was $threads0) playbackThreads=${playbackThreads()} (was $players0)")
        assertTrue("no other server row", other != null)
        assertEquals("uncaught: $uncaught", 0, uncaught.size)
        assertEquals(threads0, grabThreads())
        assertEquals(players0, playbackThreads())
    }

    /**
     * Main keeps priority on a slow shared pipe (78 KB/s): the screen sets room from mainHasRoom twice a
     * second; grabs every 500 ms. Records main rebuffers and preview bytes while room was false.
     */
    @Test fun mainKeepsPriorityOnSlowLink() {
        start(78_000)
        val g = grabber()
        var rebuffers = 0; var wasBuffering = vm.buffering
        var noRoomTicks = 0; var bytesNoRoom = 0L
        var last = hub!!.bytesSent.get()
        val t0 = System.currentTimeMillis()
        var nextGrab = 0L; var nextRoom = 0L
        var pending: Deferred<*>? = null
        var asked = 0; var got = 0
        vm.play()
        while (System.currentTimeMillis() - t0 < 25_000) {
            val now = System.currentTimeMillis() - t0
            if (now >= nextRoom) {
                val r = room()
                val b = hub!!.bytesSent.get()
                if (!g.room) bytesNoRoom += b - last
                last = b
                g.room = r
                if (!r) noRoomTicks++
                nextRoom = now + 500
            }
            if (now >= nextGrab && room() && (pending == null || pending.isCompleted)) {
                if (pending?.let { runCatching { it.getCompleted() }.getOrNull() } != null) got++
                pending = scope.async { g.grab((now / 1_000) * 1_000L) }
                asked++
                nextGrab = now + 500
            }
            h.run(50)
            if (vm.buffering && !wasBuffering) rebuffers++
            wasBuffering = vm.buffering
        }
        record("grabsAsked=$asked framesGot=$got noRoomTicks=$noRoomTicks bytesWhileNoRoom=$bytesNoRoom mainRebuffers=$rebuffers " +
            "pos=${vm.positionMs} buffered=${vm.bufferedMs} dur=${vm.durationMs} dead=${g.dead}")
        g.release(); h.run(1_000)
        assertEquals("uncaught: $uncaught", 0, uncaught.size)
        assertTrue("main must still play hubcloud: ${h.snapshot()}", vm.framed && vm.current?.provider == "hubcloud")
    }

    companion object { val OUT = File("build/pvh") }
}
