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


    @Test fun badPairsFallBackAndOldConfigCannotRestoreRetiredShowsstEndpoints() {
        for (bad in listOf("http://plain.example", "https://user:pass@bad.example", "https://bad.example/path", "https://bad.example/#fragment")) {
            assertEquals(ResolveConfig().showsst,ResolveConfig.parse(doc(api=bad)).showsst)
            assertEquals(ResolveConfig().showsst,ResolveConfig.parse(doc(player=bad)).showsst)
        }
        assertEquals(ResolveConfig().showsst,ResolveConfig.parse("""{"showsst":{"mirrors":[]}}""").showsst)
        assertEquals(ResolveConfig().showsst,ResolveConfig.parse(doc().replace("\"version\":6","\"version\":5")).showsst)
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



    @Test fun explicitPairsParseAndChangeFingerprintsAndDnsHosts() {
        val a = ResolveConfig.parse(doc())
        assertTrue(ResolveConfig.hasConfigShape(doc()))
        assertEquals(listOf(ShowsstMirror("https://new.example", "https://player.example")), a.showsst.mirrors)
        assertTrue(a.hosts().containsAll(listOf("new.example", "player.example")))
        assertNotEquals(a.fingerprint("showsst"), ResolveConfig.parse(doc(player="https://new-player.example")).fingerprint("showsst"))
        assertNotEquals(a.fingerprint("showsst"), ResolveConfig.parse(doc(api="https://other.example")).fingerprint("showsst"))
        assertEquals(a.fingerprint("showsst"),a.copy(version=999,ttlSec=60,prewarm=emptySet()).fingerprint("showsst"))
    }
}
