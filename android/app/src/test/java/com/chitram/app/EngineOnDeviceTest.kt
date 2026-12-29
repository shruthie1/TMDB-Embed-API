package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecords
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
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
import java.util.Base64
import java.util.concurrent.TimeUnit

/**
 * Engine 1 inside OnDeviceResolver: served device records (EngineRecords) run as extra
 * device providers; with none served, names() and every built-in path are unchanged.
 * A skipped, not-listed or wrong-film record counts no breaker failure.
 */
class EngineOnDeviceTest {
    private val cases: Map<String, JsonObject> = listOf(
        File("../test/fixtures/engine-shared/records.json"),
        File("../../test/fixtures/engine-shared/records.json"),
    ).first { it.exists() }.readText().let { Json.parseToJsonElement(it).jsonObject.getValue("cases").jsonArray }
        .associate { it.jsonObject.getValue("name").jsonPrimitive.content to it.jsonObject }
    private val noCodecs = CodecSupport { _, _ -> null }
    private val plain = OkHttpClient.Builder().connectTimeout(1, TimeUnit.SECONDS).readTimeout(2, TimeUnit.SECONDS).build()
    private val requested = mutableListOf<String>()

    @After fun clear() { EngineRecords.use(null) }

    /** A client that answers from the named cases' answers, in list order per url. */
    private fun fakeClient(vararg names: String): OkHttpClient {
        val left = names.flatMap { n -> cases.getValue(n)["answers"]?.jsonArray.orEmpty().map { it.jsonObject } }.toMutableList()
        return OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val url = req.url.toString()
            requested += url
            val i = left.indexOfFirst { it["url"]?.jsonPrimitive?.content == url }
            if (i < 0) throw java.io.IOException("unexpected request $url")
            val a = left.removeAt(i)
            val body = a["bytesBase64"]?.jsonPrimitive?.content?.let { Base64.getDecoder().decode(it) } ?: (a["text"]?.jsonPrimitive?.content ?: "").toByteArray()
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(a.getValue("status").jsonPrimitive.content.toInt()).message("fake")
                .apply { (a["headers"] as? JsonObject)?.forEach { (k, v) -> header(k, v.jsonPrimitive.content) } }
                .body(body.toResponseBody("application/octet-stream".toMediaType())).build()
        }.build()
    }

    private fun record(name: String, resolveOn: String? = null): JsonElement {
        val r = cases.getValue(name).getValue("record").jsonObject
        return if (resolveOn == null) r else JsonObject(r + ("resolveOn" to JsonPrimitive(resolveOn)))
    }

    private fun resolver(engine: JsonSourceEngine?): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val store = ResolveConfigStore(plain, "https://vm.test" + ResolveConfigStore.PATH, kv)
        return OnDeviceResolver(null, store, MappleResolver(plain, HostBook(kv), kv), VaplayerResolver(plain, HostBook(kv)) { null }, { _, _ -> null }, engine = engine)
    }

    private fun engine(vararg names: String, runtime: Int? = null, imdb: String? = null) =
        JsonSourceEngine(fakeClient(*names), EngineDeps(imdbOf = { _, _ -> imdb }, runtimeMinutes = { runtime }, now = { 1798250000000 }))

    private val builtIns = listOf("mapple", "vaplayer", "castletv", "multimovies", "netmirror", "showsst", "onetouchtv", "vidrift", "vidout", "hubcloud")

    @Test fun noDeviceEngineRecordLeavesNamesAndBuiltInsUnchanged() {
        // A current served list without engine records (no list at all runs the shipped ones).
        EngineRecords.use(JsonArray(emptyList()))
        val before = resolver(null).names()
        assertEquals(listOf(OnDeviceResolver.MAPPLE, OnDeviceResolver.VAPLAYER), before)
        // An engine present but nothing served: the same list, the same name lookups.
        assertEquals(before, resolver(engine()).names())
        // The app's own resolvers keep their names; every other server is a device name only while its record runs.
        val own = listOf(OnDeviceResolver.MAPPLE, OnDeviceResolver.VAPLAYER, OnDeviceResolver.NETMIRROR)
        for (b in own) assertEquals(b, OnDeviceResolver.nameFor(b))
        for (b in builtIns - own.toSet()) assertNull("$b: no record runs, our server is the fallback", OnDeviceResolver.nameFor(b))
        assertNull(OnDeviceResolver.nameFor("fx-files"))
        // A served record that resolves on the server only is not a device provider.
        EngineRecords.use(JsonArray(listOf(record("files-telugu-original-dub", resolveOn = "server"))))
        assertEquals(before, resolver(engine()).names())
        assertNull(OnDeviceResolver.nameFor("fx-files"))
        // A record may not take over one of the app's own resolvers.
        val stolen = JsonObject(record("files-telugu-original-dub").jsonObject + ("id" to JsonPrimitive("netmirror")))
        EngineRecords.use(JsonArray(listOf(stolen)))
        assertEquals(before, resolver(engine()).names())
        assertNull(OnDeviceResolver.engineFor("netmirror", EngineRecords.device()))
        // An engine 1 record served for a shipped engine 3 server is not run: the shipped record runs instead.
        val older = JsonObject(record("files-telugu-original-dub").jsonObject + ("id" to JsonPrimitive("vidout")))
        EngineRecords.use(JsonArray(listOf(older)))
        assertEquals(before + "vidout", resolver(engine()).names())
        val runs = OnDeviceResolver.engineFor("vidout", EngineRecords.device())
        assertTrue("the shipped engine 3 vidout record runs", runs != null && JsonSourceEngine.versionOf(runs.source) >= 3)
        assertEquals(requested, emptyList<String>())
    }

    @Test fun deviceRecordRunsThroughTheEngineWithEveryLanguageAndSubtitle() = runBlocking {
        EngineRecords.use(JsonArray(listOf(record("files-telugu-original-dub"))))
        val od = resolver(engine("files-telugu-original-dub", runtime = 150))
        assertEquals(listOf(OnDeviceResolver.MAPPLE, OnDeviceResolver.VAPLAYER, "fx-files"), od.names())
        assertEquals("fx-files", OnDeviceResolver.nameFor("fx-files"))
        val rows = od.resolveAll("fx-files", "movie", 9001, 0, 0, noCodecs, fresh = true)
        assertEquals(4, rows.size)
        assertEquals(listOf(emptyList(), listOf("Telugu"), listOf("Hindi"), listOf("Telugu")), rows.map { it.languages })
        assertTrue(rows.all { it.progressive && it.onDevice == "fx-files" && it.subtitles.size == 4 })
        assertEquals("Original", rows[0].audio.single().name)
        assertEquals(0, od.breakerFails("fx-files"))
        // Best Telugu file read first (head read), then nothing else.
        assertEquals(listOf("https://api.example/files?tmdb=9001", "https://cdn.example/tel1080.mp4?sig=1"), requested.filter { !it.contains("vm.test") })
    }

    /** One case through OnDeviceResolver: its record served alone, its answers, its title. */
    private suspend fun runCase(name: String): Pair<OnDeviceResolver, List<com.chitram.app.data.Source>> {
        val c = cases.getValue(name)
        EngineRecords.use(JsonArray(listOf(record(name))))
        val t = c.getValue("title").jsonObject
        val runtime = (c["runtimeMinutes"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.toInt()
        val od = resolver(engine(name, runtime = runtime, imdb = (c["imdb"] as? JsonPrimitive)?.takeIf { it.isString }?.content))
        val id = c.getValue("record").jsonObject.getValue("id").jsonPrimitive.content
        val type = t.getValue("type").jsonPrimitive.content
        val season = (t["season"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 0
        val episode = (t["episode"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 0
        return od to od.resolveAll(id, type, t.getValue("tmdbId").jsonPrimitive.content.toLong(), season, episode, noCodecs, fresh = true)
    }

    @Test fun skippedNotListedAndWrongFilmCountNoFailure() = runBlocking {
        EngineRecords.use(JsonArray(listOf(record("engine-99-skipped"), record("files-telugu-original-dub"))))
        assertTrue("fx-future" in EngineRecords.skipped())
        assertEquals(listOf("fx-files"), EngineRecords.device().map { it.id })
        assertFalse("fx-future" in resolver(engine()).names())
        for (name in listOf("not-listed-404", "wrong-film-by-runtime", "other-film-id", "tv-not-accepted")) {
            val (od, rows) = runCase(name)
            assertTrue(name, rows.isEmpty())
            val id = cases.getValue(name).getValue("record").jsonObject.getValue("id").jsonPrimitive.content
            assertEquals(name, 0, od.breakerFails(id))
            assertFalse(name, od.isOpen(id))
        }
    }

    @Test fun failureCountsAndRateLimitDoesNot() = runBlocking {
        val (od, rows) = runCase("server-error-500")
        assertTrue(rows.isEmpty())
        assertEquals(1, od.breakerFails("fx-files"))
        val (od2, rows2) = runCase("throttled-429-retry-after")
        assertTrue(rows2.isEmpty())
        assertEquals(0, od2.breakerFails("fx-files"))
        assertTrue("Retry-After window holds the record back", od2.isOpen("fx-files"))
    }

    @Test fun everyRowCaseGivesItsRowsThroughOnDevice() = runBlocking {
        for ((name, c) in cases) {
            if (c.getValue("expected").jsonObject.getValue("outcome").jsonPrimitive.content != "rows") continue
            val want = c.getValue("expected").jsonObject.getValue("rows").jsonArray.map { it.jsonObject.getValue("url").jsonPrimitive.content }
            assertEquals(name, want, runCase(name).second.map { it.url })
        }
    }
    /** Brief (engine 2 fixes): an edited engine record drops the rows the app kept from the old record. */
    @Test fun anEditedRecordDropsTheRowsKeptFromTheOldOne() = runBlocking {
        val base = record("master-tagged-audio").jsonObject
        fun doc(r: JsonElement) = JsonObject(mapOf("version" to JsonPrimitive(com.chitram.app.data.ShippedEngineRecords.VERSION), "mapple" to JsonObject(emptyMap()), "providers" to JsonArray(listOf(r)))).toString()
        val edited = JsonObject(base + ("source" to JsonObject(base.getValue("source").jsonObject + ("playbackHeaders" to Json.parseToJsonElement("""{"Referer":"https://player2.example/"}""")))))
        var served = doc(base)
        val vm = OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("fake")
                .body(served.toByteArray().toResponseBody("application/json".toMediaType())).build()
        }.build()
        val kv = MemoryKeyValue()
        val store = ResolveConfigStore(vm, "https://vm.test" + ResolveConfigStore.PATH, kv)
        store.refresh()
        assertEquals(listOf("fx-master"), EngineRecords.device().map { it.id })
        val od = OnDeviceResolver(null, store, MappleResolver(plain, HostBook(kv), kv), VaplayerResolver(plain, HostBook(kv)) { null }, { _, _ -> null },
            cache = com.chitram.app.resolve.StreamCache(MemoryKeyValue()), engine = engine("master-tagged-audio", "master-tagged-audio", runtime = 150))
        val first = od.resolveAll("fx-master", "movie", 9200, 0, 0, noCodecs)
        assertTrue(first.isNotEmpty() && first.all { it.headers["Referer"] == "https://player.example/" })
        val asked = requested.size
        // Same record again: the kept rows answer, no request.
        assertEquals(first.map { it.headers }, od.resolveAll("fx-master", "movie", 9200, 0, 0, noCodecs).map { it.headers })
        assertEquals(asked, requested.size)
        // The admin edits the record (a new Referer); the app fetches the new document.
        served = doc(edited)
        store.refresh()
        val after = od.resolveAll("fx-master", "movie", 9200, 0, 0, noCodecs)
        assertTrue("resolved again", requested.size > asked)
        assertTrue("$after", after.isNotEmpty() && after.all { it.headers["Referer"] == "https://player2.example/" && !it.incomplete })
    }
}
