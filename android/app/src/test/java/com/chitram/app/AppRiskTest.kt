package com.chitram.app

import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.engine.parts.ClaimPlan
import com.chitram.app.engine.parts.LengthRule
import com.chitram.app.engine.parts.lengthVerdict
import com.chitram.app.player.PlayPolicy
import com.chitram.app.resolve.FileTags
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.shared.SourceKey
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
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
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * App 1.2.114 against the published 1.2.112: the seven risks of the deleted-tests audit, each run on the
 * engine path the app takes now (shipped records, no live request). Node (providers/types) is the
 * reference where the old compiled resolver and the engine differ.
 */
class AppRiskTest {
    @Before fun fresh() { PhasedRun.clearState(); FileTags.clearCache() }
    @After fun clear() { PhasedRun.clearState(); FileTags.clearCache(); android.util.Log.sink = null }

    /** The removed compiled resolver's answers on this file's fakes, recorded on 3720ef5 (1.2.112's resolver code). */
    private val oldNumbers by lazy {
        val f = listOf(File("src/test/resources/fixtures/app-risk/old-app-numbers.json"), File("app/src/test/resources/fixtures/app-risk/old-app-numbers.json")).first { it.isFile }
        Json.parseToJsonElement(f.readText()).jsonObject
    }

    private val token = "tok-SECRET-123"
    private fun mp4(lang: String) = TestMp4.build("vide" to "und", "soun" to lang, pad = 100_000)
    private val master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n"

    /** A fake VidBolt site on every host: page with the token, plain answer [answer], each listed server empty. */
    private inner class Vb(val answer: String, val files: Map<String, ByteArray>, val headDelayMs: Long = 0, val fileCode: Int = 206,
                           val dead: Set<String> = emptySet()) {
        val seen = CopyOnWriteArrayList<Request>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            seen += req
            val u = req.url
            if (u.host in dead) throw java.net.ConnectException("refused ${u.host}")
            fun ok(code: Int, body: ByteArray, type: String = "text/plain") = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
                .body(body.toResponseBody(type.toMediaType())).build()
            val file = files[u.encodedPath]
            when {
                u.encodedPath.startsWith("/movie/") -> ok(200, """<script>window.__vbTok="$token";cfg={"servers":[]}</script>""".toByteArray())
                u.encodedPath == "/api/resolve" && u.queryParameter("only") == null -> ok(200, answer.toByteArray(), "application/json")
                u.encodedPath == "/api/resolve" -> ok(200, """{"stream":{"sources":[]}}""".toByteArray(), "application/json")
                file != null -> {
                    if (headDelayMs > 0) Thread.sleep(headDelayMs)
                    if (fileCode !in 200..299) ok(fileCode, ByteArray(0)) else {
                        val m = Regex("bytes=(\\d+)-(\\d*)").find(req.header("Range").orEmpty())
                        val st = m?.groupValues?.get(1)?.toInt() ?: 0
                        val e = minOf(file.size - 1, m?.groupValues?.get(2)?.toIntOrNull() ?: (file.size - 1))
                        ok(206, file.copyOfRange(st, e + 1), "video/mp4")
                    }
                }
                u.encodedPath.endsWith("/teC.m3u8") -> ok(200, master.toByteArray())
                u.encodedPath.endsWith("/a.m3u8") || u.encodedPath.endsWith("/v.m3u8") -> ok(200, "#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n".toByteArray())
                u.encodedPath.endsWith(".ts") -> ok(200, ByteArray(188) { 0x47 })
                else -> ok(404, ByteArray(0))
            }
        }.build()
    }

    private val vbRec by lazy { AppServersReplay.record("multimovies") }
    private fun vbDeps() = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null })
    private fun runVb(site: Vb, id: Long): EngineResult = runBlocking {
        try { JsonSourceEngine(site.client, vbDeps()).resolve(vbRec, EngineTitle("movie", id)) }
        catch (e: Throwable) { EngineResult.Failed(null, false, null, "threw ${e.javaClass.simpleName}: ${e.message}") }
    }
    private fun rowsOf(r: EngineResult): List<Resolved> = (r as? EngineResult.Rows)?.rows.orEmpty()
    private fun tel(r: Resolved) = r.languages.any { it.equals("Telugu", true) } || r.audio.any { it.language in setOf("te", "tel", "Telugu") }

    private val hlsC = """{"url":"https://h.example/m/teC.m3u8","kind":"hls","quality":"1080p","language":"Telugu"}"""
    private val fileA = """{"url":"https://cdn.example/d/teA.mp4?sign=a&t=1","kind":"mp4","quality":"1080p","language":"Telugu"}"""
    private fun answer(vararg s: String, noReferrer: Boolean = true) = """{"stream":{"server":"atlas","noReferrer":$noReferrer,"sources":[${s.joinToString(",")}]}}"""

    // ---- 1. FileTags.replan: a late header on the engine path ---------------------------------------

    /**
     * A tam header in by the evidence wait (2.5 s) takes Telugu off its file and gives it to the HLS claim.
     * One that lands after it (4 s, within evidence.lateHeaderMs) no longer waits the rows: they come back with
     * the no-proof labels, then the late plan relabels them as the published 1.2.112 did (FileTags.replan /
     * applyPlan): A loses Telugu on its own tam header. Node waits by timeoutMs and has no late pass (gap).
     */
    @Test fun `1 a header in time relabels, a late header relabels the rows given`() {
        val files = mapOf("/d/teA.mp4" to mp4("tam"))
        val inTime = rowsOf(runVb(Vb(answer(hlsC, fileA), files, headDelayMs = 200), 990101))
        println("RISK1 inTime audio=${inTime.map { it.url.takeLast(12) to it.audio.map { a -> a.language } }}")
        assertFalse("A's own tam header in time: ${inTime.map { it.url to it.languages }}", tel(inTime.first { "teA" in it.url }))
        assertTrue("C takes Telugu", tel(inTime.first { "teC" in it.url }))

        PhasedRun.clearState(); FileTags.clearCache()
        val none = rowsOf(runVb(Vb(answer(hlsC, fileA), emptyMap()), 990102))
        PhasedRun.clearState(); FileTags.clearCache()
        val t0 = System.currentTimeMillis()
        val late = rowsOf(runVb(Vb(answer(hlsC, fileA), files, headDelayMs = 3_000), 990103))
        val ms = System.currentTimeMillis() - t0
        val langs = { l: List<Resolved> -> l.associate { (if ("teA" in it.url) "A" else "C") to it.languages } }
        assertEquals("the rows go with the no-proof labels", langs(none), langs(late))
        val a = late.first { "teA" in it.url }
        val c = late.first { "teC" in it.url }
        val shown = { r: Resolved -> FileTags.applyPlan(com.chitram.app.resolve.OnDeviceResolver.toSource(r, com.chitram.app.data.CodecSupport { _, _ -> null })).languages }
        val until = System.currentTimeMillis() + 12_000
        while (FileTags.planned(a.url) == null && System.currentTimeMillis() < until) Thread.sleep(100)
        println("RISK1 late planned A=${FileTags.planned(a.url)} C=${FileTags.planned(c.url)} lateMs=$ms shownA=${shown(a)} shownC=${shown(c)}")
        assertNotNull("the late tam header re-plans A", FileTags.planned(a.url))
        assertFalse("A loses Telugu on its own tam header: ${shown(a)}", shown(a).any { it.equals("Telugu", true) })
        assertTrue("C keeps or takes Telugu: ${shown(c)}", shown(c).any { it.equals("Telugu", true) })
    }

    /** A late header that proves its own Telugu takes no label off another row: a row loses a label only on its own proof. */
    @Test fun `1 a late Telugu header takes no label off a row without its own proof`() {
        val late = rowsOf(runVb(Vb(answer(hlsC, fileA), mapOf("/d/teA.mp4" to mp4("tel")), headDelayMs = 3_000), 990104))
        val c = late.first { "teC" in it.url }
        val a = late.first { "teA" in it.url }
        val shown = { r: Resolved -> FileTags.applyPlan(com.chitram.app.resolve.OnDeviceResolver.toSource(r, com.chitram.app.data.CodecSupport { _, _ -> null })).languages }
        val before = shown(c)
        Thread.sleep(9_000)
        println("RISK1b planned A=${FileTags.planned(a.url)} C=${FileTags.planned(c.url)} C before=$before after=${shown(c)} A=${shown(a)}")
        assertTrue("A keeps Telugu: ${shown(a)}", shown(a).any { it.equals("Telugu", true) })
        assertTrue("C loses no label without its own proof: $before -> ${shown(c)}", before.all { b -> shown(c).any { it.equals(b, true) } })
    }

    // ---- 2. SourceKey.of: two files that differ only in the query ------------------------------------

    @Test fun `2 query-named files share one source key, on the app as on Node`() {
        val a = SourceKey.of("https://cdn.test/api/file?d=AAA&token=1")
        val b = SourceKey.of("https://cdn.test/api/file?d=BBB&token=1")
        assertEquals("host + path only (Node sourceKey.js keeps host + pathname too)", a, b)
        assertEquals(SourceKey.of("https://cdn.test/d/te.mp4?sign=a&t=1"), SourceKey.of("https://cdn.test/d/te.mp4?sign=b&t=2"))
        // The file-tag memo keeps them apart (the query names the file).
        assertTrue(FileTags.fileKey("https://cdn.test/api/file?d=AAA&token=1") != FileTags.fileKey("https://cdn.test/api/file?d=BBB&token=1"))
    }

    /** A VidBolt answer listing two query-named files: the engine keeps one, as Node's pick.sameFile sourceKey does. */
    @Test fun `2 a VidBolt answer with two query-named files keeps one row, as Node`() {
        val f1 = """{"url":"https://cdn.example/api/file?d=AAA","kind":"mp4","quality":"1080p","language":"Telugu"}"""
        val f2 = """{"url":"https://cdn.example/api/file?d=BBB","kind":"mp4","quality":"720p","language":"Hindi"}"""
        val rows = rowsOf(runVb(Vb(answer(f1, f2), mapOf("/api/file" to mp4("und"))), 990201))
        println("RISK2 vidbolt rows=${rows.map { it.url }}")
        assertEquals(listOf("https://cdn.example/api/file?d=AAA"), rows.map { it.url })
    }

    /** Every recorded case of every engine server: no two rows of one answer share a key (the player's row id) with different urls. */
    @Test fun `2 no recorded answer gives two different files one row id`() {
        val home = File(System.getProperty("user.home"), ".chitram-fixtures")
        assumeTrue("no cassettes", File(home, "wave1").isDirectory)
        val ids = listOf("hubcloud", "silverline", "atlantic", "vidout", "vidrock", "vidrift", "gdmirror", "cineverse")
        val clashes = ArrayList<String>()
        var runs = 0
        for (w in listOf("wave1", "wave2")) for (d in File(home, w).listFiles().orEmpty().sortedBy { it.name }) {
            val f = File(d, "cassette.json.gz"); if (!f.isFile) continue
            val id = ids.firstOrNull { d.name.startsWith("$it-") } ?: continue
            val c = Wave1Replay.Cassette(f)
            val r = try { runBlocking { JsonSourceEngine(Wave1Replay.Replay(c).client, AppServersReplay.deps(c)).resolve(AppServersReplay.record(id), c.title) } } catch (e: Throwable) { null }
            runs++
            rowsOf(r ?: continue).groupBy { it.key }.filter { (_, v) -> v.map { it.url }.distinct().size > 1 }.forEach { (k, v) -> clashes += "$w/${d.name} $k ${v.map { it.url.take(80) }}" }
        }
        val show = StepPartsReplay.dir("w4-showsst/cases")
        if (show != null) {
            val rec = AppServersReplay.record("showsst")
            for (d in (show.listFiles().orEmpty().toList() + File(show, "mut").listFiles().orEmpty().toList()).filter { File(it, "cassette.json.gz").isFile }.sortedBy { it.path }) {
                val c = StepPartsReplay.Cassette(File(d, "cassette.json.gz"))
                val r = try { runBlocking { JsonSourceEngine(StepPartsReplay.Replay(c).client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null })).resolve(rec, c.title) } } catch (e: Throwable) { null }
                runs++
                rowsOf(r ?: continue).groupBy { it.key }.filter { (_, v) -> v.map { it.url }.distinct().size > 1 }.forEach { (k, v) -> clashes += "showsst/${d.name} $k ${v.map { it.url.take(80) }}" }
            }
        }
        println("RISK2 sweep runs=$runs clashes=${clashes.size}\n" + clashes.take(20).joinToString("\n"))
        assertTrue("row ids shared by different files (${clashes.size}):\n" + clashes.take(10).joinToString("\n"), clashes.isEmpty())
    }

    // ---- 3. HubCloud: twelve tracks, and the length rule --------------------------------------------

    @Test fun `3 the recorded HubCloud master keeps all twelve tagged tracks on the engine`() {
        val dir = StepPartsReplay.dir("wave1/hubcloud-rrr")
        assumeTrue("no hubcloud cassette", dir != null)
        val c = Wave1Replay.Cassette(File(dir, "cassette.json.gz"))
        val r = runBlocking { JsonSourceEngine(Wave1Replay.Replay(c).client, AppServersReplay.deps(c)).resolve(AppServersReplay.record("hubcloud"), c.title) }
        val row = rowsOf(r).single()
        println("RISK3 audio=${row.audio.map { "${it.language}/${it.channels}" }} heights=${row.levels.map { it.height }}")
        assertEquals(12, row.audio.size)
        assertEquals(2, row.audio.count { it.language == "te" || it.language == "tel" })
        assertEquals(6, row.audio.count { it.channels == 6 })
        assertEquals(6, row.audio.count { it.channels == 2 })
        assertTrue(row.audio.all { it.tagged && it.uri != null })
        assertEquals(listOf(1008, 672, 394), row.levels.map { it.height })
        assertTrue(row.audioTagsOnly)
        assertFalse(row.incomplete)
    }

    /**
     * The old app kept a HubCloud copy of 0.6 to 0.82 of the runtime (100 of 150 min) with its length. The
     * record says lengthProof.rule oneLevel: the engine drops it as another film. Node runs the same record
     * (lib/providers/records.json), so the server already drops it too. Same as Node, listed.
     */
    @Test fun `3 a HubCloud copy of 100 of 150 minutes is dropped by the record rule, as on Node`() {
        fun rule(o: JsonObject) = ((o["source"] as JsonObject)["lengthProof"] as JsonObject)["rule"]?.let { (it as JsonPrimitive).content }
        assertEquals("oneLevel", rule(AppServersReplay.served("hubcloud")))
        val node = Json.parseToJsonElement(File(AppServersReplay.root, "lib/providers/records.json").readText())
        val list = (node as? JsonArray) ?: (node.jsonObject["providers"] ?: node.jsonObject["records"])!!.jsonArray
        assertEquals("Node runs the same rule", "oneLevel", rule(list.map { it.jsonObject }.first { (it["id"] as JsonPrimitive).content == "hubcloud" }))
        assertEquals(PlayPolicy.Runtime.MISMATCH, lengthVerdict(LengthRule.oneLevel, 150, 6000.0))
        assertEquals(PlayPolicy.Runtime.SHORTER, lengthVerdict(LengthRule.twoLevel, 150, 6000.0))
        assertEquals(PlayPolicy.Runtime.OK, lengthVerdict(LengthRule.oneLevel, 150, 7500.0))
    }

    // ---- 4. Headers ---------------------------------------------------------------------------------

    @Test fun `4 VidBolt mp4 rows carry no Referer or Origin and the token reaches no row, media request or log`() {
        val logs = CopyOnWriteArrayList<String>()
        android.util.Log.sink = java.util.function.Consumer<String> { logs.add(it) }
        val site = Vb(answer(hlsC, fileA), mapOf("/d/teA.mp4" to mp4("tel")))
        val rows = rowsOf(runVb(site, 990401))
        val a = rows.first { "teA" in it.url }
        assertEquals("noReferrer keeps only User-Agent: ${a.headers}", setOf("User-Agent"), a.headers.keys)
        assertTrue(a.progressive)
        assertTrue("the token was asked with", site.seen.any { it.header("X-VB-Token") == token })
        for (r in rows) {
            assertFalse("${r.url} headers ${r.headers.keys}", r.headers.keys.any { it.equals("X-VB-Token", true) } || r.headers.values.any { token in it } || token in r.url)
        }
        val media = site.seen.filter { it.url.encodedPath != "/api/resolve" && !it.url.encodedPath.startsWith("/movie/") }
        assertTrue("media requests ${media.size}", media.isNotEmpty())
        assertTrue("no media request carries the token", media.none { it.header("X-VB-Token") != null })
        assertTrue("logs ${logs.size}", logs.isNotEmpty())
        assertTrue("no log line holds the token", logs.none { token in it })
    }

    // OneTouch headers (risk 4) and the other-TMDB-id case (risk 5): OneTouchEngineReplayTest.appRiskHeadersAndOtherTmdbId.

    // ---- 5. Wrong film --------------------------------------------------------------------------------

    // CastleTV through the engine (OtherNamesTest / FilmIdentityTest Leo 949229, ported): a fake Castle API on every host.
    private val sec = java.util.Base64.getEncoder().encodeToString("k3yBytesForTest".toByteArray())
    private fun castleEnc(plain: String): String {
        val key = (java.util.Base64.getDecoder().decode(sec) + "T!BgJB".toByteArray()).copyOf(16)
        val c = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(key, "AES"), javax.crypto.spec.IvParameterSpec(key))
        return java.util.Base64.getEncoder().encodeToString(c.doFinal(plain.toByteArray()))
    }
    private fun at(y: Int) = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply { clear(); set(y, 5, 1) }.timeInMillis
    private fun castleSite(paths: MutableList<String>, search: (String) -> List<Triple<String, String, Int>>, details: Map<String, String>) = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request(); val u = req.url; val p = u.encodedPath + "?" + (u.encodedQuery ?: "")
        paths += p
        fun ok(body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(200).body(body.toResponseBody("application/json".toMediaType())).build()
        fun ans(plain: String) = ok("""{"data":"${castleEnc(plain)}"}""")
        val body = req.body?.let { b -> okio.Buffer().also { b.writeTo(it) }.readUtf8() }.orEmpty()
        when {
            u.encodedPath.startsWith("/v0.1/system/getSecurityKey") -> ok("""{"code":200,"data":"$sec"}""")
            u.encodedPath.endsWith("/movie/searchByKeyword") -> {
                val kw = u.queryParameter("keyword") ?: Regex("\"keyword\":\"([^\"]*)\"").find(body)?.groupValues?.get(1) ?: ""
                paths += "kw:$kw"
                ans("""{"code":200,"data":{"rows":[${search(kw).joinToString(",") { (id, t, y) -> """{"id":"$id","title":"$t","publishTime":${at(y)}}""" }}]}}""")
            }
            u.encodedPath.endsWith("/movie/getVideo2") -> {
                val id = Regex("\"movieId\":\"(\\d+)\"").find(body)?.groupValues?.get(1) ?: "0"
                paths += "getVideo2:$id"
                ans("""{"code":200,"data":{"videos":[{"url":"https://cdn.example/$id/index.m3u8","resolution":3,"resolutionDescription":"1080p"}]}}""")
            }
            u.encodedPath.endsWith("/movie") -> {
                val id = u.queryParameter("movieId") ?: "0"
                ans(details[id] ?: """{"code":200,"data":{"episodes":[{"id":"e$id","duration":0,"tracks":[{"languageId":"1","languageName":"Hindi","isDefault":true}]}]}}""")
            }
            u.encodedPath.endsWith("/index.m3u8") -> ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nv.m3u8\n")
            else -> Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(404).body("".toResponseBody(null)).build()
        }
    }.build()
    private val vijay = """{"code":200,"data":{"countries":["India"],"firstLanguage":"Tamil","episodes":[{"id":"b","duration":9688,"tracks":[{"languageId":"2","languageName":"Telugu","isDefault":true}]}]}}"""
    private val animated = """{"code":200,"data":{"countries":["Australia","United States"],"episodes":[{"id":"a","duration":6407,"tracks":[{"languageId":"1","languageName":"English","isDefault":true}]}]}}"""
    private val leoWant = com.chitram.app.resolve.FilmIdentity.Want(runtimeMin = 163, countries = listOf("India"), originalLang = "ta")
    private val leoNames = com.chitram.app.resolve.TmdbNames("Leo", listOf("Leo: Bloody Sweet"))
    private fun leoSearch(kw: String) = when {
        kw.startsWith("Leo: Bloody Sweet") || kw.startsWith("Leo Bloody Sweet") -> listOf(Triple("2001", "Leo: Bloody Sweet", 2023))
        else -> listOf(Triple("2009", "Good Luck to You, Leo Grande", 2022))
    }
    private fun castle(client: OkHttpClient, type: String, want: com.chitram.app.resolve.FilmIdentity.Want?): EngineResult = runBlocking {
        val facts = com.chitram.app.engine.TitleFacts("Leo", 2023, emptyList(), want) { leoNames }
        val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { want?.runtimeMin }, titleFacts = { _, _ -> facts }, config = { id, f -> AppServersReplay.section(id)[f] })
        try { JsonSourceEngine(client, deps).resolve(AppServersReplay.record("castletv"), EngineTitle(type, 949229, if (type == "tv") 1 else 0, if (type == "tv") 1 else 0)) }
        catch (e: Throwable) { EngineResult.Failed(null, false, null, "threw $e") }
    }

    @Test fun `5 CastleTV takes an other-name row with matching facts and rejects another film`() {
        val good = CopyOnWriteArrayList<String>()
        val r = castle(castleSite(good, ::leoSearch, mapOf("2001" to vijay)), "movie", leoWant)
        println("RISK5 castle vijay=$r paths=${good.filter { it.startsWith("kw:") || it.startsWith("getVideo2") }}")
        assertTrue("the right film by its other name gives rows: $r", rowsOf(r).isNotEmpty())
        val wrong = CopyOnWriteArrayList<String>()
        val w = castle(castleSite(wrong, ::leoSearch, mapOf("2001" to animated)), "movie", leoWant)
        println("RISK5 castle animated=$w")
        assertTrue("another film's facts: no rows ($w)", rowsOf(w).isEmpty())
        assertTrue("no video asked: $wrong", wrong.none { it.startsWith("getVideo2") })
        val noFacts = CopyOnWriteArrayList<String>()
        val n = castle(castleSite(noFacts, ::leoSearch, mapOf("2001" to vijay)), "movie", null)
        println("RISK5 castle nofacts=$n")
        assertTrue("no TMDB facts: no other-name row ($n)", rowsOf(n).isEmpty())
        val series = CopyOnWriteArrayList<String>()
        castle(castleSite(series, ::leoSearch, mapOf("2001" to vijay)), "tv", leoWant)
        assertTrue("a series never asks other names: $series", series.none { it.startsWith("kw:Leo: Bloody") || it.startsWith("kw:Leo Bloody") })
    }

    // ---- 6. A dead start address ---------------------------------------------------------------------

    /**
     * The old app's VidBolt config had two built-in hosts (vidbolt.xyz, vidbolt.pro) and healed to the
     * second. The record now walks both (source.hosts.walk), with no served config (the record alone): a dead
     * first page moves the whole title to the second host, whose page gives the token and the Referer.
     */
    @Test fun `6 a dead VidBolt host is walked past on the engine, as the old app did`() {
        val site = Vb(answer(hlsC), emptyMap(), dead = setOf("vidbolt.xyz"))
        val r = runVb(site, 990601)
        val resolves = site.seen.filter { it.url.encodedPath == "/api/resolve" }
        println("RISK6 engine=${rowsOf(r).size} rows, xyz asks=${site.seen.count { it.url.host == "vidbolt.xyz" }} pro asks=${site.seen.count { it.url.host == "vidbolt.pro" }}")
        assertTrue("engine: $r", rowsOf(r).isNotEmpty())
        val pro = resolves.filter { it.url.host == "vidbolt.pro" }
        assertTrue("resolve asks on vidbolt.pro", pro.isNotEmpty())
        assertEquals("one page read on vidbolt.pro", 1, site.seen.count { it.url.host == "vidbolt.pro" && it.url.encodedPath.startsWith("/movie/") })
        assertTrue("each vidbolt.pro ask carries its page's token", pro.all { it.header("X-VB-Token") == token })
        assertTrue("each vidbolt.pro ask's Referer is vidbolt.pro", pro.all { it.header("Referer")?.startsWith("https://vidbolt.pro/") == true })
        // The old app on the same fake site (recorded on 3720ef5 with the compiled resolver, old-app-numbers.json).
        val old = oldNumbers.getValue("deadFirstHost").jsonObject
        assertTrue("the old app found it on vidbolt.pro", (old["askedPro"] as JsonPrimitive).content == "true")
        assertTrue("no row lost against the old app (${old["rows"]})", rowsOf(r).size >= (old["rows"] as JsonPrimitive).content.toInt())
    }

    /**
     * C. 1.2.112 queued heal(multimovies, https://vidbolt.pro) after a good play there: PlayerVm.reportHeal read
     * HostBook.healed("multimovies"), which only the compiled MultiMoviesResolver wrote. The engine path wrote
     * nothing reportHeal read (HostBook below stays empty). Now every engine run keeps its good host in GoodHosts and
     * reportHeal asks it through OnDeviceResolver.healedHost while an engine record runs the provider.
     */
    @Test fun `6b a good play on the moved VidBolt host gives the heal hint, as the old app did`() {
        val oldBook = com.chitram.app.resolve.HostBook(com.chitram.app.data.MemoryKeyValue())
        com.chitram.app.engine.GoodHosts.use(com.chitram.app.data.MemoryKeyValue())
        try {
            val r = runVb(Vb(answer(hlsC), emptyMap(), dead = setOf("vidbolt.xyz")), 990611)
            assertTrue("engine: $r", rowsOf(r).isNotEmpty())
            assertEquals("the old read (HostBook) is empty on the engine path", null, oldBook.healed("multimovies"))
            // PlayerVm.reportHeal reads OnDeviceResolver.healedHost, which is GoodHosts for the running record.
            val host = com.chitram.app.engine.GoodHosts.healed("multimovies")
            val ev = host?.let { com.chitram.app.data.DeviceEvents.heal("multimovies", it, proofTitle = 990611, id = "t", at = 1) }
            println("RISK6b host=$host event=${ev?.get("value")}")
            assertEquals("https://vidbolt.pro", host)
            assertEquals(JsonPrimitive("https://vidbolt.pro"), ev?.get("value"))
            // The first host answers again: the heal is forgotten, no hint.
            PhasedRun.clearState(); com.chitram.app.engine.GoodHosts.use(com.chitram.app.data.MemoryKeyValue())
            assertTrue(rowsOf(runVb(Vb(answer(hlsC), emptyMap()), 990612)).isNotEmpty())
            assertEquals(null, com.chitram.app.engine.GoodHosts.healed("multimovies"))
        } finally { com.chitram.app.engine.GoodHosts.use(null) }
    }

    /**
     * D. HostBook kept the healed host in the app's store for 7 days, so after an app start the first VidBolt play
     * asked vidbolt.pro first. The engine kept it in memory only (PhasedRun.lastGood): after a start the dead host
     * was asked first again (session stepMs 5 s). GoodHosts keeps it, only for a host the record lists.
     */
    @Test fun `6c the good VidBolt host outlives an app start, only a listed host`() {
        val kv = com.chitram.app.data.MemoryKeyValue()
        com.chitram.app.engine.GoodHosts.use(kv)
        try {
            assertTrue(rowsOf(runVb(Vb(answer(hlsC), emptyMap(), dead = setOf("vidbolt.xyz")), 990621)).isNotEmpty())
            // An app start: the process memory is gone, the store stays.
            PhasedRun.clearState(); com.chitram.app.engine.GoodHosts.use(kv)
            val after = Vb(answer(hlsC), emptyMap(), dead = setOf("vidbolt.xyz"))
            assertTrue(rowsOf(runVb(after, 990622)).isNotEmpty())
            // Without the store (the engine before): the dead host first.
            PhasedRun.clearState(); com.chitram.app.engine.GoodHosts.use(null)
            val memoryOnly = Vb(answer(hlsC), emptyMap(), dead = setOf("vidbolt.xyz"))
            runVb(memoryOnly, 990623)
            // A host the record does not list is never asked first.
            PhasedRun.clearState(); com.chitram.app.engine.GoodHosts.use(com.chitram.app.data.MemoryKeyValue())
            com.chitram.app.engine.GoodHosts.remember("multimovies", "https://other.example", "https://vidbolt.xyz", com.chitram.app.engine.GoodHosts.How.LISTED)
            val unlisted = Vb(answer(hlsC), emptyMap())
            assertTrue(rowsOf(runVb(unlisted, 990624)).isNotEmpty())
            println("RISK6c first after start=${after.seen.first().url.host} xyz asks=${after.seen.count { it.url.host == "vidbolt.xyz" }}; memory only first=${memoryOnly.seen.first().url.host}; unlisted first=${unlisted.seen.first().url.host} other asks=${unlisted.seen.count { it.url.host == "other.example" }}")
            assertEquals("after a start the good host is asked first", "vidbolt.pro", after.seen.first().url.host)
            assertEquals("the dead host is not asked after a start", 0, after.seen.count { it.url.host == "vidbolt.xyz" })
            assertEquals("memory only (before): the dead host first", "vidbolt.xyz", memoryOnly.seen.first().url.host)
            assertEquals("an unlisted host is never asked", 0, unlisted.seen.count { it.url.host == "other.example" })
            assertEquals("vidbolt.xyz", unlisted.seen.first().url.host)
        } finally { com.chitram.app.engine.GoodHosts.use(null) }
    }

    /**
     * E. CastleTV in 1.2.112: CASTLE_BUDGET_MS 25 s, CastleResolver step 12 s. On 9fb5013 the served castletv record
     * carried no limits (client.engineLimits unset), so CatalogueRun ran on the engine defaults, 12 s and 10 s.
     * Now the record serves the app engine 25 s / 12 s (client.engineLimits object); the server keeps its 20 s.
     */
    @Test fun `E CastleTV runs 25 s on the app engine, as 1_2_112`() {
        val shippedEntry = com.chitram.app.data.ShippedEngineRecords.LIST.map { Json.parseToJsonElement(it).jsonObject }.first { (it["id"] as JsonPrimitive).content == "castletv" }
        val shipped = (com.chitram.app.engine.SourceSpec.check(shippedEntry) as com.chitram.app.engine.Checked.Ok).record
        val served = AppServersReplay.record("castletv")
        val without = com.chitram.app.engine.SourceSpec.check(JsonObject(AppServersReplay.served("castletv") - "limits"))
        println("RISK-E shipped=${shipped.limits} served=${served.limits} withoutLimits=${(without as? com.chitram.app.engine.Checked.Ok)?.record?.limits}")
        assertEquals(25_000L, shipped.limits.budgetMs)
        assertEquals(12_000L, shipped.limits.stepTimeoutMs)
        assertEquals(25_000L, served.limits.budgetMs)
        assertEquals("a record without served limits runs the engine default (the 9fb5013 case)", 12_000L, (without as com.chitram.app.engine.Checked.Ok).record.limits.budgetMs)
    }

    // ---- 7. First bytes refused, MPD plans --------------------------------------------------------------

    /** First bytes 403 on a Telugu mp4: the row is kept with its Telugu label (the record asks no first-segment check, as on Node). */
    @Test fun `7 a refused Telugu mp4 is kept with its label`() {
        val rows = rowsOf(runVb(Vb(answer(fileA), mapOf("/d/teA.mp4" to mp4("tel")), fileCode = 403), 990701))
        println("RISK7 refused rows=${rows.map { it.url to (it.audio.map { a -> a.language } to it.segmentRefused) }}")
        val a = rows.firstOrNull { "teA" in it.url }
        assertNotNull("row kept: $rows", a)
        assertTrue(tel(a!!))
    }

    /** The recorded MPD language titles (mpd-lang-titles.json): the engine plan equals the old plan, Telugu for Telugu. */
    @Test fun `7 MPD language plans on six titles equal the old app's`() {
        val f = listOf(File("src/test/resources/fixtures/multimovies/mpd-lang-titles.json"), File("app/src/test/resources/fixtures/multimovies/mpd-lang-titles.json")).first { it.isFile }
        val doc = Json.parseToJsonElement(f.readText()).jsonObject
        val tags = doc.getValue("mpdAudioLang").jsonObject.mapValues { (it.value as JsonPrimitive).content }
        val src = vbRec.source
        val l = src.getValue("languages").jsonObject
        val c = l.getValue("oneClaimWins").jsonObject
        val m = c.getValue("evidence").jsonObject.getValue("mpd").jsonObject
        val plan = ClaimPlan(language = (c["language"] as JsonPrimitive).content,
            codes = m.getValue("codes").jsonObject.mapValues { (it.value as JsonPrimitive).content },
            mpdHost = (m["host"] as JsonPrimitive).content, signParams = (m["signParams"] as JsonArray).map { (it as JsonPrimitive).content },
            noneWords = (l.getValue("statedText").jsonObject["none"] as JsonArray).map { (it as JsonPrimitive).content }, noSubtitleWords = true,
            genericNames = (l.getValue("stated").jsonObject.getValue("oneRendition").jsonObject["genericNames"] as JsonPrimitive).content)
        val summary = StringBuilder()
        for ((id, t) in doc.getValue("titles").jsonObject) {
            val lists = t.jsonObject.getValue("answers").jsonArray.map { a -> a.jsonObject.getValue("sources").jsonArray.map { s ->
                val o = s.jsonObject; (o["url"] as JsonPrimitive).content to (o["language"] as? JsonPrimitive)?.content } }.filter { it.isNotEmpty() }
            val keys = lists.flatten().map { SourceKey.of(it.first) }.distinct()
            val ev = keys.mapNotNull { k -> tags[k]?.let { k to it } }.toMap()
            val mine = plan.plan(lists, ev.mapValues { ClaimPlan.Evidence(true, it.value) })
            // The old app's plan for the same title, recorded on 3720ef5 with the compiled resolver.
            val old = oldNumbers.getValue("titles").jsonObject.getValue(id).jsonObject
            assertEquals("$id fallback", (old["fallback"] as JsonPrimitive).content.toBoolean(), mine.fallback)
            assertEquals("$id winner", (old["winner"] as? JsonPrimitive)?.takeIf { it.isString }?.content, mine.winner)
            val oldSources = old.getValue("sources").jsonObject.mapValues { (_, v) -> v.jsonArray.let { (it[0] as? JsonPrimitive)?.takeIf { p -> p.isString }?.content to (it[1] as JsonPrimitive).content.toBoolean() } }
            assertEquals("$id", oldSources, mine.sources.mapValues { it.value.language to it.value.drop })
            summary.append("$id telugu=${mine.sources.count { it.value.language == "Telugu" && !it.value.drop }} ")
        }
        println("RISK7 mpd $summary")
    }
}
