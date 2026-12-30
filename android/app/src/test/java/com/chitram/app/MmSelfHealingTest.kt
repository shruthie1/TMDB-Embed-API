package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.resolve.*
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.After
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

class MmSelfHealingTest {
    private val server=MockWebServer()
    private val base=server.url("").toString().trimEnd('/')
    private val client=OkHttpClient()
    private val now=1_800_000_000_000L
    private val master="#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"te\",NAME=\"Original\",URI=\"te.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n"
    @After fun close() { server.shutdown() }
    private fun store(json: String): ResolveConfigStore {
        val kv=MemoryKeyValue()
        kv.put(ResolveConfigStore.KEY,json);kv.put(ResolveConfigStore.KEY_AT,now.toString())
        return ResolveConfigStore(client,"$base/config",kv,now={now})
    }
    @Test fun fingerprintIgnoresDeliveryMetadataButTracksEndpointParserAndHeaderChanges() {
        val a=ResolveConfig()
        assertEquals(a.fingerprint("vidout"),a.copy(version=999,ttlSec=60,prewarm=emptySet()).fingerprint("vidout"))
        // The app's vidout record reads neither userAgent nor catalogue from the section: no change.
        val served=ResolveConfig.parse("""{"vidout":{"userAgent":"old-UA","catalogue":"https://old.example/hls"}}""")
        assertEquals(served.fingerprint("vidout"),ResolveConfig.parse("""{"vidout":{"userAgent":"new-UA","catalogue":"https://old.example/hls"}}""").fingerprint("vidout"))
        assertEquals(served.fingerprint("vidout"),ResolveConfig.parse("""{"vidout":{"userAgent":"old-UA","catalogue":"https://new.example/hls"}}""").fingerprint("vidout"))
        val cfg=ResolveConfig.parse("""{"vidout":{"enabled":false,"base":"https://new.example","userAgent":"new-UA","budgetMs":7000,"catalogue":"https://catalog.example/hls"}}""")
        assertFalse(cfg.enabled("vidout"));assertEquals(listOf("https://new.example"),cfg.served("vidout","base"))
        assertEquals(listOf("7000"),cfg.served("vidout","budgetMs"))
        assertEquals(listOf("https://catalog.example/hls"),cfg.served("vidout","catalogue"))
    }
    @Test fun obsoleteLookupIsCancelledBeforeItsNextStepAndCannotOverwriteTheCache()= runBlocking {
        val seen=CopyOnWriteArrayList<String>()
        server.dispatcher=object: Dispatcher(){override fun dispatch(r:RecordedRequest):MockResponse {
            seen+=r.path.orEmpty()
            return when(r.path){
                // A change the app uses (the route word): vidout's unread userAgent would not count.
                "/config" -> MockResponse().setBody("""{"vidout":{"userAgent":"new-UA"},"routes":{"vidout":{"apk":"proxy"}}}""")
                "/old" -> MockResponse().setBody("old").setBodyDelay(3,TimeUnit.SECONDS)
                else -> MockResponse().setBody("new")
            }
        }}
        val store=store("""{"vidout":{"userAgent":"old-UA"}}""")
        val old=store.lease("vidout")
        val task=async(Dispatchers.IO+ResolveLeaseContext(store,old)) {
            client.fetch(Request.Builder().url("$base/old").build())
            client.fetch(Request.Builder().url("$base/forbidden-old-next-step").build())
        }
        assertNotNull(withContext(Dispatchers.IO){server.takeRequest(2,TimeUnit.SECONDS)})
        store.refresh()
        try {task.await();fail("obsolete lookup returned")} catch(_:ObsoleteConfiguration){}
        var wrote=false;assertFalse(store.ifCurrent(old){wrote=true});assertFalse(wrote)
        val fresh=store.lease("vidout")
        assertTrue(store.ifCurrent(fresh){wrote=true});assertTrue(wrote)
        withContext(ResolveLeaseContext(store,fresh)){assertEquals("new",client.fetch(Request.Builder().url("$base/new").build()).body)}
        assertEquals(listOf("/old","/config","/new"),seen.toList())
    }
    @Test fun callerCancellationDuringResponseBodyStartsNoNextRequest()= runBlocking {
        server.enqueue(MockResponse().setBody("slow").setBodyDelay(3,TimeUnit.SECONDS))
        val task=launch(Dispatchers.IO){client.fetch(Request.Builder().url("$base/body").build());client.fetch(Request.Builder().url("$base/forbidden").build())}
        assertNotNull(withContext(Dispatchers.IO){server.takeRequest(2,TimeUnit.SECONDS)})
        withTimeout(1000){task.cancelAndJoin()}
        assertEquals(1,server.requestCount)
    }
}
