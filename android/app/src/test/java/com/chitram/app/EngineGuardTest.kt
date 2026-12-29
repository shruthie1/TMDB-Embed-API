package com.chitram.app

import com.chitram.app.engine.CatalogueRun
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.HandOverAnswer
import com.chitram.app.engine.HandOverRun
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Sub-runs read third-party pages only through the engine guard (JsonSourceEngine.guarded), as Node fetchPublic:
 * https only, public addresses on every hop, bodies bounded. Review B1 (rev-gdcine probe P2).
 */
class EngineGuardTest {
    private fun record(id: String) = (SourceSpec.check((Json.parseToJsonElement("[" + com.chitram.app.data.ShippedEngineRecords.LIST.joinToString(",") + "]") as JsonArray)
        .map { it as JsonObject }.first { (it["id"] as JsonPrimitive).content == id }) as Checked.Ok).record

    /** Every request to any host is redirected to a private plain-http page on this machine. */
    private fun redirectingTo(priv: String) = OkHttpClient.Builder().addInterceptor { chain ->
        // The private page is reached as server.url() names it (localhost) or by its IP; only those go through.
        if (chain.request().url.host in setOf("127.0.0.1", "localhost")) chain.proceed(chain.request())
        else okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1)
            .code(302).message("Found").header("Location", priv).body("".toResponseBody(null)).build()
    }.build()

    @Test fun handOverNeverFollowsARedirectToAPrivateAddress() = runBlocking {
        val server = MockWebServer()
        repeat(5) { server.enqueue(MockResponse().setBody("<html>private page</html>")) }
        server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
        try {
            val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, handOver = { _, _ -> HandOverAnswer(emptyList()) })
            HandOverRun(redirectingTo(server.url("/inside").toString()), deps).resolve(record("cineverse"), EngineTitle("movie", 579974))
            assertEquals("private address reached", 0, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test fun catalogueNeverFollowsARedirectToAPrivateAddress() = runBlocking {
        val server = MockWebServer()
        repeat(5) { server.enqueue(MockResponse().setBody("{}")) }
        server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
        try {
            val cat = com.chitram.app.data.ShippedEngineRecords.LIST.map { Json.parseToJsonElement(it) as JsonObject }
                .map { (it["id"] as JsonPrimitive).content }.map(::record).first { com.chitram.app.engine.CatalogueParts.runs(it.source) }
            val deps = EngineDeps(imdbOf = { _, _ -> "tt0000001" }, runtimeMinutes = { 120 },
                titleFacts = { _, _ -> com.chitram.app.engine.TitleFacts("RRR", 2022, emptyList()) })
            CatalogueRun(redirectingTo(server.url("/inside").toString()), deps).resolve(cat, EngineTitle("movie", 579974))
            assertEquals("private address reached", 0, server.requestCount)
        } finally { server.shutdown() }
    }

    @Test fun guardedRefusesPlainHttpPrivateAddressesAndOversizedBodies() {
        val big = "x".repeat(com.chitram.app.engine.Grammar.TEXT_MAX + 10)
        val client = JsonSourceEngine.guarded(OkHttpClient.Builder().addInterceptor { chain ->
            okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("OK")
                .body(big.toResponseBody(null)).build()
        }.build())
        fun refused(url: String) = runCatching { client.newCall(Request.Builder().url(url).build()).execute().use { it.body!!.string() } }.exceptionOrNull()
        assertTrue("plain http", refused("http://example.com/")?.message.orEmpty().contains("https only"))
        assertTrue("private IP", refused("https://192.168.1.10/")?.message.orEmpty().contains("private address"))
        assertTrue("oversized body", refused("https://example.com/")?.message.orEmpty().contains("larger than"))
        val cut = JsonSourceEngine.guarded(OkHttpClient.Builder().addInterceptor { chain ->
            okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("OK")
                .body(big.toResponseBody(null)).build() }.build(), cutBodies = true)
        assertEquals(com.chitram.app.engine.Grammar.TEXT_MAX, cut.newCall(Request.Builder().url("https://example.com/").build()).execute().use { it.body!!.string().length })
    }
}
