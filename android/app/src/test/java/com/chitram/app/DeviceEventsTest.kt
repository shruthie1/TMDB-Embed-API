package com.chitram.app

import com.chitram.app.data.DeviceEvents
import com.chitram.app.data.EventQueue
import com.chitram.app.data.EventSender
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.PlaybackReport
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

/** docs/api/events.md v1: the play event, the queue flush and every response the contract lists. */
class DeviceEventsTest {
    private lateinit var server: MockWebServer
    private var t = 1_766_131_200_000L
    private val kv = MemoryKeyValue()
    private val queue by lazy { EventQueue(kv, now = { t }) }
    private var rev: String? = "aaaa000000000000"
    private val revSeen = ArrayList<String>()

    @Before fun up() { server = MockWebServer(); server.start() }
    @After fun down() { runCatching { server.shutdown() } }

    private fun base() = server.url("").toString().trimEnd('/')
    private fun sender(b: String = base()) = EventSender(
        OkHttpClient(), eventsUrl = "$b/api/events", legacyUrl = "$b/api/playback-report", queue = queue,
        app = "1.2.78", dev = "tv", cfgRev = { rev }, onCfgRev = { revSeen += it }, now = { t },
    )
    private fun report(ok: Boolean = true, provider: String = "MultiMovies") = PlaybackReport(
        type = "movie", tmdbId = 579974, provider = provider, ok = ok, reason = if (ok) null else "runtime mismatch",
        startupMs = 2100, waitMs = 4200,
        mediaUrl = "https://vm.example/m3u8-proxy?url=https%3A%2F%2FCDN.Example.net%2Fhls%2Fabc%2Findex_1734.m3u8%3Ftoken%3Dsecret&headers=x",
        device = "tv", wantLang = "Telugu", heardLangs = listOf("Telugu", "Hindi"), langOk = true, connection = "wifi",
    )
    private fun body(r: RecordedRequest): JsonObject = Json.parseToJsonElement(r.body.readUtf8()).jsonObject
    private fun ok(cfgRev: String? = rev) = MockResponse().setResponseCode(200).setBody("""{"ok":true,"v":1,"accepted":1,"duplicates":0,"rejected":[]${cfgRev?.let { ",\"cfgRev\":\"$it\"" } ?: ""}}""")

    // ---- item 1: real audio evidence, no full url ----------------------------

    @Test fun playEventCarriesHeardLanguagesAndIdentityNotTheUrl() {
        val e = DeviceEvents.play(report(), id = "abcdef0123456789", at = t)
        assertEquals("play", e["kind"]!!.jsonPrimitive.content)
        assertEquals("multimovies", e["provider"]!!.jsonPrimitive.content)
        assertEquals("cdn.example.net/hls/abc/index.m3u8", e["identity"]!!.jsonPrimitive.content)
        assertEquals("Telugu", e["wantLang"]!!.jsonPrimitive.content)
        assertEquals(listOf("Telugu", "Hindi"), e["heardLangs"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(true, e["langOk"]!!.jsonPrimitive.booleanOrNull)
        assertEquals(579974, e["tmdb"]!!.jsonPrimitive.int)
        assertEquals("wifi", e["connection"]!!.jsonPrimitive.content)
        val text = e.toString()
        assertFalse(text, text.contains("token") || text.contains("secret") || text.contains("http"))
        assertNull(e["mediaUrl"])
    }

    // Review play analytics 2026-12-19 H2: one playback session id, so the server counts
    // one play per session, not one per IP + title (CGNAT collapsed two viewers into one).
    @Test fun playEventAndLegacyBodyCarryThePlaybackSessionId() {
        val sid = DeviceEvents.newId()
        val e = DeviceEvents.play(report().copy(playId = sid), id = "abcdef0123456789", at = t)
        assertEquals(sid, e["playId"]!!.jsonPrimitive.content)
        val legacy = Json.parseToJsonElement(DeviceEvents.legacyBody(e, "tv")!!).jsonObject
        assertEquals(sid, legacy["playId"]!!.jsonPrimitive.content)
        // No session id: none is sent (an old server ignores the field either way).
        val none = DeviceEvents.play(report(), id = "abcdef0123456789", at = t)
        assertNull(none["playId"])
        // A malformed id is never sent.
        assertNull(DeviceEvents.play(report().copy(playId = "bad id!"), id = "abcdef0123456789", at = t)["playId"])
    }

    @Test fun langOkIsNullWhenNoTrackWasRead() {
        assertNull(DeviceEvents.langOk("Telugu", emptyList()))
        assertEquals(true, DeviceEvents.langOk("te", listOf("Telugu")))
        assertEquals(false, DeviceEvents.langOk("Telugu", listOf("Hindi", "Tamil")))
        val e = DeviceEvents.play(report().copy(heardLangs = emptyList(), langOk = null), id = "abcdef0123456789", at = t)
        assertEquals(JsonNull, e["langOk"])
    }

    @Test fun identityMatchesServerMediaIdentityOf() {
        assertEquals("cdn.x.net/a/b.m3u8", DeviceEvents.identity("https://CDN.x.net/a/b_99.m3u8?sig=1#f"))
        assertEquals("cdn.x.net/a/b.mp4", DeviceEvents.identity("/m3u8-proxy?url=https%3A%2F%2Fcdn.x.net%2Fa%2Fb.mp4"))
        assertNull(DeviceEvents.identity(null))
        assertNull(DeviceEvents.identity("not a url at all"))
    }

    @Test fun eventIdsAreRandomAndValid() {
        val a = DeviceEvents.newId(); val b = DeviceEvents.newId()
        assertTrue(a != b)
        assertTrue(Regex("[A-Za-z0-9_-]{8,64}").matches(a))
    }

    // ---- item 2/3: queue + batch send ------------------------------------------

    @Test fun flushSendsEnvelopeAndEmptiesQueueOn200() = runBlocking {
        server.enqueue(ok())
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        sender().flush()
        val req = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/api/events", req.path)
        val b = body(req)
        assertEquals(1, b["v"]!!.jsonPrimitive.int)
        assertEquals("1.2.78", b["app"]!!.jsonPrimitive.content)
        assertEquals("tv", b["dev"]!!.jsonPrimitive.content)
        assertEquals(rev, b["cfgRev"]!!.jsonPrimitive.content)
        assertEquals(1, b["events"]!!.jsonArray.size)
        // This device clock at send: the server corrects a wrong clock with it.
        assertEquals(t.toString(), b["sentAt"]!!.jsonPrimitive.content)
        assertEquals(0, queue.size())
        assertTrue(revSeen.isEmpty())
    }

    @Test fun failedSendStaysQueued() = runBlocking {
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        server.enqueue(MockResponse().setResponseCode(503))
        sender().flush()
        assertEquals(1, queue.size())
        val dead = base(); server.shutdown()
        sender(dead).flush()
        assertEquals(1, queue.size())
    }

    @Test fun rateLimitedKeepsBatchAndWaitsRetryAfter() = runBlocking {
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        server.enqueue(MockResponse().setResponseCode(429).setHeader("Retry-After", "30").setBody("""{"error":"RATE_LIMITED"}"""))
        val s = sender()
        s.flush()
        assertEquals(1, queue.size())
        s.flush()
        assertEquals(1, server.requestCount)
        t += 31_000
        server.enqueue(ok())
        s.flush()
        assertEquals(2, server.requestCount)
        assertEquals(0, queue.size())
    }

    @Test fun badEnvelopeDropsBatch() = runBlocking {
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":"bad_envelope"}"""))
        sender().flush()
        assertEquals(0, queue.size())
    }

    @Test fun tooLargeSplitsAndResends() = runBlocking {
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        server.enqueue(MockResponse().setResponseCode(413).setBody("""{"error":"too_large"}"""))
        server.enqueue(ok()); server.enqueue(ok())
        sender().flush()
        assertEquals(0, queue.size())
        assertEquals(2, body(server.takeRequest()).let { it["events"]!!.jsonArray.size })
        assertEquals(1, body(server.takeRequest())["events"]!!.jsonArray.size)
        assertEquals(1, body(server.takeRequest())["events"]!!.jsonArray.size)
    }

    @Test fun batchesAreAtMost50EventsAnd32KB() = runBlocking {
        repeat(120) { queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t)) }
        repeat(10) { server.enqueue(ok()) }
        sender().flush()
        assertEquals(0, queue.size())
        val sizes = (0 until server.requestCount).map { val r = server.takeRequest(); assertTrue(r.bodySize <= 32_768); body(r)["events"]!!.jsonArray.size }
        assertTrue(sizes.toString(), sizes.all { it in 1..50 })
        assertEquals(120, sizes.sum())
    }

    @Test fun newerServerRevisionRefreshesConfig() = runBlocking {
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        server.enqueue(ok(cfgRev = "bbbb000000000000"))
        sender().flush()
        assertEquals(listOf("bbbb000000000000"), revSeen)
    }

    @Test fun oldServer404FallsBackToPlaybackReport() = runBlocking {
        queue.add(DeviceEvents.play(report(ok = false), DeviceEvents.newId(), t))
        queue.add(DeviceEvents.provider("netmirror", "error", ms = 6000, rows = 0, note = "throttled", type = "movie", tmdb = 579974, id = DeviceEvents.newId(), at = t))
        server.enqueue(MockResponse().setResponseCode(404))
        server.enqueue(MockResponse().setResponseCode(200).setBody("{}"))
        sender().flush()
        assertEquals("/api/events", server.takeRequest().path)
        val legacy = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/api/playback-report", legacy.path)
        val b = body(legacy)
        assertEquals("579974", b["tmdbId"]!!.jsonPrimitive.content)
        assertEquals("multimovies", b["provider"]!!.jsonPrimitive.content)
        assertEquals("false", b["ok"]!!.jsonPrimitive.content)
        assertEquals("cdn.example.net/hls/abc/index.m3u8", b["mediaIdentity"]!!.jsonPrimitive.content)
        assertEquals("Telugu", b["audioLang"]!!.jsonPrimitive.content)
        assertEquals(true, b["langOk"]!!.jsonPrimitive.booleanOrNull)
        assertNull(b["mediaUrl"])
        assertEquals(2, server.requestCount)
        assertEquals(0, queue.size())
    }

    @Test fun legacyFailureKeepsThePlayEvent() = runBlocking {
        queue.add(DeviceEvents.play(report(), DeviceEvents.newId(), t))
        server.enqueue(MockResponse().setResponseCode(404))
        server.enqueue(MockResponse().setResponseCode(502))
        sender().flush()
        assertEquals(1, queue.size())
    }

    @Test fun providerAndHealEventsFollowContract() {
        val p = DeviceEvents.provider("NetMirror", "timeout", ms = 6000, rows = 0, note = "x".repeat(200), type = "tv", tmdb = 1, id = "abcdef0123456789", at = t)
        assertEquals("netmirror", p["provider"]!!.jsonPrimitive.content)
        assertEquals("timeout", p["outcome"]!!.jsonPrimitive.content)
        assertEquals(80, p["note"]!!.jsonPrimitive.content.length)
        assertEquals("tv", p["t"]!!.jsonPrimitive.content)
        val h = DeviceEvents.heal("vidrift", "https://embed.vidrift.example/path?q=1", proofTitle = 579974, id = "abcdef0123456789", at = t)!!
        assertEquals("host", h["field"]!!.jsonPrimitive.content)
        assertEquals("https://embed.vidrift.example", h["value"]!!.jsonPrimitive.content)
        assertNull(DeviceEvents.heal("vidrift", "http://plain.example", proofTitle = 1, id = "abcdef0123456789", at = t))
    }

    // ---- cfgRev and the PlayerVm wiring --------------------------------------

    @Test fun revisionReadFromStoredResolveConfig() {
        assertEquals("3f9a0c1d2e4b5a67", com.chitram.app.data.Api.revisionOf("""{"version":7,"revision":"3f9a0c1d2e4b5a67","mapple":{}}"""))
        assertNull(com.chitram.app.data.Api.revisionOf("""{"version":7}"""))
        assertNull(com.chitram.app.data.Api.revisionOf("not json"))
    }

    @Test fun playerReportsHeardAudioAndSuccessWithoutTmdbRuntime() {
        val vm = listOf(java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt"), java.io.File("app/src/main/java/com/chitram/app/player/PlayerVm.kt")).first { it.exists() }.readText()
        val report = vm.substringAfter("private fun report(s: Source").substringBefore("private fun connectionKind")
        assertTrue(report.contains("discoveredAudio[s.id]"))
        assertTrue(report.contains("DeviceEvents.langOk(want, heard)"))
        assertFalse(report.contains("audioLang = ctxLang"))
        val unknown = vm.substringAfter("PlayPolicy.Runtime.UNKNOWN ->").substringBefore("PlayPolicy.Runtime.OK ->")
        // The ok report goes through confirmOk (it settles held too-short reports first).
        assertTrue(unknown.contains("confirmOk(s)"))
        assertTrue(vm.substringAfter("private fun confirmOk(").substringBefore("private fun ").contains("report(s, ok = true"))
        assertFalse(vm.contains("[report] dropped"))
    }

    // ---- item 5: resolver outcome and shape drift ------------------------------

    @Test fun providerOutcomeCarriesShapeDrift() {
        val out = com.chitram.app.resolve.OnDeviceResolver.Outcome()
        out.failed = true; out.note = "Vidrift failed: page shape changed"
        out.drift = com.chitram.app.resolve.ShapeDrift("vidrift", 1, "embed.example", "unparsed stream field", listOf("orionStreams", "dubs"))
        assertEquals("error" to "drift: unparsed stream field (orionStreams,dubs)", com.chitram.app.player.providerOutcome(out, 0))
        val skipped = com.chitram.app.resolve.OnDeviceResolver.Outcome().apply { skipped = true; failed = true; note = "held back" }
        assertEquals("skipped" to "held back", com.chitram.app.player.providerOutcome(skipped, 0))
        assertEquals("ok" to null, com.chitram.app.player.providerOutcome(com.chitram.app.resolve.OnDeviceResolver.Outcome(), 3))
        assertEquals("empty" to null, com.chitram.app.player.providerOutcome(com.chitram.app.resolve.OnDeviceResolver.Outcome(), 0))
    }

    @Test fun providerCheckHandsTheOutcomeToTheReporter() = runBlocking {
        var seen: Pair<String, String?>? = null
        val (_, note) = com.chitram.app.player.providerCheck<Int>("vidrift", onOutcome = { o, n -> seen = com.chitram.app.player.providerOutcome(o, n) }) {
            throw com.chitram.app.resolve.StepException("vidrift", 0, "boom")
        }
        assertEquals("Vidrift unavailable", note)
        assertEquals("error", seen?.first)
    }
}
