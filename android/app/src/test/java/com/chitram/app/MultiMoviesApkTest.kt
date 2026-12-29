package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Source
import com.chitram.app.data.SubtitleRef
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamInterceptor
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * APK multimovies (apk-multimovies-report.md): every VidBolt source is a row and
 * keeps its language (server twin: providers/multimovies.js audioFromMaster), plus
 * the multimovies-slow-rca.md player fixes.
 */
class MultiMoviesApkTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val codecs = CodecSupport { _, _ -> null }

    @After fun stop() = server.shutdown()
    @org.junit.Before fun freshServerState() {}
    private fun master(audioLine: String) =
        "#EXTM3U\n$audioLine\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO=\"a\"\nv720.m3u8\n"

    private fun generic(name: String = "Audio") = "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"$name\",DEFAULT=YES,URI=\"a.m3u8\""

    /** /api/resolve lists `sources` ({path, language}); each path answers with its master (null = 404). */
    private fun serve(sources: List<Pair<String, String?>>, masters: Map<String, String?>) {
        val list = sources.joinToString(",") { (p, l) -> """{"url":"$base$p","kind":"hls","quality":"1080p"${l?.let { ",\"language\":\"$it\"" } ?: ""}}""" }
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                if (path.startsWith("/api/resolve")) return MockResponse().setBody("""{"stream":{"server":"x","sources":[$list]}}""")
                val body = masters[path] ?: return MockResponse().setResponseCode(404)
                return MockResponse().setBody(body)
            }
        }
    }

    private fun labels(r: com.chitram.app.resolve.Resolved) = r.audio.mapNotNull { it.label }

    // ---- Fix 1: every source is a row, VidBolt language kept ------------------







    // ---- Fix 2a: an HLS subtitle playlist is never sideloaded as a VTT caption

    @Test fun hlsSubtitlePlaylistsAreNotSideloaded() {
        val subs = listOf(
            SubtitleRef("https://img.rousav.tech/media/e05abdef7075cb76ef3b/subtitles_english.m3u8", "en"),
            SubtitleRef("https://vm/m3u8-proxy?url=https%3A%2F%2Fh%2Fsubs.m3u8", "en"),
            SubtitleRef("https://h/subs/en.vtt", "en"),
            SubtitleRef("https://h/subs/te.srt", "te"),
            // Review I6: a proxied VTT and a .m3u8 in a query string are real caption files.
            SubtitleRef("https://vm/m3u8-proxy?url=https%3A%2F%2Fh%2Fsubs%2Fen.vtt", "en"),
            SubtitleRef("https://h/sub.vtt?from=index.m3u8", "en"),
        )
        assertEquals(listOf("https://h/subs/en.vtt", "https://h/subs/te.srt", "https://vm/m3u8-proxy?url=https%3A%2F%2Fh%2Fsubs%2Fen.vtt", "https://h/sub.vtt?from=index.m3u8"),
            PlayPolicy.sideloadable(subs).map { it.url })
    }

    // ---- Fix 2b: a VM multimovies row that delivered bytes is not re-resolved on the device

    private fun vmRow(provider: String) =
        Source("vm-$provider", provider, provider, "https://vm/m3u8-proxy?url=x", false, "1080p", emptyList(), listOf("Telugu"), false, false, emptyList(), null, null, false)

    @Test fun aliveVmMultiMoviesRowFailsOverInsteadOfDevice() {
        val mm = vmRow("multimovies")
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onError(mm, null, refreshedOnce = false, rowDelivered = true))
        assertEquals(FailPolicy.Action.DEVICE, FailPolicy.onError(mm, null, refreshedOnce = false, rowDelivered = false))
        // CastleTV's device path is a different route: unchanged.
        assertEquals(FailPolicy.Action.DEVICE, FailPolicy.onError(vmRow("CastleTV"), null, refreshedOnce = false, rowDelivered = true))
    }

    // ---- Fix 2c: a mapple proxy-host failure is a dead row now; the same proxied row is not replayed

    private val mapple = Source("device-mapple", "mapple", "mapple", "https://proxy2.jordanblackwell.bid/playlist/abc", false, "1080p",
        emptyList(), listOf("Telugu"), true, false, emptyList(), null, null, false, onDevice = "mapple", headers = mapOf("Referer" to "https://mapple.fun/"))

    @Test fun mappleProxyHostConnectFailureIsDeadAtOnce() {
        assertTrue(PlayPolicy.proxyHostDead(mapple, "https://proxy2.jordanblackwell.bid/playlist/abc", httpReplied = false, framed = false))
        assertTrue(PlayPolicy.proxyHostDead(mapple, "https://proxy2.jordanblackwell.bid/video/seg1", httpReplied = false, framed = false))
        // A reply, a frame, another host, or another provider: the normal path.
        assertFalse(PlayPolicy.proxyHostDead(mapple, "https://proxy2.jordanblackwell.bid/playlist/abc", httpReplied = true, framed = false))
        assertFalse(PlayPolicy.proxyHostDead(mapple, "https://proxy2.jordanblackwell.bid/playlist/abc", httpReplied = false, framed = true))
        assertFalse(PlayPolicy.proxyHostDead(mapple, "https://subs.example/en.vtt", httpReplied = false, framed = false))
        assertFalse(PlayPolicy.proxyHostDead(mapple.copy(provider = "CastleTV", onDevice = "CastleTV"), mapple.url, httpReplied = false, framed = false))
    }

    @Test fun theSameProxiedMappleRowIsNotReplayed() {
        assertTrue(FailPolicy.unchangedProxiedRetry(mapple, mapple.copy()))
        assertFalse(FailPolicy.unchangedProxiedRetry(mapple, mapple.copy(url = "https://proxy2.jordanblackwell.bid/playlist/new-session")))
    }

    // ---- Fix 2d (review I1/I2): 3 s only with a proxy fallback; 8 s on-device and resolver


    // ---- Review C1: source language only on a master with ONE audio rendition


    // ---- Review I3: server sourceLanguage rules exactly






    // ---- Review I4: stable ids from the master url, not the index


    // ---- Review I5: one slow master drops only its own row


    // ---- Fix 2e: a row judged dead is never reported ok ------------------------

    @Test fun deadVerdictDoesNotMarkTheRowLanded() {
        val vm = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        assertFalse("DEAD must not set landed (checkRuntime would report ok)", Regex("""landed\s*=\s*true\s*//\s*judged""").containsMatchIn(vm))
        val runtime = vm.substringAfter("private fun checkRuntime()").substringBefore("report(s, ok = true")
        assertTrue("checkRuntime must skip a judged row", runtime.contains("judged"))
    }

    // ---- Owner: nested server entries of one provider are distinguishable

    @Test fun nestedServerEntriesAreDistinguishable() {
        fun row(id: String, url: String, langs: List<String>) = vmRow("multimovies").copy(id = id, url = url, languages = langs)
        val enc = { u: String -> java.net.URLEncoder.encode(u, "UTF-8") }
        val rows = listOf(
            row("a", "https://vm/m3u8-proxy?url=" + enc("https://dash-hls-bridge.johndoesdmc.workers.dev/?url=" + enc("https://sacdn.hakunaymatata.com/dash/1_h265/v3.m3u8")), listOf("Telugu")),
            row("b", "https://vm/m3u8-proxy?url=" + enc("https://img.rousav.tech/media/e05/index.m3u8"), emptyList()),
            row("c", "https://vm/m3u8-proxy?url=" + enc("https://img.rousav.tech/media/f99/index.m3u8"), emptyList()),
            row("d", "https://img.rousav.tech/media/g11/index.m3u8", listOf("Hindi")),
        )
        assertEquals("bridge", com.chitram.app.player.ServerTag.host(rows[0].url))
        assertEquals("rousav", com.chitram.app.player.ServerTag.host(rows[1].url))
        val tags = com.chitram.app.player.ServerTag.tags(rows)
        assertEquals(mapOf("a" to "bridge", "b" to "rousav 1", "c" to "rousav 2", "d" to "rousav"), tags)
        // One row of a provider needs no tag.
        assertEquals(emptyMap<String, String>(), com.chitram.app.player.ServerTag.tags(rows.take(1)))
    }

    // ---- Every VidBolt server (2026-11-21): the plain resolve gave `luna` for RRR
    // (one unlabelled 720p source) while `only=callisto` had the Telugu masters.

    private fun only(path: String) = Regex("[?&]only=([^&]+)").find(path)?.groupValues?.get(1)

    /** RRR as measured: plain -> luna, callisto -> two Telugu bridge masters, the rest null. */
    private fun serveRrrAllServers(embed: String = "", slow: Set<String> = emptySet(), status: Map<String, Int> = emptyMap(), lateMs: Map<String, Long> = emptyMap()): MutableList<String> {
        val bridge = Fixtures.read("multimovies/rrr-bridge-telugu.m3u8")
        val te1 = "/?url=https%3A%2F%2Fsacdn.hakunaymatata.com%2Fdash%2F5820588283537016992_0_0_1080_h265_795%2Fmaster.m3u8"
        val te2 = "/?url=https%3A%2F%2Fsacdn.hakunaymatata.com%2Fdash%2F5355663801620775816_0_0_1080_h265_623%2Fmaster.m3u8"
        val asked = java.util.Collections.synchronizedList(mutableListOf<String>())
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                if (path.startsWith("/api/resolve")) {
                    val s = only(path)
                    asked += s ?: "default"
                    status[s ?: "default"]?.let { return MockResponse().setResponseCode(it) }
                    if (s in slow) return MockResponse().setBody("""{"stream":null}""").setHeadersDelay(6, java.util.concurrent.TimeUnit.SECONDS) // > RESOLVE_STEP_MS; under MockWebServer's 5 s shutdown wait after the settle
                    return MockResponse().setHeadersDelay(lateMs[s ?: "default"] ?: 0, java.util.concurrent.TimeUnit.MILLISECONDS).setBody(when (s) {
                        "callisto" -> """{"stream":{"server":"callisto","sources":[{"url":"$base$te1&Signature=A","kind":"hls","language":"Telugu"},{"url":"$base$te2&Signature=A","kind":"hls","language":"Telugu"},{"url":"$base/f/x.mp4","kind":"mp4","language":"Russian"}]}}"""
                        null, "luna" -> """{"stream":{"server":"luna","sources":[{"url":"$base/v/luna.m3u8","kind":"hls","language":null}]}}"""
                        else -> """{"stream":null}"""
                    })
                }
                if (path.startsWith("/movie/")) return MockResponse().setBody(embed)
                if (path == "/v/luna.m3u8") return MockResponse().setBody(master(generic()))
                if (path.startsWith("/?url=")) return MockResponse().setBody(bridge)
                return MockResponse().setResponseCode(404)
            }
        }
        return asked
    }







    // ---- Per-server cooldown (owner ruling 2026-11-21) ---------------------------




    // ---- MPD audio lang rule (2026-11-22, server twin test/multimovies.test.js).
    // Real resolve answers for 6 titles, signatures redacted, and the real
    // Salaar index.mpd with each source's measured `lang` put in. Speech ID
    // (telugu-rule-check.md): tel 6 of 6, tam/kan/hin 4 of 4.

    private val mpdFix by lazy { kotlinx.serialization.json.Json.parseToJsonElement(Fixtures.read("multimovies/mpd-lang-titles.json")).jsonObject }
    private val mpdTemplate by lazy { Fixtures.read("multimovies/salaar-7844085959171131184-index.mpd") }
    private fun mpdWith(lang: String?) = mpdTemplate.replace(" lang=\"tel\"", if (lang != null) " lang=\"$lang\"" else "")
    private fun sacdnId(u: String) = Regex("""/dash/(\d+)_""").find(java.net.URLDecoder.decode(u, "UTF-8"))?.groupValues?.get(1)
    private val krackTagged = "#EXTM3U\n" +
        "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"kan\",NAME=\"[1] Kannada\",URI=\"k.m3u8\"\n" +
        "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"tel\",NAME=\"[4] Telugu\",URI=\"t.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO=\"a\"\nv720.m3u8\n"

    /** sacdn.hakunaymatata.com goes to the mock server; everything else is untouched. */
    private val sacdnToMock = OkHttpClient.Builder().addInterceptor { chain ->
        val r = chain.request()
        if (r.url.host != "sacdn.hakunaymatata.com") chain.proceed(r)
        else chain.proceed(r.newBuilder().url(r.url.newBuilder().scheme("http").host(server.hostName).port(server.port).build()).build())
    }.build()

    /** The captured VidBolt answers for [id], source hosts moved to the mock server. Returns the MPD paths asked. */
    private fun serveCaptured(id: String, mpd: ((String) -> MockResponse)? = null): MutableList<String> {
        val answers = mpdFix["titles"]!!.jsonObject[id]!!.jsonObject["answers"]!!.jsonArray.map { it.jsonObject }
        val tags = mpdFix["mpdAudioLang"]!!.jsonObject
        fun local(u: String): String { val h = u.toHttpUrl(); return "$base${h.encodedPath}" + (h.encodedQuery?.let { "?$it" } ?: "") }
        val mpds = java.util.Collections.synchronizedList(mutableListOf<String>())
        val bridge = Fixtures.read("multimovies/rrr-bridge-telugu.m3u8")
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                if (path.startsWith("/api/resolve")) {
                    val label = only(path) ?: "default"
                    val a = answers.firstOrNull { it["ask"]?.jsonPrimitive?.content == label } ?: return MockResponse().setBody("""{"stream":null}""")
                    val sources = a["sources"]!!.jsonArray.map { it.jsonObject }
                    if (sources.isEmpty()) return MockResponse().setBody("""{"stream":null}""")
                    val list = sources.joinToString(",") { o ->
                        val lang = o["language"]?.jsonPrimitive?.contentOrNull
                        """{"url":"${local(o["url"]!!.jsonPrimitive.content)}","kind":"hls","quality":"1080p"${lang?.let { ",\"language\":\"$it\"" } ?: ""}}"""
                    }
                    return MockResponse().setBody("""{"stream":{"server":"${a["server"]?.jsonPrimitive?.contentOrNull ?: label}","sources":[$list]}}""")
                }
                if (path.startsWith("/dash/") && "/index.mpd" in path) {
                    mpds += path
                    return mpd?.invoke(path) ?: MockResponse().setBody(mpdWith(tags[sacdnId(path)]?.jsonPrimitive?.content))
                }
                if (path.startsWith("/?url=")) return MockResponse().setBody(bridge)
                if (path.startsWith("/media/")) return MockResponse().setBody(krackTagged)
                return MockResponse().setBody("")
            }
        }
        return mpds
    }











    // ---- 1.2.67: a partial answer is marked incomplete (kept 5 min, not 30) ---------

    @Test fun runtimeMismatchEvictsKeptRowsBeforeFailoverOrTheFinalFailureReport() {
        val vm = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        val runtime = vm.substringAfter("private fun checkRuntime()").substringBefore("private fun report(s: Source")
        val mismatch = runtime.indexOf("PlayPolicy.Runtime.MISMATCH")
        val eviction = runtime.indexOf("dropKept(s)", mismatch)
        assertTrue(eviction > mismatch)
        assertTrue(eviction < runtime.indexOf("failover(reason", mismatch))
        assertTrue(eviction < runtime.indexOf("report(s, ok = false", mismatch))
    }

}
