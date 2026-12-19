package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.*
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

class ShowsstSelfHealingTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val client = OkHttpClient()
    @After fun close() = server.shutdown()
    private fun doc(api: String = "https://new.example", player: String = "https://player.example") =
        """{"version":6,"showsst":{"mirrors":[{"api":"$api","player":"$player"}]}}"""

    @Test fun explicitPairsParseAndChangeFingerprintsAndDnsHosts() {
        val a = ResolveConfig.parse(doc())
        assertTrue(ResolveConfig.hasConfigShape(doc()))
        assertEquals(listOf(ShowsstResolver.Mirror("https://new.example", "https://player.example")), a.showsst.mirrors)
        assertTrue(a.hosts().containsAll(listOf("new.example", "player.example")))
        assertNotEquals(a.fingerprint("showsst"), ResolveConfig.parse(doc(player="https://new-player.example")).fingerprint("showsst"))
        assertNotEquals(a.fingerprint("showsst"), ResolveConfig.parse(doc(api="https://other.example")).fingerprint("showsst"))
        assertEquals(a.fingerprint("showsst"),a.copy(version=999,ttlSec=60,prewarm=emptySet()).fingerprint("showsst"))
    }

    @Test fun badPairsFallBackAndOldConfigCannotRestoreRetiredShowsstEndpoints() {
        for (bad in listOf("http://plain.example", "https://user:pass@bad.example", "https://bad.example/path", "https://bad.example/#fragment")) {
            assertEquals(ResolveConfig().showsst,ResolveConfig.parse(doc(api=bad)).showsst)
            assertEquals(ResolveConfig().showsst,ResolveConfig.parse(doc(player=bad)).showsst)
        }
        assertEquals(ResolveConfig().showsst,ResolveConfig.parse("""{"showsst":{"mirrors":[]}}""").showsst)
        assertEquals(ResolveConfig().showsst,ResolveConfig.parse(doc().replace("\"version\":6","\"version\":5")).showsst)
    }

    @Test fun configuredApiUsesItsExplicitPlayerForApiAndMediaHeaders() = runBlocking {
        val seen=CopyOnWriteArrayList<RecordedRequest>()
        server.dispatcher=object:Dispatcher(){override fun dispatch(r:RecordedRequest):MockResponse {
            seen+=r
            return if(r.path!!.startsWith("/movie?")) MockResponse().setBody("""{"source":{"label":"MovieBox","url":"$base/media","qualities":[{"url":"$base/media","quality":"1080p","type":"mp4"}]}}""")
            else MockResponse().setHeader("Content-Type","video/mp4").setBody(okio.Buffer().write(byteArrayOf(0,0,0,32)+"ftypisom".toByteArray()))
        }}
        // The typed local test config can use HTTP; untrusted JSON cannot.
        val cfg=ShowsstConfig(listOf(ShowsstResolver.Mirror(base,"https://paired-player.example")))
        val row=ShowsstResolver(client).resolveAll("movie",27205,0,0,cfg).single()
        assertEquals("https://paired-player.example",seen.first().getHeader("Origin"))
        assertEquals("https://paired-player.example/",row.resolved.headers["Referer"])
    }

    @Test fun configuredMirrorsSurviveRestartAndVmFailure() = runBlocking {
        var available=true
        server.dispatcher=object:Dispatcher(){override fun dispatch(r:RecordedRequest)=
            if(available) MockResponse().setBody(doc()) else MockResponse().setResponseCode(503)}
        val kv=MemoryKeyValue()
        val first=ResolveConfigStore(client,"$base/config",kv)
        assertEquals("https://new.example",first.refresh().showsst.mirrors.first().api)
        available=false
        assertEquals("https://new.example",ResolveConfigStore(client,"$base/config",kv).refresh().showsst.mirrors.first().api)
    }

    @Test fun obsoleteMirrorResponseCannotStartFallbackOrWriteOldCacheAndNewLeaseCanProceed() = runBlocking {
        val seen=CopyOnWriteArrayList<String>()
        val kv=MemoryKeyValue()
        server.dispatcher=object:Dispatcher(){override fun dispatch(r:RecordedRequest):MockResponse {
            seen+=r.path.orEmpty()
            return when {
                r.path=="/config" -> MockResponse().setBody(doc())
                r.path!!.startsWith("/old/movie") -> MockResponse().setBody("gone").setResponseCode(410).setHeadersDelay(3,TimeUnit.SECONDS)
                else -> MockResponse().setBody("""{"source":null}""")
            }
        }}
        val store=ResolveConfigStore(client,"$base/config",kv)
        val old=store.lease("showsst")
        val resolver=ShowsstResolver(client,listOf(ShowsstResolver.Mirror("$base/old","https://old-player.example"),ShowsstResolver.Mirror("$base/forbidden","https://old-player.example")))
        val task=async(Dispatchers.IO+ResolveLeaseContext(store,old)) { resolver.resolveAll("movie",27205,0,0) }
        assertNotNull(withContext(Dispatchers.IO){server.takeRequest(2,TimeUnit.SECONDS)})
        store.refresh()
        try { task.await();fail("obsolete ShowsSt response returned") } catch(_:ObsoleteConfiguration){}
        var wrote=false
        assertFalse(store.ifCurrent(old){wrote=true});assertFalse(wrote)
        val fresh=store.lease("showsst")
        withContext(ResolveLeaseContext(store,fresh)) {
            assertTrue(ShowsstResolver(client).resolveAll("movie",27205,0,0,ShowsstConfig(listOf(ShowsstResolver.Mirror("$base/new","https://new-player.example")))).isEmpty())
        }
        assertTrue(store.ifCurrent(fresh){wrote=true});assertTrue(wrote)
        // /config, /old (obsolete), then one call per named source on /new.
        assertEquals(2+ShowsstResolver.SOURCES.size,seen.size);assertFalse(seen.any{it.contains("forbidden")})
    }

    @Test fun callerCancellationDoesNotStartAnotherMirrorOrProbe() = runBlocking {
        server.enqueue(MockResponse().setBody("slow").setHeadersDelay(3,TimeUnit.SECONDS))
        val resolver=ShowsstResolver(client,listOf(ShowsstResolver.Mirror(base,base),ShowsstResolver.Mirror("$base/forbidden",base)))
        val task=launch(Dispatchers.IO){resolver.resolveAll("movie",27205,0,0)}
        assertNotNull(withContext(Dispatchers.IO){server.takeRequest(2,TimeUnit.SECONDS)})
        withTimeout(1000){task.cancelAndJoin()}
        assertEquals(1,server.requestCount)
    }
}
