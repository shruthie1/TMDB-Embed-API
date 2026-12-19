package com.chitram.app

import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.StepException
import com.chitram.app.resolve.VidboltProtocol
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.Assert.*
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

class VidboltBootstrapTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val client = OkHttpClient()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private val issued = ConcurrentHashMap<String, String>()
    private val sequence = AtomicInteger()
    @Volatile private var blocked = false
    @Volatile private var holdEmbed = false
    private val entered = java.util.concurrent.CountDownLatch(1)
    private val release = java.util.concurrent.CountDownLatch(1)
    private val resolver = MultiMoviesResolver(client, origin = base)

    @Before fun setup() {
        MultiMoviesResolver.resetServerState()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val url = request.requestUrl!!
                if (url.encodedPath.startsWith("/movie/")) {
                    if (holdEmbed) {
                        entered.countDown()
                        release.await(5, java.util.concurrent.TimeUnit.SECONDS)
                    }
                    if (blocked) return MockResponse().setResponseCode(403)
                    if (request.getHeader("Sec-Fetch-Dest") != "iframe") return MockResponse().setResponseCode(404)
                    val id = url.pathSegments[1]
                    val token = "ISSUED-$id-${sequence.incrementAndGet()}"
                    issued[id] = token
                    return MockResponse().setBody("""<script>window.__vbTok="$token";window.__VB__={"servers":[{"id":"orion"}]};</script>""")
                }
                if (url.encodedPath == "/api/resolve") {
                    val id = url.queryParameter("id")!!
                    if (request.getHeader("X-VB-Token") != issued[id]) return MockResponse().setResponseCode(403)
                    return MockResponse().setBody("""{"stream":{"server":"orion","sources":[{"kind":"hls","language":"Telugu","url":"$base/media/$id/master.m3u8"}]}}""")
                }
                return MockResponse().setBody("#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"te\",NAME=\"Telugu\",URI=\"audio.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,AUDIO=\"a\"\nvideo.m3u8\n")
            }
        }
    }

    @After fun close() {
        release.countDown()
        server.shutdown()
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdownNow()
    }

    @Test fun tokenParsingRejectsInvalidAndHeaderInjectionValues() {
        assertEquals("fresh.token", VidboltProtocol.token("window.__vbTok=\"fresh.token\";"))
        for (html in listOf("window.__vbTok=\"\";", "window.__vbTok=makeToken();", "window.__vbTok=\"bad\\r\\nheader\";", "<html>legacy</html>"))
            assertNull(VidboltProtocol.token(html))
    }

    @Test fun everyResolveBootstrapsAndMediaNeverReceivesTheToken() = runBlocking {
        val first = resolver.resolveAll("movie", 1709391, 0, 0)
        assertEquals(1, first.size)
        assertEquals("te", first.single().audio.single().language)
        val previous = issued["1709391"]
        assertFalse(first.single().headers.containsKey("X-VB-Token"))
        assertEquals(1, resolver.resolveAll("movie", 1709391, 0, 0).size)
        assertNotEquals(previous, issued["1709391"])
        assertEquals(2, requests.count { it.requestUrl!!.encodedPath == "/movie/1709391" })
        assertEquals(1, resolver.resolveAll("movie", 579974, 0, 0).size)
        assertNotEquals(issued["1709391"], issued["579974"])
        for (request in requests.filter { it.requestUrl!!.encodedPath.startsWith("/media/") })
            assertNull(request.getHeader("X-VB-Token"))
    }

    @Test fun blockedBootstrapDoesNotAskApiAndTheNextResolveRecovers() = runBlocking {
        blocked = true
        val error = runCatching { resolver.resolveAll("movie", 1709391, 0, 0) }.exceptionOrNull()
        assertTrue(error is StepException && error.code == 403)
        assertEquals(0, requests.count { it.requestUrl!!.encodedPath == "/api/resolve" })
        blocked = false
        assertEquals(1, resolver.resolveAll("movie", 1709391, 0, 0).size)
    }

    @Test fun cancellingBootstrapCannotStartApiCallsAndNextResolveStillWorks() = runBlocking {
        holdEmbed = true
        val job = launch { resolver.resolveAll("movie", 1709391, 0, 0) }
        assertTrue(withContext(Dispatchers.IO) { entered.await(5, java.util.concurrent.TimeUnit.SECONDS) })
        job.cancelAndJoin()
        holdEmbed = false
        release.countDown()
        assertEquals(0, requests.count { it.requestUrl!!.encodedPath == "/api/resolve" })
        assertEquals(1, resolver.resolveAll("movie", 1709391, 0, 0).size)
    }
}
