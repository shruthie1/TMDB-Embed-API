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


    @Test fun badPairsNeverChangeTheRecordTheAppRuns() {
        for (bad in listOf("http://plain.example", "https://user:pass@bad.example", "https://bad.example/path", "https://bad.example/#fragment")) {
            assertEquals(ResolveConfig().engineEntries["showsst"],ResolveConfig.parse(doc(api=bad)).engineEntries["showsst"])
            assertEquals(ResolveConfig().engineEntries["showsst"],ResolveConfig.parse(doc(player=bad)).engineEntries["showsst"])
        }
        assertTrue(ResolveConfig.parse(doc(api="http://plain.example")).hosts().none { it == "plain.example" })
    }


    @Test fun configuredMirrorsSurviveRestartAndVmFailure() = runBlocking {
        var available=true
        server.dispatcher=object:Dispatcher(){override fun dispatch(r:RecordedRequest)=
            if(available) MockResponse().setBody(doc()) else MockResponse().setResponseCode(503)}
        val kv=MemoryKeyValue()
        val first=ResolveConfigStore(client,"$base/config",kv)
        assertTrue(first.refresh().sections.getValue("showsst").toString().contains("https://new.example"))
        available=false
        assertTrue(ResolveConfigStore(client,"$base/config",kv).refresh().sections.getValue("showsst").toString().contains("https://new.example"))
    }



    @Test fun explicitPairsParseAndChangeFingerprintsAndDnsHosts() {
        val a = ResolveConfig.parse(doc())
        assertTrue(ResolveConfig.hasConfigShape(doc()))
        assertTrue(a.hosts().containsAll(listOf("new.example", "player.example")))
        assertNotEquals(a.fingerprint("showsst"), ResolveConfig.parse(doc(player="https://new-player.example")).fingerprint("showsst"))
        assertNotEquals(a.fingerprint("showsst"), ResolveConfig.parse(doc(api="https://other.example")).fingerprint("showsst"))
        assertEquals(a.fingerprint("showsst"),a.copy(version=999,ttlSec=60,prewarm=emptySet()).fingerprint("showsst"))
    }
}
