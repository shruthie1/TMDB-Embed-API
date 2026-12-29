package com.chitram.app

import com.chitram.app.data.DeviceEvents
import com.chitram.app.resolve.DropBook
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Selfheal F (2026-12-19): the APK reports what the upstream listed and what
 * it kept, with a reason per drop, so the admin page shows the device's account
 * beside the server's (lib/selfheal/dropAccount.js). VidBolt 1384528 listed 12
 * MP4 + vega HLS; the parser kept one row and the provider read as dead.
 */
class SelfhealDropAccountApkTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')

    @Before fun fresh() { DropBook.clear() }
    @After fun stop() = server.shutdown()

    private fun dispatch(f: (String) -> MockResponse) {
        server.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) = f(request.path!!) }
    }



    @Test fun providerEventCarriesDrops() {
        val e: JsonObject = DeviceEvents.provider("multimovies", "empty", 900, 0, null, "movie", 1384528L, "abcdefgh1234", 1L,
            drops = DropBook.Account(found = 13, kept = 0, usable = 0, reasons = mapOf("unsupported-kind" to 12, "no-variants" to 1)))
        val d = e["drops"]!!.jsonObject
        assertEquals(13, d["found"]!!.jsonPrimitive.int)
        assertEquals(0, d["kept"]!!.jsonPrimitive.int)
        assertEquals(12, d["reasons"]!!.jsonObject["unsupported-kind"]!!.jsonPrimitive.int)
        assertTrue("no drops key without an account", DeviceEvents.provider("multimovies", "ok", 1, 1, null, "movie", 1L, "abcdefgh1235", 1L)["drops"] == null)
    }
}
