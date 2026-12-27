package com.chitram.app.pvh

import androidx.media3.test.utils.robolectric.ShadowMediaCodecConfig
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.io.File

/** The harness itself: one good Telugu row reaches a first frame. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class PlayerVmSmokeTest {
    @get:Rule val codecs: ShadowMediaCodecConfig = ShadowMediaCodecConfig.forAllSupportedMimeTypes()
    private lateinit var h: Harness

    @After fun done() { if (::h.isInitialized) h.close() }

    @Test fun oneGoodRowPlays() {
        h = Harness(logFile = File(OUT, "smoke.log").also { it.parentFile.mkdirs() })
        h.net.hosts["good.test"] = Host.Good()
        h.net.vmJson = vmAnswer(listOf(Row("atlantic", "good.test", listOf("Telugu"))))
        h.begin(FILM)
        val ms = h.run(20_000) { h.vm.framed }
        h.mark("end after $ms ms: ${h.snapshot()}")
        assertTrue("no first frame in 20 s: ${h.snapshot()}", h.vm.framed)
    }
}

// Logs and results: -Dpvh.out=<dir>, else the module's Gradle build folder (the test working directory is the module).
val OUT = File(System.getProperty("pvh.out") ?: "build/pvh")
