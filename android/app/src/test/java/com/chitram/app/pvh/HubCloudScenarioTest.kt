package com.chitram.app.pvh

import androidx.media3.test.utils.robolectric.ShadowMediaCodecConfig
import com.chitram.app.player.PlayerVm
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.io.File

/**
 * A slow HubCloud-shaped row (HubHost: disguised names, 13 audio playlists of 397-471 KB,
 * 78 KB/s shared) through the real PlayerVm and every app interceptor. Real time, minutes:
 * out of the normal suite (build.gradle.kts, property `pvh`). Run:
 *   ./gradlew :app:testDebugUnitTest -Ppvh --rerun --no-watch-fs --no-build-cache --tests '*HubCloudScenarioTest'
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class HubCloudScenarioTest {
    @get:Rule val codecs: ShadowMediaCodecConfig = ShadowMediaCodecConfig.forAllSupportedMimeTypes()
    @get:Rule val name = org.junit.rules.TestName()
    private lateinit var h: Harness
    private var hub: HubHost? = null

    @After fun done() {
        hub?.let { hb -> if (::h.isInitialized) h.mark("hub responses:\n" + hb.log.joinToString("\n")) }
        if (::h.isInitialized) h.close()
        hub?.close()
    }

    private val vm get() = h.vm
    private fun failed() = vm.phase is PlayerVm.Phase.Failed
    private fun on(provider: String) = vm.framed && vm.current?.provider == provider
    private fun rowsTried() = vm.attempts.map { a -> vm.sources.firstOrNull { it.id == a.id }?.provider ?: a.id }

    /**
     * [device] true: the phone resolves HubCloud (an on-device row with its Referer, played
     * through PlayerVm.sourceFor). false: a VM row with no headers (played through
     * PlayerVm.baseSource, the base client with no row headers).
     */
    private fun setup(silent: Boolean = false, extra: List<Row>, device: Boolean = true): HubHost {
        OUT.mkdirs()
        val hb = HubHost(silent = silent).also { hub = it }
        val langs = HubHost.LANGS.map { it.second }
        val dev = deviceRow("hubcloud", hb.host, "Telugu").copy(url = hb.masterUrl, headers = mapOf("Referer" to "http://hub.lan/"),
            audioTagsOnly = true, languages = langs, audioLanguages = langs)
        h = Harness(logFile = File(OUT, "${name.methodName}.log"), devices = if (device) listOf(Device("hubcloud", listOf(dev), delayMs = 300)) else emptyList())
        h.net.hosts["good.test"] = Host.Good()
        val vmHub = Row("hubcloud", hb.host, langs, rawUrl = hb.masterUrl, extra = ""","audioTagsOnly":true""")
        h.net.vmJson = vmAnswer((if (device) emptyList() else listOf(vmHub)) + extra)
        return hb
    }

    private fun result(verdict: String, ms: Long) {
        val hb = hub
        val line = listOf(name.methodName, verdict, "${ms}ms", "rows=${rowsTried().joinToString(">")}",
            "audioPlaylists started=${hb?.audioStarted?.get()} done=${hb?.audioDone?.get()} ${hb?.audioLoaded()}", h.snapshot()).joinToString("\t")
        h.mark("RESULT $line")
        File(OUT, "hub-results.tsv").appendText(line + "\n")
    }

    /** a. HubCloud is the only Telugu row and starts first: first frame, then it stays. */
    @Test fun hubA_firstRowTelugu() = firstRow(device = true)

    /** a, VM row shape: the same host as a VM row with no headers. */
    @Test fun hubA2_firstRowTelugu_vmRow() = firstRow(device = false)

    private fun firstRow(device: Boolean) {
        setup(extra = listOf(Row("silverline", "good.test", listOf("Hindi"))), device = device)
        h.begin(FILM)
        val ms = h.run(150_000) { vm.framed || failed() }
        val framedOn = vm.current?.provider
        h.run(20_000) { failed() || vm.current?.provider != "hubcloud" }
        result(when { failed() -> "failed"; on("hubcloud") -> "framed-hubcloud audio=${h.audioLang()} (first frame on $framedOn)"; else -> "LEFT-${vm.current?.provider}" }, ms)
        assertEquals("first row was not hubcloud: ${rowsTried()}", "hubcloud", rowsTried().firstOrNull())
        assertTrue("hubcloud did not start and stay: ${h.snapshot()}", on("hubcloud") && !failed())
        assertEquals("te", h.audioLang())
    }

    /** b. The same row picked by hand while NetMirror plays. */
    @Test fun hubB_handPickFromPlayingRow() {
        setup(extra = listOf(Row("netmirror", "good.test", listOf("Telugu"))))
        h.begin(FILM)
        h.run(30_000) { on("netmirror") && vm.isPlaying }
        assertTrue("netmirror did not start first: ${h.snapshot()}", on("netmirror"))
        h.run(10_000) { vm.sources.any { it.provider == "hubcloud" } }
        val t = System.currentTimeMillis()
        h.mark("hand pick hubcloud")
        vm.playSource(vm.sources.first { it.provider == "hubcloud" }.id)
        h.run(150_000) { (vm.current?.provider == "hubcloud" && vm.framed && vm.isPlaying) || vm.current?.provider != "hubcloud" || failed() }
        val ms = System.currentTimeMillis() - t
        h.run(20_000) { failed() || vm.current?.provider != "hubcloud" }
        result(when { failed() -> "failed"; on("hubcloud") -> "framed-hubcloud audio=${h.audioLang()}"; else -> "back-${vm.current?.provider}" }, ms)
        assertTrue("hand-picked hubcloud did not start and stay: ${h.snapshot()}", on("hubcloud") && !failed())
    }

    /** c. The same host sending nothing: left at the no-answer limit (8 s). */
    @Test fun hubC_silentHostLeftAt8s() {
        setup(silent = true, extra = listOf(Row("silverline", "good.test", listOf("Hindi"))))
        h.begin(FILM)
        h.run(10_000) { vm.current?.provider == "hubcloud" }
        val t = System.currentTimeMillis()
        h.run(60_000) { vm.current?.provider != "hubcloud" || failed() }
        val ms = System.currentTimeMillis() - t
        h.run(10_000) { vm.framed || failed() }
        result(when { failed() -> "failed after ${ms}ms"; else -> "left-hubcloud-to-${vm.current?.provider}" }, ms)
        assertEquals("hubcloud", rowsTried().firstOrNull())
        assertTrue("silent hubcloud left after ${ms}ms, not about 8 s", ms in 6_000..11_000)
    }

    /** d. Hindi picked during play at 78 KB/s: Hindi on the same server, no switch to another server. */
    @Test fun hubD_hindiDuringPlay() {
        setup(extra = listOf(Row("silverline", "good.test", listOf("Hindi"))))
        h.begin(FILM)
        h.run(150_000) { (on("hubcloud") && vm.isPlaying) || failed() }
        assertTrue("hubcloud did not start: ${h.snapshot()}", on("hubcloud"))
        h.run(3_000)
        val t = System.currentTimeMillis()
        h.mark("pick Hindi during play")
        vm.choose("lang:Hindi")
        h.run(120_000) { (vm.framed && h.audioLang() == "hi") || failed() || vm.current?.provider != "hubcloud" }
        val ms = System.currentTimeMillis() - t
        h.run(10_000) { failed() || vm.current?.provider != "hubcloud" }
        result(when { failed() -> "failed"; vm.current?.provider != "hubcloud" -> "SWITCHED-${vm.current?.provider} audio=${h.audioLang()}"; else -> "hubcloud audio=${h.audioLang()} notice='${vm.notice}'" }, ms)
        assertEquals("another server was tried: ${rowsTried()}", listOf("hubcloud"), rowsTried().distinct())
        assertEquals("hi", h.audioLang())
    }
}
