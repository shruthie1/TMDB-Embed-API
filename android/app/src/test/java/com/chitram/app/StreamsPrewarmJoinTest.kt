package com.chitram.app

import com.chitram.app.data.Api
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.concurrent.TimeUnit

/**
 * 2026-12-19: the details-page prewarm asks the VM /api/streams after the dwell;
 * Play for the same title joins that call and sends no second request.
 */
class StreamsPrewarmJoinTest {
    private val body = """{"streams":[{"url":"https://x/a.m3u8","provider":"castletv","language":"Telugu"}]}"""
    private fun api(server: MockWebServer) =
        Api(OkHttpClient(), vmBase = server.url("").toString().trimEnd('/'), streamsHedgeMs = 0, streamsCallTimeoutMs = 10_000)

    @Test fun playDuringThePrewarmJoinsTheCallInFlight() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody(body).setHeadersDelay(400, TimeUnit.MILLISECONDS))
            server.start()
            val a = api(server)
            val prewarm = async { a.streams("movie", 579974) }
            delay(100)
            val play = a.streams("movie", 579974)
            assertEquals(1, play.streams.size)
            assertEquals(1, prewarm.await().streams.size)
            assertEquals("one VM request for prewarm plus Play", 1, server.requestCount)
        }
    }

    @Test fun aPrewarmCancelledMidCallStillServesPlay() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody(body).setHeadersDelay(400, TimeUnit.MILLISECONDS))
            server.start()
            val a = api(server)
            val prewarm = async { a.streams("movie", 1) }
            delay(100)
            prewarm.cancelAndJoin() // the page left after the dwell fired
            val play = a.streams("movie", 1)
            assertEquals(1, play.streams.size)
            assertEquals(1, server.requestCount)
        }
    }

    @Test fun otherTitlesAndRefreshAskOnTheirOwn() = runBlocking {
        MockWebServer().use { server ->
            repeat(3) { server.enqueue(MockResponse().setBody(body).setHeadersDelay(200, TimeUnit.MILLISECONDS)) }
            server.start()
            val a = api(server)
            val x = async { a.streams("movie", 1) }
            val y = async { a.streams("movie", 2) }
            val z = async { a.streams("movie", 1, refresh = true) }
            x.await(); y.await(); z.await()
            assertEquals(3, server.requestCount)
        }
    }

    @Test fun aSettledCallIsNotReusedWithoutTheCache() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(503))
            server.enqueue(MockResponse().setBody(body))
            server.start()
            val a = api(server)
            runCatching { a.streams("movie", 3) }
            val second = a.streams("movie", 3)
            assertEquals(1, second.streams.size)
            assertEquals(2, server.requestCount)
        }
    }
}
