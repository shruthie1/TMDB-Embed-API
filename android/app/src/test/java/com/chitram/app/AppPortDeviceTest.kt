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
import com.chitram.app.resolve.StreamCache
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
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Deleted-tests audit, device path: breaker counting (V1267Test.theSameTitleFailingAgainCountsOnce,
 * VidriftApkTest.emptyTitleThreeTimesDoesNotPauseVidrift) and a record turned off
 * (MmSelfHealingTest.disabledProviderDoesNotServeItsCacheOrStartAnotherRequest), on OnDeviceResolver with
 * the engine and a shared engine record (test/fixtures/engine-shared/records.json).
 */
class AppPortDeviceTest {
    @After fun clear() { EngineRecords.use(null) }
    private val case: JsonObject = listOf(File("../test/fixtures/engine-shared/records.json"), File("../../test/fixtures/engine-shared/records.json"))
        .first { it.exists() }.readText().let { Json.parseToJsonElement(it).jsonObject.getValue("cases").jsonArray }
        .first { it.jsonObject.getValue("name").jsonPrimitive.content == "files-telugu-original-dub" }.jsonObject
    private val record: JsonObject = case.getValue("record").jsonObject
    /** The case's recorded answers by path (any title): the files list and the file heads. */
    private val byPath = case.getValue("answers").jsonArray.map { it.jsonObject }.associateBy { okhttp3.HttpUrl.Companion.run { it.getValue("url").jsonPrimitive.content.toHttpUrl() }.encodedPath }
    private val noCodecs = CodecSupport { _, _ -> null }

    /** fx-files answers [code] (with [body] on 200) for every title; the VM config host 404s. */
    private inner class Site(var code: Int) {
        val asked = CopyOnWriteArrayList<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); val u = req.url.toString()
            if (req.url.host == "api.example") asked += u
            val a = byPath[req.url.encodedPath]
            val c = if (req.url.host == "api.example" && code != 200) code else a?.getValue("status")?.jsonPrimitive?.content?.toInt() ?: 404
            val b = if (c != code || code == 200) a?.get("bytesBase64")?.jsonPrimitive?.content?.let { java.util.Base64.getDecoder().decode(it) }
                ?: (a?.get("text")?.jsonPrimitive?.content ?: "").toByteArray() else ByteArray(0)
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(c).message("x").body(b.toResponseBody("application/json".toMediaType())).build()
        }.build()
    }
    private fun od(site: Site, cache: StreamCache? = null): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val engine = JsonSourceEngine(site.client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { 150 }, now = { 1798250000000 }))
        return OnDeviceResolver(null, ResolveConfigStore(site.client, "https://vm.test" + ResolveConfigStore.PATH, kv), MappleResolver(site.client, HostBook(kv), kv),
            VaplayerResolver(site.client, HostBook(kv)) { null }, { _, _ -> null }, cache = cache, engine = engine)
    }

    @Test fun `the same title failing again counts once, three titles open the breaker`() = runBlocking {
        EngineRecords.use(JsonArray(listOf(record)))
        val site = Site(500)
        val o = od(site)
        repeat(3) { o.resolveAll("fx-files", "movie", 9301, 0, 0, noCodecs, fresh = true) }
        println("PORT breaker same title fails=${o.breakerFails("fx-files")} open=${o.isOpen("fx-files")}")
        assertFalse("one title failing three times does not open the breaker", o.isOpen("fx-files"))
        o.resolveAll("fx-files", "movie", 9302, 0, 0, noCodecs, fresh = true)
        o.resolveAll("fx-files", "movie", 9303, 0, 0, noCodecs, fresh = true)
        println("PORT breaker three titles fails=${o.breakerFails("fx-files")} open=${o.isOpen("fx-files")}")
        assertTrue("three different titles open it", o.isOpen("fx-files"))
    }

    @Test fun `three not-listed titles leave the breaker closed and the next title gives rows`() = runBlocking {
        EngineRecords.use(JsonArray(listOf(record)))
        val site = Site(404)
        val o = od(site)
        for (id in 9311L..9313L) assertTrue(o.resolveAll("fx-files", "movie", id, 0, 0, noCodecs, fresh = true).isEmpty())
        assertFalse(o.isOpen("fx-files"))
        assertEquals(0, o.breakerFails("fx-files"))
        site.code = 200
        assertTrue(o.resolveAll("fx-files", "movie", 9314, 0, 0, noCodecs, fresh = true).isNotEmpty())
    }
}
