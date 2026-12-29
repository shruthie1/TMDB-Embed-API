package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineLimits
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedParts
import com.chitram.app.engine.PhasedRun
import com.chitram.app.engine.SourceSpec
import com.chitram.app.engine.parts.AskCoolDown
import com.chitram.app.engine.parts.ClaimPlan
import com.chitram.app.engine.parts.SessionStep
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.MultiMoviesResolver
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One test group per phased step (PhasedParts, PhasedRun, parts/SessionStep, parts/AskCoolDown, parts/ClaimPlan). */
class PhasedStepsTest {
    @After fun clear() { PhasedRun.clearState() }

    private val shipped: JsonObject = StepPartsReplay.record("multimovies")
    private fun src(r: JsonObject = shipped) = r.getValue("source").jsonObject
    private fun with(path: List<String>, v: JsonElement?): JsonObject {
        fun put(o: JsonObject, p: List<String>): JsonObject {
            val k = p.first()
            if (p.size == 1) return JsonObject(if (v == null) o - k else o + (k to v))
            return JsonObject(o + (k to put(o[k] as? JsonObject ?: JsonObject(emptyMap()), p.drop(1))))
        }
        return put(shipped, path)
    }
    private fun errors(r: JsonObject): List<String> = (SourceSpec.check(r) as? Checked.Invalid)?.errors.orEmpty()

    // ---- PhasedParts.check ------------------------------------------------------------------

    @Test fun checkAcceptsTheShippedRecordWithNoError() {
        assertTrue("phased", PhasedParts.runs(src()))
        val c = SourceSpec.check(shipped)
        assertTrue("$c", c is Checked.Ok)
    }

    @Test fun checkRefusesUnknownAndBadKeys() {
        assertTrue(errors(with(listOf("source", "surprise"), JsonPrimitive(1))).any { it.startsWith("source.surprise:") })
        assertTrue(errors(with(listOf("source", "stepRedirects"), JsonPrimitive("follow"))).any { it.startsWith("source.stepRedirects:") })
        assertTrue(errors(with(listOf("source", "exactHeaders"), JsonPrimitive(false))).any { it.startsWith("source.exactHeaders:") })
        assertTrue(errors(with(listOf("source", "session", "request", "failOn"), JsonPrimitive("sometimes"))).any { it.contains("failOn") })
        assertTrue(errors(with(listOf("source", "session", "request", "value", "token", "pattern"), JsonPrimitive("(unclosed"))).any { it.contains("value.token.pattern") })
        assertTrue(errors(with(listOf("source", "requests"), JsonArray(emptyList()))).any { it.startsWith("source.requests:") })
        assertTrue(errors(with(listOf("source", "sources", "askEach", "query", "each"), JsonPrimitive("&only=x"))).any { it.contains("query.each") })
        assertTrue(errors(with(listOf("source", "languages", "oneClaimWins", "language"), JsonPrimitive("Klingon"))).any { it.contains("oneClaimWins.language") })
        assertTrue(errors(with(listOf("source", "fields", "noReferrer", "keep"), JsonArray(listOf(JsonPrimitive("bad header"))))).any { it.contains("noReferrer") })
        assertTrue(errors(with(listOf("source", "requests"), JsonArray(listOf(buildJsonObject {
            put("name", "resolve"); put("url", buildJsonObject { put("movie", "{base}/x?{secret.key}"); put("tv", "{base}/y") })
        })))).any { it.contains("unknown value {secret.key}") })
        // More request headers than requestHeadersMax allows.
        assertTrue(errors(with(listOf("source", "requestHeadersMax"), JsonPrimitive(3))).any { it.contains("at most 3 headers") })
    }

    // ---- parts/SessionStep ------------------------------------------------------------------

    private val pageSet = src().getValue("session").jsonObject.getValue("request").jsonObject

    @Test fun sessionReadsAJsonStringValueAndRefusesControlOrLongValues() {
        assertEquals(mapOf("token" to "a\"b"), SessionStep.valuesOf("""<script>window.__vbTok = "a\"b";</script>""", pageSet))
        assertTrue(SessionStep.valuesOf("""window.__vbTok = "a\u0001b"""", pageSet).isEmpty())
        assertTrue(SessionStep.valuesOf("window.__vbTok = \"" + "x".repeat(5000) + "\"", pageSet).isEmpty())
        // The compiled resolver reads the same token.
        val page = """x window.__vbTok="tok-123" y"""
        assertEquals(com.chitram.app.resolve.VidboltProtocol.token(page), SessionStep.valuesOf(page, pageSet)["token"])
    }

    @Test fun sessionMarkerWithoutValueAndFailOn() {
        assertEquals(502, SessionStep.markerWithoutValue("window.__vbTok = broken", pageSet, emptyMap()))
        assertNull(SessionStep.markerWithoutValue("window.__vbTok = \"t\"", pageSet, mapOf("token" to "t")))
        assertNull(SessionStep.markerWithoutValue("no marker", pageSet, emptyMap()))
        val f = SessionStep.failOnOf(">=400 !404")!!
        assertTrue(f.fails(403)); assertTrue(f.fails(500)); assertFalse(f.fails(404)); assertFalse(f.fails(200))
        assertNull(SessionStep.failOnOf("400"))
    }

    @Test fun listPathReadsTheSessionListAndNamedItems() {
        val lp = src().getValue("sources").jsonObject.getValue("askEach").jsonObject.getValue("listPath").jsonObject
        val page = """cfg = {"servers":[{"id":"orion","name":"O"},{"id":"BAD ID"},{"id":"luna"},{"id":"orion"}]};"""
        assertEquals(listOf("orion", "luna"), SessionStep.listFrom(page, lp))
        assertEquals(MultiMoviesResolver.parseServerIds(page), SessionStep.listFrom(page, lp))
        assertNull(SessionStep.listFrom("no list", lp))
        val answer = Json.parseToJsonElement("""{"stream":{"server":"atlas","sources":[]}}""")
        assertEquals("atlas", SessionStep.namedIn(answer, lp))
        assertNull(SessionStep.namedIn(Json.parseToJsonElement("""{"stream":{"server":"no good!"}}"""), lp))
    }

    // ---- parts/AskCoolDown ------------------------------------------------------------------

    @Test fun coolDownCoolsAfterTheStreakProbesOnceAndNeverCoolsTheListedItem() {
        var now = 1_000_000L
        val cd = AskCoolDown(3, 3_600_000L, setOf("keep"), 60_000L, 60_000L) { now }
        repeat(3) { assertEquals(AskCoolDown.Gate.ASK, cd.gate("a")); cd.book("a", false, null, false) }
        assertEquals(AskCoolDown.Gate.COOLED, cd.gate("a"))
        now += 3_600_001L
        assertEquals("one probe after the hour", AskCoolDown.Gate.ASK, cd.gate("a"))
        assertEquals("a second ask waits for the probe", AskCoolDown.Gate.COOLED, cd.gate("a"))
        cd.book("a", true, null, false)
        assertEquals(0, cd.streakOf("a"))
        repeat(5) { cd.book("keep", false, null, false) }
        assertEquals(AskCoolDown.Gate.ASK, cd.gate("keep"))
        cd.book("b", false, 429, false)
        assertEquals(AskCoolDown.Gate.PAUSED, cd.gate("b"))
        assertEquals("a 429 leaves the streak", 0, cd.streakOf("b"))
        cd.book("default", false, 429, true)
        assertTrue(cd.hostPaused())
        cd.endHostPause()
        assertFalse(cd.hostPaused())
    }

    // ---- parts/ClaimPlan: the same answers as the compiled resolver ------------------------

    private val plan by lazy {
        val l = src().getValue("languages").jsonObject
        val c = l.getValue("oneClaimWins").jsonObject
        val m = c.getValue("evidence").jsonObject.getValue("mpd").jsonObject
        ClaimPlan(
            language = (c["language"] as JsonPrimitive).content,
            codes = m.getValue("codes").jsonObject.mapValues { (it.value as JsonPrimitive).content },
            mpdHost = (m["host"] as JsonPrimitive).content,
            signParams = (m["signParams"] as JsonArray).map { (it as JsonPrimitive).content },
            noneWords = (l.getValue("statedText").jsonObject["none"] as JsonArray).map { (it as JsonPrimitive).content },
            noSubtitleWords = true,
            genericNames = (l.getValue("stated").jsonObject.getValue("oneRendition").jsonObject["genericNames"] as JsonPrimitive).content,
        )
    }

    @Test fun claimPlanStatedTextAndStampMatchTheCompiledResolver() {
        for (raw in listOf("Telugu", "telugu", "Original", "Hindi sub", "Tamil subtitles", "Hindi dubbed", "Dual Audio", "", null, "English", "te"))
            assertEquals("stated $raw", MultiMoviesResolver.sourceLanguage(raw), plan.statedLanguage(raw))
        val tracks = listOf(listOf(AudioTrack(null, "Audio", true)), listOf(AudioTrack("und", "Track 1", true)), listOf(AudioTrack("hin", "Hindi", true)),
            listOf(AudioTrack(null, "Hindi", true)), listOf(AudioTrack(null, "Audio", true), AudioTrack(null, "Audio 2", false)), listOf(AudioTrack(null, null, true)))
        for (a in tracks) for (lang in listOf("Telugu", null))
            assertEquals("$a $lang", MultiMoviesResolver.withSourceLanguage(a, lang), plan.stamp(a, lang))
    }

    @Test fun claimPlanGivesTheCompiledPlan() {
        val a = "https://x.example/a.m3u8"; val b = "https://x.example/b.m3u8"; val c = "https://x.example/c.mp4"; val d = "https://x.example/d.mp4"
        val cases = listOf(
            listOf(listOf(a to "Telugu", b to "Telugu"), listOf(c to "Hindi")),
            listOf(listOf(a to "Telugu"), listOf(b to "Telugu")),
            listOf(listOf(c to "Telugu", d to "Telugu", a to "English")),
            listOf(listOf(a to "Original", b to "Tamil")),
        )
        val ev = mapOf(MultiMoviesResolver.masterKey(b) to ("tam" to null), MultiMoviesResolver.masterKey(d) to ("tel" to "mp4"))
        for (lists in cases) for (withEv in listOf(false, true)) {
            val files = mapOf(MultiMoviesResolver.masterKey(c) to "1080p", MultiMoviesResolver.masterKey(d) to "480p")
            val mine = plan.plan(lists, if (withEv) ev.mapValues { ClaimPlan.Evidence(true, it.value.first, header = it.value.second) } else emptyMap(), files)
            val old = MultiMoviesResolver.mpdLanguagePlan(lists, if (withEv) ev.mapValues { MultiMoviesResolver.Companion.MpdResult(true, it.value.first, header = it.value.second) } else emptyMap(), files)
            assertEquals("$lists $withEv fallback", old.fallback, mine.fallback)
            assertEquals("$lists $withEv winner", old.winner, mine.winner)
            assertEquals("$lists $withEv", old.sources.mapValues { it.value.language to it.value.drop }, mine.sources.mapValues { it.value.language to it.value.drop })
        }
    }

    @Test fun claimPlanMpdAddressAndInfoMatchTheCompiledResolver() {
        val wrapped = "https://dash-hls-bridge.example.workers.dev/m.m3u8?url=" + java.net.URLEncoder.encode(
            "https://sacdn.hakunaymatata.com/dash/abc/720.mpd?Policy=p1&Signature=s~1&Key-Pair-Id=k", "UTF-8")
        assertEquals(MultiMoviesResolver.mpdUrlOf(wrapped), plan.mpdUrlOf(wrapped))
        assertTrue(plan.mpdUrlOf(wrapped)!!.endsWith("/dash/abc/index.mpd?Policy=p1&Signature=s~1&Key-Pair-Id=k"))
        assertNull(plan.mpdUrlOf("https://other.example/dash/abc/x.mpd?Policy=1&Signature=2&Key-Pair-Id=3"))
        val mpd = """<MPD mediaPresentationDuration="PT2H1M"><AdaptationSet contentType="audio" lang="tel"><Representation id="a" codecs="mp4a.40.2"/></AdaptationSet>
            <AdaptationSet contentType="video"><Representation id="v" height="720" bandwidth="9" codecs="hev1"/></AdaptationSet></MPD>"""
        val old = MultiMoviesResolver.mpdInfo(mpd)
        val mine = ClaimPlan.mpdInfo(mpd)
        assertEquals(old.lang, mine.lang); assertEquals(old.codecs, mine.codecs); assertEquals(old.durationSec, mine.durationSec); assertEquals(old.levels, mine.levels)
    }

    // ---- PhasedRun: session, asks, rows ----------------------------------------------------

    private fun rec(source: JsonObject = src(), budgetMs: Long = 15_000) =
        EngineRecord("multimovies", "VidBolt", "device", emptyList(), true, EngineLimits(budgetMs, 12_000), source, "VidBolt", null)
    private val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null })
    private val master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"s\",NAME=\"English\",LANGUAGE=\"en\",URI=\"en.vtt\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n"

    /** A fake site: the page, the plain and per-item asks, masters, variants and segments. */
    private fun site(page: (Int) -> Pair<Int, String>, answers: Map<String?, String>, seen: MutableList<String>, itemsDown: Boolean = false, slow: Map<String, Long> = emptyMap()) = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val u = req.url
        slow[u.queryParameter("only")]?.let { Thread.sleep(it) }
        seen += "${u.encodedPath}?${u.query ?: ""} ${req.headers.names().sorted()}"
        fun ok(code: Int, body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
            .body(body.toResponseBody("text/plain".toMediaType())).build()
        when {
            u.encodedPath.startsWith("/movie/") -> page(0).let { ok(it.first, it.second) }
            u.encodedPath == "/api/resolve" -> answers[u.queryParameter("only")]?.let { ok(200, it) } ?: (if (u.queryParameter("only") == null || itemsDown) ok(500, "down") else ok(200, answer()))
            u.encodedPath.endsWith("/m.m3u8") -> ok(200, master)
            u.encodedPath.endsWith("/v.m3u8") -> ok(200, "#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n")
            u.encodedPath.endsWith(".ts") || u.encodedPath.endsWith(".mp4") -> ok(206, "0123456789abcdef")
            else -> ok(404, "")
        }
    }.build()

    private fun answer(vararg s: Triple<String, String, String?>, server: String = "luna") =
        """{"stream":{"server":"$server","sources":[${s.joinToString(",") { (kind, url, lang) -> """{"kind":"$kind","url":"$url","quality":"1080p"${lang?.let { ",\"language\":\"$it\"" } ?: ""}}""" }}]}}"""

    @Test fun runAsksPlainAndEveryListedItemAndBuildsRows() = runBlocking {
        val seen = java.util.Collections.synchronizedList(ArrayList<String>())
        val page = """<script>window.__vbTok="tok";cfg={"servers":[{"id":"luna"},{"id":"vega"}]}</script>"""
        val answers = mapOf<String?, String>(
            null to answer(Triple("mp4", "https://f.example/x.mp4", "Telugu"), Triple("dash", "https://f.example/skip.mpd", null), server = "atlas"),
            "luna" to answer(Triple("hls", "https://h.example/m.m3u8", "Hindi")),
            "vega" to answer(),
        )
        val out = JsonSourceEngine(site({ 200 to page }, answers, seen), deps).resolve(rec(), EngineTitle("movie", 579974))
        assertTrue("$out", out is EngineResult.Rows)
        val rows = (out as EngineResult.Rows).rows
        assertEquals(listOf("https://f.example/x.mp4", "https://h.example/m.m3u8"), rows.map { it.url })
        assertEquals("plain rows carry the name the answer gives", listOf("atlas", "luna"), out.serverLabels)
        assertEquals("address", out.proof)
        assertEquals("rowText name: the label before its first field", listOf("MultiMovies"), rows.map { it.label }.distinct())
        assertEquals(listOf("Telugu"), rows[0].audio.mapNotNull { it.language })
        assertTrue(rows[0].progressive)
        assertEquals(listOf("Hindi"), rows[1].audio.mapNotNull { it.language })
        assertEquals("subtitles from the master's files", listOf("https://h.example/en.vtt"), rows[1].subtitles.map { it.url })
        assertEquals("playback headers from the record", "https://vidbolt.xyz/", rows[1].headers["Referer"])
        val asks = seen.filter { it.startsWith("/api/resolve") }
        val only = asks.map { Regex("only=([^ &]+)").find(it)?.groupValues?.get(1) }
        assertEquals("one plain ask", 1, only.count { it == null })
        assertEquals("each item asked once: $only", only.size, only.toSet().size)
        assertTrue("every ask sends the session value: $asks", asks.all { "X-VB-Token" in it })
        assertTrue(asks.any { "only=luna" in it } && asks.any { "only=vega" in it })
        // withKept: the kept (or fallback) list is asked too, then the items the page lists; each once.
        assertFalse(rows.any { it.incomplete })
    }

    @Test fun runLateAnswerReachesThisCallsOnLateAndIsKept() = runBlocking {
        val r = with(listOf("source", "sources", "phased"), kotlinx.serialization.json.buildJsonObject {
            put("stepMs", JsonPrimitive(400)); put("reserveMs", JsonPrimitive(0)); put("lateMs", JsonPrimitive(4000)) })
        val page = """<script>window.__vbTok="tok";cfg={"servers":[{"id":"luna"}]}</script>"""
        val answers = mapOf<String?, String>(
            null to answer(Triple("mp4", "https://f.example/x.mp4", "English"), server = "atlas"),
            "luna" to answer(Triple("hls", "https://h.example/m.m3u8", "Telugu")),
        )
        val late = kotlinx.coroutines.CompletableDeferred<List<com.chitram.app.resolve.Resolved>>()
        val healed = kotlinx.coroutines.CompletableDeferred<Int>()
        val out = JsonSourceEngine(site({ 200 to page }, answers, ArrayList(), slow = mapOf("luna" to 1200L)), deps)
            .resolve(rec(src(r)), EngineTitle("movie", 579974), onLate = { late.complete(it) }, onHealed = { _, rows -> healed.complete(rows.size) })
        assertTrue("$out", out is EngineResult.Rows)
        val rows = (out as EngineResult.Rows).rows
        assertEquals("only the plain row on time", listOf("https://f.example/x.mp4"), rows.map { it.url })
        assertTrue("a cut ask makes the answer partial", rows.all { it.incomplete })
        val got = kotlinx.coroutines.withTimeout(6_000) { late.await() }
        assertEquals("the late row reaches this call", listOf("https://h.example/m.m3u8"), got.map { it.url })
        assertEquals(listOf("Telugu"), got[0].audio.mapNotNull { it.language })
        assertEquals("healed: every unheard ask answered and built", 1, kotlinx.coroutines.withTimeout(6_000) { healed.await() })
        // The next call of the title carries the kept row while luna is cut again.
        val again = JsonSourceEngine(site({ 200 to page }, answers, ArrayList(), slow = mapOf("luna" to 1200L)), deps).resolve(rec(src(r)), EngineTitle("movie", 579974))
        assertEquals(listOf("https://f.example/x.mp4", "https://h.example/m.m3u8"), (again as EngineResult.Rows).rows.map { it.url })
    }

    @Test fun runSessionStatusesFollowTheRecord() = runBlocking {
        val answers = mapOf<String?, String>(null to answer(Triple("mp4", "https://f.example/x.mp4", null)))
        val failed = JsonSourceEngine(site({ 403 to "no" }, answers, ArrayList()), deps).resolve(rec(), EngineTitle("movie", 1))
        assertTrue("failOn 403: $failed", failed is EngineResult.Failed && failed.status == 403)
        val marker = JsonSourceEngine(site({ 200 to "window.__vbTok = oops" }, answers, ArrayList()), deps).resolve(rec(), EngineTitle("movie", 1))
        assertTrue("marker without a value: $marker", marker is EngineResult.Failed && marker.status == 502)
        val seen = java.util.Collections.synchronizedList(ArrayList<String>())
        val goes = JsonSourceEngine(site({ 404 to "gone" }, answers, seen), deps).resolve(rec(), EngineTitle("movie", 1))
        assertTrue("404 goes on without values: $goes", goes is EngineResult.Rows && goes.rows.size == 1)
        assertTrue("no blank token header", seen.filter { it.startsWith("/api/resolve") }.none { "X-VB-Token" in it })
    }

    @Test fun runEmptyIsTrustedOnlyWhenThePlainAskAnswered() = runBlocking {
        val page = """window.__vbTok="t";{"servers":[{"id":"luna"}]}"""
        val empty = JsonSourceEngine(site({ 200 to page }, mapOf(null to answer(), "luna" to answer()), ArrayList()), deps).resolve(rec(), EngineTitle("movie", 2))
        assertTrue("$empty", empty is EngineResult.Rows && empty.rows.isEmpty())
        PhasedRun.clearState()
        val notTrusted = JsonSourceEngine(site({ 200 to page }, mapOf("luna" to answer()), ArrayList(), itemsDown = true), deps).resolve(rec(), EngineTitle("movie", 2))
        assertTrue("plain 5xx and an item 5xx: not an empty answer: $notTrusted", notTrusted is EngineResult.Failed)
        PhasedRun.clearState()
        val allItems = JsonSourceEngine(site({ 200 to page }, emptyMap(), ArrayList()), deps).resolve(rec(), EngineTitle("movie", 3))
        // Node asksPhased.emptyOrThrow (case syn-empty-all2xx): every ask must answer, the plain one included.
        assertTrue("plain 5xx, every listed item 2xx empty: failed as Node, not an empty answer: $allItems",
            allItems is EngineResult.Failed && allItems.status == 500)
    }

    @Test fun aCancelledProbeFreesItsServer() = runBlocking {
        val clock = java.util.concurrent.atomic.AtomicLong(1_000_000L)
        val d = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null }, now = { clock.get() })
        val r = with(listOf("source", "sources", "sourceCoolDown"), buildJsonObject { put("streak", 1); put("coolMs", 1_000) })
        val page = """<script>window.__vbTok="tok";cfg={"servers":[{"id":"luna"}]}</script>"""
        val plain = mapOf<String?, String>(null to answer(Triple("mp4", "https://f.example/x.mp4", "Telugu"), server = "atlas"))
        // 1: luna fails once, so it cools for 1 s.
        JsonSourceEngine(site({ 200 to page }, plain, ArrayList(), itemsDown = true), d).resolve(rec(src(r)), EngineTitle("movie", 7))
        clock.addAndGet(2_000)
        // 2: the cool-down is over, luna is probed, and the caller cancels while the probe runs.
        // The cancel lands while luna's probe ask is still out (it answers only after 1.5 s), before any outcome is booked.
        val probeOut = java.util.concurrent.atomic.AtomicBoolean(false)
        val slowLuna = site({ 200 to page }, plain, java.util.Collections.synchronizedList(ArrayList<String>())).newBuilder().apply {
            interceptors().add(0, okhttp3.Interceptor { c ->
                if (c.request().url.queryParameter("only") == "luna") { probeOut.set(true); Thread.sleep(1_500) }
                c.proceed(c.request())
            })
        }.build()
        val job = launch(kotlinx.coroutines.Dispatchers.IO) { JsonSourceEngine(slowLuna, d).resolve(rec(src(r)), EngineTitle("movie", 8)) }
        kotlinx.coroutines.withTimeout(3_000) { while (!probeOut.get()) kotlinx.coroutines.delay(10) }
        kotlinx.coroutines.delay(100)
        job.cancel(); job.join()
        // 3: the next call asks luna again; a probe mark left by the cancelled call would keep it cooled.
        val seen = java.util.Collections.synchronizedList(ArrayList<String>())
        JsonSourceEngine(site({ 200 to page }, plain + ("luna" to answer()), seen), d).resolve(rec(src(r)), EngineTitle("movie", 9))
        assertTrue("luna asked after the cancelled probe: $seen", seen.any { "only=luna" in it })
    }

    /** The caller cancels mid-phase (viewer left): every running ask is cancelled at once, none runs on to its cap. */
    @Test fun anAbortCancelsEveryRunningAsk() = runBlocking {
        val page = """<script>window.__vbTok="tok";cfg={"servers":[{"id":"luna"}]}</script>"""
        val plain = mapOf<String?, String>(null to answer(Triple("hls", "https://h.example/m.m3u8", "Telugu"), server = "atlas"))
        val lunaStarted = java.util.concurrent.atomic.AtomicBoolean(false)
        val client = site({ 200 to page }, plain, java.util.Collections.synchronizedList(ArrayList<String>())).newBuilder().apply {
            interceptors().add(0, okhttp3.Interceptor { c ->
                if (c.request().url.queryParameter("only") == "luna") { lunaStarted.set(true); Thread.sleep(2_000) }
                c.proceed(c.request())
            })
        }.build()
        val job = launch(kotlinx.coroutines.Dispatchers.IO) { JsonSourceEngine(client, deps).resolve(rec(), EngineTitle("movie", 11)) }
        kotlinx.coroutines.withTimeout(3_000) { while (!lunaStarted.get()) kotlinx.coroutines.delay(10) }
        kotlinx.coroutines.delay(100)
        job.cancel(); job.join()
        assertTrue("no ask runs on after the abort (luna answers only after 2 s)", PhasedRun.awaitLate(500))
    }

    @Test fun runMediaHelpers() {
        val r = PhasedRun(OkHttpClient(), deps)
        assertEquals(8.0, r.mediaLength("#EXTM3U\n#EXTINF:4.0,\na.ts\n#EXTINF:4,\nb.ts\n#EXT-X-ENDLIST"))
        assertNull(r.mediaLength("#EXTM3U\n#EXTINF:4.0,\na.ts\n"))
        val subs = r.masterSubtitles(master + "#EXT-X-MEDIA:TYPE=SUBTITLES,NAME=\"x\",URI=\"list.m3u8\"\n", "https://h.example/m.m3u8", "mm-sub")
        assertEquals(listOf("mm-sub-0"), subs.map { it.id })
        assertEquals("en", subs.single().lang)
    }
}
