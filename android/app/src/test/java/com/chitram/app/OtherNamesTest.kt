package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.CastleResolver
import com.chitram.app.resolve.FilmIdentity
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.OneTouchTvResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.TitleMatch
import com.chitram.app.resolve.TmdbClient
import com.chitram.app.resolve.TmdbNames
import com.chitram.app.resolve.TmdbNamesLookup
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The film's other names on the phone, as on the server (2026-12-26, phone audit F5).
 * Movie 656908: the catalog title is Cinemeta's "Ramayana"; TMDB's title, the server's
 * main title, is "Ramayana: Rise of a Legend". The phone searched "Ramayana" only and
 * rejected Castle's and OneTouchTV's "Ramayana: Rise of a Legend" rows.
 * The cases in test/fixtures/other-names/cases.json are the server's own answers
 * (utils/titleMatch.js otherNames, providers/castletv.js matchByOtherNames).
 */
class OtherNamesTest {
    private val fixture: JsonObject = Json.parseToJsonElement(
        listOf(File("../../test/fixtures/other-names/cases.json"), File("../test/fixtures/other-names/cases.json"))
            .first { it.exists() }.readText()
    ) as JsonObject

    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
    private fun strings(a: JsonArray?) = a.orEmpty().map { (it as JsonPrimitive).content }

    @Test fun serverOtherNamesGiveTheSameNamesOnThePhone() {
        val cases = fixture["otherNames"] as JsonArray
        assertTrue(cases.size >= 8)
        for (el in cases) {
            val c = el as JsonObject
            assertEquals(c.str("name"), strings(c["expect"] as JsonArray), TitleMatch.otherNames(c["tmdb"] as? JsonObject))
        }
    }

    @Test fun serverOtherNameMatchesGiveTheSameRowsOnThePhone() = runBlocking {
        val cases = fixture["exact"] as JsonArray
        assertTrue(cases.size >= 12)
        for (el in cases) {
            val c = el as JsonObject
            val rows = (c["rows"] as JsonArray).map { r ->
                val o = r as JsonObject
                CastleResolver.Row(o.str("id")!!, o.str("title")!!, CastleResolver.publishYear(o.str("publishTime")))
            }
            val year = (c["year"] as? JsonPrimitive)?.intOrNull
            val hit = CastleResolver.matchByOtherNames(strings(c["names"] as JsonArray), year) { rows }
            val expect = c["expect"] as? JsonObject
            val name = c.str("name")
            if (expect == null) assertNull(name, hit)
            else {
                assertEquals(name, expect.str("name"), hit?.first)
                assertEquals(name, strings(expect["ids"] as JsonArray), hit?.second?.map { it.id })
            }
        }
    }

    @Test fun aFailedOtherNameSearchWithNoMatchIsAFailureNotAnEmpty() {
        val r = runCatching { runBlocking { CastleResolver.matchByOtherNames(listOf("Some Long Name"), 2026) { throw java.io.IOException("down") } } }
        assertTrue(r.toString(), r.exceptionOrNull() is java.io.IOException)
    }

    // ---- CastleResolver against a stub Castle API ----------------------------------

    private val api = MockWebServer()
    private val base = api.url("").toString().trimEnd('/')
    @After fun stop() = api.shutdown()

    private val sec = Base64.getEncoder().encodeToString("k3yBytesForTest".toByteArray())
    private fun encrypt(plain: String): String {
        val key = (Base64.getDecoder().decode(sec) + CastleResolver.KEY_SUFFIX.toByteArray()).copyOf(16)
        val c = Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(key))
        return Base64.getEncoder().encodeToString(c.doFinal(plain.toByteArray()))
    }
    private fun answer(plain: String) = MockResponse().setBody("""{"data":"${encrypt(plain)}"}""")
    private fun at(y: Int) = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply { clear(); set(y, 5, 1) }.timeInMillis

    /** Castle: [search] maps a keyword to rows (id, title, year); [details] maps an id to its details body. */
    private fun castle(paths: MutableList<String>, search: (String) -> List<Triple<String, String, Int>>, details: Map<String, String>) {
        api.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path!!
                paths += p
                return when {
                    p.startsWith("/v0.1/system/getSecurityKey") -> MockResponse().setBody("""{"code":200,"data":"$sec"}""")
                    p.contains("/movie/searchByKeyword") -> {
                        val body = request.body.readUtf8()
                        val kw = Regex("\"keyword\":\"([^\"]*)\"").find(body)?.groupValues?.get(1)
                            ?: java.net.URLDecoder.decode(Regex("keyword=([^&]*)").find(p)?.groupValues?.get(1) ?: "", "UTF-8")
                        paths += "kw:$kw"
                        val rows = search(kw).joinToString(",") { (id, t, y) -> """{"id":"$id","title":"$t","publishTime":${at(y)}}""" }
                        answer("""{"code":200,"data":{"rows":[$rows]}}""")
                    }
                    p.contains("/movie/getVideo2") -> {
                        val id = Regex("\"movieId\":\"(\\d+)\"").find(request.body.readUtf8())!!.groupValues[1]
                        answer("""{"code":200,"data":{"videos":[{"url":"https://cdn.example/$id/index.m3u8","resolution":3,"resolutionDescription":"1080p"}]}}""")
                    }
                    p.contains("/movie?") -> {
                        val id = Regex("movieId=(\\d+)").find(p)!!.groupValues[1]
                        answer(details[id] ?: """{"code":200,"data":{"episodes":[{"id":"e$id","duration":0,"tracks":[{"languageId":"1","languageName":"Hindi","isDefault":true}]}]}}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    /** The phone's Castle list for "Ramayana", 2026-12-26 21:54:35 (log1.txt), with years. */
    private val ramayanaRows = listOf(
        Triple("1001", "Ramayana: The Epic", 2026),
        Triple("1002", "Ramayana: Rise of a Legend", 2026),
        Triple("1003", "Legends of the Ramayana with Amish", 2025),
        Triple("1004", "Ramayana: The Legend of Prince Rama", 1993),
        Triple("1005", "Intinti Ramayanam", 2023),
    )
    private val ramayanaNames = TmdbNames("Ramayana: Rise of a Legend", listOf("Ramayana: Part One", "Namit Malhotra's Ramayana", "Namit Malhotra's Ramayana: Rise of a Legend"))

    @Test fun ramayanaOnCastleFindsTheRowByTheTmdbTitle() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        castle(paths, { ramayanaRows }, emptyMap())
        val r = CastleResolver(OkHttpClient(), base).resolve("movie", "Ramayana", 2026, 0, 0, "Telugu", names = { ramayanaNames })!!
        assertTrue(r.url, r.url.contains("/1002/"))
        // The rows already in hand name the TMDB title: it is not searched again.
        assertTrue(paths.toString(), paths.none { it.startsWith("kw:Ramayana: Rise") || it.startsWith("kw:Ramayana Rise") })
    }

    @Test fun ramayanaWithoutTheTmdbNamesStaysRejectedAsBefore() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        castle(paths, { ramayanaRows }, emptyMap())
        assertNull(CastleResolver(OkHttpClient(), base).resolve("movie", "Ramayana", 2026, 0, 0, "Telugu"))
        // "Ramayana: The Epic" never answers for "Ramayana" either way.
        assertNull(CastleResolver(OkHttpClient(), base).resolve("movie", "Ramayana", 2026, 0, 0, "Telugu", names = { TmdbNames("Ramayana", emptyList()) }))
    }

    @Test fun theTmdbTitleIsSearchedWhenTheCatalogTitleFindsNothing() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        castle(paths, { kw -> if (kw.startsWith("Ramayana: Rise") || kw.startsWith("Ramayana Rise")) listOf(Triple("1002", "Ramayana: Rise of a Legend", 2026)) else emptyList() }, emptyMap())
        val r = CastleResolver(OkHttpClient(), base).resolve("movie", "Ramayana", 2026, 0, 0, "Telugu", names = { ramayanaNames })!!
        assertTrue(r.url, r.url.contains("/1002/"))
    }

    // Leo 949229 facts (FilmIdentityTest): Vijay's 9688 s, Tamil, India; Netflix's animated 6407 s, English.
    private val vijay = """{"code":200,"data":{"countries":["India"],"firstLanguage":"Tamil","episodes":[{"id":"b","duration":9688,"tracks":[{"languageId":"2","languageName":"Telugu","isDefault":true}]}]}}"""
    private val animated = """{"code":200,"data":{"countries":["Australia","United States"],"episodes":[{"id":"a","duration":6407,"tracks":[{"languageId":"1","languageName":"English","isDefault":true}]}]}}"""
    private val leoWant = FilmIdentity.Want(runtimeMin = 163, countries = listOf("India"), originalLang = "ta")
    private val leoNames = TmdbNames("Leo", listOf("Leo: Bloody Sweet"))
    private fun leoSearch(kw: String) = when {
        kw.startsWith("Leo: Bloody Sweet") || kw.startsWith("Leo Bloody Sweet") -> listOf(Triple("2001", "Leo: Bloody Sweet", 2023))
        else -> listOf(Triple("2009", "Good Luck to You, Leo Grande", 2022))
    }

    @Test fun anOtherNameRowWithRuntimeEvidenceIsTaken() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        castle(paths, ::leoSearch, mapOf("2001" to vijay))
        val r = CastleResolver(OkHttpClient(), base).resolve("movie", "Leo", 2023, 0, 0, "Telugu", emptyList(), leoWant, names = { leoNames })!!
        assertTrue(r.url, r.url.contains("/2001/"))
    }

    @Test fun anOtherNameRowOfAnotherFilmIsRejected() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        castle(paths, ::leoSearch, mapOf("2001" to animated))
        assertNull(CastleResolver(OkHttpClient(), base).resolve("movie", "Leo", 2023, 0, 0, "Telugu", emptyList(), leoWant, names = { leoNames }))
        assertTrue(paths.toString(), paths.none { it.contains("getVideo2") })
    }

    @Test fun anOtherNameRowWithoutTmdbFactsIsRejected() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        castle(paths, ::leoSearch, mapOf("2001" to vijay))
        assertNull(CastleResolver(OkHttpClient(), base).resolve("movie", "Leo", 2023, 0, 0, "Telugu", names = { leoNames }))
    }

    @Test fun seriesNeverAskOtherNames() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        castle(paths, ::leoSearch, mapOf("2001" to vijay))
        assertNull(CastleResolver(OkHttpClient(), base).resolve("tv", "Leo", 2023, 1, 1, "Telugu", emptyList(), leoWant, names = { leoNames }))
        assertTrue(paths.toString(), paths.none { it.startsWith("kw:Leo: Bloody") })
    }

    // ---- OneTouchTV through OnDeviceResolver ---------------------------------------

    private fun enc(json: String) = MockResponse().setBody(OneTouchTvResolver.encrypt("""{"result":$json}"""))
    private val riseSearch = """[{"id":"9-ramayana-rise-of-a-legend-2026","title":"Ramayana: Rise of a Legend (2026)","type":"movie","year":"2026"},
        {"id":"8-ramayana-the-epic-2010","title":"Ramayana: The Epic (2010)","type":"movie","year":"2010"}]"""

    private fun oneTouch(paths: MutableList<String>) {
        api.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path!!
                paths += p
                return when {
                    p.startsWith("/vod/search?keyword=") -> enc(riseSearch)
                    p == "/vod/9-ramayana-rise-of-a-legend-2026/detail" -> enc("""{"title":"Ramayana: Rise of a Legend (2026)","episodes":[{"episode":"1","playId":"1"}]}""")
                    p == "/vod/9-ramayana-rise-of-a-legend-2026/episode/1" -> enc("""{"sources":[{"type":"hls","quality":"1080p","url":"https://cdn.example/rise/master.m3u8"}]}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    private fun od(names: TmdbNames?, asked: MutableList<String> = mutableListOf()): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val client = OkHttpClient()
        return OnDeviceResolver(null, ResolveConfigStore(client, "$base/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> Triple("Ramayana", 2026, null) }, imdbFor = { _, _ -> null },
            onetouch = OneTouchTvResolver(OkHttpClient(), base = base), namesFor = { t, i -> asked += "$t:$i"; names })
    }

    @Test fun ramayanaOnOneTouchFindsTheRowByTheTmdbTitle() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        oneTouch(paths)
        val asked = mutableListOf<String>()
        val rows = od(ramayanaNames, asked).resolveAll(OnDeviceResolver.ONETOUCH, "movie", 656908, 0, 0, CodecSupport { _, _ -> null })
        assertEquals(listOf("https://cdn.example/rise/master.m3u8"), rows.map { it.url })
        assertEquals(listOf("movie:656908"), asked)
    }

    @Test fun oneTouchAsksNoNamesWhenTheCatalogTitleMatches() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        oneTouch(paths)
        val asked = mutableListOf<String>()
        val kv = MemoryKeyValue()
        val client = OkHttpClient()
        val rows = OnDeviceResolver(null, ResolveConfigStore(client, "$base/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> Triple("Ramayana: Rise of a Legend", 2026, null) }, imdbFor = { _, _ -> null },
            onetouch = OneTouchTvResolver(OkHttpClient(), base = base), namesFor = { t, i -> asked += "$t:$i"; ramayanaNames })
            .resolveAll(OnDeviceResolver.ONETOUCH, "movie", 656908, 0, 0, CodecSupport { _, _ -> null })
        assertEquals(1, rows.size)
        assertTrue(asked.toString(), asked.isEmpty())
    }

    @Test fun ramayanaOnOneTouchWithoutNamesStaysEmpty() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        oneTouch(paths)
        val rows = od(null).resolveAll(OnDeviceResolver.ONETOUCH, "movie", 656908, 0, 0, CodecSupport { _, _ -> null })
        assertTrue(rows.toString(), rows.isEmpty())
    }

    // ---- TMDB names: one cached request per title ------------------------------------

    @Test fun tmdbNamesAreAskedOncePerTitleAndAFailureIsNotKept() = runBlocking {
        val tmdbRaw = (fixture["otherNames"] as JsonArray).map { it as JsonObject }.first { it.str("name")!!.startsWith("Ramayana") }["tmdb"].toString()
        val paths = CopyOnWriteArrayList<String>()
        var fail = true
        api.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                paths += request.path!!
                return if (fail) MockResponse().setResponseCode(500) else MockResponse().setBody(tmdbRaw)
            }
        }
        val l = TmdbNamesLookup(TmdbClient(OkHttpClient(), base = base, directDns = null), key = { "k3y" })
        assertNull(l.lookup("movie", 656908))
        fail = false
        assertEquals(ramayanaNames, l.lookup("movie", 656908))
        assertEquals(ramayanaNames, l.lookup("movie", 656908))
        assertEquals(paths.toString(), 2, paths.size)
        assertEquals("/3/movie/656908?append_to_response=alternative_titles&api_key=k3y", paths.last())
        // No key: no request, no names.
        assertNull(TmdbNamesLookup(TmdbClient(OkHttpClient(), base = base, directDns = null), key = { null }).lookup("movie", 1))
        assertEquals(2, paths.size)
    }
}
