package com.chitram.app

import com.chitram.app.resolve.HubcloudResolver
import com.chitram.app.resolve.RedirectMove
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import com.chitram.app.resolve.ResolveConfig
import com.chitram.app.resolve.StepException
import com.chitram.app.resolve.SelfImposedSkip
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

class HubcloudResolverTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val client = OkHttpClient()
    private var clockNanos = 0L
    private val resolver = HubcloudResolver(client, base) { clockNanos }
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private val key = "public-fixture-seal-key"
    @Volatile private var pageStatus = 200
    @Volatile private var pageText = ""
    @Volatile private var hangPage = false
    @Volatile private var failSecond = false
    @Volatile private var shortVideo = false
    /** Length of the completed video playlist when not [shortVideo] (runtime_minutes is 150). */
    @Volatile private var videoSec = 9000
    @Volatile private var hangSecond = false
    @Volatile private var canonicalTvRedirect = false
    @Volatile private var pageLocation: String? = null
    /** Where the TMDB series address sends the request. */
    @Volatile private var episodeLocation: String? = null
    @Volatile private var masterLocation: String? = null
    @Volatile private var rangeFail = false
    private val relay = MockWebServer()
    private val relayBase = relay.url("").toString().trimEnd('/')
    private val relayRequests = CopyOnWriteArrayList<RecordedRequest>()
    private val testSecret = "11".repeat(32)
    private val otherSecret = "22".repeat(32)

    private fun sealed(url: String): String {
        val bytes = url.toByteArray(Charsets.UTF_8)
        val encoded = ByteArray(bytes.size) { i -> (bytes[i].toInt() xor key[i % key.length].code).toByte() }
        return "pa!~" + Base64.getUrlEncoder().withoutPadding().encodeToString(encoded)
    }

    private fun page(id: Long = 1709391, imdb: String = "tt39390582", tv: Boolean = false, season: Int = 1, episode: Int = 1, urls: List<String> = listOf("$base/a/master.m3u8")): String =
        """<script>window.__PA_SEAL_KEY__="$key";window.__PA_PLAY__={"ok":true,"item":{"tmdb_id":$id,"imdb_id":"$imdb","runtime_minutes":150${if (tv) ",\"season\":$season,\"episode\":$episode" else ""}},"streams":[${urls.joinToString(",") { "{\"m3u8_url\":\"${sealed(it)}\"}" }}]};</script>"""

    private fun master(): String {
        val names = listOf("hi" to "Hindi", "ta" to "Tamil", "te" to "Telugu", "kn" to "Kannada", "gu" to "Gujarati", "ml" to "Malayalam")
        val tracks = listOf(6, 2).flatMap { channels -> names.map { (code, name) ->
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio\",NAME=\"$name${if (channels == 6) " (5.1)" else ""}\",LANGUAGE=\"$code\",CHANNELS=\"$channels\",URI=\"$code-$channels.m3u8\""
        } }
        return (listOf("#EXTM3U") + tracks + listOf(
            "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x804,AUDIO=\"audio\"", "video-1080.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x536,AUDIO=\"audio\"", "video-720.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=720x302,AUDIO=\"audio\"", "video-360.m3u8",
        )).joinToString("\n")
    }

    @Before fun setup() {
        pageText = page()
        relay.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                relayRequests += request
                val path = request.requestUrl!!.encodedPath
                if (path.startsWith("/range/") && path.endsWith(".js")) return MockResponse().setHeader("Content-Type", "application/javascript").setBody(master())
                return MockResponse().setHeader("Content-Type", "image/png").setBody("#EXTM3U\n#EXTINF:9000,\na.png\n#EXT-X-ENDLIST\n")
            }
        }
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val path = request.requestUrl!!.encodedPath
                if (path.startsWith("/watch/") || path.startsWith("/series/")) {
                    if (hangPage) return MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                    pageLocation?.let { return MockResponse().setResponseCode(302).setHeader("Location", it) }
                    episodeLocation?.let { if (path.startsWith("/series/tmdb-tv-")) return MockResponse().setResponseCode(302).setHeader("Location", it) }
                    if (canonicalTvRedirect && path.startsWith("/series/tmdb-tv-")) return MockResponse().setResponseCode(302).setHeader("Location", "/series/tt1190634/s-01/ep-01?embed=1")
                    return MockResponse().setResponseCode(pageStatus).setBody(pageText)
                }
                if (path == "/a/master.m3u8") masterLocation?.let { return MockResponse().setResponseCode(302).setHeader("Location", it) }
                if (path.startsWith("/b/") && hangSecond) return MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                if (path.startsWith("/b/") && failSecond) return MockResponse().setResponseCode(503)
                if (path.endsWith("master.m3u8")) return MockResponse().setBody(master())
                // v2 masters: fake extension, real HLS, served as JavaScript.
                if (path.startsWith("/range/") && rangeFail) return MockResponse().setResponseCode(503)
                if (path.startsWith("/range/") && path.endsWith(".js")) return MockResponse().setHeader("Content-Type", "application/javascript").setBody(master())
                return MockResponse().setBody("#EXTM3U\n#EXTINF:${if (shortVideo) 1200 else videoSec},\na.ts\n#EXT-X-ENDLIST\n")
            }
        }
    }

    @After fun close() {
        relay.shutdown()
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdownNow()
        server.shutdown()
    }

    private suspend fun resolve() = resolver.resolveAll("movie", 1709391, "tt39390582", 0, 0)

    @Test fun realPageShapePreservesAllTwelveTaggedTracksAndThreeQualities() = runBlocking {
        val row = resolve().single()
        assertEquals("hubcloud", row.provider)
        assertEquals(12, row.audio.size)
        assertEquals(2, row.audio.count { it.language == "te" })
        assertEquals(setOf("hi", "ta", "te", "kn", "gu", "ml"), row.audio.map { it.language }.toSet())
        assertEquals(6, row.audio.count { it.channels == 6 })
        assertEquals(6, row.audio.count { it.channels == 2 })
        assertTrue(row.audio.all { it.uri?.startsWith("$base/a/") == true })
        assertEquals(listOf(804, 536, 302), row.levels.map { it.height })
        assertTrue(row.audioTagsOnly)
        assertTrue(row.audio.all { it.tagged })
        assertEquals("$base/", row.headers["Referer"])
        assertEquals(base, row.headers["Origin"])
        assertFalse(row.incomplete)
        assertTrue(requests.all { it.getHeader("Origin") == base && it.getHeader("Referer") == "$base/" })
    }

    @Test fun wrongTitleStartsNoMediaRequestAndSameResolverCanRecover() = runBlocking {
        pageText = page(id = 579974)
        val error = runCatching { resolve() }.exceptionOrNull()
        assertTrue(error is StepException && error.message!!.contains("identity"))
        assertEquals(1, requests.size)
        pageText = page()
        assertEquals(1, resolve().size)
    }

    @Test fun verifiedTvPathRequiresExactSeasonAndEpisodeAndNeverGuesses() = runBlocking {
        assertTrue(resolver.resolveAll("tv", 76479, "tt1190634", 0, 0).isEmpty())
        assertEquals(0, requests.size)
        pageText = page(76479, "tt1190634", tv = true)
        assertEquals(1, resolver.resolveAll("tv", 76479, "tt1190634", 1, 1).size)
        assertEquals("/series/tmdb-tv-76479/s-1/ep-1?embed=1", requests.first().path)
        requests.clear()
        val error = runCatching { resolver.resolveAll("tv", 76479, "tt1190634", 1, 2) }.exceptionOrNull()
        assertTrue(error is StepException && error.message!!.contains("identity"))
        assertEquals(1, requests.size)
    }

    @Test fun supportedPageRedirectsWorkAndMasterRedirectRebasesRelativeVideo() = runBlocking {
        canonicalTvRedirect = true
        masterLocation = "/moved/master.m3u8"
        pageText = page(76479, "tt1190634", tv = true)
        val row = resolver.resolveAll("tv", 76479, "tt1190634", 1, 1).single()
        assertEquals("$base/moved/master.m3u8", row.url)
        assertTrue(requests.any { it.path == "/series/tt1190634/s-01/ep-01?embed=1" })
        assertTrue(requests.any { it.requestUrl!!.encodedPath == "/moved/video-1080.m3u8" })
        assertFalse(requests.any { it.requestUrl!!.encodedPath == "/a/video-1080.m3u8" })
    }

    @Test fun playerPageCannotRedirectToAnotherOriginAndNextResolveStillWorks() = runBlocking {
        pageLocation = "https://elsewhere.example/watch/tt39390582"
        val error = runCatching { resolve() }.exceptionOrNull()
        assertTrue(error is StepException && error.message!!.contains("outside origin"))
        // A different brand is named and never requested (server classify.js reads it as moved).
        assertTrue(error!!.message!!, error.message!!.contains("moved to elsewhere.example, needs approval"))
        assertEquals(1, requests.size)
        pageLocation = null
        assertEquals(1, resolve().size)
    }

    /**
     * hdplay4u.tv -> hdplay4u.net (2026-12-23): the configured base's own redirect is a candidate (the
     * localhost fixture stands in for the same-brand rule, tested in RedirectMoveTest), one hop, adopted
     * only after the page proves the title there, then reused with the new Referer/Origin.
     */
    private class Moved(val pageBody: (String) -> String, val secondHop: String? = null) {
        val server = MockWebServer()
        val base = server.url("").toString().trimEnd('/')
        val seen = CopyOnWriteArrayList<RecordedRequest>()
        init {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    seen += request
                    val path = request.requestUrl!!.encodedPath
                    if (path.startsWith("/watch/")) {
                        secondHop?.let { return MockResponse().setResponseCode(301).setHeader("Location", it + request.path) }
                        return MockResponse().setBody(pageBody(base))
                    }
                    if (path.endsWith("master.m3u8")) return MockResponse().setBody(
                        "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Telugu\",LANGUAGE=\"te\",URI=\"te.m3u8\"\n" +
                            "#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x536,AUDIO=\"a\"\nv.m3u8")
                    return MockResponse().setBody("#EXTM3U\n#EXTINF:9000,\na.ts\n#EXT-X-ENDLIST\n")
                }
            }
        }
    }
    /** Any other localhost port counts as a sibling here; everything else uses the real rule. */
    private fun localRule(): (String, Int, String?) -> RedirectMove.Move? = { from, status, location ->
        val to = location?.let { from.toHttpUrlOrNull()?.resolve(it) }
        val f = from.toHttpUrlOrNull()
        if (to != null && f != null && status in setOf(301, 302, 307, 308) && to.host == f.host && to.port != f.port && to.encodedPath == f.encodedPath)
            RedirectMove.Move("${to.host}:${to.port}", status, origin = "http://${to.host}:${to.port}")
        else RedirectMove.candidate(from, status, location)
    }

    @Test fun sameBrandMoveIsFollowedOnceProvenThenReusedWithItsOwnReferer() = runBlocking {
        val moved = Moved({ b -> page(urls = listOf("$b/a/master.m3u8")) })
        try {
            val r = HubcloudResolver(client, base, localRule()) { clockNanos }
            pageLocation = "${moved.base}/watch/tt39390582?embed=1"
            val row = r.resolveAll("movie", 1709391, "tt39390582", 0, 0).single()
            assertEquals("${moved.base}/", row.headers["Referer"])
            assertEquals(moved.base, row.headers["Origin"])
            // The candidate got its own Referer, never the old host's.
            assertEquals("${moved.base}/", moved.seen.first().getHeader("Referer"))
            val oldPages = requests.count { it.requestUrl!!.encodedPath.startsWith("/watch/") }
            assertEquals(1, oldPages)
            // Adopted: the next resolve goes straight to the new host.
            assertEquals(1, r.resolveAll("movie", 1709391, "tt39390582", 0, 0).size)
            assertEquals(oldPages, requests.count { it.requestUrl!!.encodedPath.startsWith("/watch/") })
        } finally { moved.server.shutdown() }
    }

    @Test fun movedHostThatFailsTheTitleProofIsNotAdopted() = runBlocking {
        val moved = Moved({ b -> page(id = 1, urls = listOf("$b/a/master.m3u8")) })
        try {
            val r = HubcloudResolver(client, base, localRule()) { clockNanos }
            pageLocation = "${moved.base}/watch/tt39390582?embed=1"
            val error = runCatching { r.resolveAll("movie", 1709391, "tt39390582", 0, 0) }.exceptionOrNull()
            assertTrue(error?.message ?: "none", error is StepException && error.message!!.contains("identity"))
            assertEquals(1, moved.seen.size)
            // Not adopted: the next resolve asks the configured base again.
            pageLocation = null
            assertEquals(1, r.resolveAll("movie", 1709391, "tt39390582", 0, 0).size)
            assertEquals(2, requests.count { it.requestUrl!!.encodedPath.startsWith("/watch/") })
        } finally { moved.server.shutdown() }
    }

    @Test fun aSecondHopIsNeverFollowed() = runBlocking {
        val third = MockWebServer()
        val moved = Moved({ b -> page(urls = listOf("$b/a/master.m3u8")) }, secondHop = third.url("").toString().trimEnd('/'))
        try {
            val r = HubcloudResolver(client, base, localRule()) { clockNanos }
            pageLocation = "${moved.base}/watch/tt39390582?embed=1"
            val error = runCatching { r.resolveAll("movie", 1709391, "tt39390582", 0, 0) }.exceptionOrNull()
            assertTrue(error?.message ?: "none", error is StepException && error.message!!.contains("needs approval (second hop)"))
            assertEquals(0, third.requestCount)
        } finally { moved.server.shutdown(); third.shutdown() }
    }

    @Test fun noRedirectMakesNoExtraRequest() = runBlocking {
        val r = HubcloudResolver(client, base, localRule()) { clockNanos }
        assertEquals(1, r.resolveAll("movie", 1709391, "tt39390582", 0, 0).size)
        assertEquals(1, requests.count { it.requestUrl!!.encodedPath.startsWith("/watch/") })
    }

    // Review 2026-12-24 finding 2: a move is kept only once a source played there.
    @Test fun movedHostWithNoPlayableSourceIsNotAdopted() = runBlocking {
        val moved = Moved({ b -> page(urls = listOf("$b/a/media.m3u8")) })
        try {
            val r = HubcloudResolver(client, base, localRule()) { clockNanos }
            pageLocation = "${moved.base}/watch/tt39390582?embed=1"
            assertTrue(runCatching { r.resolveAll("movie", 1709391, "tt39390582", 0, 0) }.exceptionOrNull() is StepException)
            pageLocation = null
            assertEquals(1, r.resolveAll("movie", 1709391, "tt39390582", 0, 0).size)
            // Not adopted: the second resolve asked the configured base again.
            assertEquals(2, requests.count { it.requestUrl!!.encodedPath.startsWith("/watch/") })
        } finally { moved.server.shutdown() }
    }

    // The server retries a reset on the player page (providers/hubcloud.js); so does the APK.
    @Test fun aResetOnThePlayerPageIsTriedAgainOtherErrorsAreNot() = runBlocking {
        var resets = 0
        val flaky = client.newBuilder().addInterceptor { chain ->
            if (chain.request().url.encodedPath.startsWith("/watch/")) {
                if (++resets < 3) throw java.net.SocketException("Connection reset")
            }
            chain.proceed(chain.request())
        }.build()
        val r = HubcloudResolver(flaky, base) { clockNanos }
        assertEquals(1, r.resolveAll("movie", 1709391, "tt39390582", 0, 0).size)
        assertEquals(3, resets)
        var tries = 0
        val dead = client.newBuilder().addInterceptor { chain ->
            if (chain.request().url.encodedPath.startsWith("/watch/")) { tries++; throw java.net.UnknownHostException("hdplay4u.example") }
            chain.proceed(chain.request())
        }.build()
        assertNotNull(runCatching { HubcloudResolver(dead, base) { clockNanos }.resolveAll("movie", 1709391, "tt39390582", 0, 0) }.exceptionOrNull())
        assertEquals(1, tries)
    }

    @Test fun defaultOriginIsTheMovedHost() {
        assertEquals("https://hdplay4u.net", HubcloudResolver.ORIGIN)
    }

    @Test fun privateAndExecutableMediaUrlsAreRejectedBeforeAnyMediaRequest() = runBlocking {
        for (url in listOf("https://127.0.0.1/master.m3u8", "https://localhost/m.m3u8", "http://public.example/m.m3u8", "https://public.example@127.0.0.1/m.m3u8")) {
            assertFalse(HubcloudResolver.safeUrl(url))
            pageText = page(urls = listOf(url))
            requests.clear()
            assertTrue(runCatching { resolve() }.exceptionOrNull() is StepException)
            assertEquals(1, requests.size)
        }
        assertNull(HubcloudResolver.decodeUrl("javascript:alert(1)", key))
        assertNull(HubcloudResolver.decodeUrl("pa!~malformed!", key))
        assertNull(HubcloudResolver.decodeUrl(sealed("https://media.example/master.m3u8"), null))
        pageText = page()
        assertEquals(1, resolve().size)
    }

    @Test fun dnsResultsCannotRebindAPublicHostnameToPrivateAddresses() {
        for (value in listOf("127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.1.1", "0.0.0.0", "::1", "fd00::1"))
            assertTrue(value, HubcloudResolver.privateAddress(java.net.InetAddress.getByName(value)))
        assertFalse(HubcloudResolver.privateAddress(java.net.InetAddress.getByName("8.8.8.8")))
    }

    /** Wave 0 keeps the old reader: an earlier assignment of another kind is skipped for a later one. */
    @Test fun firstAssignmentOfAnotherKindIsSkippedForALaterOne() {
        val page = "window.__PA_PLAY__ = null; window.__PA_PLAY__ = \"x\"; window.__PA_PLAY__ = {\"v\":2};"
        assertEquals("2", HubcloudResolver.payload(page)?.get("v")?.toString())
        assertEquals("k1", HubcloudResolver.sealKey("window.__PA_SEAL_KEY__ = null; window.__PA_SEAL_KEY__ = \"k1\";"))
    }

    @Test fun pageAndJsonBoundsStopCollectionAndNextRequestStillWorks() = runBlocking {
        assertNull(HubcloudResolver.payload("window.__PA_PLAY__={\"a\":".repeat(70) + "{}" + "}".repeat(70)))
        assertNull(HubcloudResolver.payload("window.__PA_PLAY__={a: function(){return 1}}"))
        pageText = " ".repeat(1024 * 1024 + 1)
        assertTrue(runCatching { resolve() }.exceptionOrNull() is Exception)
        assertEquals(1, requests.size)
        pageText = page()
        assertEquals(1, resolve().size)
    }

    @Test fun cancellingPageCollectionStopsFollowingRequestsAndNextResolveWorks() = runBlocking {
        hangPage = true
        val job = launch { resolve() }
        assertNotNull(withContext(Dispatchers.IO) { server.takeRequest(5, TimeUnit.SECONDS) })
        job.cancelAndJoin()
        assertEquals(1, requests.size)
        hangPage = false
        assertEquals(1, withTimeout(5_000) { resolve() }.size)
    }

    @Test fun partialVersionsStayMarkedAndTheNextSuccessfulResolveClearsTheMarker() = runBlocking {
        pageText = page(urls = listOf("$base/a/master.m3u8", "$base/b/master.m3u8"))
        failSecond = true
        assertTrue(resolve().single().incomplete)
        failSecond = false
        val rows = resolve()
        assertEquals(2, rows.size)
        assertTrue(rows.none { it.incomplete })
    }

    @Test fun ownDeadlineKeepsCompletedVersionsAndTheNextResolveCompletesNormally() = runBlocking {
        pageText = page(urls = listOf("$base/a/master.m3u8", "$base/b/master.m3u8"))
        hangSecond = true
        val partial = withTimeout(5_000) { resolver.resolveAll("movie", 1709391, "tt39390582", 0, 0, budgetMs = 1_000) }
        assertTrue(partial.single().incomplete)
        hangSecond = false
        val next = resolve()
        assertEquals(2, next.size)
        assertTrue(next.none { it.incomplete })
    }

    @Test fun versionsWhoseMediaPathMatchesKeepDistinctSourceKeys() = runBlocking {
        pageText = page(urls = listOf("$base/a/master.m3u8?version=first", "$base/a/master.m3u8?version=second"))
        val rows = resolve()
        assertEquals(2, rows.size)
        assertEquals(2, rows.map { it.key }.distinct().size)
    }

    @Test fun completedShortVideoIsDroppedButUnknownOrRecoveredDurationIsKept() = runBlocking {
        shortVideo = true
        assertTrue(resolve().isEmpty())
        shortVideo = false
        assertEquals(1, resolve().size)
    }

    @Test fun aShorterVersionOfAFilmIsKeptWithItsLength() = runBlocking {
        // 100 of 150 min (0.67): a shorter version, not the wrong title. The player's
        // two-level rule (strict with sameNameFilm) decides; the row must reach the list.
        videoSec = 6000
        val rows = resolve()
        assertEquals(1, rows.size)
        assertEquals(6000.0, rows.single().durationSec!!, 0.0)
        // Under 0.6 of the runtime (85 of 150 min): still dropped.
        videoSec = 5100
        assertTrue(resolve().isEmpty())
    }

    @Test fun pageRateLimitIsNotCachedAsAnEmptyTitleAndNextResolveWorks() = runBlocking {
        pageStatus = 429
        val error = runCatching { resolve() }.exceptionOrNull()
        assertTrue(error is StepException && error.code == 429)
        assertEquals(1, requests.size)
        pageStatus = 200
        assertTrue(runCatching { resolve() }.exceptionOrNull() is SelfImposedSkip)
        assertEquals(1, requests.size)
        clockNanos += 60_000_000_000L
        assertEquals(1, resolve().size)
    }

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

    /** A v2 page as HDPlay4u ships it: empty m3u8_url, URLs sealed in `k` with [secret]. */
    private fun v2Page(secret: String, urls: List<String>, rv: List<String> = emptyList(), version: String = "2", n: Long = 4321, m: Long = 150_000,
        thumbs: List<String> = emptyList()): String {
        val salt = "0123456789abcdef"
        val patches = urls.mapIndexed { i, u -> """[["p","streams",$i,"m3u8_url"],"$u"]""" } + thumbs +
            """[["p","item","video_url"],"${urls.first()}"]""" + """[["p","rv"],[${rv.joinToString(",") { "\"$it\"" }}]]"""
        val cipher = HubcloudResolver.keystreamXor(sha("$salt:$n:$secret".toByteArray()), "[${patches.joinToString(",")}]".toByteArray())
        val k = """{"v":$version,"s":"$salt","c":"${hex(sha("$salt$n".toByteArray()))}","m":$m,"b":"${Base64.getEncoder().encodeToString(cipher)}"}"""
        val streams = urls.joinToString(",") { """{"m3u8_url":"","thumbs_vtt_url":"","label":null}""" }
        return """<script>window.__PA_SEAL_KEY__="$key";window.__PA_PLAY__={"ok":true,"item":{"tmdb_id":1709391,"imdb_id":"tt39390582","runtime_minutes":150,"video_url":""},"streams":[$streams],"k":$k};</script>"""
    }

    private suspend fun resolveWith(secrets: List<String>) =
        resolver.resolveAll("movie", 1709391, "tt39390582", 0, 0, sealSecrets = secrets)

    /** Only the `k` object from the live tt39390582 page, 2026-12-19 (scratchpad hub/p.html). */
    private val liveK = """{"v":2,"s":"ef5dbd6ce73118a7","c":"6e05dd3c34300bf27de2bc7248b5fee0203bf118932fa4ad83949a0b09bd9f3b","m":150000,"b":"sG+sVqXJbfSp5cU7NEHmmVaoEZtxjb4zQzIaVbkLBJei9Qvi9egtIqiM6hwC2TrAxhnol8YgBbPA0AV5LfmrGIpru7zImXQzq6zwyYmLedNqOFep7rrezLqiFZ/+ypsirFFSp3bTdEdR5qv8JYGX33Iy0RlC6awh1YtOpVPuz6noGjrCCFCOirW7MpXTJSYncPJ3QjO1ydSTGy3CPf9Arlq23pE/Hjy9qZREw+buwcfw1NyJKvJTaLQyxnPpvV5bda5LOudyIwYuoeU2ZOPeQDfjJ+XIEvnawIg4Ou55a6YaFApkls5tXQThzKKL/FVDFsckfYJ7QWhaSJfMh+6jz4W4eEMVbNr4eWkK3+cSJ0gBQNaSalyGxxM1lOfAd+woQ8mj/UMDiOc0LXS3pspGsMkSSqnePSHQCoE4Q9IzPDtpWCnpALxZpVgU7pmUSixqREsXuEkN/JOhY9B94dOzCWtC/iBqoZKuH7Lm3Fzp9Q/jI0scL8bJIHBUWv1oGQNoDTiPrFCky9r4N1Fx/LAQeNQYzb3EcFwmM3CikFX2DT2tadqtlIUcwGimsBMMwxTzLsiAgrc4MbNM8YLPSaoDIoPq6LtKbmLebHVke7FQCF3pbwmlODfhTTYexVK+l+0dWOAFNUYnXwU713XLaS3gCcB7wP5bLOUWPscu4hOMRXvKV5zc/5r6UknLVAqTmM2e1L99nk0ZKdsLeX5eAuLY4FXKYn/qb3NFFwJAvL5PRKpPTnaijX5p+MVtdQXWUTZltAt5yNq07MAz+kZwjraQ5aZbHevM8WLOjDN/xPaK4fuSba3qz6xJ9X8yxun6kYvVl1tucSsREsdJrnDOr56NJgQHSEaLoZuwRo/poOKSoVvbzxbPeXfEUSwZhkjUTYL4aS2GH29qnCiEb8aAUKsU+7Rs7KW+A8UkWgvtVnifihXeqIKcYs/cgJQE5KEWiHUvYoOwyUPxwkEUq5mZX8tQPPlDXxLJCP9aTWmmrw8+Iei0q4XTJQe+D8rjwLlSM6FsUKTjSZwwH0xtWMaBs/Lq98RCppxhbovwpkvzCCNrys/QvPo+0Qx7Q/H31PL/G9ccmruHhDx61Le9QWh9bv14p0KkIJll9k97k7AcSvtEdPr22JjrZT6+UUuC3LAGE/h0xD6IUbvfJ+2kiebM4PPyMRKdKbdX+yc8zLHyG8lMyNuEblFJvA4fUMj4yrumuw6w/FkJx4fdkUdV2Pl6TOAm6RL1M5wVK+LSUYVejOKcoCE5EJda9SKtuuUdJkPTlTJmYd4JzvOxNfNfFQbcD+qKQpFT/dxhaxcZOoFWzMO1WSMxITdouY974gd0ydkT9+atzRbi5AbuJNgnHcopnBE3u0kVz3STH1VX1WrZ62jbzIMJdaawUR0mLXps38X4xDpNbmpl8vCcw+kDm7pkNPiOKHSBBY49AyRREz2eZ6vAE3GwVcr99qTrk0sbyaylX+4cuWrmQMf8/FhVmxw8+7xbxUWJsNcZvnbOXzR+RZAnkGMyjGG7nvJ2LRTC2OXqZSClyiNKZ0nPWA3S2QgqqaGN66Ib2bopzDMuSa55kIBrjdWyRCBmF7wYutXhDT87THMPGQ=="}"""

    @Test fun liveV2VectorDecodesToTheRealMasterAndRelayHosts() = runBlocking {
        val k = Json.parseToJsonElement(liveK) as JsonObject
        HubcloudResolver.decodeV2(k, HubcloudResolver.SEAL_SECRETS) // JIT warm-up
        val runs = (1..5).map { val t0 = System.nanoTime(); val out = HubcloudResolver.decodeV2(k, HubcloudResolver.SEAL_SECRETS); (System.nanoTime() - t0) / 1_000_000.0 to out }
        val (_, out) = runs.last()
        println("HUBCLOUD_V2_DECODE_MS jvm=${System.getProperty("java.version")} runs=${runs.map { "%.1f".format(it.first) }} n=${HubcloudResolver.proofOfWork("ef5dbd6ce73118a7", "6e05dd3c34300bf27de2bc7248b5fee0203bf118932fa4ad83949a0b09bd9f3b", 150_000)}")
        assertEquals("https://neopulse.vip/range/Rqg7F_uwvchksm8Xo35POvjtfGEzQCynSumrNlniYto-PsmITbobOQq2-bcpA3K4ItIPqogW1ViLmiNpt0eiDIy2iTGEemtZeWS5QAbggI50qxP1ic3PJA.js", out.urls[0])
        assertEquals(listOf("https://furiosamedia.vip", "https://zephyrin.fyi", "https://motoko.vip"), out.relays)
        assertEquals(55_902L, HubcloudResolver.proofOfWork("ef5dbd6ce73118a7", "6e05dd3c34300bf27de2bc7248b5fee0203bf118932fa4ad83949a0b09bd9f3b", 150_000))
    }

    @Test fun liveV2VectorAlsoCarriesTheSeekThumbnailUrlsOnTheMasterHost() = runBlocking {
        val out = HubcloudResolver.decodeV2(Json.parseToJsonElement(liveK) as JsonObject, HubcloudResolver.SEAL_SECRETS)
        val t = out.thumbs[0]!!
        assertTrue(t.first, Regex("https://neopulse\\.vip/range/[A-Za-z0-9_-]+\\.css").matches(t.first))
        assertTrue(t.second!!, Regex("https://neopulse\\.vip/range/[A-Za-z0-9_-]+\\.html").matches(t.second!!))
        assertEquals(t, out.itemThumbs)
    }

    @Test fun v2RowKeepsTheThumbnailUrlsWithTheRowHeadersAndNeverFetchesThem() = runBlocking {
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"), thumbs = listOf(
            """[["p","streams",0,"thumbs_vtt_url"],"$base/range/t.css"]""", """[["p","streams",0,"thumbs_sprite_url"],"$base/range/s.html"]"""))
        val row = resolveWith(listOf(testSecret)).single()
        assertEquals("$base/range/t.css", row.thumbnails?.vtt)
        assertEquals("$base/range/s.html", row.thumbnails?.sprite)
        assertEquals(row.headers, row.thumbnails?.headers)
        assertEquals("$base/", row.thumbnails?.headers?.get("Referer"))
        assertTrue(requests.none { it.path!!.contains("/range/t.css") || it.path!!.contains("/range/s.html") })
    }

    @Test fun v2ItemThumbnailsStandInAndThumbnailsAloneAreNoMaster() = runBlocking {
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"), thumbs = listOf("""[["p","item","thumbs_url"],"$base/range/i.css"]"""))
        assertEquals("$base/range/i.css", resolveWith(listOf(testSecret)).single().thumbnails?.vtt)
        // Thumbnail URLs alone are not a master: the payload is refused like any other with no URL.
        val salt = "0123456789abcdef"; val n = 77L
        val plain = """[[["p","streams",0,"thumbs_vtt_url"],"$base/range/t.css"]]""".toByteArray()
        val cipher = HubcloudResolver.keystreamXor(sha("$salt:$n:$testSecret".toByteArray()), plain)
        val k = Json.parseToJsonElement("""{"v":2,"s":"$salt","c":"${hex(sha("$salt$n".toByteArray()))}","m":1000,"b":"${Base64.getEncoder().encodeToString(cipher)}"}""") as JsonObject
        val refused = runCatching { HubcloudResolver.decodeV2(k, listOf(testSecret), testBase = base) }.exceptionOrNull()
        assertTrue("$refused", refused is StepException && refused.message!!.contains("no seal secret decodes"))
    }

    @Test fun v2RoundTripBuildsTheRowFromTheRealMasterWithEveryTaggedTrack() = runBlocking {
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"))
        val row = resolveWith(listOf(testSecret)).single()
        assertEquals("$base/range/tok.js", row.url)
        assertEquals(12, row.audio.size)
        assertEquals(2, row.audio.count { it.language == "te" })
        assertTrue(row.audio.all { it.tagged })
        assertEquals(listOf(804, 536, 302), row.levels.map { it.height })
        assertFalse(row.incomplete)
    }

    @Test fun v2FallsBackToTheNextSecretWhenTheFirstIsRotatedOut() = runBlocking {
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"))
        assertEquals(1, resolveWith(listOf(otherSecret, testSecret)).size)
    }

    @Test fun v2WithNoFittingSecretFailsClearlyBeforeAnyMediaRequest() = runBlocking {
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"))
        val error = runCatching { resolveWith(listOf(otherSecret, "33".repeat(32))) }.exceptionOrNull()
        assertTrue("$error", error is StepException && error.message!!.contains("no seal secret decodes") && error.message!!.contains("2 tried"))
        assertEquals(1, requests.size)
        assertEquals(1, resolveWith(listOf(testSecret)).size)
    }

    @Test fun v1PageStillUsesItsOwnUrlAndIgnoresK() = runBlocking {
        pageText = page().replace("]};</script>", "],\"k\":{\"v\":9}};</script>")
        val row = resolveWith(listOf(otherSecret)).single()
        assertEquals("$base/a/master.m3u8", row.url)
        assertEquals(12, row.audio.size)
    }

    @Test fun unknownPayloadVersionIsAClearFailure() = runBlocking {
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"), version = "3")
        val error = runCatching { resolveWith(listOf(testSecret)) }.exceptionOrNull()
        assertTrue("$error", error is StepException && error.message!!.contains("Unsupported player data version 3"))
        assertEquals(1, requests.size)
        pageText = page().replace("\"m3u8_url\":\"${sealed("$base/a/master.m3u8")}\"", "\"m3u8_url\":\"\"")
        val missing = runCatching { resolveWith(listOf(testSecret)) }.exceptionOrNull()
        assertTrue("$missing", missing is StepException && missing.message!!.contains("no v2 payload"))
    }

    @Test fun proofOfWorkHonoursTheCounterLimitAndCancellation() = runBlocking {
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"), n = 5000, m = 4999)
        val error = runCatching { resolveWith(listOf(testSecret)) }.exceptionOrNull()
        assertTrue("$error", error is StepException && error.message!!.contains("proof of work not found within 4999"))
        val t0 = System.nanoTime()
        val cancelled = runCatching { withTimeout(100) { HubcloudResolver.proofOfWork("salt", "00".repeat(32), Long.MAX_VALUE) } }.exceptionOrNull()
        val ms = (System.nanoTime() - t0) / 1_000_000
        println("HUBCLOUD_V2_POW_CANCEL_MS $ms")
        assertTrue("$cancelled", cancelled is TimeoutCancellationException)
        assertTrue("cancel took $ms ms", ms < 1_000)
    }

    @Test fun failedMasterRetriesTheSamePathOnARelayHostAndSkipsTheBadHostFor12h() = runBlocking {
        rangeFail = true
        pageText = v2Page(testSecret, listOf("$base/range/tok.js?x=1"), rv = listOf(relayBase))
        val row = resolveWith(listOf(testSecret)).single()
        assertEquals("$relayBase/range/tok.js?x=1", row.url)
        assertEquals(12, row.audio.size)
        assertTrue(row.audio.all { it.uri!!.startsWith("$relayBase/") })
        assertFalse(row.incomplete)
        assertEquals(1, requests.count { it.requestUrl!!.encodedPath.startsWith("/range/") })
        assertTrue(relayRequests.all { it.getHeader("Referer") == "$base/" && it.getHeader("Origin") == base })
        // The failed host is skipped for 12 h; the relay that worked goes first.
        assertEquals(listOf(relayBase), resolver.hostOrder(listOf(base, relayBase)))
        rangeFail = false
        assertEquals("$relayBase/range/tok.js?x=1", resolveWith(listOf(testSecret)).single().url)
        assertEquals(1, requests.count { it.requestUrl!!.encodedPath.startsWith("/range/") })
        clockNanos += 12L * 3600 * 1_000_000_000L + 1
        assertEquals(listOf(relayBase, base), resolver.hostOrder(listOf(base, relayBase)))
        // Hosts outside this title's own list are never used, even if they worked before.
        val relayed = relayRequests.size
        pageText = v2Page(testSecret, listOf("$base/range/other.js"))
        assertEquals("$base/range/other.js", resolveWith(listOf(testSecret)).single().url)
        assertEquals(relayed, relayRequests.size)
    }

    @Test fun everyHostFailingKeepsTheLastErrorAndAllHostsAreTriedAgainLater() = runBlocking {
        rangeFail = true
        // What a host answers without the right Referer: a redirect to a plain HTML page.
        relay.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) =
            if (request.requestUrl!!.encodedPath == "/home") MockResponse().setBody("<html>search</html>") else MockResponse().setResponseCode(302).setHeader("Location", "/home") }
        pageText = v2Page(testSecret, listOf("$base/range/tok.js"), rv = listOf(relayBase))
        val error = runCatching { resolveWith(listOf(testSecret)) }.exceptionOrNull()
        assertTrue("$error", error is StepException && error.message!!.contains("not an HLS playlist"))
        // Both hosts marked bad: still tried, never a self-made outage.
        requests.clear()
        rangeFail = false
        assertEquals(1, resolveWith(listOf(testSecret)).size)
    }

    @Test fun sealSecretsConfigKeepsValidHexAndFallsBackToTheBuiltIn() {
        assertEquals(HubcloudResolver.SEAL_SECRETS, ResolveConfig().hubcloud.sealSecrets)
        assertEquals(listOf(testSecret, otherSecret), ResolveConfig.parse("""{"hubcloud":{"sealSecrets":["$testSecret","not-hex","${otherSecret.uppercase()}"]}}""").hubcloud.sealSecrets)
        assertEquals(HubcloudResolver.SEAL_SECRETS, ResolveConfig.parse("""{"hubcloud":{"sealSecrets":[]}}""").hubcloud.sealSecrets)
        assertEquals(HubcloudResolver.SEAL_SECRETS, ResolveConfig.parse("""{"hubcloud":{"sealSecrets":"$testSecret"}}""").hubcloud.sealSecrets)
    }

    /** Real provider requests are explicit opt-in; results never print stream credentials. */
    @Test fun liveMovieAndVerifiedEpisodeWhenExplicitlyEnabled() = runBlocking {
        org.junit.Assume.assumeTrue(System.getenv("CHITRAM_LIVE_HUBCLOUD_NATIVE") == "1")
        val live = HubcloudResolver(client)
        withTimeout(25_000) {
            val movie = live.resolveAll("movie", 1709391, "tt39390582", 0, 0)
            println("HUBCLOUD_NATIVE_LIVE movie rows=${movie.size} tracks=${movie.sumOf { it.audio.size }} languages=${movie.flatMap { it.audio }.map { it.language }.distinct()} levels=${movie.flatMap { it.levels }.map { it.height }.distinct()}")
            assertTrue("Live movie must return a real playable master", movie.isNotEmpty())
            val episode = live.resolveAll("tv", 76479, "tt1190634", 1, 1)
            println("HUBCLOUD_NATIVE_LIVE episode rows=${episode.size} tracks=${episode.sumOf { it.audio.size }} languages=${episode.flatMap { it.audio }.map { it.language }.distinct()} levels=${episode.flatMap { it.levels }.map { it.height }.distinct()}")
            assertTrue("Live episode must return a real playable master", episode.isNotEmpty())
        }
    }

    @Test fun filmWithoutAnImdbIdIsReadAtItsTmdbAddress() = runBlocking {
        for (imdb in listOf(null, "", "nonsense")) {
            requests.clear()
            assertEquals(1, resolver.resolveAll("movie", 1709391, imdb, 0, 0).size)
            assertEquals("/watch/tmdb-1709391?embed=1", requests.first().path)
        }
    }

    @Test fun missingEpisodeSentToAnotherEpisodeIsNotListedAndPlaysNothing() = runBlocking {
        pageText = page(id = 76479, imdb = "tt1190634", tv = true)
        episodeLocation = "/series/tt1190634/s-01/ep-01"
        assertTrue(resolver.resolveAll("tv", 76479, "tt1190634", 1, 99).isEmpty())
        assertTrue(requests.none { it.path!!.contains("master") })
        // Another series there is still a fault, never "not listed".
        pageText = page(id = 5, imdb = "tt5", tv = true)
        assertTrue(runCatching { resolver.resolveAll("tv", 76479, "tt1190634", 1, 99) }.exceptionOrNull() is StepException)
    }
}
