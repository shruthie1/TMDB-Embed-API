package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Collections

/**
 * VidBolt revive (2026-12-19, docs/diagnostics/2026-12-19-vidbolt-revive.md), the
 * device twin of test/vidboltRevive.test.js. O.M 1384528 live: the plain resolve
 * (server atlas) lists `kind:"mp4"` files with `stream.noReferrer:true`; that CDN
 * answers 206 ftyp with no Referer and 429 with one. Server vega lists media
 * playlists (no variants) whose segments play. The resolver kept only `hls` and
 * dropped playlists with no variants, so only the dead multi-audio master stayed.
 */
class VidboltReviveTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val seen: MutableList<RecordedRequest> = Collections.synchronizedList(mutableListOf())
    private val codecs = CodecSupport { _, _ -> null }

    @Before fun fresh() { MultiMoviesResolver.resetServerState(); com.chitram.app.resolve.FileTags.clearCache() }
    @After fun stop() = server.shutdown()

    private fun serve(fileCode: Int = 206, segmentCode: Int = 200, plainEmpty: Boolean = false) {
        val atlas = """{"stream":{"server":"atlas","noReferrer":true,"sources":[
            {"url":"$base/cms/te1080.mp4?sign=a&t=1","kind":"mp4","quality":"1080p","language":"Telugu"},
            {"url":"$base/cms/hi1080.mp4?sign=c&t=1","kind":"mp4","quality":"1080p","language":"Hindi"},
            {"url":"$base/bt/te480.mp4?sign=b&t=1","kind":"mp4","quality":"480p","language":"Telugu"}]}}"""
        val vega = """{"stream":{"server":"vega","sources":[{"url":"$base/m/te720?f=.m3u8","kind":"hls","quality":"720p","language":"Telugu"}]}}"""
        val media = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:13\n#EXTINF:4.0,\n/s/seg0.mp4\n#EXTINF:2.0,\n/s/seg1.mp4\n#EXT-X-ENDLIST\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen += request
                val path = request.path!!
                return when {
                    path.startsWith("/api/resolve") && "only=vega" in path -> MockResponse().setBody(vega)
                    path.startsWith("/api/resolve") && "only=" in path -> MockResponse().setBody("""{"stream":null}""")
                    path.startsWith("/api/resolve") -> MockResponse().setBody(if (plainEmpty) """{"stream":{"server":"atlas","sources":[]}}""" else atlas)
                    path.endsWith(".mp4?sign=a&t=1") || path.endsWith(".mp4?sign=b&t=1") || path.endsWith(".mp4?sign=c&t=1") ->
                        if (request.getHeader("Referer") != null) MockResponse().setResponseCode(429)
                        else if (fileCode in 200..299) MockResponse().setResponseCode(fileCode).setBody("\u0000\u0000\u0000\u0020ftypisom")
                        else MockResponse().setResponseCode(fileCode)
                    path == "/m/te720?f=.m3u8" -> MockResponse().setBody(media)
                    path == "/s/seg0.mp4" -> if (segmentCode in 200..299) MockResponse().setBody("G".repeat(188)) else MockResponse().setResponseCode(segmentCode)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    private fun resolver() = MultiMoviesResolver(OkHttpClient(), origin = base, segmentCheckMs = 10_000)

    @Test fun mp4FilesArePlayableProgressiveRowsWithNoReferrer() = runBlocking {
        serve()
        val rows = resolver().resolveAll("movie", 1384528, 0, 0)
        val te = rows.firstOrNull { it.url.endsWith("te1080.mp4?sign=a&t=1") }
        assertNotNull("no Telugu 1080p mp4 row: ${rows.map { it.url }}", te)
        te!!
        assertTrue(te.progressive)
        assertFalse(te.segmentRefused)
        assertNull(te.headers["Referer"])
        assertNull(te.headers["Origin"])
        assertNotNull(te.headers["User-Agent"])
        assertEquals(listOf("Telugu"), te.audio.mapNotNull { it.label })
        assertEquals(1080, te.levels.single().height)
        // The 480p twin of the same listing keeps Telugu too.
        val te480 = rows.first { it.url.endsWith("te480.mp4?sign=b&t=1") }
        assertEquals(listOf("Telugu"), te480.audio.mapNotNull { it.label })
        // The row becomes a progressive Source (media3 must not parse it as HLS).
        val src = OnDeviceResolver.toSource(te, codecs)
        assertTrue(src.progressive)
        assertTrue("Telugu" in src.languages)
        // Every file request went out without a Referer.
        assertTrue(seen.filter { ".mp4?sign=" in it.path!! }.all { it.getHeader("Referer") == null })
    }

    @Test fun refusedMp4IsMarkedAndKept() = runBlocking {
        serve(fileCode = 403)
        val rows = resolver().resolveAll("movie", 1384528, 0, 0)
        val te = rows.first { it.url.endsWith("te1080.mp4?sign=a&t=1") }
        assertTrue(te.segmentRefused)
        assertEquals(listOf("Telugu"), te.audio.mapNotNull { it.label })
    }

    @Test fun mediaPlaylistIsOneLevelRowLabelledFromTheSource() = runBlocking {
        serve(plainEmpty = true)
        val rows = resolver().resolveAll("movie", 1384530, 0, 0)
        val r = rows.firstOrNull { it.url.endsWith("/m/te720?f=.m3u8") }
        assertNotNull("media playlist row dropped: ${rows.map { it.url }}", r)
        r!!
        assertFalse(r.progressive)
        assertFalse(r.segmentRefused)
        assertEquals(720, r.levels.single().height)
        assertEquals(listOf("Telugu"), r.audio.mapNotNull { it.label })
        assertEquals("$base/", r.headers["Referer"])
        assertTrue(seen.any { it.path == "/s/seg0.mp4" })
    }

    @Test fun mediaPlaylistWithRefusedSegmentSinksNotDropped() = runBlocking {
        serve(segmentCode = 403, plainEmpty = true)
        val rows = resolver().resolveAll("movie", 1384531, 0, 0)
        val r = rows.first { it.url.endsWith("/m/te720?f=.m3u8") }
        assertTrue(r.segmentRefused)
        assertEquals(listOf("Telugu"), r.audio.mapNotNull { it.label })
    }

    @Test fun mp4QualityTwinsOfTheWinnerKeepTeluguHlsClaimsStillDrop() {
        val te1080 = "https://b.test/cms/te1080.mp4?sign=a"
        val te480 = "https://b.test/bt/te480.mp4?sign=b"
        val media = "https://p.test/m/te720?f=.m3u8"
        val lists = listOf(listOf(media to "Telugu"), listOf(te1080 to "Telugu", te480 to "Telugu"))
        val files = mapOf(MultiMoviesResolver.masterKey(te1080) to "1080p", MultiMoviesResolver.masterKey(te480) to "480p")
        val plan = MultiMoviesResolver.mpdLanguagePlan(lists, emptyMap(), files)
        assertTrue(plan.fallback)
        assertEquals("Telugu", plan.sources[MultiMoviesResolver.masterKey(te480)]!!.language)
        assertEquals("Telugu", plan.sources[MultiMoviesResolver.masterKey(te1080)]!!.language)
        assertTrue(plan.sources[MultiMoviesResolver.masterKey(media)]!!.drop)
        // Two HLS Telugu claims in one answer: last listed wins, as before.
        val h1 = "https://a.test/1.m3u8"; val h2 = "https://a.test/2.m3u8"
        val hls = MultiMoviesResolver.mpdLanguagePlan(listOf(listOf(h1 to "Telugu", h2 to "Telugu")), emptyMap())
        assertTrue(hls.sources[MultiMoviesResolver.masterKey(h1)]!!.drop)
        assertEquals("Telugu", hls.sources[MultiMoviesResolver.masterKey(h2)]!!.language)
    }

    /**
     * Server twin: test/vidboltRevive.test.js "mpdLanguagePlan fallback: a header-proven
     * Telugu file keeps Telugu whichever answer lists first" (Dhootha 200946, 2026-12-26).
     * A Telugu claim whose own MPD says tel never drops in the fallback, in any listing
     * order; unproven claims keep "last listed wins".
     */
    @Test fun provenTeluguClaimsNeverDropInTheFallbackWhateverTheOrder() {
        val dashA = "https://sacdn.hakunaymatata.com/dash/111_0_0_1080_h264_1/master.m3u8?Policy=P&Signature=S&Key-Pair-Id=K"
        val dashB = "https://sacdn.hakunaymatata.com/dash/222_0_0_720_h264_1/master.m3u8?Policy=P&Signature=S&Key-Pair-Id=K"
        val hlsA = "https://proxy.vidbolt.test/m/teA?f=.m3u8"
        val hlsB = "https://proxy.vidbolt.test/m/teB?f=.m3u8"
        val provenList = listOf(dashA to "Telugu", dashB to "Telugu")
        val hlsList = listOf(hlsA to "Telugu", hlsB to "Telugu")
        val k = MultiMoviesResolver::masterKey
        val mpd = mapOf(k(dashA) to MultiMoviesResolver.Companion.MpdResult(true, "tel"),
            k(dashB) to MultiMoviesResolver.Companion.MpdResult(true, "tel"))
        val orders = mapOf(
            "HLS answer first" to listOf(hlsList, provenList),
            "proven answer first" to listOf(provenList, hlsList),
            "one answer, HLS last" to listOf(provenList + hlsList),
            "one answer, HLS first" to listOf(hlsList + provenList),
        )
        for ((name, lists) in orders) {
            val plan = MultiMoviesResolver.mpdLanguagePlan(lists, mpd)
            assertTrue(name, plan.fallback)
            for ((u, _) in provenList) {
                assertFalse("$name: $u proven, never dropped", plan.sources[k(u)]!!.drop)
                assertEquals("$name: $u", "Telugu", plan.sources[k(u)]!!.language)
            }
            val winner = MultiMoviesResolver.teluguClaimWinner(lists)
            for ((u, _) in hlsList) assertEquals("$name: $u", winner != k(u), plan.sources[k(u)]!!.drop)
        }
        // Without proof the old rule is unchanged: HLS first -> its last claim wins, the others drop.
        val bare = MultiMoviesResolver.mpdLanguagePlan(listOf(hlsList, provenList), mapOf(k(dashA) to MultiMoviesResolver.Companion.MpdResult(true, "tam")))
        assertTrue(bare.sources[k(dashB)]!!.drop)
    }

    // ---- Dhootha S1E1 (200946), 2026-12-26, on the app's own resolve. Server twin:
    // test/vidboltRevive.test.js "header-proven Telugu mp4 rows keep Telugu ...". The three
    // atlas files carry a tel sound header; two VidBolt HLS masters also say Telugu with no MPD.

    private val telFile by lazy { TestMp4.build("vide" to "tel", "soun" to "tel", pad = 100_000) }
    private val dhoothaFiles = listOf("1080p" to "/d/te1080.mp4?sign=x", "720p" to "/d/te720.mp4?sign=y", "360p" to "/d/te360.mp4?sign=z")

    /** [delays]: answer label (plain = "") -> ms. [oneAnswer]: everything in the plain answer, HLS last. */
    private fun serveDhootha(delays: Map<String, Long>, oneAnswer: Boolean = false, headDelayMs: Long = 0) {
        val files = dhoothaFiles.joinToString(",") { (q, p) -> """{"url":"$base$p","kind":"mp4","quality":"$q","language":"Telugu"}""" }
        val hls = """{"url":"$base/m/teA?f=.m3u8","kind":"hls","quality":"720p","language":"Telugu"},{"url":"$base/m/teB?f=.m3u8","kind":"hls","quality":"720p","language":"Telugu"}"""
        val media = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:13\n#EXTINF:4.0,\n/s/seg0.mp4\n#EXT-X-ENDLIST\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen += request
                val path = request.path!!
                fun answer(label: String, body: String) = MockResponse().setBody(body).setBodyDelay(delays[label] ?: 0, java.util.concurrent.TimeUnit.MILLISECONDS)
                return when {
                    path.startsWith("/api/resolve") && "only=luna" in path -> answer("luna",
                        if (oneAnswer) """{"stream":null}""" else """{"stream":{"server":"luna","noReferrer":true,"sources":[$files]}}""")
                    path.startsWith("/api/resolve") && "only=vega" in path -> answer("vega",
                        if (oneAnswer) """{"stream":null}""" else """{"stream":{"server":"vega","sources":[$hls]}}""")
                    path.startsWith("/api/resolve") && "only=" in path -> answer("other", """{"stream":null}""")
                    path.startsWith("/api/resolve") -> answer("", if (oneAnswer) """{"stream":{"server":"luna","noReferrer":true,"sources":[$files,$hls]}}""" else """{"stream":null}""")
                    path.startsWith("/d/") -> {
                        val m = Regex("bytes=(\\d+)-(\\d+)").find(request.getHeader("Range").orEmpty())
                        val s = m?.groupValues?.get(1)?.toInt() ?: 0
                        val e = minOf(telFile.size - 1, m?.groupValues?.get(2)?.toInt() ?: (telFile.size - 1))
                        val r = MockResponse().setResponseCode(206).setBody(okio.Buffer().write(telFile.copyOfRange(s, e + 1)))
                        // The header read (64 KB from 0), not the 16-byte first-bytes check.
                        if (headDelayMs > 0 && s == 0 && e > 15) r.setHeadersDelay(headDelayMs, java.util.concurrent.TimeUnit.MILLISECONDS) else r
                    }
                    path.startsWith("/m/te") -> MockResponse().setBody(media)
                    path == "/s/seg0.mp4" -> MockResponse().setBody("G".repeat(188))
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    /** Every ask in flight at once (OkHttp's default 5 per host would queue them and blur the arrival order). */
    private fun wide() = MultiMoviesResolver(OkHttpClient.Builder().dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 64; maxRequests = 64 }).build(),
        origin = base, segmentCheckMs = 10_000)

    private fun assertFilesKeepTelugu(rows: List<com.chitram.app.resolve.Resolved>, why: String) {
        for ((q, p) in dhoothaFiles) {
            val r = rows.firstOrNull { it.url == "$base$p" }
            assertNotNull("$why: $q row missing: ${rows.map { it.url }}", r)
            assertEquals("$why: $q", listOf("Telugu"), r!!.audio.mapNotNull { it.label })
        }
        // The two unproven HLS claims keep the old rule: at most one keeps Telugu, both rows stay.
        val hls = rows.filter { "/m/te" in it.url }
        assertEquals(why, 2, hls.size)
        assertTrue(why, hls.count { "Telugu" in it.audio.mapNotNull { a -> a.label } } <= 1)
    }

    @Test fun dhoothaProvenFilesKeepTeluguWhenTheHlsAnswerLandsFirst() = runBlocking {
        serveDhootha(mapOf("vega" to 0L, "luna" to 200L, "" to 900L, "other" to 900L))
        assertFilesKeepTelugu(wide().resolveAll("tv", 200946, 1, 1), "HLS answer first")
    }

    @Test fun dhoothaProvenFilesKeepTeluguWhenTheFileAnswerLandsFirst() = runBlocking {
        serveDhootha(mapOf("luna" to 0L, "vega" to 200L, "" to 900L, "other" to 900L))
        assertFilesKeepTelugu(wide().resolveAll("tv", 200946, 1, 1), "file answer first")
    }

    @Test fun dhoothaProvenFilesKeepTeluguInOneAnswerWithHlsListedLast() = runBlocking {
        serveDhootha(mapOf("" to 0L, "luna" to 900L, "vega" to 900L, "other" to 900L), oneAnswer = true)
        assertFilesKeepTelugu(wide().resolveAll("tv", 200946, 1, 1), "one answer, HLS last")
    }

    /** The proof never holds the rows: a header read that lands after them is kept for the player's file-tag pass. */
    @Test fun aLateHeaderProofDoesNotDelayTheRowsAndRelabelsThemAfter() = runBlocking {
        com.chitram.app.resolve.FileTags.clearCache()
        serveDhootha(mapOf("vega" to 0L, "luna" to 300L, "" to 600L, "other" to 600L), headDelayMs = 1_500)
        val t0 = System.currentTimeMillis()
        val rows = wide().resolveAll("tv", 200946, 1, 1)
        val ms = System.currentTimeMillis() - t0
        assertTrue("rows waited for the header read: ${ms}ms", ms < 1_700)
        val f = rows.first { it.url == "$base${dhoothaFiles[0].second}" }
        assertFalse("no proof yet: the old rule for now: ${rows.map { it.url.substringAfterLast('/') to it.audio.mapNotNull { a -> a.label } }} " +
            seen.map { it.path + " " + it.getHeader("Range") }, "Telugu" in f.audio.mapNotNull { it.label })
        Thread.sleep(2_000)
        val src = OnDeviceResolver.toSource(f, codecs)
        assertTrue("the player's file-tag pass takes the row", com.chitram.app.resolve.FileTags.wants(src))
        assertEquals(listOf("Telugu"), com.chitram.app.resolve.FileTags.cached(src.url)?.languages)
        val relabelled = com.chitram.app.resolve.FileTags.withLanguages(src, listOf("Telugu"), com.chitram.app.resolve.FileTags.MP4_SOURCE)
        assertFalse("relabelled once", com.chitram.app.resolve.FileTags.wants(relabelled))
        // An HLS row is never taken (only a MultiMovies file with a kept tel proof).
        assertFalse(com.chitram.app.resolve.FileTags.wants(OnDeviceResolver.toSource(rows.first { "/m/te" in it.url }, codecs)))
    }

    // ---- Review of app 1.2.110 (2026-12-26), faults 1 and 2. A header read that proves
    // tam/kan/hin/mal after the rows are built must end where the server ends (it waits for
    // the header): that file loses its Telugu claim and the other claim gets it, on the rows
    // already shown (FileTags plan relabel) and on the next play, unless it is the only claim.
    // The rows never wait for the header.

    private fun fileOf(lang: String) = TestMp4.build("vide" to "und", "soun" to lang, pad = 100_000)

    /** [answers]: label (plain = "") -> sources json. [files]: path -> bytes; the header read (not the 16-byte check) waits [headDelayMs]. */
    private fun serveLate(answers: Map<String, String>, files: Map<String, ByteArray>, headDelayMs: Long) {
        val media = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:13\n#EXTINF:4.0,\n/s/seg0.mp4\n#EXT-X-ENDLIST\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen += request
                val path = request.path!!
                val only = Regex("only=([^&]+)").find(path)?.groupValues?.get(1)
                fun answer(label: String) = MockResponse().setBody(answers[label]?.let { """{"stream":{"server":"${label.ifEmpty { "luna" }}","noReferrer":true,"sources":[$it]}}""" } ?: """{"stream":null}""")
                val file = files.entries.firstOrNull { path.startsWith(it.key) }?.value
                return when {
                    path.startsWith("/api/resolve") -> answer(only ?: "")
                    file != null -> {
                        val m = Regex("bytes=(\\d+)-(\\d+)").find(request.getHeader("Range").orEmpty())
                        val st = m?.groupValues?.get(1)?.toInt() ?: 0
                        val e = minOf(file.size - 1, m?.groupValues?.get(2)?.toInt() ?: (file.size - 1))
                        val r = MockResponse().setResponseCode(206).setBody(okio.Buffer().write(file.copyOfRange(st, e + 1)))
                        if (headDelayMs > 0 && st == 0 && e > 15) r.setHeadersDelay(headDelayMs, java.util.concurrent.TimeUnit.MILLISECONDS) else r
                    }
                    path.startsWith("/m/") -> MockResponse().setBody(media)
                    path == "/s/seg0.mp4" -> MockResponse().setBody("G".repeat(188))
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    private fun tel(r: com.chitram.app.data.Source) = r.languages.any { it.equals("Telugu", true) }
    private fun shown(rows: List<com.chitram.app.resolve.Resolved>, part: String) =
        com.chitram.app.resolve.FileTags.applyPlan(OnDeviceResolver.toSource(rows.first { part in it.url }, codecs))
    private fun waitFor(why: String, ok: () -> Boolean) {
        val until = System.currentTimeMillis() + 4_000
        while (!ok()) { assertTrue(why, System.currentTimeMillis() < until); Thread.sleep(50) }
    }

    private val hlsC get() = """{"url":"$base/m/teC?f=.m3u8","kind":"hls","quality":"720p","language":"Telugu"}"""
    private val fileA get() = """{"url":"$base/d/teA.mp4?sign=a","kind":"mp4","quality":"1080p","language":"Telugu"}"""

    /** Review Y: one answer [HLS C, file A]; A's header says tam, late. */
    @Test fun aLateTamHeaderMovesTeluguToTheOtherClaimOnShownRowsAndTheNextPlay() = runBlocking {
        serveLate(mapOf("" to "$hlsC,$fileA"), mapOf("/d/teA.mp4" to fileOf("tam")), headDelayMs = 1_500)
        val mm = wide()
        val t0 = System.currentTimeMillis()
        val rows = mm.resolveAll("movie", 990001, 0, 0)
        assertTrue("rows waited for the header read: ${System.currentTimeMillis() - t0}ms", System.currentTimeMillis() - t0 < 1_400)
        assertTrue("no proof yet: the last listed claim (A) has Telugu", tel(OnDeviceResolver.toSource(rows.first { "/d/teA" in it.url }, codecs)))
        assertFalse(tel(OnDeviceResolver.toSource(rows.first { "/m/teC" in it.url }, codecs)))
        waitFor("the late tam header relabels the shown rows") { !tel(shown(rows, "/d/teA")) }
        assertTrue("the other claim gets Telugu", tel(shown(rows, "/m/teC")))
        assertEquals(com.chitram.app.resolve.FileTags.PLAN_SOURCE, shown(rows, "/d/teA").languageSource)
        // The next play: the header is known, so the plan is right before any row (no wait).
        val t1 = System.currentTimeMillis()
        val again = mm.resolveAll("movie", 990001, 0, 0)
        assertTrue("next play waited: ${System.currentTimeMillis() - t1}ms", System.currentTimeMillis() - t1 < 1_400)
        assertFalse("next play: A has no Telugu", tel(OnDeviceResolver.toSource(again.first { "/d/teA" in it.url }, codecs)))
        assertTrue("next play: C has Telugu", tel(OnDeviceResolver.toSource(again.first { "/m/teC" in it.url }, codecs)))
    }

    /** Review Z: answers [HLS C] and [file A] apart; A's header says kan, late. */
    @Test fun aLateKanHeaderInAnotherAnswerGivesTheHlsClaimTelugu() = runBlocking {
        serveLate(mapOf("vega" to hlsC, "luna" to fileA), mapOf("/d/teA.mp4" to fileOf("kan")), headDelayMs = 1_500)
        val rows = wide().resolveAll("movie", 990002, 0, 0)
        assertFalse("no proof yet: claims never listed together, none keeps Telugu", tel(OnDeviceResolver.toSource(rows.first { "/m/teC" in it.url }, codecs)))
        waitFor("the late kan header gives C Telugu") { tel(shown(rows, "/m/teC")) }
        assertFalse(tel(shown(rows, "/d/teA")))
    }

    /** The only claim keeps its label; a header that is no evidence (eng) changes nothing. */
    @Test fun aLateHeaderNeverRemovesALabelWithoutAnotherClaimOrContraryProof() = runBlocking {
        serveLate(mapOf("" to fileA), mapOf("/d/teA.mp4" to fileOf("tam")), headDelayMs = 800)
        val alone = wide().resolveAll("movie", 990003, 0, 0)
        Thread.sleep(1_500)
        assertTrue("the only claim keeps Telugu", tel(shown(alone, "/d/teA")))
        com.chitram.app.resolve.FileTags.clearCache()
        serveLate(mapOf("" to "$hlsC,$fileA"), mapOf("/d/teA.mp4" to fileOf("eng")), headDelayMs = 800)
        val eng = wide().resolveAll("movie", 990004, 0, 0)
        Thread.sleep(1_500)
        assertTrue("eng is no evidence: A keeps Telugu", tel(shown(eng, "/d/teA")))
        assertFalse(tel(shown(eng, "/m/teC")))
    }

    /** Server twin "a claim whose header says tam never wins over an unproven Telugu claim, in either order". */
    @Test fun aClaimWhoseHeaderSaysTamilNeverWinsOverAnUnprovenTeluguClaim() {
        val k = MultiMoviesResolver::masterKey
        val hls = "https://proxy.vidbolt.test/m/teA?f=.m3u8" to "Telugu"
        val tam = "https://b.test/cms/te1080.mp4?sign=a" to "Telugu"
        val ev = mapOf(k(tam.first) to MultiMoviesResolver.Companion.MpdResult(true, "tam", header = "mp4"))
        for (lists in listOf(listOf(listOf(hls, tam)), listOf(listOf(tam, hls)), listOf(listOf(hls), listOf(tam)), listOf(listOf(tam), listOf(hls)))) {
            val plan = MultiMoviesResolver.mpdLanguagePlan(lists, ev)
            assertTrue(plan.fallback)
            assertEquals("$lists", "Telugu", plan.sources[k(hls.first)]!!.language)
            assertFalse(plan.sources[k(hls.first)]!!.drop)
            val d = plan.sources[k(tam.first)]!!
            assertEquals("$lists", listOf(true, null, "mpd"), listOf(d.drop, d.language, d.reason))
        }
        assertEquals("alone: today's label", "Telugu", MultiMoviesResolver.mpdLanguagePlan(listOf(listOf(tam)), ev).sources[k(tam.first)]!!.language)
        val eng = mapOf(k(tam.first) to MultiMoviesResolver.Companion.MpdResult(true, "eng", header = "mp4"))
        assertTrue("eng is no evidence: HLS listed last wins", MultiMoviesResolver.mpdLanguagePlan(listOf(listOf(tam, hls)), eng).sources[k(tam.first)]!!.drop)
        assertFalse(MultiMoviesResolver.mpdLanguagePlan(listOf(listOf(hls, tam)), eng).sources[k(tam.first)]!!.drop)
    }
}
