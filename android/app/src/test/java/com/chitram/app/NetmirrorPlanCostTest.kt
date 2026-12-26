package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.NetmirrorConfig
import com.chitram.app.resolve.NetmirrorResolver
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList

/**
 * NewTV as measured 2026-12-26 (scratchpad netmirror-design.md, live runs 1-3):
 * search.php matches a substring of the upstream title, so the full TMDB title
 * "Pushpa: The Rise - Part 1" finds nothing and "Pushpa" finds every language
 * version, each titled "(Telugu)", "(Hindi)"... Prime Video ids mix letters and digits.
 * The fixture's request counts are the APK's budget: 24 calls a 5 min window.
 */
class NetmirrorPlanCostTest {
    private data class Entry(val id: String, val title: String, val year: Int, val langs: List<String>, val audio: List<String> = emptyList(), val series: Boolean = false)

    private val catalogue = mapOf(
        "nf" to listOf(Entry("81252029", "Ala Vaikunthapurramuloo", 2020, listOf("Telugu"))),
        "pv" to listOf(
            Entry("0QH32UG7NRSFRGZT78NFD6KED7", "Pushpa: The Rise (Hindi)", 2021, listOf("Hindi")),
            Entry("0JSVEYV0WDR309IGE4QL8LJZEQ", "Pushpa: The Rise (Telugu)", 2021, listOf("Telugu")),
            Entry("0MOV65D4N81X87TM4888R91GXV", "Pushpa: The Rise (Malayalam)", 2021, listOf("Malayalam")),
            Entry("0RN8RFD7AWC58BYKD0XUER40CO", "Pushpa: The Rise (Tamil)", 2021, listOf("Tamil")),
            Entry("0QST3JPUSHPAVALLI00000000", "Pushpavalli", 2017, listOf("Hindi")),
            Entry("0MOCF8XLA6VQYGKPHY11I6H5JW", "Dhootha", 2023, listOf("Hindi", "Kannada", "Malayalam", "Tamil", "Telugu"),
                listOf("hin", "kan", "mal", "tam", "tel"), series = true),
            Entry("0G2G9F9BZAJUW8XZ2RQ5N3MRBS", "Sita Ramam", 2022, listOf("Kannada", "Malayalam", "Tamil", "Telugu"), listOf("kan", "mal", "tam", "tel")),
        ),
        "hs" to listOf(Entry("1260089542", "Bheemla Nayak", 2022, listOf("Telugu"), listOf("tel"))),
    )

    private val servers = mutableListOf<MockWebServer>()
    private val seen = CopyOnWriteArrayList<String>()
    private var clock = 2_000_000_000_000L
    /** Where checknewtv.php points; a test may move it. */
    private var apiBase = ""

    private fun fake(): MockWebServer {
        val s = MockWebServer()
        s.dispatcher = object : Dispatcher() {
            override fun dispatch(r: RecordedRequest): MockResponse {
                val p = r.requestUrl!!.encodedPath
                val me = s.url("/").toString().trimEnd('/')
                seen += "${r.requestUrl!!.port}$p${r.requestUrl!!.queryParameter("s")?.let { "?s=$it" } ?: ""}|${r.getHeader("Ott").orEmpty()}"
                fun json(x: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(x)
                if (p == "/checknewtv.php") return json("""{"token_hash":"${Base64.getEncoder().encodeToString(apiBase.toByteArray())}"}""")
                if (p == "/newtv/otp.php") return json("""{"status":"ok","usertoken":"T"}""")
                if (p == "/newtv/ott.php") return json("""{"ott":[{"value":"nf"},{"value":"pv"},{"value":"hs"}]}""")
                val ott = r.getHeader("Ott").orEmpty()
                val all = catalogue[ott].orEmpty()
                fun byId() = all.first { it.id == r.requestUrl!!.queryParameter("id") || "EP-${it.id}" == r.requestUrl!!.queryParameter("id") }
                if (p == "/newtv/search.php") {
                    val q = r.requestUrl!!.queryParameter("s")!!.lowercase()
                    val rows = all.filter { it.title.lowercase().contains(q) }.joinToString(",") { """{"id":"${it.id}","t":"${it.title}"}""" }
                    return json("""{"searchResult":[$rows]}""")
                }
                if (p == "/newtv/post.php") {
                    val e = byId()
                    val langs = e.langs.joinToString(",") { """{"l":"$it"}""" }
                    val eps = if (e.series) """"type":"t","season":[{"id":"S1-${e.id}","s":"Season 1","selected":"true"}],"episodes":[{"id":"EP-${e.id}","ep":"E1","sNum":"S1"}]""" else """"type":"m","episodes":[]"""
                    return json("""{$eps,"year":"${e.year}","main_id":"${e.id}","lang":[$langs]}""")
                }
                if (p == "/newtv/player.php") {
                    byId()
                    return json("""{"status":"ok","video_link":"$me/media/${r.requestUrl!!.queryParameter("id")}.m3u8","referer":"$me/"}""")
                }
                if (p.startsWith("/media/")) {
                    val id = p.substringAfterLast('/').substringBefore('.')
                    // An episode plays from its own id ("EP-..."), as the live episode masters do.
                    val e = catalogue.values.flatten().first { it.id == id.removePrefix("EP-") }
                    val audio = e.audio.joinToString("") { "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"$it\",NAME=\"$it\",URI=\"a/$it.m3u8\"\n" }
                    val subs = "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"subs\",NAME=\"English\",LANGUAGE=\"en-us\",URI=\"$me/subs/$id/en-us.m3u8\"\n"
                    return MockResponse().setBody("#EXTM3U\n$audio$subs#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,SUBTITLES=\"subs\"\n$me/files/$id/1080p/1080p.m3u8\n" +
                        "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n$me/files/$id/720p/720p.m3u8\n")
                }
                return MockResponse().setResponseCode(404)
            }
        }
        s.start(); servers += s
        return s
    }

    @After fun teardown() { servers.forEach { runCatching { it.shutdown() } } }

    private fun api(port: Int? = null) = seen.count { (port == null || it.startsWith("$port/")) && (it.contains("/checknewtv.php") || it.contains("/newtv/")) }
    private fun searches() = seen.count { it.contains("/newtv/search.php") }
    private fun langs(rows: List<Resolved>) = rows.flatMap { it.languages }.map { it.lowercase() }.toSet()

    private suspend fun play(r: NetmirrorResolver, cfg: NetmirrorConfig, type: String, title: String, year: Int, s: Int = 0, e: Int = 0, onRow: (Resolved) -> Unit = {}) =
        r.resolve(cfg, type, title, year, s, e, onRow = onRow)

    /** Pushpa cost 19 calls (8 searches) in live run 2; the head spelling finds all four versions in one search per catalogue. */
    @Test fun pushpaFindsEveryLanguageWithTheHeadSpellingFirst() = runBlocking {
        val s = fake(); val base = s.url("/").toString().trimEnd('/'); apiBase = base
        val r = NetmirrorResolver(OkHttpClient(), now = { clock })
        val order = mutableListOf<Resolved>()
        val rows = play(r, NetmirrorConfig(domains = listOf(base), maxCalls = 24), "movie", "Pushpa: The Rise - Part 1", 2021) { order += it }
        assertEquals(setOf("hindi", "telugu", "malayalam", "tamil"), langs(rows))
        assertEquals("every version, nothing lost", 4, rows.size)
        assertTrue("2 searches (nf miss, pv hit), got ${searches()}: $seen", searches() <= 2)
        assertTrue("the Telugu version arrives first: ${order.map { it.languages }}", NetmirrorResolver.hasTelugu(order.first()))
        assertTrue("subtitles stay in the master", rows.all { it.levels.isNotEmpty() })
    }

    /** Owner target: Pushpa, Bheemla Nayak and Dhootha S1E1 inside one 24-call window, with every language. */
    @Test fun threeTitlesFitOneWindow() = runBlocking {
        val s = fake(); val base = s.url("/").toString().trimEnd('/'); apiBase = base
        val r = NetmirrorResolver(OkHttpClient(), now = { clock })
        val cfg = NetmirrorConfig(domains = listOf(base), maxCalls = 24)
        val pushpa = play(r, cfg, "movie", "Pushpa: The Rise - Part 1", 2021)
        val bheemla = play(r, cfg, "movie", "Bheemla Nayak", 2022)
        val dhootha = play(r, cfg, "tv", "Dhootha", 2023, 1, 1)
        assertEquals(setOf("hindi", "telugu", "malayalam", "tamil"), langs(pushpa))
        assertEquals(setOf("telugu"), langs(bheemla))
        assertEquals(setOf("hindi", "kannada", "malayalam", "tamil", "telugu"), langs(dhootha))
        assertTrue("calls ${api()} within 24: $seen", api() <= 24)
    }

    /** A mirror that refuses connections is not asked first again: the one that answered is remembered, also across restarts. */
    @Test fun theDiscoveryMirrorThatAnsweredIsAskedFirst() = runBlocking {
        val s = fake(); val base = s.url("/").toString().trimEnd('/'); apiBase = base
        val asked = CopyOnWriteArrayList<String>()
        val client = OkHttpClient.Builder().addInterceptor { c -> asked += "${c.request().url.host}:${c.request().url.port}"; c.proceed(c.request()) }.build()
        val dead = "http://127.0.0.1:1"
        val kv = MemoryKeyValue()
        val cfg = NetmirrorConfig(domains = listOf(dead, base), maxCalls = 24)
        assertEquals(1, play(NetmirrorResolver(client, now = { clock }, kv = kv), cfg, "movie", "Bheemla Nayak", 2022).size)
        assertEquals("the dead mirror was tried once", 1, asked.count { it == "127.0.0.1:1" })
        // A cold start: a new resolver with the same store.
        clock += 11 * 60_000
        assertEquals(1, play(NetmirrorResolver(client, now = { clock }, kv = kv), cfg, "movie", "Sita Ramam", 2022).size)
        assertEquals("not asked again after the restart", 1, asked.count { it == "127.0.0.1:1" })
    }

    /** The API host moved inside the 10 min base cache: the next resolve finds the new base instead of failing for 10 min. */
    @Test fun aDeadApiBaseIsDroppedAndTheNextResolveRediscovers() = runBlocking {
        val discovery = fake(); val a = fake(); val b = fake()
        val mirror = discovery.url("/").toString().trimEnd('/')
        apiBase = a.url("/").toString().trimEnd('/')
        val r = NetmirrorResolver(OkHttpClient(), now = { clock })
        val cfg = NetmirrorConfig(domains = listOf(mirror), maxCalls = 50)
        assertEquals(1, play(r, cfg, "movie", "Bheemla Nayak", 2022).size)
        a.shutdown()
        apiBase = b.url("/").toString().trimEnd('/')
        runCatching { play(r, cfg, "movie", "Sita Ramam", 2022) }
        clock += 1_000
        val rows = play(r, cfg, "tv", "Dhootha", 2023, 1, 1)
        assertEquals("rows from the new base within the old base's cache window", 1, rows.size)
        assertTrue("the new base answered", api(b.port) > 0)
    }
}
