package com.chitram.app

import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineLimits
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.resolve.FileTags
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * Deleted-tests audit, VidBolt (record `multimovies`): the old compiled MultiMoviesResolver rules that no
 * remaining test held, run through JsonSourceEngine with the shipped record on a fake site (no live request).
 * Where a test needs short phases it changes only the record's phased numbers (a record setting).
 */
class AppPortVidboltTest {
    @Before fun fresh() { PhasedRun.clearState(); FileTags.clearCache() }
    @After fun clear() { PhasedRun.clearState(); FileTags.clearCache() }

    private val served = AppServersReplay.served("multimovies")
    private val shipped = AppServersReplay.record("multimovies")
    private fun rec(stepMs: Int? = null, reserveMs: Int? = null, lateMs: Int? = null, budgetMs: Long? = null): EngineRecord {
        val src = shipped.source
        val sv = src.getValue("sources").jsonObject
        val ph = sv.getValue("phased").jsonObject
        val phased = JsonObject(ph + listOfNotNull(stepMs?.let { "stepMs" to JsonPrimitive(it) }, reserveMs?.let { "reserveMs" to JsonPrimitive(it) },
            lateMs?.let { "lateMs" to JsonPrimitive(it) }))
        val source = JsonObject(src + ("sources" to JsonObject(sv + ("phased" to phased))))
        return shipped.copy(source = source, limits = budgetMs?.let { EngineLimits(it, shipped.limits.stepTimeoutMs) } ?: shipped.limits)
    }
    private val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null })

    /** A fake VidBolt on every host. Answers by ask label ("default" = plain); each label may wait or fail. */
    private inner class Site(
        val answers: Map<String, String>,
        val servers: List<String> = answers.keys.filter { it != "default" },
        val delayMs: Map<String, Long> = emptyMap(),
        val status: Map<String, Int> = emptyMap(),
        val pageMs: Long = 0,
        val files: Map<String, ByteArray> = emptyMap(),
        val fileCode: Int = 206,
        val segmentCode: Int = 200,
        val masterCode: Map<String, Int> = emptyMap(),
        val mpd: (String) -> String? = { null },
    ) {
        val seen = CopyOnWriteArrayList<Request>()
        val tokens = CopyOnWriteArrayList<String>()
        private val n = AtomicInteger()
        val master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n"
        val media = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:13\n#EXTINF:4.0,\n/s/seg0.mp4\n#EXT-X-ENDLIST\n"
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); seen += req
            val u = req.url
            fun ok(code: Int, body: ByteArray, type: String = "text/plain") = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
                .body(body.toResponseBody(type.toMediaType())).build()
            fun ok(code: Int, body: String) = ok(code, body.toByteArray())
            val p = u.encodedPath
            when {
                p.startsWith("/movie/") || p.startsWith("/tv/") -> {
                    if (pageMs > 0) Thread.sleep(pageMs)
                    val t = "tok-${n.incrementAndGet()}"; tokens += t
                    ok(200, """<script>window.__vbTok="$t";cfg={"servers":[${servers.joinToString(",") { """{"id":"$it"}""" }}]}</script>""")
                }
                p == "/api/resolve" -> {
                    val label = u.queryParameter("only") ?: "default"
                    delayMs[label]?.let { Thread.sleep(it) }
                    status[label]?.let { return@addInterceptor ok(it, "") }
                    ok(200, answers[label] ?: """{"stream":null}""")
                }
                files[p] != null -> {
                    val file = files.getValue(p)
                    if (fileCode !in 200..299) ok(fileCode, ByteArray(0)) else {
                        val m = Regex("bytes=(\\d+)-(\\d*)").find(req.header("Range").orEmpty())
                        val st = m?.groupValues?.get(1)?.toInt() ?: 0
                        val e = minOf(file.size - 1, m?.groupValues?.get(2)?.toIntOrNull() ?: (file.size - 1))
                        ok(206, file.copyOfRange(st, e + 1), "video/mp4")
                    }
                }
                p.startsWith("/dash/") && p.endsWith("/index.mpd") -> mpd(p)?.let { ok(200, it) } ?: ok(404, "")
                p == "/" && u.queryParameter("url") != null -> ok(200, Fixtures.read("multimovies/rrr-bridge-telugu.m3u8"))
                p.startsWith("/m/te") -> ok(200, media)
                p == "/s/seg0.mp4" -> ok(segmentCode, "G".repeat(188))
                p.endsWith("/master.m3u8") || p.endsWith("/m.m3u8") -> ok(masterCode[p] ?: 200, master)
                p.endsWith(".m3u8") -> ok(200, "#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n")
                p.endsWith(".ts") -> ok(200, ByteArray(188) { 0x47 })
                else -> ok(404, "")
            }
        }.build()
        fun mpdReads() = seen.filter { it.url.encodedPath.endsWith("/index.mpd") }
    }

    private fun run(site: Site, t: EngineTitle, r: EngineRecord = shipped, onLate: ((List<Resolved>) -> Unit)? = null,
                    onHealed: ((List<String>, List<Resolved>) -> Unit)? = null, d: EngineDeps = deps): EngineResult = runBlocking {
        try { JsonSourceEngine(site.client, d).resolve(r, t, onLate, onHealed) }
        catch (e: Throwable) { EngineResult.Failed(null, false, null, "threw ${e.javaClass.simpleName}: ${e.message}") }
    }
    private fun rows(r: EngineResult): List<Resolved> = (r as? EngineResult.Rows)?.rows.orEmpty()
    private fun labels(r: Resolved) = r.audio.mapNotNull { it.label }
    private fun ans(server: String, vararg s: String, noReferrer: Boolean = false) =
        """{"stream":{"server":"$server"${if (noReferrer) ",\"noReferrer\":true" else ""},"sources":[${s.joinToString(",")}]}}"""
    private fun src(url: String, kind: String = "hls", quality: String = "1080p", lang: String? = null) =
        """{"url":"$url","kind":"$kind","quality":"$quality"${lang?.let { ",\"language\":\"$it\"" } ?: ""}}"""

    // ---- MPD language rule on six recorded titles (MultiMoviesApkTest.mpdLang*) ----------------------

    private val mpdFix by lazy { Json.parseToJsonElement(Fixtures.read("multimovies/mpd-lang-titles.json")).jsonObject }
    private val mpdTemplate by lazy { Fixtures.read("multimovies/salaar-7844085959171131184-index.mpd") }
    private fun mpdWith(lang: String?) = mpdTemplate.replace(" lang=\"tel\"", if (lang != null) " lang=\"$lang\"" else "")
    private fun sacdnId(u: String) = Regex("""/dash/(\d+)_""").find(java.net.URLDecoder.decode(u, "UTF-8"))?.groupValues?.get(1)

    /** The captured answers of [id] on the fake site (urls as captured, every host answered here). Row labels by sacdn id, and the MPD paths read. */
    private fun captured(id: String): Pair<Map<String, List<String>>, List<String>> {
        val answers = mpdFix["titles"]!!.jsonObject[id]!!.jsonObject["answers"]!!.jsonArray.map { it.jsonObject }
        val tags = mpdFix["mpdAudioLang"]!!.jsonObject
        val by = LinkedHashMap<String, String>()
        for (a in answers) {
            val label = a["ask"]!!.jsonPrimitive.content
            val list = a["sources"]!!.jsonArray.map { it.jsonObject }
            by[label] = if (list.isEmpty()) """{"stream":null}""" else ans(a["server"]?.jsonPrimitive?.contentOrNull ?: label,
                *list.map { o -> src(o["url"]!!.jsonPrimitive.content, lang = o["language"]?.jsonPrimitive?.contentOrNull) }.toTypedArray())
        }
        val site = Site(by, mpd = { p -> mpdWith(tags[sacdnId(p)]?.jsonPrimitive?.content) })
        val out = run(site, EngineTitle("movie", id.toLong()))
        val r = rows(out)
        println("PORT mpd $id outcome=${out.javaClass.simpleName} rows=${r.map { (sacdnId(it.url) ?: it.url.takeLast(30)) to (labels(it) to it.languages) }} mpds=${site.mpdReads().size}")
        return r.associate { (sacdnId(it.url) ?: it.url) to labels(it) } to site.mpdReads().map { it.url.encodedPath + "?" + it.url.encodedQuery }
    }

    @Test fun `mpd KGF2 Kannada claims follow the tag`() {
        val (by, mpds) = captured("587412")
        assertEquals(listOf("Kannada"), by["940721918355932584"])
        assertEquals("und carries no information", listOf("Kannada"), by["2871208402850570248"])
        assertEquals(listOf("Telugu"), by["68264836194533344"])
        assertEquals(8, mpds.size)
    }

    @Test fun `mpd Salaar keeps the tel source Telugu`() {
        val (by, mpds) = captured("770906")
        assertEquals(listOf("Telugu"), by["7844085959171131184"])
        assertFalse("Telugu" in by["891921665641332688"]!!)
        assertEquals("the 8 callisto sources once each; orion has no MPD", 8, mpds.size)
    }

    @Test fun `mpd Devara tel-tagged sources become Telugu`() {
        val (by, _) = captured("811941")
        assertEquals(listOf("Telugu"), by["6176354059575264600"])
        assertEquals(listOf("Telugu"), by["5096152864070746064"])
    }

    @Test fun `mpd HanuMan Telugu claim with und tag is not Telugu, Hindi stays`() {
        val (by, _) = captured("869760")
        assertFalse("Telugu" in by["5646656895621416016"]!!)
        assertEquals(listOf("Hindi"), by["5669817185716291008"])
    }

    @Test fun `mpd Pushpa single Telugu claim tagged tam gets no language`() {
        val (by, _) = captured("690957")
        assertEquals(emptyList<String>(), by["1120489025439157848"])
    }

    @Test fun `mpd RRR first Telugu is not Telugu, second is`() {
        val (by, mpds) = captured("579974")
        assertFalse(by["5820588283537016992"].toString(), "Telugu" in by["5820588283537016992"]!!)
        assertEquals(listOf("Telugu"), by["5355663801620775816"])
        assertEquals(1, by.values.count { "Telugu" in it })
        assertEquals("one signed MPD GET per sacdn source", 6, mpds.size)
        assertTrue(mpds.toString(), mpds.all { Regex("""^/dash/\d+_[^/]+/index\.mpd\?Policy=REDACTED&Signature=REDACTED&Key-Pair-Id=REDACTED$""").matches(it) })
    }

    // ---- Phase timing (MultiMoviesApkTest.aSlowServerDoesNotHoldTheResultPastTheStepCap, MmFullAfterHealTest) ----

    private val hm = "https://h.example"

    @Test fun `a slow server does not hold the result past the step cap`() {
        val site = Site(mapOf("default" to ans("luna", src("$hm/a/m.m3u8")), "callisto" to ans("callisto", src("$hm/b/m.m3u8", lang = "Telugu")),
            "vega" to """{"stream":null}""", "quantum" to """{"stream":null}"""), delayMs = mapOf("vega" to 6_000L, "quantum" to 6_000L))
        val t0 = System.currentTimeMillis()
        val out = run(site, EngineTitle("movie", 991001), rec(stepMs = 1_000, reserveMs = 0, lateMs = 0))
        val ms = System.currentTimeMillis() - t0
        println("PORT slow ms=$ms out=${rows(out).map { it.url }}")
        assertEquals(setOf("$hm/a/m.m3u8", "$hm/b/m.m3u8"), rows(out).map { it.url }.toSet())
        assertTrue("took ${ms}ms", ms < 1_000 + 1_500)
        assertTrue("slow servers cut: partial", rows(out).all { it.incomplete })
    }

    @Test fun `the wait runs from the ask start, not the call start`() {
        val site = Site(mapOf("default" to ans("luna", src("$hm/a/m.m3u8")), "vega" to ans("vega", src("$hm/late/m.m3u8"))),
            delayMs = mapOf("vega" to 250L), pageMs = 1_200)
        val out = run(site, EngineTitle("movie", 991002), rec(stepMs = 1_000, reserveMs = 0, lateMs = 0))
        assertEquals(setOf("$hm/a/m.m3u8", "$hm/late/m.m3u8"), rows(out).map { it.url }.toSet())
        assertTrue("every server heard: complete", rows(out).none { it.incomplete })
    }

    @Test fun `the phase ends inside the budget minus the reserve`() {
        val site = Site(mapOf("default" to ans("luna", src("$hm/a/m.m3u8")), "vega" to ans("vega", src("$hm/late/m.m3u8"))), delayMs = mapOf("vega" to 3_000L))
        val t0 = System.currentTimeMillis()
        val out = run(site, EngineTitle("movie", 991003), rec(stepMs = 5_000, reserveMs = 500, lateMs = 0, budgetMs = 1_500))
        val ms = System.currentTimeMillis() - t0
        println("PORT budget ms=$ms out=$out")
        assertTrue("took ${ms}ms", ms < 1_500)
        assertTrue("slow cut: partial: $out", rows(out).isNotEmpty() && rows(out).all { it.incomplete })
    }

    private fun lateCase(id: Long, vegaStatus: Int? = null, lateMaster: Int? = null): Triple<List<Resolved>, List<Int>, List<Resolved>> {
        val heals = CopyOnWriteArrayList<Int>()
        val late = CopyOnWriteArrayList<Resolved>()
        val site = Site(mapOf("default" to ans("luna", src("$hm/a/m.m3u8")), "vega" to ans("vega", src("$hm/late/master.m3u8", lang = "Telugu"))),
            delayMs = mapOf("vega" to 700L), status = vegaStatus?.let { mapOf("vega" to it) } ?: emptyMap(),
            masterCode = lateMaster?.let { mapOf("/late/master.m3u8" to it) } ?: emptyMap())
        val out = run(site, EngineTitle("movie", id), rec(stepMs = 300, reserveMs = 0, lateMs = 3_000), onLate = { late += it }, onHealed = { _, r -> heals += r.size })
        Thread.sleep(1_800)
        return Triple(rows(out), heals, late)
    }

    /** Control for the three cases below: the same late ask answering well heals and hands on its row. */
    @Test fun `a late ask that answers well heals the answer`() {
        val (now, heals, late) = lateCase(991008)
        assertTrue(now.isNotEmpty() && now.all { it.incomplete })
        assertEquals(listOf("$hm/late/master.m3u8"), late.map { it.url })
        assertEquals(listOf(1), heals)
    }

    @Test fun `a late ask that 429s keeps the answer partial`() {
        val (now, heals, late) = lateCase(991004, vegaStatus = 429)
        assertTrue(now.isNotEmpty() && now.all { it.incomplete })
        assertTrue("no heal: $heals", heals.isEmpty()); assertTrue(late.isEmpty())
    }

    @Test fun `a late ask that 503s keeps the answer partial`() {
        val (now, heals, late) = lateCase(991005, vegaStatus = 503)
        assertTrue(now.isNotEmpty() && now.all { it.incomplete })
        assertTrue("no heal: $heals", heals.isEmpty()); assertTrue(late.isEmpty())
    }

    @Test fun `a late master that fails gives no late row and no heal`() {
        val (now, heals, late) = lateCase(991006, lateMaster = 502)
        assertTrue(now.isNotEmpty() && now.all { it.incomplete })
        assertTrue("no heal: $heals", heals.isEmpty())
        assertTrue("no late row: ${late.map { it.url }}", late.isEmpty())
    }

    /** ServerParity1219Test.lateRowsLastFiveMinutes: a kept late row is served inside late.lateRows.keepMs (300000) and gone after. */
    @Test fun `late rows last five minutes`() {
        val keep = served.getValue("source").jsonObject.getValue("late").jsonObject.getValue("lateRows").jsonObject.getValue("keepMs").jsonPrimitive.content.toLong()
        assertEquals(300_000L, keep)
        var shift = 0L
        val d = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null }, now = { System.currentTimeMillis() + shift })
        val answers = mapOf("default" to ans("luna", src("$hm/a/m.m3u8")), "vega" to ans("vega", src("$hm/late/m.m3u8", lang = "Telugu")))
        val late = CopyOnWriteArrayList<Resolved>()
        run(Site(answers, delayMs = mapOf("vega" to 700L)), EngineTitle("movie", 991007), rec(stepMs = 300, reserveMs = 0, lateMs = 3_000), onLate = { late += it }, d = d)
        val t0 = System.currentTimeMillis(); while (late.isEmpty() && System.currentTimeMillis() - t0 < 5_000) Thread.sleep(25)
        assertEquals(listOf("$hm/late/m.m3u8"), late.map { it.url })
        shift = keep - 10_000
        val inside = rows(run(Site(answers, delayMs = mapOf("vega" to 2_000L)), EngineTitle("movie", 991007), rec(stepMs = 300, reserveMs = 0, lateMs = 3_000), d = d))
        assertTrue("kept inside keepMs: ${inside.map { it.url }}", inside.any { it.url == "$hm/late/m.m3u8" })
        shift = keep + 1_000
        val after = rows(run(Site(answers, delayMs = mapOf("vega" to 2_000L)), EngineTitle("movie", 991007), rec(stepMs = 300, reserveMs = 0, lateMs = 3_000), d = d))
        assertFalse("gone after keepMs: ${after.map { it.url }}", after.any { it.url == "$hm/late/m.m3u8" })
    }

    // ---- Media playlists and first segments (VidboltReviveTest, BytesRefusedTest) ---------------------

    private val vb = "https://vidbolt.xyz"

    @Test fun `a media playlist is a one-level row labelled from the source`() {
        val site = Site(mapOf("default" to """{"stream":null}""", "luna" to ans("luna", src("$vb/m/te720?f=.m3u8", quality = "720p", lang = "Telugu"))))
        val r = rows(run(site, EngineTitle("movie", 1384530))).firstOrNull { it.url.endsWith("/m/te720?f=.m3u8") }
        assertNotNull("media playlist row dropped", r); r!!
        println("PORT media levels=${r.levels.map { it.height }} labels=${labels(r)} refused=${r.segmentRefused} headers=${r.headers}")
        assertFalse(r.progressive)
        assertFalse(r.segmentRefused)
        assertEquals(720, r.levels.single().height)
        assertEquals(listOf("Telugu"), labels(r))
        assertEquals("$vb/", r.headers["Referer"])
        assertTrue(site.seen.any { it.url.encodedPath == "/s/seg0.mp4" })
    }

    @Test fun `a media playlist whose first segment is 403 is kept and marked`() {
        val site = Site(mapOf("default" to """{"stream":null}""", "luna" to ans("luna", src("$vb/m/te720?f=.m3u8", quality = "720p", lang = "Telugu"))), segmentCode = 403)
        val r = rows(run(site, EngineTitle("movie", 1384531))).firstOrNull { it.url.endsWith("/m/te720?f=.m3u8") }
        assertNotNull("kept, never dropped", r)
        assertTrue("segmentRefused", r!!.segmentRefused)
        assertEquals(listOf("Telugu"), labels(r))
    }

    /** BytesRefusedTest: a master row whose first segment answers 200 is not marked; 403 is marked and kept with Telugu. */
    @Test fun `a master row's first segment verdict marks only a refusal`() {
        for ((code, marked) in listOf(200 to false, 403 to true)) {
            PhasedRun.clearState(); FileTags.clearCache()
            val telMaster = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"tel\",NAME=\"Telugu\",DEFAULT=YES,URI=\"/m/te-a.m3u8\"\n" +
                "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO=\"a\"\n/m/te-v.m3u8\n"
            val site = object {
                val seen = CopyOnWriteArrayList<String>()
                val client = OkHttpClient.Builder().addInterceptor { chain ->
                    val req = chain.request(); val p = req.url.encodedPath; seen += p
                    fun ok(c: Int, b: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(c).body(b.toResponseBody("text/plain".toMediaType())).build()
                    when {
                        p.startsWith("/movie/") -> ok(200, """<script>window.__vbTok="t";cfg={"servers":[]}</script>""")
                        p == "/api/resolve" && req.url.queryParameter("only") == null -> ok(200, ans("luna", src("$vb/x/master.m3u8", lang = "Telugu")))
                        p == "/api/resolve" -> ok(200, """{"stream":null}""")
                        p == "/x/master.m3u8" -> ok(200, telMaster)
                        p.startsWith("/m/te") -> ok(200, "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\n/s/seg0.ts\n#EXT-X-ENDLIST\n")
                        p == "/s/seg0.ts" -> ok(code, "G".repeat(188))
                        else -> ok(404, "")
                    }
                }.build()
            }
            val out = runBlocking { JsonSourceEngine(site.client, deps).resolve(shipped, EngineTitle("movie", 1384528L + code)) }
            val r = rows(out)
            println("PORT bytes $code rows=${r.map { it.url to it.segmentRefused }} labels=${r.map { labels(it) }} seen=${site.seen}")
            assertEquals("$code: kept, never dropped", 1, r.size)
            assertEquals("$code segmentRefused", marked, r[0].segmentRefused)
            assertEquals(listOf("Telugu"), labels(r[0]))
        }
    }

    // ---- Dhootha: header-proven files keep Telugu (VidboltReviveTest.dhootha*) ------------------------

    private val telFile by lazy { TestMp4.build("vide" to "und", "soun" to "tel", pad = 100_000) }
    private val dhoothaFiles = listOf("1080p" to "/d/te1080.mp4", "720p" to "/d/te720.mp4", "480p" to "/d/te480.mp4")

    private fun dhootha(delays: Map<String, Long>, oneAnswer: Boolean = false): List<Resolved> {
        val files = dhoothaFiles.map { (q, p) -> src("$vb$p", kind = "mp4", quality = q, lang = "Telugu") }
        val hls = listOf(src("$vb/m/teA?f=.m3u8", quality = "720p", lang = "Telugu"), src("$vb/m/teB?f=.m3u8", quality = "720p", lang = "Telugu"))
        val answers = if (oneAnswer) mapOf("default" to ans("luna", *(files + hls).toTypedArray(), noReferrer = true))
            else mapOf("luna" to ans("luna", *files.toTypedArray(), noReferrer = true), "vega" to ans("vega", *hls.toTypedArray()))
        val site = Site(answers, servers = listOf("luna", "vega", "orion"), delayMs = delays, files = dhoothaFiles.associate { it.second to telFile })
        return rows(run(site, EngineTitle("tv", 200946, 1, 1)))
    }
    private fun assertFilesKeepTelugu(rows: List<Resolved>, why: String) {
        println("PORT dhootha $why ${rows.map { it.url.substringAfter(vb) to labels(it) }}")
        for ((q, p) in dhoothaFiles) {
            val r = rows.firstOrNull { it.url == "$vb$p" }
            assertNotNull("$why: $q row missing: ${rows.map { it.url }}", r)
            assertEquals("$why: $q", listOf("Telugu"), labels(r!!))
        }
        val hls = rows.filter { "/m/te" in it.url }
        assertEquals(why, 2, hls.size)
        assertTrue(why, hls.count { "Telugu" in labels(it) } <= 1)
    }

    @Test fun `Dhootha proven files keep Telugu when the HLS answer lands first`() =
        assertFilesKeepTelugu(dhootha(mapOf("vega" to 0L, "luna" to 200L, "default" to 900L, "orion" to 900L)), "HLS answer first")

    @Test fun `Dhootha proven files keep Telugu when the file answer lands first`() =
        assertFilesKeepTelugu(dhootha(mapOf("luna" to 0L, "vega" to 200L, "default" to 900L, "orion" to 900L)), "file answer first")

    @Test fun `Dhootha proven files keep Telugu in one answer with HLS listed last`() =
        assertFilesKeepTelugu(dhootha(mapOf("default" to 0L, "luna" to 900L, "vega" to 900L, "orion" to 900L), oneAnswer = true), "one answer, HLS last")

    // ---- Token (VidboltBootstrapTest.everyResolveBootstrapsAndMediaNeverReceivesTheToken) --------------

    @Test fun `every resolve reads a fresh token and no row or media request carries it`() {
        val site = Site(mapOf("default" to ans("luna", src("$vb/m/te720?f=.m3u8", quality = "720p", lang = "Telugu"))))
        val first = rows(run(site, EngineTitle("movie", 1709391)))
        val second = rows(run(site, EngineTitle("movie", 1709391)))
        val third = rows(run(site, EngineTitle("movie", 579974)))
        assertEquals(listOf(1, 1, 1), listOf(first.size, second.size, third.size))
        assertEquals("one page read per resolve", 2, site.seen.count { it.url.encodedPath == "/movie/1709391" })
        assertEquals(3, site.tokens.toSet().size)
        val asked = site.seen.filter { it.url.encodedPath == "/api/resolve" }.mapNotNull { it.header("X-VB-Token") }.toSet()
        assertEquals("each resolve asked with its own page's token", site.tokens.toSet(), asked)
        for (r in first + second + third) assertFalse(r.headers.keys.any { it.equals("X-VB-Token", true) } || site.tokens.any { t -> t in r.url })
        assertTrue(site.seen.filter { it.url.encodedPath != "/api/resolve" }.none { it.header("X-VB-Token") != null })
    }
}
