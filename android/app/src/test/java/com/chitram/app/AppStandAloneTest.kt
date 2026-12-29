package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Title
import com.chitram.app.data.TitleFull
import com.chitram.app.engine.EngineRecords
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfig
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.TitleLookup
import com.chitram.app.resolve.TmdbClient
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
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
import java.io.File
import java.net.ConnectException
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Owner rule 2026-12-29: once the app has provider settings (fetched or shipped), finding streams
 * needs none of our hosts (VM, Vercel). Items 1-3 of the app-servers-f brief; item 4 is in
 * AppEngineDeviceTest (moved servers, both our hosts refused).
 */
class AppStandAloneTest {
    /** Obviously fake v3-shaped keys (32 hex characters) for tests only. Not real keys. */
    private val buildKey = "a".repeat(32)
    private val servedKey = "b".repeat(32)
    private val ourHosts = setOf(java.net.URI(Api.VM).host, java.net.URI(Api.BASE).host)

    private fun repo(path: String) = listOf(File("../$path"), File("../../$path")).first { it.exists() }
    private val records: JsonObject = Json.parseToJsonElement(repo("lib/providers/records.json").readText()).jsonObject
    private val configVersion = records.getValue("configVersion").jsonPrimitive.content.toInt()
    private val webCopy: JsonObject = Json.parseToJsonElement(repo("web/public/resolve-config.json").readText()).jsonObject

    // The store these tests serve also sets the provider records and ordering for the whole JVM: reset both,
    // or a server turned off here drops its rows from a later test (OrderedOnceTest saw 59 of 60 rows).
    @After fun clear() { EngineRecords.use(null); servedStateReset() }

    private val refused = OkHttpClient.Builder().addInterceptor { throw ConnectException("refused") }.build()

    private fun downStore(kv: MemoryKeyValue = MemoryKeyValue(), built: String = buildKey, now: () -> Long = System::currentTimeMillis) = ResolveConfigStore(
        refused, Api.VM + ResolveConfigStore.PATH, kv, remoteUrl = Api.BASE + ResolveConfigStore.REMOTE_PATH, builtTmdb = built, now = now,
    )

    private fun servingStore(doc: JsonObject, kv: MemoryKeyValue = MemoryKeyValue(), built: String = buildKey, now: () -> Long = System::currentTimeMillis) = ResolveConfigStore(
        OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("ok").code(200)
                .body(doc.toString().toResponseBody("application/json".toMediaType())).build()
        }.build(),
        Api.VM + ResolveConfigStore.PATH, kv, builtTmdb = built, now = now,
    )

    private fun docWith(version: Int, key: String? = null, providers: List<JsonObject>? = null) = JsonObject(
        webCopy + ("version" to JsonPrimitive(version)) +
            (if (key != null) mapOf("tmdb" to JsonObject(mapOf("apiKey" to JsonPrimitive(key)))) else emptyMap()) +
            (if (providers != null) mapOf("providers" to JsonArray(providers)) else emptyMap()),
    )

    // ---- Item 1: the TMDB key on a first start with both our hosts down --------------------------

    @Test fun item1FirstStartBothHostsDownUsesTheBuildKey() = runBlocking {
        val store = downStore()
        assertEquals("nothing fetched yet", buildKey, store.current().tmdb.apiKey)
        store.refresh()
        assertEquals("after a failed fetch", buildKey, store.current().tmdb.apiKey)
        assertEquals("get() with both hosts down", buildKey, store.get().tmdb.apiKey)
    }

    @Test fun item1AServedKeyWinsOverTheBuildKeyAndStaysSaved() = runBlocking {
        val kv = MemoryKeyValue()
        servingStore(docWith(configVersion, key = servedKey), kv).refresh()
        assertEquals(servedKey, ResolveConfigStore(refused, Api.VM + ResolveConfigStore.PATH, kv, builtTmdb = buildKey).current().tmdb.apiKey)
        // A later copy without a key (the static copy never has one) keeps the saved served key.
        val s2 = servingStore(docWith(configVersion), kv)
        s2.refresh()
        assertEquals(servedKey, s2.current().tmdb.apiKey)
    }

    @Test fun item1AServedCopyWithoutAKeyAndNothingSavedUsesTheBuildKey() = runBlocking {
        val s = servingStore(docWith(configVersion))
        s.refresh()
        assertEquals(buildKey, s.current().tmdb.apiKey)
    }

    @Test fun item1NoBuildKeyBehavesAsBefore() = runBlocking {
        val s = downStore(built = "")
        s.refresh()
        assertFalse(s.current().tmdb.present)
        assertFalse("an invalid build value is ignored", downStore(built = "not a key").current().tmdb.present)
        // The build field exists; its value is never printed or asserted.
        assertTrue(BuildConfig.TMDB_BUILD_KEY.isEmpty() || ResolveConfig.validTmdbKey(BuildConfig.TMDB_BUILD_KEY))
    }

    @Test fun item1TheBuildKeyIsNeverSaved() = runBlocking {
        val kv = MemoryKeyValue()
        downStore(kv).refresh()
        assertNull("only a served key is saved", kv.get(ResolveConfigStore.KEY_TMDB))
    }

    // ---- Item 2: title facts when our hosts fail ----------------------------------------------

    private val tmdbSeen = CopyOnWriteArrayList<String>()
    private val ourSeen = CopyOnWriteArrayList<String>()
    private var details = """{"id":579974,"title":"RRR","original_title":"రౌద్రం రణం రుధిరం","release_date":"2022-03-24","runtime":187,
        "original_language":"te","production_countries":[{"iso_3166_1":"IN","name":"India"},{"iso_3166_1":"US","name":"United States of America"},{"iso_3166_1":"GB","name":"United Kingdom"}]}"""
    private var searchBody = """{"results":[{"id":1,"name":"Dhootha","first_air_date":"2023-12-01"},{"id":2,"name":"Dhootha","first_air_date":"1999-01-01"}]}"""

    /** Our hosts refuse; TMDB answers [details] and [searchBody]; anything else is refused. */
    private val world = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val u = req.url
        val ok = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
        when {
            u.host in ourHosts -> { ourSeen += u.encodedPath; throw ConnectException("refused") }
            u.host == "api.themoviedb.org" -> {
                tmdbSeen += u.encodedPath + "?" + (u.queryParameterNames - "api_key").sorted().joinToString(",") { "$it=${u.queryParameter(it)}" }
                val body = if (u.encodedPath.startsWith("/3/search/")) searchBody else details
                ok.code(200).body(body.toResponseBody("application/json".toMediaType())).build()
            }
            else -> throw ConnectException("refused ${u.host}")
        }
    }.build()

    private val api = Api(world)
    private fun facts(key: String? = buildKey, server: (suspend (String, Long) -> TitleFull)? = { t, i -> api.titleFull(t, i) }) = TitleLookup(
        server = server, serverCached = { t, i -> api.titleFullCached(t, i) }, search = { q -> api.search(q, emptyList()) },
        tmdb = TmdbClient(world, directDns = null), key = { key },
    )

    @Test fun item2TitleYearAndOriginalTitleComeFromTmdbWhenOurHostsRefuse() = runBlocking {
        val f = facts()
        assertEquals(Triple("RRR", 2022, "రౌద్రం రణం రుధిరం"), f.title("movie", 579974))
        assertTrue("our host was asked first", ourSeen.any { it.startsWith("/api/title/movie/579974/full") })
        assertEquals(1, tmdbSeen.count { it.startsWith("/3/movie/579974") })
    }

    @Test fun item2RuntimeCountriesAndLanguageComeFromTheSameTmdbAnswer() = runBlocking {
        val f = facts()
        f.title("movie", 579974)
        val w = f.want("movie", 579974)!!
        assertEquals(187, w.runtimeMin)
        assertEquals("first two production countries, as /full", listOf("India", "United States of America"), w.countries)
        assertEquals("te", w.originalLang)
        assertEquals("no second TMDB request", 1, tmdbSeen.size)
    }

    @Test fun item2RuntimeOfAnotherTitleAsksTmdbOnceOurHostWasSeenDown() = runBlocking {
        val f = facts()
        assertNull("nothing known, our host not seen down: no request, as before", f.want("movie", 579974))
        assertEquals(0, tmdbSeen.size)
        f.title("movie", 1)
        val w = f.want("movie", 579974)
        assertEquals("our host failed: the engine's runtime comes from TMDB", 187, w?.runtimeMin)
    }

    @Test fun item2UnknownStaysUnknown() = runBlocking {
        details = """{"id":5,"title":"Untold","release_date":"","runtime":0,"production_countries":[]}"""
        val f = facts()
        assertEquals(Triple("Untold", null, null), f.title("movie", 5))
        val w = f.want("movie", 5)!!
        assertNull("runtime 0 is unknown", w.runtimeMin)
        assertEquals(emptyList<String>(), w.countries)
        assertNull(w.originalLang)
        details = """{"id":6,"release_date":"2020-01-01"}"""
        assertNull("no title from TMDB: no title fact", facts().title("movie", 6))
    }

    /** Review rev-app 3: a silent host costs its wait once; for DOWN_MS after that TMDB is asked with no wait on it. */
    @Test fun item2ASilentHostIsNotWaitedOnBeforeEveryTmdbAsk() = runBlocking {
        var asked = 0
        val f = TitleLookup(server = { _, _ -> asked++; kotlinx.coroutines.delay(60_000); error("unreachable") },
            serverCached = null, search = null, tmdb = TmdbClient(world, directDns = null), key = { buildKey }, serverWaitMs = 400)
        assertEquals(Triple("RRR", 2022, "రౌద్రం రణం రుధిరం"), f.title("movie", 579974))
        val t0 = System.nanoTime()
        f.title("movie", 1)
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertEquals("our silent host asked once", 1, asked)
        assertTrue("second title ask waited ${ms}ms on our host", ms < 400)
        assertEquals("TMDB asked for both", 2, tmdbSeen.count { it.startsWith("/3/movie/") })
    }

    @Test fun item2OurServerAnswerWinsAndTmdbIsNotAsked() = runBlocking {
        val f = facts(server = { _, i -> TitleFull(tmdbId = i, title = "R R R", year = 2022) })
        assertEquals(Triple("R R R", 2022, null), f.title("movie", 579974))
        assertEquals(0, tmdbSeen.size)
    }

    @Test fun item2NoKeyNoTmdbRequest() = runBlocking {
        assertNull(facts(key = "").title("movie", 579974))
        assertEquals(0, tmdbSeen.size)
    }

    @Test fun item2OneTouchCrossCheckSearchesTmdbWhenOurSearchRefuses() = runBlocking {
        val f = facts()
        assertEquals("year picks the right series", 1L, f.tmdbId("Dhootha", 2023, series = true))
        assertTrue(ourSeen.any { it.startsWith("/api/search") })
        assertTrue("the server's TMDB search with its year filter: $tmdbSeen", tmdbSeen.any { it.startsWith("/3/search/tv?") && "first_air_date_year=2023" in it && "query=Dhootha" in it })
    }

    @Test fun item2OurSearchAnswerWithNoMatchStaysNull() = runBlocking {
        val f = TitleLookup(server = null, serverCached = null, search = { listOf(Title(9, "movie", "Other")) }, tmdb = TmdbClient(world, directDns = null), key = { buildKey })
        assertNull(f.tmdbId("Dhootha", 2023, series = true))
        assertEquals("our search answered: no TMDB fallback", 0, tmdbSeen.size)
    }

    /** Wiring: the resolver's defaults reach TMDB with the build key when our hosts refuse (OneTouchTV path). */
    @Test fun item2ResolverDefaultsAskTmdbWithTheBuildKeyWhenOurHostsRefuse() = runBlocking {
        val kv = MemoryKeyValue()
        val store = ResolveConfigStore(world, Api.VM + ResolveConfigStore.PATH, kv, remoteUrl = Api.BASE + ResolveConfigStore.REMOTE_PATH, builtTmdb = buildKey)
        store.refresh()
        val od = OnDeviceResolver(api, store, MappleResolver(world, HostBook(kv), kv), VaplayerResolver(world, HostBook(kv)) { null }, { _, _ -> null })
        od.resolveAll("onetouchtv", "movie", 579974, 0, 0, CodecSupport { _, _ -> null }, fresh = true)
        assertTrue("title from TMDB: $tmdbSeen", tmdbSeen.any { it.startsWith("/3/movie/579974") })
    }

    // ---- Item 3: a saved copy older than 7 days, no host answers --------------------------------

    private fun list(doc: JsonObject = webCopy) = doc.getValue("providers").jsonArray.map { it.jsonObject }
    private fun id(o: JsonObject) = o.getValue("id").jsonPrimitive.content
    private val day = 86_400_000L

    @Test fun item3AStaleSavedCopyStaysWhenNoHostAnswers() = runBlocking {
        var clock = 1_800_000_000_000L
        val kv = MemoryKeyValue()
        servingStore(docWith(configVersion + 1, key = servedKey), kv, now = { clock }).refresh()
        clock += 8 * day
        val s = downStore(kv, now = { clock })
        val cfg = s.get()
        assertEquals("the newest copy it has", configVersion + 1, cfg.version)
        assertEquals(ResolveConfigStore.FROM_VM, s.source())
        assertEquals("the served key stays", servedKey, cfg.tmdb.apiKey)
        s.refresh()
        assertEquals(configVersion + 1, s.current().version)
    }

    @Test fun item3AStaleSavedCopyOlderThanTheApkGivesWayToTheShippedRecords() = runBlocking {
        var clock = 1_800_000_000_000L
        val kv = MemoryKeyValue()
        val vidrift = list().first { id(it) == "vidrift" }
        val moved = JsonObject(vidrift + ("source" to JsonObject(vidrift.getValue("source").jsonObject + ("base" to JsonPrimitive("https://old.example")))))
        servingStore(docWith(configVersion - 1, providers = list().filter { id(it) != "vidrift" } + moved), kv, now = { clock }).refresh()
        clock += 8 * day
        EngineRecords.use(null)
        downStore(kv, now = { clock }).get()
        assertEquals("shipped record (newer) wins", vidrift.getValue("source").jsonObject["base"], EngineRecords.device().first { it.id == "vidrift" }.source["base"])
    }

    @Test fun item3AServerTurnedOffInAStaleSavedCopyStaysOff() = runBlocking {
        for (version in listOf(configVersion - 1, configVersion + 1)) {
            var clock = 1_800_000_000_000L
            val kv = MemoryKeyValue()
            val off = list().map { if (id(it) == "vidrift") JsonObject(it + ("state" to JsonPrimitive("off"))) else it }
            servingStore(docWith(version, providers = off), kv, now = { clock }).refresh()
            clock += 8 * day
            EngineRecords.use(null)
            val s = downStore(kv, now = { clock })
            s.get()
            s.refresh()
            assertFalse("v$version: off stays off", "vidrift" in EngineRecords.device().map { it.id })
        }
    }
}
