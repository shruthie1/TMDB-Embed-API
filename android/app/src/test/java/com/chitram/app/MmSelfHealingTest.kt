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
    @Test fun publishedParserEndpointAndUserAgentAreConsumedThroughMediaHeaders()= runBlocking {
        val seen=CopyOnWriteArrayList<RecordedRequest>()
        server.dispatcher=object: Dispatcher(){override fun dispatch(r:RecordedRequest):MockResponse {
            seen+=r
            return when(r.path){
                "/new/movie/579974" -> MockResponse().setBody("$base/master.m3u8")
                "/master.m3u8" -> MockResponse().setBody(master)
                else -> MockResponse().setBody("segment")
            }
        }}
        // Insertunit was deleted 2026-12-26: VIDOUT carries the same published endpoint and User-Agent rules.
        val cfg=VidoutConfig(base=base,catalogue="$base/new",userAgent="Healed-UA")
        val row=VidoutResolver(client,catalogue="https://obsolete.invalid").resolveAll("movie",579974,0,0,cfg=cfg).single()
        assertEquals(listOf("Telugu"),Hls.languages(row.audio))
        StreamInterceptor.client(client,row.headers,row.segmentToken).fetch(Request.Builder().url("$base/segment.ts").build())
        assertEquals(3,seen.size)
        assertTrue(seen.all{it.getHeader("User-Agent")=="Healed-UA"})
        assertNull(seen[0].getHeader("Referer"))
        assertTrue(seen.drop(1).all{it.getHeader("Referer")=="$base/"})
    }
    @Test fun fingerprintIgnoresDeliveryMetadataButTracksEndpointParserAndHeaderChanges() {
        val a=ResolveConfig()
        assertEquals(a.fingerprint("vidout"),a.copy(version=999,ttlSec=60,prewarm=emptySet()).fingerprint("vidout"))
        assertNotEquals(a.fingerprint("vidout"),a.copy(vidout=a.vidout.copy(userAgent="new-UA")).fingerprint("vidout"))
        assertNotEquals(a.fingerprint("vidout"),a.copy(vidout=a.vidout.copy(catalogue="https://new.example/hls")).fingerprint("vidout"))
        val cfg=ResolveConfig.parse("""{"vidout":{"enabled":false,"base":"https://new.example","userAgent":"new-UA","budgetMs":7000,"catalogue":"https://catalog.example/hls"}}""")
        assertFalse(cfg.enabled("vidout"));assertEquals("https://new.example",cfg.vidout.base)
        assertEquals(7000L,cfg.vidout.budgetMs)
        assertEquals("https://catalog.example/hls",cfg.vidout.catalogue)
    }
    @Test fun disabledProviderDoesNotServeItsCacheOrStartAnotherRequest()= runBlocking {
        val cfg=store("""{"vidout":{"enabled":false,"prewarm":true}}""")
        val cache=StreamCache(MemoryKeyValue()){now}
        val key=StreamCache.key("movie",579974,0,0)
        val row=OnDeviceResolver.toSource(TaggedHls.row(master,"$base/master.m3u8","vidout","VIDOUT",emptyMap())!!,CodecSupport{_,_->true})
        cache.putDevice(key,"vidout","Telugu",listOf(row))
        val od=OnDeviceResolver(null,cfg,MappleResolver(client,HostBook(MemoryKeyValue()),MemoryKeyValue()),VaplayerResolver(client,HostBook(MemoryKeyValue()),bundledWasm={ByteArray(0)}),vidout=VidoutResolver(client,base),cache=cache,imdbFor={_,_->"tt8178634"})
        assertTrue(od.resolveAll("vidout","movie",579974,0,0,CodecSupport{_,_->true}).isEmpty())
        assertFalse(od.prewarmNames().contains("vidout"))
        assertTrue(VidoutResolver(client,base).resolveAll("movie",579974,0,0,cfg=VidoutConfig(enabled=false)).isEmpty())
        assertEquals(0,server.requestCount)
        assertNotNull(cache.device(key,"vidout","Telugu"))
    }
    @Test fun obsoleteLookupIsCancelledBeforeItsNextStepAndCannotOverwriteTheCache()= runBlocking {
        val seen=CopyOnWriteArrayList<String>()
        server.dispatcher=object: Dispatcher(){override fun dispatch(r:RecordedRequest):MockResponse {
            seen+=r.path.orEmpty()
            return when(r.path){
                "/config" -> MockResponse().setBody("""{"vidout":{"userAgent":"new-UA"}}""")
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
