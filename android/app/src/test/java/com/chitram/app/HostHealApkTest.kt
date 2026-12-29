package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.CastleConfig
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MultiMoviesConfig
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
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
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Provider self-heal Task 11: Castle and MultiMovies pick their host through HostBook. */
class HostHealApkTest {
    private val a = MockWebServer()
    private val b = MockWebServer()
    private val baseA = a.url("").toString().trimEnd('/')
    private val baseB = b.url("").toString().trimEnd('/')
    /** A host that refuses connections. */
    private val dead = MockWebServer().let { s -> s.start(); val u = s.url("").toString().trimEnd('/'); s.shutdown(); u }
    private val kv = MemoryKeyValue()
    private val hosts = HostBook(kv)

    @Before fun fresh() {}
    @After fun stop() { a.shutdown(); b.shutdown() }

    // ---- Castle ------------------------------------------------------------------

    private val sec = Base64.getEncoder().encodeToString("k3yBytesForTest".toByteArray())

    private fun encrypt(plain: String, suffix: String): String {
        val key = (Base64.getDecoder().decode(sec) + suffix.toByteArray()).copyOf(16)
        val c = Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(key))
        return Base64.getEncoder().encodeToString(c.doFinal(plain.toByteArray()))
    }





    /** Records each URL and answers 500, so no request leaves the test. */
    private fun recorder(urls: MutableList<String>, embed: Boolean = false) = OkHttpClient.Builder().addInterceptor { chain ->
        urls += chain.request().url.toString()
        Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(if (embed && chain.request().url.encodedPath.startsWith("/movie/")) 200 else 500).message("x").body("".toResponseBody()).build()
    }.build()


    // ---- MultiMovies -------------------------------------------------------------

    private val audioMaster = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Telugu\",LANGUAGE=\"te\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO=\"a\"\nv720.m3u8\n"

    private fun vidbolt(server: MockWebServer, base: String, seen: MutableList<RecordedRequest>, resolvePath: String = "/api/resolve") {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen += request
                val p = request.path!!
                return when {
                    p.startsWith(resolvePath) -> MockResponse().setBody("""{"stream":{"server":"x","sources":[{"url":"$base/m/master.m3u8","kind":"hls","language":"Telugu"}]}}""")
                    p == "/m/master.m3u8" -> MockResponse().setBody(audioMaster)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }





    // ---- review fixes (review-apk-10-12.md) ---------------------------------




    @Test fun hostBookAppendsBuiltInLastDeduped() {
        assertEquals(listOf("https://x", "https://y", "https://b"), hosts.candidates("n", listOf("https://x", "https://y/"), listOf("https://b", "https://y")))
    }





}
