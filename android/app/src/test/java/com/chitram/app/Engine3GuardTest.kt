package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress

/** Engine 3 section 2 request paths: the address guard holds on relay hosts, move candidates and retried requests. */
class Engine3GuardTest {
    private val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720\n720/index.m3u8\n"

    private fun rec(source: String) = (SourceSpec.check(Json.parseToJsonElement("""
        {"id":"fx3-g","label":"Fx3G","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":false},"hostRoutes":[],
         "source":{"engine":3,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},
           "pick":{"item":"data","titleId":"id"},"output":"master","fields":{"list":"masters","url":"url","language":"lang"},$source}}
    """).jsonObject) as Checked.Ok).record

    private fun deps() = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { 1_798_250_000_000L })

    /** inside.example and api.net (a same-brand move candidate) resolve to 10.0.0.7; [answer] serves everything else; [reached] lists what passed the guard to the network. */
    private fun client(reached: MutableList<String>, answer: (String) -> Response.Builder?): OkHttpClient = OkHttpClient.Builder()
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> =
                if (hostname == "inside.example" || hostname == "api.net") listOf(InetAddress.getByAddress(hostname, byteArrayOf(10, 0, 0, 7)))
                else listOf(InetAddress.getByAddress(hostname, byteArrayOf(93, 184.toByte(), 216.toByte(), 34)))
        })
        .addNetworkInterceptor { chain -> reached += chain.request().url.toString(); throw java.io.IOException("connected") }
        .addInterceptor { chain ->
            val req = chain.request()
            answer(req.url.toString())?.request(req)?.protocol(Protocol.HTTP_1_1)?.message("fake")?.build() ?: chain.proceed(req)
        }.build()

    private fun ok(text: String) = Response.Builder().code(200).body(text.toByteArray().toResponseBody(null))

    @Test fun aRelayOnAPrivateAddressIsNeverReached() = runBlocking {
        val r0 = rec(""""requestUrls":{"movie":"{base}/m/{tmdb}"},"hosts":{"relays":{"list":["https://inside.example","https://r2.example"]}}""")
        val reached = mutableListOf<String>()
        val r = JsonSourceEngine(client(reached) { u ->
            when (u) {
                "https://api.example/m/9701" -> ok("""{"data":{"id":"9701","masters":[{"url":"https://media.example/a/9701.m3u8","lang":"te"}]}}""")
                "https://media.example/a/9701.m3u8" -> Response.Builder().code(503).body(ByteArray(0).toResponseBody(null))
                "https://r2.example/a/9701.m3u8" -> ok(master)
                else -> null
            }
        }, deps()).resolve(r0, EngineTitle("movie", 9701))
        assertTrue("$r", r is EngineResult.Rows && r.rows.single().url == "https://r2.example/a/9701.m3u8")
        assertEquals(emptyList<String>(), reached)
    }

    @Test fun aMoveCandidateOnAPrivateAddressIsNeverReached() = runBlocking {
        val r0 = rec(""""requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"}}],"hosts":{"followMove":{}}""")
        val reached = mutableListOf<String>()
        val r = JsonSourceEngine(client(reached) { u ->
            if (u == "https://api.example/m/9702") Response.Builder().code(301).header("Location", "https://api.net/m/9702").body(ByteArray(0).toResponseBody(null)) else null
        }, deps()).resolve(r0, EngineTitle("movie", 9702))
        assertTrue("$r", r is EngineResult.Failed && r.message.contains("private"))
        assertEquals(emptyList<String>(), reached)
    }

    @Test fun aRetriedRequestPassesTheGuardAgain() = runBlocking {
        val r0 = rec(""""requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"},"take":{"u":"next"}},{"name":"go","url":"{v.u}"}],"find":{"retry":{"on":"reset","times":2}}""")
        val reached = mutableListOf<String>()
        var resets = 0
        // The first try at inside.example is reset before any lookup; the retry goes to the network and meets the guard.
        val r = JsonSourceEngine(client(reached) { u ->
            when {
                u == "https://api.example/m/9703" -> ok("""{"next":"https://inside.example/go"}""")
                u == "https://inside.example/go" && resets == 0 -> { resets++; throw java.io.IOException("Connection reset") }
                else -> null
            }
        }, deps()).resolve(r0, EngineTitle("movie", 9703))
        assertEquals(1, resets)
        assertTrue("$r", r is EngineResult.Failed && r.message.contains("private"))
        assertEquals(emptyList<String>(), reached)
        println("[engine3-guard] retried private request: ${(r as EngineResult.Failed).message}")
    }
}
