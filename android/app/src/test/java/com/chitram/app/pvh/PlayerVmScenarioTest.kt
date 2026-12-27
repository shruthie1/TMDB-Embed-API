package com.chitram.app.pvh

import android.net.ConnectivityManager
import androidx.media3.test.utils.robolectric.ShadowMediaCodecConfig
import com.chitram.app.player.PlayerVm
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.io.File

/**
 * The real PlayerVm, the real ExoPlayer (Robolectric codecs), a fake network and
 * fake on-device rows. Real time: every number is wall-clock ms from start().
 * Each test writes OUT/<name>.log and one line of OUT/results.tsv before it asserts.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class PlayerVmScenarioTest {
    @get:Rule val codecs: ShadowMediaCodecConfig = ShadowMediaCodecConfig.forAllSupportedMimeTypes()
    @get:Rule val name = org.junit.rules.TestName()
    private lateinit var h: Harness

    private fun harness(devices: List<Device> = emptyList()): Harness {
        OUT.mkdirs()
        h = Harness(logFile = File(OUT, "${name.methodName}.log"), devices = devices)
        return h
    }

    @After fun done() { if (::h.isInitialized) h.close() }

    private val vm get() = h.vm
    private fun playingOn(provider: String) = vm.framed && vm.isPlaying && vm.current?.provider == provider
    private fun failed() = vm.phase is PlayerVm.Phase.Failed
    private fun idOf(provider: String) = vm.sources.first { it.provider == provider }.id
    /** Attempts per row id, in order: the loop check. */
    private fun rowsTried() = vm.attempts.map { a -> vm.sources.firstOrNull { it.id == a.id }?.provider ?: a.id }

    private fun result(verdict: String, ms: Long) {
        val line = listOf(name.methodName, verdict, "${ms}ms", "rows=${rowsTried().joinToString(">")}", h.snapshot()).joinToString("\t")
        h.mark("RESULT $line")
        File(OUT, "results.tsv").appendText(line + "\n")
    }

    private fun noLoop(maxPerRow: Int = 2) {
        val per = vm.attempts.groupingBy { it.id }.eachCount()
        assertTrue("a row was started more than $maxPerRow times: $per", per.values.all { it <= maxPerRow })
    }

    private fun goOffline() {
        h.net.offline = true
        val cm = h.app.getSystemService(ConnectivityManager::class.java)
        val n = cm.activeNetwork
        shadowOf(cm).setDefaultNetworkActive(false)
        shadowOf(cm).setActiveNetworkInfo(null)
        if (n != null) shadowOf(cm).networkCallbacks.forEach { it.onLost(n) }
        h.mark("network lost (offline=${com.chitram.app.player.NetState.offline(cm)})")
    }

    private var savedInfo: android.net.NetworkInfo? = null
    private fun rememberNetwork() { savedInfo = h.app.getSystemService(ConnectivityManager::class.java).activeNetworkInfo }

    private fun goOnline() {
        h.net.offline = false
        val cm = h.app.getSystemService(ConnectivityManager::class.java)
        shadowOf(cm).setActiveNetworkInfo(savedInfo)
        shadowOf(cm).setDefaultNetworkActive(true)
        val n = cm.activeNetwork
        h.onlineCaps()
        if (n != null) shadowOf(cm).networkCallbacks.forEach { it.onAvailable(n) }
        h.mark("network back (offline=${com.chitram.app.player.NetState.offline(cm)})")
    }

    // ---- 1. dead first row --------------------------------------------------

    @Test fun s01_deadFirstRow() {
        harness()
        h.net.hosts["dead.test"] = Host.Dead(8_000)
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu")), Row("netmirror", "good.test", listOf("Telugu")), Row("silverline", "good.test", listOf("Hindi"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        result(if (playingOn("netmirror")) "netmirror" else "OTHER", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        assertEquals("te", h.audioLang())
        noLoop()
    }

    @Test fun s01b_hangingFirstRow() {
        harness()
        h.net.hosts["hang.test"] = Host.Hang
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "hang.test", listOf("Telugu")), Row("netmirror", "good.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        result(if (playingOn("netmirror")) "netmirror" else "OTHER", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        assertEquals("te", h.audioLang())
        noLoop()
    }

    // ---- 2. every row dead --------------------------------------------------

    @Test fun s02_everyRowDead() {
        harness()
        h.net.hosts["dead.test"] = Host.Dead(3_000)
        h.net.hosts["hang.test"] = Host.Hang
        h.net.hosts["gone.test"] = Host.Status(404)
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu")), Row("hubcloud", "hang.test", listOf("Telugu")), Row("vidrock", "gone.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(150_000) { failed() }
        result(if (failed()) "failed" else "NO-END", ms)
        assertTrue("no end state in 150 s: ${h.snapshot()}", failed())
        noLoop()
    }

    // ---- 3. hand pick that hangs (the reported case) ------------------------

    private fun startOnNetmirror(extra: List<Row> = emptyList(), devices: List<Device> = emptyList(), langs: List<String> = listOf("Telugu")) {
        harness(devices)
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("netmirror", "good.test", langs)) + extra)
        h.begin(FILM)
        h.run(20_000) { playingOn("netmirror") && vm.positionMs > 1_500 }
        assertTrue("netmirror did not start: ${h.snapshot()}", playingOn("netmirror"))
    }

    @Test fun s03_handPickHangs_vmRow() {
        startOnNetmirror(listOf(Row("hubcloud", "hang.test", listOf("Telugu"))))
        h.net.hosts["hang.test"] = Host.Hang
        val t = System.currentTimeMillis()
        h.mark("hand pick hubcloud")
        vm.playSource(idOf("hubcloud"))
        h.run(90_000) { (vm.current?.provider != "hubcloud" && vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        result(if (playingOn("netmirror")) "back-to-netmirror" else "STUCK", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        assertEquals("te", h.audioLang())
        noLoop()
    }

    @Test fun s03b_handPickHangs_deviceRow() {
        startOnNetmirror(devices = listOf(Device("hubcloud", listOf(deviceRow("hubcloud", "hang.test", "Telugu")))))
        h.net.hosts["hang.test"] = Host.Hang
        h.run(3_000) { vm.sources.any { it.provider == "hubcloud" } }
        val t = System.currentTimeMillis()
        h.mark("hand pick hubcloud (device row)")
        vm.playSource(idOf("hubcloud"))
        h.run(90_000) { (vm.current?.provider != "hubcloud" && vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        h.mark("re-resolves: ${h.resolveCalls}")
        result(if (playingOn("netmirror")) "back-to-netmirror" else "STUCK", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        assertEquals("te", h.audioLang())
        // The same url that gave no answer is not played a second time (VM-row twin s03 is back in ~8 s).
        assertEquals("hubcloud started more than once: ${rowsTried()}", 1, rowsTried().count { it == "hubcloud" })
        assertTrue("hand pick with no answer took ${ms}ms to go back", ms <= 12_000)
    }

    @Test fun s03c_handPickBytesNoFrame_deviceRow() {
        // HubCloud on the phone: playlists answer, segments trickle (202 KB in 38 s).
        startOnNetmirror(devices = listOf(Device("hubcloud", listOf(deviceRow("hubcloud", "slow.test", "Telugu")))))
        h.net.hosts["slow.test"] = Host.Slow(600)
        h.run(3_000) { vm.sources.any { it.provider == "hubcloud" } }
        val t = System.currentTimeMillis()
        h.mark("hand pick hubcloud (device row, trickle)")
        vm.playSource(idOf("hubcloud"))
        h.run(120_000) { (vm.current?.provider != "hubcloud" && vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        h.mark("re-resolves: ${h.resolveCalls}")
        result(if (playingOn("netmirror")) "back-to-netmirror" else "STUCK", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        noLoop()
    }

    @Test fun s03e_handPickBytesNoFrame_vmRow() {
        startOnNetmirror(listOf(Row("hubcloud", "slow.test", listOf("Telugu"))))
        h.net.hosts["slow.test"] = Host.Slow(600)
        val t = System.currentTimeMillis()
        h.mark("hand pick hubcloud (vm row, trickle)")
        vm.playSource(idOf("hubcloud"))
        h.run(120_000) { (vm.current?.provider != "hubcloud" && vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        result(if (playingOn("netmirror")) "back-to-netmirror" else "STUCK", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        noLoop()
    }

    // ---- reported case: Atlantic dies, the failover lands on HubCloud ------

    @Test fun s03d_atlanticDead_failoverToHangingHubcloud() {
        harness(listOf(Device("hubcloud", listOf(deviceRow("hubcloud", "hang.test", "Telugu")), delayMs = 300)))
        h.net.hosts["dead.test"] = Host.Dead(8_000)
        h.net.hosts["hang.test"] = Host.Hang
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu")), Row("silverline", "good.test", listOf("Hindi"))))
        h.begin(FILM)
        val ms = h.run(120_000) { vm.framed || failed() }
        h.mark("re-resolves: ${h.resolveCalls}")
        result(when { vm.framed -> "framed-${vm.current?.provider}"; failed() -> "failed"; else -> "NO-END" }, ms)
        assertTrue("no end state: ${h.snapshot()}", vm.framed || failed())
        assertEquals("the no-answer hubcloud url was played again after its re-resolve: ${rowsTried()}", 1, rowsTried().count { it == "hubcloud" })
    }

    // ---- 4. hand pick that fails, then the return to the old row -----------

    @Test fun s04_handPickRefused_backToOld() {
        startOnNetmirror(listOf(Row("hubcloud", "gone.test", listOf("Telugu"))))
        h.net.hosts["gone.test"] = Host.Status(404)
        val pos = vm.player.currentPosition
        val t = System.currentTimeMillis()
        h.mark("hand pick hubcloud at ${pos}ms")
        vm.playSource(idOf("hubcloud"))
        h.run(60_000) { (vm.current?.provider != "hubcloud" && vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        h.mark("back at ${vm.player.currentPosition}ms (left at ${pos}ms)")
        result(if (playingOn("netmirror")) "back-to-netmirror pos=${vm.player.currentPosition}/${pos}" else "STUCK", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        assertTrue("position lost: ${vm.player.currentPosition} vs $pos", vm.player.currentPosition >= pos - 1_000)
        assertEquals("te", h.audioLang())
        noLoop()
    }

    @Test fun s04b_handPickDead_backToOld() {
        startOnNetmirror(listOf(Row("hubcloud", "dead.test", listOf("Telugu"))))
        h.net.hosts["dead.test"] = Host.Dead(2_000)
        val pos = vm.player.currentPosition
        val t = System.currentTimeMillis()
        h.mark("hand pick hubcloud at ${pos}ms")
        vm.playSource(idOf("hubcloud"))
        h.run(60_000) { (vm.current?.provider != "hubcloud" && vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        result(if (playingOn("netmirror")) "back-to-netmirror pos=${vm.player.currentPosition}/${pos}" else "STUCK", ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        assertTrue("position lost: ${vm.player.currentPosition} vs $pos", vm.player.currentPosition >= pos - 1_000)
        noLoop()
    }

    // ---- 5. only one Telugu row ---------------------------------------------

    @Test fun s05_onlyOneTeluguRow() {
        harness()
        h.net.hosts["good.test"] = Host.Good()
        h.net.hosts["good2.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("silverline", "good.test", listOf("Hindi")), Row("vidrock", "good.test", listOf("Tamil")), Row("cineverse", "good2.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(30_000) { vm.framed || failed() }
        result(if (playingOn("cineverse")) "cineverse audio=${h.audioLang()}" else "OTHER", ms)
        assertTrue(h.snapshot(), playingOn("cineverse"))
        assertEquals("te", h.audioLang())
    }

    @Test fun s05b_onlyTeluguRowDead() {
        harness()
        h.net.hosts["good.test"] = Host.Good()
        h.net.hosts["dead.test"] = Host.Dead(4_000)
        h.net.vmJson = vmAnswer(listOf(Row("silverline", "good.test", listOf("Hindi")), Row("cineverse", "dead.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        h.run(1_000)
        result(when { vm.framed -> "framed-${vm.current?.provider} notice='${vm.notice}'"; failed() -> "failed"; else -> "NO-END" }, ms)
        assertTrue(h.snapshot(), vm.framed || failed())
        if (vm.framed && vm.current?.provider == "silverline") assertTrue("notice does not say Telugu is gone: '${vm.notice}'", vm.notice.contains("No Telugu server left"))
        noLoop()
    }

    // ---- 6. slow row ----------------------------------------------------------

    @Test fun s06_slowOnlyRow() {
        harness()
        h.net.hosts["slowh.test"] = Host.Good(delayMs = 3_000)
        h.net.vmJson = vmAnswer(listOf(Row("cineverse", "slowh.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        result(when { vm.framed -> "framed"; failed() -> "failed"; else -> "NO-END" }, ms)
        assertTrue("the only row, slow but alive, must play: ${h.snapshot()}", vm.framed)
        noLoop()
    }

    @Test fun s06b_slowRowWithFastTwin() {
        harness()
        h.net.hosts["slowh.test"] = Host.Good(delayMs = 3_000)
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("cineverse", "slowh.test", listOf("Telugu")), Row("netmirror", "good.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        result(when { vm.framed -> "framed-${vm.current?.provider}"; failed() -> "failed"; else -> "NO-END" }, ms)
        assertTrue(h.snapshot(), vm.framed)
        assertEquals("te", h.audioLang())
        noLoop()
    }

    // ---- 7. network lost and back -------------------------------------------

    @Test fun s07_networkLostMidPlay() {
        startOnNetmirror()
        rememberNetwork()
        goOffline()
        h.run(6_000)
        val t = System.currentTimeMillis()
        goOnline()
        h.run(30_000) { vm.framed && vm.isPlaying && !vm.offline }
        val ms = System.currentTimeMillis() - t
        result(if (playingOn("netmirror") && !vm.offline) "resumed" else "NOT-RESUMED", ms)
        assertTrue(h.snapshot(), playingOn("netmirror") && !vm.offline)
        noLoop()
    }

    @Test fun s07b_networkLostBeforeFirstFrame() {
        harness()
        h.net.hosts["good.test"] = Host.Good(delayMs = 1_500)
        h.net.vmJson = vmAnswer(listOf(Row("netmirror", "good.test", listOf("Telugu")), Row("cineverse", "good.test", listOf("Telugu"))))
        rememberNetwork()
        h.begin(FILM)
        h.run(1_000) { vm.phase == PlayerVm.Phase.Playing }
        goOffline()
        h.run(8_000)
        val t = System.currentTimeMillis()
        goOnline()
        h.run(40_000) { (vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        h.mark("tried while offline: ${rowsTried()}")
        result(when { vm.framed -> "framed-${vm.current?.provider}"; failed() -> "failed"; else -> "NO-END" }, ms)
        assertTrue(h.snapshot(), vm.framed && vm.isPlaying)
        noLoop()
    }

    // ---- 8. language pick before and after tracks ---------------------------

    @Test fun s08_languagePickBeforeTracks() {
        harness()
        h.net.hosts["good.test"] = Host.Good(delayMs = 400)
        h.net.vmJson = vmAnswer(listOf(Row("netmirror", "good.test", listOf("Telugu", "Hindi"))))
        h.begin(FILM)
        h.run(3_000) { vm.phase == PlayerVm.Phase.Playing }
        h.mark("pick Hindi before tracks (tracks=${vm.tracks.groups.size})")
        vm.choose("lang:Hindi")
        val ms = h.run(30_000) { vm.framed && h.audioLang() == "hi" }
        h.run(2_000)
        result("audio=${h.audioLang()} notice='${vm.notice}'", ms)
        assertEquals("Hindi pick before tracks lost: ${h.snapshot()}", "hi", h.audioLang())
    }

    @Test fun s08b_languagePickAfterTracks() {
        startOnNetmirror(langs = listOf("Telugu", "Hindi"))
        h.mark("pick Hindi after tracks")
        vm.choose("lang:Hindi")
        val ms = h.run(30_000) { vm.framed && h.audioLang() == "hi" }
        h.run(1_500)
        val hi = h.audioLang()
        h.mark("pick Telugu again")
        vm.choose("lang:Telugu")
        val ms2 = h.run(30_000) { vm.framed && h.audioLang() == "te" }
        result("hi=$hi in ${ms}ms, te=${h.audioLang()} in ${ms2}ms notice='${vm.notice}'", ms + ms2)
        assertEquals("hi", hi)
        assertEquals("te", h.audioLang())
    }

    // ---- 9. next episode or back during a wait ------------------------------

    @Test fun s09_backDuringWait() {
        harness()
        h.net.hosts["dead.test"] = Host.Dead(8_000)
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu")), Row("netmirror", "good.test", listOf("Telugu"))))
        h.begin(FILM)
        h.run(3_000)
        h.mark("back (leave)")
        vm.leave()
        val leftAt = System.currentTimeMillis()
        val before = h.net.log.size
        h.run(15_000)
        val after = h.net.log.drop(before).filter { "good.test" in it || "dead.test" in it }
        val att = vm.attempts.size
        result("media-requests-after-leave=${after.size} state=${vm.player.playbackState} items=${vm.player.mediaItemCount} attempts=$att", System.currentTimeMillis() - leftAt)
        assertTrue("media loads after Back: $after", after.isEmpty())
        assertEquals("player not idle after Back", androidx.media3.common.Player.STATE_IDLE, vm.player.playbackState)
        assertEquals(0, vm.player.mediaItemCount)
    }

    @Test fun s09b_nextEpisodeDuringWait() {
        harness()
        h.net.hosts["dead.test"] = Host.Dead(8_000)
        h.net.hosts["good.test"] = Host.Good()
        val ep1 = com.chitram.app.player.PlayRequest(type = "tv", id = 900002, title = "Show", season = 1, episode = 1)
        val ep2 = ep1.copy(episode = 2)
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu")), Row("netmirror", "dead.test", listOf("Telugu"))))
        h.begin(ep1)
        h.run(3_000)
        h.net.vmJson = vmAnswer(listOf(Row("cineverse", "good.test", listOf("Telugu"), file = "master.m3u8")))
        h.mark("next episode")
        val t = System.currentTimeMillis()
        vm.start(ep2)
        h.run(30_000) { (vm.framed && vm.isPlaying) || failed() }
        val ms = System.currentTimeMillis() - t
        h.run(10_000) // an ep1 timer must not move ep2
        result("row=${vm.current?.provider} req=${vm.request?.episode} framed=${vm.framed}", ms)
        assertEquals(2, vm.request?.episode)
        assertTrue(h.snapshot(), playingOn("cineverse"))
    }

    // ---- 10. late rows ----------------------------------------------------------

    @Test fun s10_lateRowsAfterDeadHead() {
        harness()
        h.net.hosts["dead.test"] = Host.Dead(3_000)
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu"))), partial = true)
        h.net.fullJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu")), Row("netmirror", "good.test", listOf("Telugu"))))
        h.net.fullDelayMs = 6_000
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        result(when { vm.framed -> "framed-${vm.current?.provider}"; failed() -> "failed"; else -> "NO-END" }, ms)
        assertTrue(h.snapshot(), playingOn("netmirror"))
        assertEquals("te", h.audioLang())
        noLoop()
    }

    @Test fun s10b_lateTeluguWhileHindiPlays() {
        harness()
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("silverline", "good.test", listOf("Hindi"))), partial = true)
        h.net.fullJson = vmAnswer(listOf(Row("silverline", "good.test", listOf("Hindi")), Row("netmirror", "good.test", listOf("Telugu"))))
        h.net.fullDelayMs = 4_000
        h.begin(FILM)
        h.run(30_000) { playingOn("netmirror") }
        h.run(1_000)
        result("row=${vm.current?.provider} audio=${h.audioLang()}", System.currentTimeMillis() - h.t0)
        assertTrue("late Telugu row did not replace Hindi: ${h.snapshot()}", playingOn("netmirror"))
        noLoop()
    }

    // ---- 11. a late label change ---------------------------------------------

    @Test fun s11_lateLabelChange() {
        harness()
        h.net.hosts["good.test"] = Host.Good()
        h.net.hosts["good2.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("silverline", "good.test", listOf("Hindi")), Row("vidrock", "good2.test", emptyList())), partial = true)
        h.net.fullJson = vmAnswer(listOf(Row("silverline", "good.test", listOf("Hindi")), Row("vidrock", "good2.test", listOf("Telugu"))))
        h.net.fullDelayMs = 4_000
        h.begin(FILM)
        h.run(30_000) { playingOn("vidrock") }
        h.run(1_000)
        result("row=${vm.current?.provider} audio=${h.audioLang()} labels=${vm.sources.map { it.provider + ":" + it.languages }}", System.currentTimeMillis() - h.t0)
        assertTrue("relabelled Telugu row not taken: ${h.snapshot()}", playingOn("vidrock"))
        noLoop()
    }

    // ---- re-resolve that brings a new signed URL ---------------------------

    @Test fun s03f_reResolveWithNewUrlGetsItsTry() {
        // Same as s03d, but the device re-resolve returns a fresh URL on a host that answers.
        harness(listOf(Device("hubcloud", listOf(deviceRow("hubcloud", "hang.test", "Telugu")), delayMs = 300, again = listOf(deviceRow("hubcloud", "good.test", "Telugu")))))
        h.net.hosts["dead.test"] = Host.Dead(8_000)
        h.net.hosts["hang.test"] = Host.Hang
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "dead.test", listOf("Telugu")), Row("silverline", "good.test", listOf("Hindi"))))
        h.begin(FILM)
        val ms = h.run(120_000) { vm.framed || failed() }
        h.mark("re-resolves: ${h.resolveCalls}")
        result(when { vm.framed -> "framed-${vm.current?.provider}"; failed() -> "failed"; else -> "NO-END" }, ms)
        assertTrue("the new hubcloud url did not play: ${h.snapshot()}", vm.framed && vm.current?.provider == "hubcloud")
        noLoop()
    }

    // ---- slow but working rows and a normal rebuffer must not switch --------

    /** The only row at 14 KB/s (media needs about 11.5 KB/s): it plays and is never cut. */
    @Test fun s12_slowButWorkingOnlyRow() {
        harness()
        h.net.hosts["slow.test"] = Host.Slow(14_000)
        h.net.vmJson = vmAnswer(listOf(Row("cineverse", "slow.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        h.run(40_000) { failed() || vm.current?.provider != "cineverse" }
        result(when { failed() -> "failed"; vm.current?.provider == "cineverse" && vm.framed -> "kept-cineverse"; else -> "LEFT-${vm.current?.provider}" }, ms)
        assertTrue("slow but working row was cut: ${h.snapshot()}", vm.framed && !failed() && vm.current?.provider == "cineverse")
        assertEquals(1, rowsTried().count { it == "cineverse" })
    }

    /**
     * The only row trickles (600 B/s): it shows a frame, then buffers with play bursts
     * (Robolectric's clock never moves the play position, so this is the one way to get
     * mid-play buffering here). Bytes keep coming and no other row exists: kept, not Failed.
     */
    @Test fun s12b_tricklingLastRowKept() {
        harness()
        h.net.hosts["slow.test"] = Host.Slow(600)
        h.net.vmJson = vmAnswer(listOf(Row("cineverse", "slow.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed || failed() }
        h.run(60_000) { failed() || vm.current?.provider != "cineverse" }
        result(when { failed() -> "failed"; vm.current?.provider == "cineverse" && vm.framed -> "kept-cineverse"; else -> "LEFT-${vm.current?.provider}" }, ms)
        assertTrue("the last row, slow with bytes coming, was cut: ${h.snapshot()}", vm.framed && !failed() && vm.current?.provider == "cineverse")
    }

    /** A seek past the buffer meets a 20 s network gap: it rebuffers, then plays on. No switch, though another row exists. */
    @Test fun s13_rebufferAfterSeekDoesNotSwitch() {
        harness()
        h.net.hosts["slow.test"] = Host.Slow(14_000)
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("cineverse", "slow.test", listOf("Telugu")), Row("netmirror", "good.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed && vm.isPlaying }
        val first = vm.current?.provider
        h.run(3_000)
        val host = if (first == "netmirror") "good.test" else "slow.test"
        h.net.hosts[host] = Host.Slow(if (first == "netmirror") 1_000_000 else 14_000, pauseUntil = System.currentTimeMillis() + 20_000)
        h.mark("network gap on $first's host: 20 s; seek to 24 s")
        vm.seekTo(24_000)
        var rebuffered = false
        h.run(45_000) { if (vm.buffering) rebuffered = true; failed() || vm.current?.provider != first }
        h.mark("rebuffered=$rebuffered")
        result(when { failed() -> "failed"; vm.current?.provider == first -> "kept-$first rebuffered=$rebuffered"; else -> "SWITCHED-${vm.current?.provider}" }, ms)
        assertTrue("the seek never rebuffered, so the test proves nothing", rebuffered)
        assertTrue("a rebuffer switched rows: ${h.snapshot()}", !failed() && vm.current?.provider == first)
        assertEquals(1, rowsTried().count { it == first })
    }

    // ---- stall clock and hand picks ---------------------------------------------

    /** A silent device row picked by hand goes back; picked again with the same URL from the device, it is not played again. */
    @Test fun s03g_rePickOfSilentDeviceRowNotReplayed() {
        startOnNetmirror(devices = listOf(Device("hubcloud", listOf(deviceRow("hubcloud", "hang.test", "Telugu")))))
        h.net.hosts["hang.test"] = Host.Hang
        h.run(3_000) { vm.sources.any { it.provider == "hubcloud" } }
        vm.playSource(idOf("hubcloud"))
        h.run(30_000) { vm.current?.provider == "netmirror" && vm.framed && vm.isPlaying }
        val calls = h.resolveCalls.size
        val t = System.currentTimeMillis()
        h.mark("pick hubcloud again")
        vm.playSource(idOf("hubcloud"))
        h.run(15_000) { h.resolveCalls.size > calls && vm.notice.contains("still gives no answer") }
        h.run(2_000)
        val ms = System.currentTimeMillis() - t
        result(if (playingOn("netmirror")) "stayed-netmirror notice='${vm.notice}' resolves=${h.resolveCalls.size - calls}" else "row=${vm.current?.provider}", ms)
        assertTrue("no fresh resolve before the second pick", h.resolveCalls.size > calls)
        assertEquals("the same dead URL was played again: ${rowsTried()}", 1, rowsTried().count { it == "hubcloud" })
        assertTrue(h.snapshot(), playingOn("netmirror"))
    }

    /** The same, but the device gives a fresh URL that answers: the second pick plays it. */
    @Test fun s03h_rePickOfSilentDeviceRowWithFreshUrlPlays() {
        startOnNetmirror(devices = listOf(Device("hubcloud", listOf(deviceRow("hubcloud", "hang.test", "Telugu")), again = listOf(deviceRow("hubcloud", "good2.test", "Telugu")))))
        h.net.hosts["hang.test"] = Host.Hang
        h.net.hosts["good2.test"] = Host.Good()
        h.run(3_000) { vm.sources.any { it.provider == "hubcloud" } }
        vm.playSource(idOf("hubcloud"))
        h.run(30_000) { vm.current?.provider == "netmirror" && vm.framed && vm.isPlaying }
        val t = System.currentTimeMillis()
        h.mark("pick hubcloud again")
        vm.playSource(idOf("hubcloud"))
        h.run(20_000) { playingOn("hubcloud") }
        val ms = System.currentTimeMillis() - t
        result(if (playingOn("hubcloud")) "fresh-hubcloud" else "row=${vm.current?.provider} notice='${vm.notice}'", ms)
        assertTrue(h.snapshot(), playingOn("hubcloud"))
    }

    /**
     * In the harness: row A buffers about 20 s (network gap after a seek), then
     * the viewer picks B, which trickles and buffers after landing. B must get its own 25 s,
     * not the 5 s left on A's clock.
     */
    // Guard: row A buffers 21 s after a seek past its buffer, then the viewer picks row B,
    // whose host trickles. B must not be cut early by A's buffering.
    // Limit: Robolectric never moves the play position, so B cannot rebuffer without a seek, and a seek
    // resets the clock. This scenario also passes with the play() reset removed (checked 2026-12-27).
    // The fault itself is proven by PlayerSwitchRulesTest.aRowStartedDuringAStallInheritsTheOldStallClock.
    @Test fun s14_newRowDoesNotInheritTheStallClock() {
        harness()
        h.net.hosts["a.test"] = Host.Slow(14_000)
        h.net.hosts["b.test"] = Host.Slow(14_000)
        h.net.vmJson = vmAnswer(listOf(Row("cineverse", "a.test", listOf("Telugu")), Row("silverline", "b.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(60_000) { vm.framed && vm.isPlaying }
        val a = vm.current?.provider ?: error("nothing played: ${h.snapshot()}")
        val b = if (a == "cineverse") "silverline" else "cineverse"
        val aHost = if (a == "cineverse") "a.test" else "b.test"
        val bHost = if (a == "cineverse") "b.test" else "a.test"
        h.run(3_000)
        h.net.hosts[aHost] = Host.Slow(14_000, pauseUntil = System.currentTimeMillis() + 120_000)
        h.mark("$a: host gap and seek to 24 s")
        vm.seekTo(24_000)
        var aBuffered = false
        h.run(21_000) { if (vm.buffering && vm.current?.provider == a) aBuffered = true; vm.current?.provider != a }
        assertTrue("$a did not buffer: ${h.snapshot()}", aBuffered && vm.current?.provider == a)
        h.net.hosts[bHost] = Host.Slow(600)
        val pickAt = System.currentTimeMillis()
        h.mark("pick $b (trickling host) after 21 s of buffering on $a")
        vm.playSource(idOf(b))
        h.run(30_000) { vm.current?.provider != b }
        val kept = System.currentTimeMillis() - pickAt
        result(if (vm.current?.provider == b) "kept-$b ${kept}ms" else "LEFT-$b after ${kept}ms", ms)
        assertTrue("$b was left ${kept}ms after the pick: the old row's stall clock carried over", kept >= 20_000)
    }
}
