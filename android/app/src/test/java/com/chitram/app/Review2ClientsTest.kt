package com.chitram.app

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.Tracks
import com.chitram.app.data.Api
import com.chitram.app.data.DeviceEvents
import com.chitram.app.data.EventQueue
import com.chitram.app.data.EventSender
import com.chitram.app.data.HedgedDns
import com.chitram.app.data.KeyValue
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.PlaybackReport
import com.chitram.app.player.LoadingModel
import com.chitram.app.player.PlayerVm
import com.chitram.app.resolve.HostBook
import com.chitram.app.ui.common.loadingButtons
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.Collections

/** docs/diagnostics/2026-12-19-review-2-clients.md findings 1-6. */
class Review2ClientsTest {
    private val t = 1_766_131_200_000L
    private fun report(langOk: Boolean?, heard: List<String> = listOf("Hindi"), stalls: Int = 0, stallMs: Long = 0, recoveries: Int = 0) = PlaybackReport(
        type = "movie", tmdbId = 579974, provider = "MultiMovies", ok = true,
        mediaUrl = "https://cdn.example.net/hls/abc/index.m3u8", device = "tv",
        wantLang = "Telugu", heardLangs = heard, langOk = langOk,
        stallCount = stalls, stallMs = stallMs, recoveryCount = recoveries,
    )
    private fun legacy(r: PlaybackReport): JsonObject =
        Json.parseToJsonElement(DeviceEvents.legacyBody(DeviceEvents.play(r, "abcdef0123456789", t), "tv")!!).jsonObject
    private fun isNull(o: JsonObject, k: String) = o[k] == null || o[k] is JsonNull

    // ---- 1: the old-VM fallback never refutes a language ---------------------------

    @Test fun f1_legacyFallbackNeverSendsLangOkFalse() {
        val b = legacy(report(langOk = false))
        assertTrue("langOk false must not reach /api/playback-report: $b", isNull(b, "langOk"))
        assertTrue("no audioLang beside a refutation: $b", isNull(b, "audioLang"))
        val unread = legacy(report(langOk = null, heard = emptyList()))
        assertTrue(isNull(unread, "langOk")); assertTrue(isNull(unread, "audioLang"))
        val yes = legacy(report(langOk = true, heard = listOf("Telugu")))
        assertEquals("Telugu", yes["audioLang"]!!.jsonPrimitive.content)
        assertEquals("true", yes["langOk"]!!.jsonPrimitive.content)
    }

    @Test fun f1_fileLanguagesIncludeTracksThisDeviceCannotDecode() {
        val eac3 = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_E_AC3).setLanguage("te").build()
        val aac = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage("hi").build()
        val te = Tracks.Group(TrackGroup("te", eac3), false, intArrayOf(C.FORMAT_UNSUPPORTED_SUBTYPE), BooleanArray(1))
        val hi = Tracks.Group(TrackGroup("hi", aac), false, intArrayOf(C.FORMAT_HANDLED), BooleanArray(1))
        val langs = PlayerVm.fileLanguages(listOf(te, hi), tagsOnly = false)
        assertTrue("Telugu EAC3 without a decoder is still in the file: $langs", langs.any { it.equals("Telugu", true) })
        assertTrue(langs.any { it.equals("Hindi", true) })
        assertEquals(true, DeviceEvents.langOk("Telugu", langs))
    }

    @Test fun f1_playReportUsesEveryTrackOfTheFile() {
        val vm = listOf(java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt"), java.io.File("app/src/main/java/com/chitram/app/player/PlayerVm.kt")).first { it.exists() }.readText()
        val report = vm.substringAfter("private fun report(s: Source").substringBefore("private fun connectionKind")
        assertTrue(report.contains("fileAudio[s.id]"))
        val record = vm.substringAfter("private fun recordAudio(t: Tracks)").substringBefore("if (known.isEmpty()) return")
        assertTrue("file languages are read before the decodable-only list", record.contains("fileAudio[source.id] = fileLanguages("))
    }

    // ---- 2: queue disk and JSON work off the caller's thread -----------------------

    private class Recording(val inner: KeyValue = MemoryKeyValue()) : KeyValue {
        val threads: MutableList<Thread> = Collections.synchronizedList(ArrayList())
        @Volatile var gets = 0
        override fun get(key: String): String? { threads += Thread.currentThread(); gets++; return inner.get(key) }
        override fun put(key: String, value: String?) { threads += Thread.currentThread(); inner.put(key, value) }
    }

    @Test fun f2_queueParsesTheStoreOnce() {
        val kv = Recording()
        kv.inner.put(EventQueue.KEY, "[]")
        val q = EventQueue(kv, now = { t })
        q.add(DeviceEvents.play(report(true), DeviceEvents.newId(), t))
        q.size(); q.peek(10); q.size()
        assertEquals("one disk read, then memory", 1, kv.gets)
    }

    @Test fun f2_apiStartAndQueueEventNeverTouchTheStoreOnTheCallerThread() {
        val server = MockWebServer(); server.start(); val base = server.url("").toString().trimEnd('/'); server.shutdown()
        val kv = Recording()
        kv.inner.put(EventQueue.KEY, "[]")
        val api = Api(OkHttpClient(), base, vmBase = base, eventsKv = kv, configRevision = { null }, onConfigBehind = {})
        api.reportPlayback(report(true))
        api.queueEvent(DeviceEvents.provider("netmirror", "ok", 10, 1, null, "movie", 1, DeviceEvents.newId(), System.currentTimeMillis()))
        api.flushEvents("test")
        val me = Thread.currentThread()
        assertFalse("store read or written on the caller thread", kv.threads.any { it === me })
        val deadline = System.currentTimeMillis() + 3_000
        while (api.events.size() < 2 && System.currentTimeMillis() < deadline) Thread.sleep(20)
        assertEquals(2, api.events.size())
    }

    // ---- 3: the fallback carries the stall counts -----------------------------------

    @Test fun f3_legacyFallbackCarriesStalls() {
        val b = legacy(report(true, stalls = 3, stallMs = 4200, recoveries = 1))
        assertEquals("3", b["stallCount"]?.jsonPrimitive?.content)
        assertEquals("4200", b["stallMs"]?.jsonPrimitive?.content)
        assertEquals("1", b["recoveryCount"]?.jsonPrimitive?.content)
    }

    // ---- 4: only a real NXDOMAIN gets the 6 h skip -----------------------------------

    @Test fun f4_onlyConfirmedNoNameIsNxdomain() {
        assertTrue(HostBook.isConfirmedNoName(UnknownHostException("gone.example: dns rcode 3")))
        assertTrue(HostBook.isConfirmedNoName(UnknownHostException("Unable to resolve host \"gone.example\": No address associated with hostname")))
        assertFalse(HostBook.isConfirmedNoName(UnknownHostException("gone.example")))
        assertFalse(HostBook.isConfirmedNoName(UnknownHostException("Unable to resolve host \"x\": Try again")))
        // A non-UHE failure that HedgedDns turns into an UnknownHostException is transient.
        val dns = HedgedDns(object : Dns { override fun lookup(hostname: String): List<InetAddress> = throw SecurityException("No address associated with hostname") }, { emptyList() })
        val e = runCatching { dns.lookup("x.example") }.exceptionOrNull()!!
        assertTrue(e is UnknownHostException)
        assertTrue(HostBook.isNoName(e))
        assertFalse("wrapped transient failure is not a confirmed NXDOMAIN", HostBook.isConfirmedNoName(e))
    }

    @Test fun f4_transientDnsFailureIsSkippedOneMinuteNotSixHours() = runBlocking {
        var clock = 1_000_000L
        val book = HostBook(MemoryKeyValue()) { clock }
        val asked = mutableListOf<String>()
        val probe: suspend (String) -> HostBook.Probe<String> = { b ->
            asked += b
            if (b == "https://blip.example") HostBook.Probe.Dead(UnknownHostException("blip.example"))
            else HostBook.Probe.Ok(b, remember = false)
        }
        val hosts = listOf("https://blip.example", "https://live.example")
        book.heal("p", hosts, probe = probe)
        assertTrue("short skip right after the blip", book.nxdomain("blip.example"))
        clock += HostBook.DNS_BLIP_TTL_MS + 1
        assertFalse("asked again after the short skip", book.nxdomain("blip.example"))
        assertEquals(60_000L, HostBook.DNS_BLIP_TTL_MS)
        asked.clear()
        book.heal("p", hosts, probe = probe)
        assertEquals(hosts, asked)
    }

    @Test fun f4_netmirrorMarksByKind() {
        val src = listOf(java.io.File("src/main/java"), java.io.File("app/src/main/java")).first { it.exists() }
            .resolve("com/chitram/app/resolve/NetmirrorResolver.kt").readText()
        assertFalse("every no-name mirror marked NXDOMAIN", src.contains("noName.forEach(dns::markNxdomain)"))
        assertTrue(src.contains("dns.markNoName("))
    }

    // ---- 5: other 4xx drop the batch ------------------------------------------------

    @Test fun f5_other4xxDropTheBatch() = runBlocking {
        for (code in listOf(401, 403, 405, 410)) {
            val server = MockWebServer(); server.start()
            val b = server.url("").toString().trimEnd('/')
            val queue = EventQueue(MemoryKeyValue(), now = { t })
            queue.add(DeviceEvents.play(report(true), DeviceEvents.newId(), t))
            server.enqueue(MockResponse().setResponseCode(code))
            val s = EventSender(OkHttpClient(), "$b/api/events", "$b/api/playback-report", queue, "1", "tv", { null }, { }, now = { t })
            s.flush()
            assertEquals("HTTP $code drops the batch", 0, queue.size())
            assertEquals(1, server.requestCount)
            server.shutdown()
        }
    }

    // ---- 6: TV focus comes back when a button goes ----------------------------------

    @Test fun f6_serviceDownTryAgainVanishingChangesTheButtonSet() {
        val down = LoadingModel.View(LoadingModel.Phase.SERVICE_DOWN, "h", "d", showChooser = false, showTryAgain = true, rows = emptyList(), footer = "")
        val finding = down.copy(phase = LoadingModel.Phase.FINDING, showTryAgain = false)
        assertTrue(loadingButtons(down, isTv = true).contains("Try again"))
        assertFalse(loadingButtons(finding, isTv = true).contains("Try again"))
        assertNotEquals(loadingButtons(down, true), loadingButtons(finding, true))
        val src = listOf(java.io.File("src/main/java"), java.io.File("app/src/main/java")).first { it.exists() }
            .resolve("com/chitram/app/ui/common/PlayerScreen.kt").readText()
        assertTrue("focus effect keyed on the button set", src.contains("LaunchedEffect(failed, buttons)"))
    }
}
