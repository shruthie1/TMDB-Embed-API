package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.player.providerCheck
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StepException
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * 1.2.67: provider empty-row audit fixes on the device
 * (.superpowers/sdd/2026-11-22-ux-pass/provider-empty-audit.md).
 */
class V1267Test {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val codecs = CodecSupport { _, _ -> null }
    private val seen = CopyOnWriteArrayList<RecordedRequest>()

    /** A hung upstream (showsst mirror) may outlive the test: never fail the test on the fake's shutdown. */
    @After fun stop() { runCatching { server.shutdown() } }

    private fun serve(routes: (RecordedRequest) -> MockResponse) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse { seen += request; return routes(request) }
        }
    }


    // ---- b: per-title breaker dedupe, skips say why --------------------------------



    @Test fun aCleanEmptyCheckNamesTheProvider() = runBlocking {
        val (_, note) = providerCheck<String>(OnDeviceResolver.CASTLE) { emptyList() }
        assertEquals("Not on CastleTV", note)
        val (_, nm) = providerCheck<String>(OnDeviceResolver.NETMIRROR) { emptyList() }
        assertEquals(OnDeviceResolver.NOTE_NOT_ON_NETMIRROR, nm)
    }

    /** Every breaker skip in OnDevice logs: no bare `isOpen(..)) return`. */
    @Test fun noSilentBreakerSkip() {
        val src = SourceText.read("java/com/chitram/app/resolve/OnDevice.kt")
        assertFalse(Regex("""isOpen\([A-Za-z_]+\)\)\s*return""").containsMatchIn(src))
        assertTrue(src.contains("[breaker] skip \$name \$titleKey: open"))
        // Built-in resolvers, the engine path and the definition: every remaining skip goes through skipOpen.
        assertTrue(Regex("""skipOpen\(""").findAll(src).count() >= 4)
    }

    /** The Check row exists for every on-device provider, not only NetMirror. */
    @Test fun everyCheckRowKeyIsACheckTap() {
        OnDeviceResolver.run { listOf(MAPPLE, VAPLAYER, CASTLE, MULTIMOVIES, NETMIRROR, "showsst", "onetouchtv", "vidrift", "vidout") }.forEach {
            assertEquals(com.chitram.app.ui.common.MenuTap.Check, com.chitram.app.ui.common.menuTap(com.chitram.app.player.MenuItem("check:$it", "Check")))
        }
    }

}
