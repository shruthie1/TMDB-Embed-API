package com.chitram.app.pvh

import androidx.media3.test.utils.robolectric.ShadowMediaCodecConfig
import com.chitram.app.player.PlayerVm
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.io.File

/**
 * HubCloud first-row start on the shape of the REAL masters of 579974 (12 audio) and 656908 (14 audio):
 * same master lines and attributes, live child sizes, fake host (HubHost real mode). Measures time to
 * first frame, the child playlists media3 asks for, and body bytes. Slow = 78 KB/s shared, normal = 2 MB/s.
 * Real time: out of the normal suite. Run:
 *   ./gradlew :app:testDebugUnitTest -Ppvh --rerun --no-watch-fs --no-build-cache --tests '*HubRealScenarioTest*'
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class HubRealScenarioTest {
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

    private fun case(film: String, slow: Boolean, device: Boolean) {
        OUT.mkdirs()
        val hb = HubHost(bytesPerSec = if (slow) 78_000 else 2_000_000, real = film).also { hub = it }
        val langs = listOf("Hindi", "English", "Tamil", "Telugu", "Kannada", "Malayalam")
        val dev = deviceRow("hubcloud", hb.host, "Telugu").copy(url = hb.masterUrl, headers = mapOf("Referer" to "http://hub.lan/"),
            audioTagsOnly = true, languages = langs, audioLanguages = langs)
        h = Harness(logFile = File(OUT, "${name.methodName}.log"), devices = if (device) listOf(Device("hubcloud", listOf(dev), delayMs = 300)) else emptyList())
        h.net.hosts["good.test"] = Host.Good()
        val vmHub = Row("hubcloud", hb.host, langs, rawUrl = hb.masterUrl, extra = ""","audioTagsOnly":true""")
        h.net.vmJson = vmAnswer((if (device) emptyList() else listOf(vmHub)) + Row("silverline", "good.test", listOf("Hindi")))
        h.begin(FILM)
        val ms = h.run(180_000) { vm.framed || failed() }
        val framedOn = vm.current?.provider
        val bytesAtFrame = hb.bytesSent.get()
        val asked = hb.requested.toList()
        h.run(10_000) { failed() || vm.current?.provider != "hubcloud" }
        val verdict = when { failed() -> "failed"; on("hubcloud") -> "framed-hubcloud"; else -> "LEFT-${vm.current?.provider}" }
        val audioAsked = asked.filter { it.startsWith("audio:") }
        val line = listOf(System.getProperty("pvh.tree") ?: "?", name.methodName, verdict, "${ms}ms", "framedOn=$framedOn", "audio=${h.audioLang()}",
            "audioPlaylists=${audioAsked.size} ${audioAsked}", "children=${asked.size} ${asked.filterNot { it.startsWith("audio:") }}",
            "bytesAtFrame=$bytesAtFrame", "bytes10sLater=${hb.bytesSent.get()}").joinToString("\t")
        h.mark("RESULT $line")
        File(OUT, "hubreal-results.tsv").appendText(line + "\n")
        assertTrue("hubcloud did not start and stay: ${h.snapshot()}", on("hubcloud") && !failed())
    }

    @Test fun r656908_slow_phone_1() = case("656908", slow = true, device = true)
    @Test fun r656908_slow_phone_2() = case("656908", slow = true, device = true)
    @Test fun r656908_slow_phone_3() = case("656908", slow = true, device = true)
    @Test fun r656908_slow_vm_1() = case("656908", slow = true, device = false)
    @Test fun r656908_slow_vm_2() = case("656908", slow = true, device = false)
    @Test fun r656908_slow_vm_3() = case("656908", slow = true, device = false)
    @Test fun r656908_normal_phone() = case("656908", slow = false, device = true)
    @Test fun r656908_normal_vm() = case("656908", slow = false, device = false)
    @Test fun r579974_slow_phone_1() = case("579974", slow = true, device = true)
    @Test fun r579974_slow_phone_2() = case("579974", slow = true, device = true)
    @Test fun r579974_slow_phone_3() = case("579974", slow = true, device = true)
    @Test fun r579974_slow_vm_1() = case("579974", slow = true, device = false)
    @Test fun r579974_slow_vm_2() = case("579974", slow = true, device = false)
    @Test fun r579974_slow_vm_3() = case("579974", slow = true, device = false)
    @Test fun r579974_normal_phone() = case("579974", slow = false, device = true)
    @Test fun r579974_normal_vm() = case("579974", slow = false, device = false)
}
