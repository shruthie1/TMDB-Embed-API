package com.chitram.app

import com.chitram.app.player.PlayPolicy
import com.chitram.app.resolve.CastleResolver
import com.chitram.app.resolve.FilmIdentity
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.TitleMatch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Two films of one name (Leo 2023: Vijay's, TMDB 949229, 163 min; Netflix's
 * animated one, 102 min). Castle lists both as "Leo" 2023 and the animated row
 * came first; the phone played its 106 min copy. The cases in
 * test/fixtures/same-title/castle-candidates.json are the server's own answers
 * (lib/media/filmIdentity.js); this runs them through resolve/FilmIdentity.kt.
 */
class FilmIdentityTest {
    private val fixture: JsonObject = Json.parseToJsonElement(
        listOf(File("../../test/fixtures/same-title/castle-candidates.json"), File("../test/fixtures/same-title/castle-candidates.json"))
            .first { it.exists() }.readText()
    ) as JsonObject

    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
    private fun JsonObject.dbl(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.doubleOrNull
    private fun JsonObject.strings(k: String) = (this[k] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

    /** TMDB details (server `want`) and the server `info.namesakes` as the APK's Want. */
    private fun want(c: JsonObject): FilmIdentity.Want {
        val w = c["want"] as JsonObject
        val countries = (w["production_countries"] as? JsonArray).orEmpty().mapNotNull { (it as JsonObject).str("name") }
        val names = (c["namesakes"] as? JsonArray)?.map { (it as JsonObject).dbl("runtimeSec") }
        return FilmIdentity.Want((w["runtime"] as? JsonPrimitive)?.intOrNull, countries, w.str("original_language"), names)
    }

    @Test fun serverPickCasesGiveTheSameAnswerOnThePhone() {
        val cases = fixture["pick"] as JsonArray
        assertTrue(cases.size >= 8)
        for (el in cases) {
            val c = el as JsonObject
            val name = c.str("name")
            val cands = (c["candidates"] as JsonArray).map { (it as JsonObject).let { o -> FilmIdentity.Candidate(o.dbl("durationSec"), o.strings("countries"), o.str("language")) } }
            val got = FilmIdentity.pick(cands, want(c))
            val expect = c["expect"] as JsonObject
            assertEquals(name, expect.dbl("best")!!.toInt(), got.best)
            assertEquals(name, (expect["tie"] as JsonPrimitive).booleanOrNull, got.tie)
            assertEquals(name, (expect["scores"] as JsonArray).map { (it as JsonPrimitive).intOrNull }, got.scores.map { it.score })
            assertEquals(name, (expect["why"] as JsonArray).map { w -> (w as JsonArray).map { (it as JsonPrimitive).content } }, got.scores.map { it.why })
        }
    }

    private fun JsonObject.longs(k: String): List<Long>? = (this[k] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.toLongOrNull() }
    private fun namesakes(c: JsonObject) = (c["namesakes"] as JsonArray).map { (it as JsonObject).let { n -> FilmIdentity.Namesake(n.dbl("runtimeSec"), n.str("language"), n.longs("directors")) } }

    /** Fixture `catalogueLanguage`: Castle's language is a namesake's, proven another film (Kalki 610096). */
    @Test fun serverCatalogueLanguageCasesGiveTheSameAnswerOnThePhone() {
        val sec = fixture["catalogueLanguage"] as JsonObject
        val cases = sec["cases"] as JsonArray
        assertTrue(cases.size >= 14)
        for (el in cases) {
            val c = el as JsonObject
            assertEquals(c.str("name"), (c["expect"] as JsonPrimitive).booleanOrNull,
                FilmIdentity.namesakeLanguage(c.str("catalogueLanguage"), c.str("ours"), namesakes(c), c.dbl("ourRuntimeSec"), c.longs("ourDirectors")))
        }
        val picks = sec["pick"] as JsonArray
        assertTrue(picks.size >= 2)
        for (el in picks) {
            val c = el as JsonObject
            val cands = (c["candidates"] as JsonArray).map { (it as JsonObject).let { o -> FilmIdentity.Candidate(o.dbl("durationSec"), o.strings("countries"), o.str("language")) } }
            val got = FilmIdentity.pick(cands, want(c).copy(namesakes = namesakes(c), directors = c.longs("ourDirectors")))
            val expect = c["expect"] as JsonObject
            assertEquals(c.str("name"), expect.dbl("best")!!.toInt(), got.best)
            assertEquals(c.str("name"), (expect["scores"] as JsonArray).map { (it as JsonPrimitive).intOrNull }, got.scores.map { it.score })
            assertEquals(c.str("name"), (expect["why"] as JsonArray).map { w -> (w as JsonArray).map { (it as JsonPrimitive).content } }, got.scores.map { it.why })
        }
        val twins = sec["twin"] as JsonArray
        assertTrue(twins.size >= 5)
        for (el in twins) {
            val c = el as JsonObject
            val n = (c["namesake"] as JsonObject).let { FilmIdentity.Namesake(it.dbl("runtimeSec"), null, it.longs("directors")) }
            assertEquals(c.str("name"), (c["expect"] as JsonPrimitive).booleanOrNull, FilmIdentity.twinEntry(n, c.dbl("ourRuntimeSec"), c.longs("ourDirectors")))
        }
    }

    /** On the phone no namesake languages are known: the Malayalam row scores as today (no -3, no +1). */
    @Test fun withoutNamesakeLanguagesThePhoneScoresAsBefore() {
        val want = FilmIdentity.Want(142, listOf("India"), "te")
        assertEquals(listOf("runtime", "country"), FilmIdentity.score(FilmIdentity.Candidate(7987.0, listOf("India"), "Malayalam"), want).why)
    }

    @Test fun serverLengthCasesGiveTheSameVerdictOnThePhone() {
        for (el in fixture["length"] as JsonArray) {
            val c = el as JsonObject
            val namesakes = (c["namesakes"] as JsonArray).map { (it as JsonObject).dbl("runtimeSec") }
            val got = FilmIdentity.lengthVerdict(c.dbl("durationSec"), namesakes.isNotEmpty(), c.dbl("runtimeSec"), namesakes)
            val expect = c.str("expect")
            assertEquals(c.str("name"), expect, got?.name?.lowercase())
        }
        val k = fixture["constants"] as JsonObject
        assertEquals(k.dbl("LENGTH_RATIO")!!, FilmIdentity.LENGTH_RATIO, 0.0)
        assertEquals(k.dbl("TOL_RATIO")!!, FilmIdentity.TOL_RATIO, 0.0)
        assertEquals(k.dbl("TOL_MIN_SEC")!!, FilmIdentity.TOL_MIN_SEC, 0.0)
        assertEquals(PlayPolicy.RUNTIME_MIN_RATIO, FilmIdentity.LENGTH_RATIO, 0.0)
    }

    // ---- title match: every same-named row, not the first -------------------------

    private data class R(val id: String, val title: String, val year: Int?)
    private val leoRows = listOf(R("7223864306456576", "Leo", 2023), R("7119084510617600", "Leo", 2023), R("5744178005588992", "Good Luck to You, Leo Grande", 2022))

    @Test fun findAllReturnsBothLeosAndFindStaysTheFirst() {
        val all = TitleMatch.findAll(leoRows, "Leo", emptyList(), 2023, { it.year }) { it.title }
        assertEquals(listOf("7223864306456576", "7119084510617600"), all.map { it.id })
        assertSame(all.first(), TitleMatch.find(leoRows, "Leo", emptyList(), 2023, { it.year }) { it.title })
        // Exact year first: a remake a year later is not a candidate (Jersey 2019 vs 2022).
        val jersey = listOf(R("a", "Jersey", 2022), R("b", "Jersey", 2019))
        assertEquals(listOf("b"), TitleMatch.findAll(jersey, "Jersey", emptyList(), 2019, { it.year }) { it.title }.map { it.id })
        assertTrue(TitleMatch.findAll(leoRows, "Mirai", emptyList(), 2025, { it.year }) { it.title }.isEmpty())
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

    /** Castle 2026-12-24: two "Leo" 2023 rows, the animated one first (test/castletvSameTitle.test.js). */
    private fun leoCastle(paths: MutableList<String>, vijayDetailsFail: Boolean = false) {
        val search = """{"code":200,"data":{"rows":[
            {"id":"7223864306456576","title":"Leo","publishTime":1700560800000,"countries":["Australia","United States"]},
            {"id":"7119084510617600","title":"Leo","publishTime":1697644800000,"countries":["India"]},
            {"id":"5744178005588992","title":"Good Luck to You, Leo Grande","publishTime":1655424000000}]}}"""
        val details = mapOf(
            "7223864306456576" to """{"code":200,"data":{"countries":["Australia","United States"],"episodes":[{"id":"a","duration":6407,"tracks":[{"languageId":"1","languageName":"English","isDefault":true}]}]}}""",
            "7119084510617600" to """{"code":200,"data":{"countries":["India"],"firstLanguage":"Tamil","episodes":[{"id":"b","duration":9688,"tracks":[{"languageId":"2","languageName":"Telugu","isDefault":true}]}]}}""",
        )
        api.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path!!
                paths += p
                return when {
                    p.startsWith("/v0.1/system/getSecurityKey") -> MockResponse().setBody("""{"code":200,"data":"$sec"}""")
                    p.contains("/movie/searchByKeyword") -> answer(search)
                    p.contains("/movie/getVideo2") -> {
                        val body = request.body.readUtf8()
                        val id = Regex("\"movieId\":\"(\\d+)\"").find(body)!!.groupValues[1]
                        answer("""{"code":200,"data":{"videos":[{"url":"https://cdn.example/$id/index.m3u8","resolution":3,"resolutionDescription":"1080p"}]}}""")
                    }
                    p.contains("/movie?") -> {
                        val id = Regex("movieId=(\\d+)").find(p)!!.groupValues[1]
                        if (vijayDetailsFail && id == "7119084510617600") MockResponse().setResponseCode(500) else answer(details[id] ?: """{"code":200,"data":{}}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    private val leoWant = FilmIdentity.Want(runtimeMin = 163, countries = listOf("India"), originalLang = "ta")

    @Test fun castleOnThePhonePicksVijaysLeoWithoutTheCatalogueLength() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        leoCastle(paths)
        val r = CastleResolver(OkHttpClient(), base).resolve("movie", "Leo", 2023, 0, 0, "Telugu", listOf("லியோ"), leoWant)!!
        assertTrue(r.url, r.url.contains("/7119084510617600/"))
        // Catalogue 9688 s scores the pick only: the real Telugu file runs 8126 s.
        assertNull(r.durationSec)
        // One details read per candidate, the picked one reused: no third details call.
        val detailCalls = paths.filter { it.contains("/movie?") }
        assertEquals(paths.toString(), 2, detailCalls.size)
        assertEquals(setOf("7223864306456576", "7119084510617600"), detailCalls.map { Regex("movieId=(\\d+)").find(it)!!.groupValues[1] }.toSet())
        assertTrue(paths.filter { it.contains("getVideo2") }.isNotEmpty())
        val src = OnDeviceResolver.toSource(r, com.chitram.app.data.CodecSupport { _, _ -> true })
        assertNull(src.durationSec)
    }

    @Test fun withoutTmdbFactsTheFirstMatchStandsAsBefore() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        leoCastle(paths)
        val r = CastleResolver(OkHttpClient(), base).resolve("movie", "Leo", 2023, 0, 0, "Telugu")!!
        assertTrue(r.url, r.url.contains("/7223864306456576/"))
        assertEquals(1, paths.count { it.contains("/movie?") })
        assertNull(r.durationSec)
    }

    @Test fun aCandidateWhoseDetailsFailCannotWinOnNoEvidence() = runBlocking {
        val paths = CopyOnWriteArrayList<String>()
        leoCastle(paths, vijayDetailsFail = true)
        // Vijay's details fail: only its search-row country is known (India +1), the
        // animated row scores short -1 and other-country -1. Vijay's row still wins; its
        // details are asked again for the episode.
        val r = runCatching { CastleResolver(OkHttpClient(), base).resolve("movie", "Leo", 2023, 0, 0, "Telugu", emptyList(), leoWant) }
        // That second read fails too: a chain failure (counted by the breaker), never the animated film.
        assertTrue(r.toString(), r.isFailure)
        assertTrue(paths.toString(), paths.none { it.contains("getVideo2") })
    }

    @Test fun aNamesakeWithUnknownRuntimeIsNoEvidence() {
        // The phone knows no namesake runtime: a short phone row is a possible cut, never suspect.
        assertEquals(FilmIdentity.Verdict.CUT, FilmIdentity.lengthVerdict(6407.0, true, 9780.0, listOf(null)))
        assertEquals(FilmIdentity.Verdict.SUSPECT, FilmIdentity.lengthVerdict(6407.0, true, 9780.0, listOf(6120.0)))
        assertNull(FilmIdentity.lengthVerdict(8125.8, true, 9780.0, listOf(6120.0)))
    }

    @Test fun mpdLengthIsReadFromTheAnswerItAlreadyHas() {
        assertEquals(9688.5, MultiMoviesResolver.isoSeconds("PT2H41M28.5S")!!, 1e-9)
        assertEquals(86400.0 + 60, MultiMoviesResolver.isoSeconds("P1DT1M")!!, 1e-9)
        assertNull(MultiMoviesResolver.isoSeconds("2:41:28"))
        assertNull(MultiMoviesResolver.isoSeconds(null))
        val mpd = """<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1H46M47.4S">
            <Period><AdaptationSet mimeType="video/mp4"><Representation id="v" height="1080" bandwidth="1" codecs="avc1.640028"/></AdaptationSet>
            <AdaptationSet mimeType="audio/mp4" lang="tel"><Representation id="a" bandwidth="1" codecs="mp4a.40.2"/></AdaptationSet></Period></MPD>"""
        assertEquals(6407.4, MultiMoviesResolver.mpdInfo(mpd).durationSec!!, 1e-9)
    }
}
