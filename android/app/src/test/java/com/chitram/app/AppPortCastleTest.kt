package com.chitram.app

import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.engine.TitleFacts
import com.chitram.app.resolve.FilmIdentity
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.TmdbNames
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Deleted-tests audit, CastleTV: the old CastleResolver rules no remaining test held (HostHealApkTest,
 * V1267Test, OtherNamesTest, FilmIdentityTest, V165LangTest), run through JsonSourceEngine with the shipped
 * castletv record on a fake Castle API (every host answered here, no live request).
 */
class AppPortCastleTest {
    @Before fun fresh() { PhasedRun.clearState() }
    @After fun clear() { PhasedRun.clearState() }

    private val sec = java.util.Base64.getEncoder().encodeToString("k3yBytesForTest".toByteArray())
    private fun enc(plain: String, suffix: String): String {
        val key = (java.util.Base64.getDecoder().decode(sec) + suffix.toByteArray()).copyOf(16)
        val c = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(key, "AES"), javax.crypto.spec.IvParameterSpec(key))
        return java.util.Base64.getEncoder().encodeToString(c.doFinal(plain.toByteArray()))
    }
    private fun at(y: Int) = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply { clear(); set(y, 5, 1) }.timeInMillis
    private val hindi = """{"code":200,"data":{"episodes":[{"id":"e","duration":0,"tracks":[{"languageId":"1","languageName":"Hindi","isDefault":true}]}]}}"""

    /** The fake API. [paths] gets each path, "kw:<keyword>" and "getVideo2:<id>". */
    private inner class Api(
        val search: (String) -> List<Triple<String, String, Int>>,
        val details: Map<String, String> = emptyMap(),
        val suffix: String = "T!BgJB",
        val detailsDown: Set<String> = emptySet(),
        val searchDown: (String) -> Boolean = { false },
        val videoDown: Boolean = false,
    ) {
        val paths = CopyOnWriteArrayList<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); val u = req.url
            paths += u.encodedPath + "?" + (u.encodedQuery ?: "")
            fun ok(code: Int, body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code).body(body.toResponseBody("application/json".toMediaType())).build()
            fun ans(plain: String) = ok(200, """{"data":"${enc(plain, suffix)}"}""")
            val body = req.body?.let { b -> okio.Buffer().also { b.writeTo(it) }.readUtf8() }.orEmpty()
            when {
                u.encodedPath.startsWith("/v0.1/system/getSecurityKey") -> ok(200, """{"code":200,"data":"$sec"}""")
                u.encodedPath.endsWith("/movie/searchByKeyword") -> {
                    val kw = u.queryParameter("keyword") ?: Regex("\"keyword\":\"([^\"]*)\"").find(body)?.groupValues?.get(1) ?: ""
                    paths += "kw:$kw"
                    if (searchDown(kw)) ok(503, "")
                    else ans("""{"code":200,"data":{"rows":[${search(kw).joinToString(",") { (id, t, y) -> """{"id":"$id","title":"$t","publishTime":${at(y)}}""" }}]}}""")
                }
                u.encodedPath.endsWith("/movie/getVideo2") -> {
                    val id = Regex("\"movieId\":\"(\\d+)\"").find(body)?.groupValues?.get(1) ?: "0"
                    paths += "getVideo2:$id"
                    paths += "body:$body"
                    if (videoDown) ok(500, "")
                    else ans("""{"code":200,"data":{"videos":[{"url":"https://cdn.example/$id/${Regex("\"languageId\":\"([^\"]*)\"").find(body)?.groupValues?.get(1)?.let { "l$it/" } ?: ""}index.m3u8","resolution":3,"resolutionDescription":"1080p"}]}}""")
                }
                u.encodedPath.endsWith("/movie") -> {
                    val id = u.queryParameter("movieId") ?: "0"
                    if (id in detailsDown) ok(500, "") else ans(details[id] ?: hindi)
                }
                u.encodedPath.endsWith("/index.m3u8") -> ok(200, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nv.m3u8\n")
                else -> ok(404, "")
            }
        }.build()
        fun videos() = paths.filter { it.startsWith("getVideo2:") }
        fun keywords() = paths.filter { it.startsWith("kw:") }.map { it.removePrefix("kw:") }
    }

    private fun run(api: Api, title: String, year: Int?, names: TmdbNames? = null, want: FilmIdentity.Want? = null, type: String = "movie", id: Long = 900001,
                    config: Map<String, JsonElement> = emptyMap()): EngineResult = runBlocking {
        val facts = TitleFacts(title, year, emptyList(), want) { names }
        val served = AppServersReplay.section("castletv")
        val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { want?.runtimeMin }, titleFacts = { _, _ -> facts },
            config = { i, f -> if (i == "castletv" && f in config) config[f] else AppServersReplay.section(i)[f] ?: served[f] })
        try { JsonSourceEngine(api.client, deps).resolve(AppServersReplay.record("castletv"), EngineTitle(type, id, if (type == "tv") 1 else 0, if (type == "tv") 1 else 0)) }
        catch (e: Throwable) { EngineResult.Failed(null, false, null, "threw $e") }
    }
    private fun rows(r: EngineResult): List<Resolved> = (r as? EngineResult.Rows)?.rows.orEmpty()
    private val mirai = { _: String -> listOf(Triple("1", "Mirai", 2025)) }

    // ---- Served config reaches the requests (HostHealApkTest, V1267Test) -------------------------------

    @Test fun `served api versions reach search, details and video requests`() {
        val api = Api(mirai)
        val v = JsonObject(mapOf("search" to JsonPrimitive("v3.1.0"), "details" to JsonPrimitive("v3.2.0"), "video" to JsonPrimitive("v3.3.0")))
        val out = run(api, "Mirai", 2025, config = mapOf("apiVersions" to v))
        println("PORT castle versions out=${out.javaClass.simpleName} paths=${api.paths.filter { "film-api" in it }.map { it.substringBefore('?') }}")
        assertTrue("$out", rows(out).isNotEmpty())
        for (ver in listOf("v3.1.0", "v3.2.0", "v3.3.0")) assertTrue(ver, api.paths.any { it.startsWith("/film-api/$ver/") })
        assertTrue(api.paths.none { it.startsWith("/film-api/v1.") || it.startsWith("/film-api/v2.") })
        assertTrue("search is asked after the security key", api.paths.indexOfFirst { "getSecurityKey" in it } < api.paths.indexOfFirst { "searchByKeyword" in it })
    }

    @Test fun `a served key suffix that differs from the shipped one decrypts`() {
        val api = Api(mirai, suffix = "NEWSUF")
        val out = run(api, "Mirai", 2025, config = mapOf("keySuffix" to JsonPrimitive("NEWSUF")))
        assertTrue("$out", rows(out).isNotEmpty())
        val shippedOnly = Api(mirai, suffix = "NEWSUF")
        assertTrue("the shipped suffix cannot read it", rows(run(shippedOnly, "Mirai", 2025)).isEmpty())
    }

    /** HostHealApkTest.castleBadConfigSuffixRetriesBuiltInSuffix (row 144): a typo in the served suffix, the answer made with the shipped one. */
    @Test fun `a bad served key suffix falls back to the shipped suffix`() {
        val api = Api(mirai)
        val out = run(api, "Mirai", 2025, config = mapOf("keySuffix" to JsonPrimitive("X!BgJB")))
        println("PORT castle badsuffix out=$out kws=${api.keywords()}")
        assertTrue("search reached", api.paths.any { "searchByKeyword" in it })
        assertTrue("decrypt retried with the shipped suffix: $out", rows(out).isNotEmpty())
    }

    @Test fun `every video call failed is a failure, not an empty`() {
        val api = Api(mirai, videoDown = true)
        val out = run(api, "Mirai", 2025)
        println("PORT castle videodown out=$out")
        assertTrue("$out", out is EngineResult.Failed)
    }

    // ---- Other names and film identity (OtherNamesTest, FilmIdentityTest, review item 1) ---------------

    private val ramayanaRows = listOf(
        Triple("1001", "Ramayana: The Epic", 2026), Triple("1002", "Ramayana: Rise of a Legend", 2026),
        Triple("1003", "Legends of the Ramayana with Amish", 2025), Triple("1004", "Ramayana: The Legend of Prince Rama", 1993),
        Triple("1005", "Intinti Ramayanam", 2023))
    private val ramayanaNames = TmdbNames("Ramayana: Rise of a Legend", listOf("Ramayana: Part One", "Namit Malhotra's Ramayana", "Namit Malhotra's Ramayana: Rise of a Legend"))

    @Test fun `Ramayana finds the row by TMDB's other title`() {
        val api = Api({ ramayanaRows })
        val out = run(api, "Ramayana", 2026, names = ramayanaNames)
        println("PORT castle ramayana out=${rows(out).map { it.url }} kws=${api.keywords()} videos=${api.videos()}")
        assertEquals(listOf("getVideo2:1002"), api.videos().distinct())
        assertTrue(rows(out).isNotEmpty() && rows(out).all { "/1002/" in it.url })
    }

    @Test fun `Ramayana without the TMDB names stays rejected`() {
        val api = Api({ ramayanaRows })
        val out = run(api, "Ramayana", 2026, names = null)
        assertTrue("$out", rows(out).isEmpty()); assertTrue(api.videos().isEmpty())
        val same = Api({ ramayanaRows })
        val out2 = run(same, "Ramayana", 2026, names = TmdbNames("Ramayana", emptyList()))
        assertTrue("'Ramayana: The Epic' never answers for 'Ramayana': $out2", rows(out2).isEmpty()); assertTrue(same.videos().isEmpty())
    }

    @Test fun `a failed other-name search with no match is a failure, not an empty`() {
        val api = Api({ emptyList() }, searchDown = { it.startsWith("Ramayana: Part") || it.startsWith("Namit") || it.startsWith("Ramayana Part") })
        val out = run(api, "Ramayana", 2026, names = TmdbNames("Ramayana", listOf("Ramayana: Part One", "Namit Malhotra's Ramayana")))
        println("PORT castle othername-down out=$out kws=${api.keywords()}")
        assertTrue("other names asked: ${api.keywords()}", api.keywords().size > 1)
        assertTrue("$out", out is EngineResult.Failed)
    }

    private val vijay = """{"code":200,"data":{"countries":["India"],"firstLanguage":"Tamil","episodes":[{"id":"b","duration":9688,"tracks":[{"languageId":"2","languageName":"Telugu","isDefault":true}]}]}}"""
    private val animated = """{"code":200,"data":{"countries":["Australia","United States"],"episodes":[{"id":"a","duration":6407,"tracks":[{"languageId":"1","languageName":"English","isDefault":true}]}]}}"""
    private val leoWant = FilmIdentity.Want(runtimeMin = 163, countries = listOf("India"), originalLang = "ta")
    private val twoLeos = { _: String -> listOf(Triple("2002", "Leo", 2023), Triple("2001", "Leo", 2023)) }

    @Test fun `of two Leos the one whose facts match TMDB wins`() {
        val api = Api(twoLeos, details = mapOf("2001" to vijay, "2002" to animated))
        val out = run(api, "Leo", 2023, want = leoWant, id = 1075794)
        println("PORT castle leo out=${rows(out).map { it.url }} videos=${api.videos()}")
        assertEquals(listOf("getVideo2:2001"), api.videos().distinct())
        assertTrue(rows(out).isNotEmpty() && rows(out).all { "/2001/" in it.url })
    }

    @Test fun `a Leo whose details fail cannot win and the animated Leo is never taken`() {
        val api = Api(twoLeos, details = mapOf("2002" to animated), detailsDown = setOf("2001"))
        val out = run(api, "Leo", 2023, want = leoWant, id = 1075794)
        println("PORT castle leo-detailsdown out=$out videos=${api.videos()}")
        assertTrue("never the animated row: ${api.videos()}", api.videos().none { it == "getVideo2:2002" })
        assertTrue("no rows: $out", rows(out).isEmpty())
        assertTrue("a failure, counted: $out", out is EngineResult.Failed)
    }

    // ---- Track labels (V165LangTest.castleApiLabelsDropNonLanguageWords) ----------------------------------

    @Test fun `castle track labels drop non-language words`() {
        val tracks = listOf("Hindi", "Ost", "Telugu", "OST").mapIndexed { i, n -> """{"languageId":"$i","languageName":"$n","isDefault":${i == 0}}""" }
        val api = Api(mirai, details = mapOf("1" to """{"code":200,"data":{"episodes":[{"id":"e","duration":0,"tracks":[${tracks.joinToString(",")}]}]}}"""))
        val r = rows(run(api, "Mirai", 2025))
        println("PORT castle labels ${r.map { it.languages to it.audio.map { a -> a.language } }} paths=${api.paths.filter { it.startsWith("body:") || "/movie?" in it }}")
        assertTrue(r.isNotEmpty())
        // Catalogue rows name their language item in the audio track name (CatalogueRun step 5).
        assertEquals(setOf("Hindi", "Telugu"), r.flatMap { it.audio.mapNotNull { a -> a.name } }.toSet())
        assertTrue("no Ost label: ${r.map { it.label }}", r.none { "ost" in it.label.lowercase() })
    }
}
