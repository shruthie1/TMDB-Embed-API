package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.KeyValue
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.MyListStore
import com.chitram.app.data.Progress
import com.chitram.app.data.ProgressStore
import com.chitram.app.data.Title
import com.chitram.app.player.OpenSubs
import com.chitram.app.resolve.StreamCache
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * 2026-12-20 main-thread audit, after the Play freeze on Fire TV (resolver CPU work on
 * viewModelScope, ResolveOffMainTest). Each case is a caller on Main doing CPU work after
 * an IO hop returned: JSON decode, the StreamCache re-encode, subtitle regex, the
 * progress map decoded once per episode card.
 */
class MainThreadAuditTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    @After fun stop() { runCatching { server.shutdown() } }

    /** Records the thread of every write (StreamCache.save runs its JSON encode just before). */
    private class ThreadKv : KeyValue {
        val inner = MemoryKeyValue()
        @Volatile var putThread: Thread? = null
        override fun get(key: String) = inner.get(key)
        override fun put(key: String, value: String?) { putThread = Thread.currentThread(); inner.put(key, value) }
    }

    private val streamsJson = """{"success":true,"count":1,"streams":[{"url":"https://cdn.example.net/a/index.m3u8","provider":"vidrock","name":"x"}]}"""

    private fun serveStreams() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = MockResponse().setBody(streamsJson)
        }
    }

    @Test fun vmRefreshDecodesAndCachesOffTheCallerThread() = runBlocking {
        serveStreams()
        val kv = ThreadKv()
        val api = Api(OkHttpClient(), base = base, vmBase = base, streamCache = StreamCache(kv))
        val caller = Thread.currentThread()
        val r = api.streams("movie", 9L, refresh = true)
        assertEquals(1, r.streams.size)
        assertTrue("decode + StreamCache encode ran on the caller (Main) thread", kv.putThread != null && kv.putThread !== caller)
    }

    @Test fun vmFullDecodesAndCachesOffTheCallerThread() = runBlocking {
        serveStreams()
        val kv = ThreadKv()
        val api = Api(OkHttpClient(), base = base, vmBase = base, streamCache = StreamCache(kv))
        val caller = Thread.currentThread()
        val r = api.streamsFull("movie", 10L)
        assertEquals(1, r?.streams?.size)
        assertTrue("full decode + StreamCache encode ran on the caller (Main) thread", kv.putThread != null && kv.putThread !== caller)
    }

    @Test fun subtitlesAreRankedWhileTheCallerThreadIsBusy() = runBlocking {
        val list = """{"subtitles":[{"url":"$base/f1.srt","lang":"tel","subtitleFileName":"Film.2024.1080p.WEB-DL.srt"}]}"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = MockResponse().setBody(list)
        }
        val loaded = CountDownLatch(1)
        // Enter fetch on this thread, then hold it (runBlocking's loop) busy like a long frame.
        val job = async(start = CoroutineStart.UNDISPATCHED) {
            OpenSubs.fetch(OkHttpClient(), "tt1234567", 0, 0, 120, base = base, load = { loaded.countDown(); null })
        }
        val reached = loaded.await(10, TimeUnit.SECONDS)
        job.cancel()
        assertTrue("subtitle list decode/ranking waited for the caller's thread", reached)
    }

    @Test fun progressIsDecodedOncePerChangeNotPerRead() {
        val store = ProgressStore(MemoryKeyValue())
        store.save(Progress("tv", 1L, 1, 1, positionMs = 60_000, durationMs = 3_600_000, title = "Show"))
        val before = store.decodes
        // One details page draws a card per episode: each asked for its progress.
        repeat(40) { e -> store.get("tv", 1L, 1, e) }
        store.continueWatching(); store.seeds(200)
        assertTrue("progress map decoded ${store.decodes - before} times for 42 reads", store.decodes - before <= 1)
        // A write is seen at once.
        store.save(Progress("tv", 1L, 1, 2, positionMs = 30_000, durationMs = 3_600_000, title = "Show"))
        assertEquals(30_000L, store.get("tv", 1L, 1, 2)?.positionMs)
    }

    @Test fun progressCacheFollowsAnOutsideWrite() {
        val kv = MemoryKeyValue()
        val a = ProgressStore(kv)
        a.save(Progress("movie", 5L, positionMs = 10_000, durationMs = 7_200_000))
        assertEquals(10_000L, a.get("movie", 5L)?.positionMs)
        ProgressStore(kv).save(Progress("movie", 5L, positionMs = 20_000, durationMs = 7_200_000))
        assertEquals(20_000L, a.get("movie", 5L)?.positionMs)
    }

    @Test fun myListIsDecodedOncePerChange() {
        val store = MyListStore(MemoryKeyValue())
        val t = Title(7L, "movie", "Film")
        store.toggle(t)
        val before = store.decodes
        repeat(30) { store.contains(t); store.all() }
        assertTrue("my list decoded ${store.decodes - before} times for 60 reads", store.decodes - before <= 1)
        assertTrue(store.contains(t))
        store.toggle(t)
        assertTrue(!store.contains(t))
    }
}
