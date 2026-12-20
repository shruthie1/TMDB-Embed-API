package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.VaplayerResolver
import com.chitram.app.resolve.VidriftResolver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Play's resolvers must not run on the caller's thread. PlayerVm passes
 * viewModelScope (Main): a resolver's CPU work there (HubCloud v2 proof of work,
 * up to 2M SHA-256 calls; page JSON and regex) froze the TV's loader until the
 * first frame. Here the caller's thread is held busy; a resolver that still
 * reaches the network proves it runs elsewhere.
 */
class ResolveOffMainTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val codecs = CodecSupport { _, _ -> null }
    private val pages = AtomicInteger()
    private val config = """{"version":7,"mapple":{"enabled":false},"vaplayer":{"enabled":false},"routes":{"mapple":{"apk":"off"},"vaplayer":{"apk":"off"}}}"""

    @Before fun fresh() {
        VidriftResolver.resetHeal()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.path!!.startsWith("/config")) MockResponse().setBody(config)
                else { pages.incrementAndGet(); MockResponse().setBody("""<script>window.embedMeta = {"title":"x"};</script>""") }
        }
    }
    @After fun stop() { VidriftResolver.resetHeal(); runCatching { server.shutdown() } }

    private fun od(): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val client = OkHttpClient()
        return OnDeviceResolver(null, ResolveConfigStore(client, "$base/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> null }, imdbFor = { _, _ -> null },
            vidrift = VidriftResolver(client, bases = listOf(base)))
    }

    private fun waitForPage(ms: Long = 10_000): Boolean {
        val until = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < until) { if (pages.get() > 0) return true; Thread.sleep(20) }
        return false
    }

    @Test fun launchAllRunsWhileTheCallerThreadIsBusy() {
        val main = Executors.newSingleThreadExecutor()
        val scope = CoroutineScope(SupervisorJob() + main.asCoroutineDispatcher())
        val release = CountDownLatch(1)
        try {
            // The "main thread" is busy (a long frame) for the whole wait.
            main.execute { release.await(15, TimeUnit.SECONDS) }
            od().launchAll(scope, "movie", 701L, 0, 0, codecs)
            assertTrue("resolver waited for the caller's thread", waitForPage())
        } finally { release.countDown(); scope.cancel(); main.shutdownNow() }
    }

    @Test fun refreshAllRunsWhileTheCallerThreadIsBusy() = runBlocking {
        val o = od()
        // Enter refreshAll on this thread, then hold this thread (runBlocking's loop) busy.
        val job = async(start = CoroutineStart.UNDISPATCHED) { o.refreshAll(listOf(OnDeviceResolver.VIDRIFT), "movie", 702L, 0, 0, codecs) }
        val reached = waitForPage()
        job.cancel()
        assertTrue("refresh resolver waited for the caller's thread", reached)
    }
}
