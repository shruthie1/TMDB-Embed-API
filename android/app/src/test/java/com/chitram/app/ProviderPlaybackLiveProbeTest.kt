package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

/** Explicit, bounded native resolver diagnostics. No tokens, URLs or media-library exports. */
class ProviderPlaybackLiveProbeTest {
    @Test fun nativeProviderProbe() = runBlocking {
        val provider = System.getenv("CHITRAM_LIVE_PROVIDER").orEmpty()
        assumeTrue("Choose one provider explicitly", provider in setOf("showsst", "vaplayer", "onetouchtv", "multimovies"))
        val client = OkHttpClient.Builder().connectTimeout(6, TimeUnit.SECONDS).callTimeout(8, TimeUnit.SECONDS).build()
        val started = System.nanoTime()
        try {
            val rows = withTimeout(25_000) {
                when (provider) {
                    "showsst" -> ShowsstResolver(client).resolveAll("movie", 1709391, 0, 0).size
                    "onetouchtv" -> OneTouchTvResolver(client).resolveAll("movie", 1709391, "Hanuman Ansh", 2026, "tt39390582", 0, 0).size
                    "vaplayer" -> listOfNotNull(VaplayerResolver(client, HostBook(MemoryKeyValue())) { null }
                        .resolve(VaplayerConfig(), "tt39390582", "movie")).size
                    else -> MultiMoviesResolver(client).resolveAll("movie", 1709391, 0, 0, budgetMs = 12_000).size
                }
            }
            println("PROVIDER_LIVE provider=$provider rows=$rows elapsedMs=${(System.nanoTime()-started)/1_000_000}")
        } catch (error: Exception) {
            // Exception messages can contain signed URLs or page snippets; report only type/stage/status.
            val step = error as? StepException
            println("PROVIDER_LIVE provider=$provider failure=${error.javaClass.simpleName} step=${step?.step} status=${step?.code} elapsedMs=${(System.nanoTime()-started)/1_000_000}")
        } finally {
            client.dispatcher.cancelAll()
            client.connectionPool.evictAll()
            client.dispatcher.executorService.shutdownNow()
        }
    }
}
