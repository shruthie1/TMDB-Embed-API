package com.chitram.app

import com.chitram.app.resolve.PathFinder
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Client self-heal spec 2.3, from trimmed excerpts of mapple.fun's own page scripts
 * (S/client-check/raw/mapple-curl, 2026-12-26: /api/ui/session and /api/encrypt renamed).
 */
class MapplePathFinderTest {
    private val base = "https://mapple.test"

    private fun res(path: String): String? = javaClass.classLoader!!.getResource("fixtures/mapple-repair/$path")?.readText()
    private val html = res("watch.html")!!

    /** The fixture site: chunks with an excerpt answer it, the rest answer an empty script. */
    private val fetched = ArrayList<String>()
    private suspend fun script(url: String): String {
        fetched += url
        val name = url.substringAfterLast('/').substringBefore('?')
        return res("js/$name") ?: "/* empty chunk */"
    }

    private val old = mapOf("sessionPath" to "/api/ui/session", "mediaSessionPath" to "/api/media-session", "encryptPath" to "/api/encrypt")
    private fun finder() = PathFinder(OkHttpClient(), "UA", PathFinder.Budget())

    @Test fun findsTodaysRenamesFromTheSiteScripts() = runBlocking {
        val r = finder().scan(html, PathFinder.dplOf(html), old, "sessionPath", PathFinder.MAPPLE_RULES, base, ::script)
        r as PathFinder.Result.Found
        assertEquals("45d933d0-2557-400e-bf1c-7e33cd3a11d2", r.dpl)
        assertEquals(listOf("/api/ui/bootstrap"), r.targets["sessionPath"])
        assertEquals("/api/media/prepare", r.targets["encryptPath"]!!.first())
        // media-session is still in the scripts: not a target.
        assertFalse(r.targets.containsKey("mediaSessionPath"))
        // Stops once every field is decided: chunk 29 of 39 holds the media-session literal.
        assertEquals(29, fetched.size)
        assertTrue(fetched.all { it.startsWith("$base/_next/static/chunks/") && it.contains("?dpl=") })
    }

    @Test fun oldPathStillInScriptsIsNotARename() = runBlocking {
        // A 403 from a rate limit or a block: the configured value is still used by the site.
        val cur = old + ("sessionPath" to "/api/action-session")
        val r = finder().scan(html, null, cur, "sessionPath", PathFinder.MAPPLE_RULES, base, ::script)
        assertTrue(r.toString(), r is PathFinder.Result.NotRenamed)
    }

    @Test fun oneRenamedPathIsTheOnlyTarget() = runBlocking {
        val cur = old + ("sessionPath" to "/api/ui/bootstrap")
        val r = finder().scan(html, null, cur, "encryptPath", PathFinder.MAPPLE_RULES, base, ::script) as PathFinder.Result.Found
        assertEquals(setOf("encryptPath"), r.targets.keys)
        assertEquals("/api/media/prepare", r.targets.getValue("encryptPath").first())
    }

    @Test fun scriptUrlsAreSameOriginAndCapped() {
        val page = """<script src="https://evil.example/_next/static/chunks/a.js"></script>
            <script src="/_next/static/chunks/b.js?dpl=x1y2"></script>""" +
            (1..60).joinToString("") { "\"/_next/static/chunks/c$it.js\"" }
        val urls = PathFinder.scriptUrls(page, base)
        assertEquals(PathFinder.MAX_SCRIPTS, urls.size)
        assertEquals("$base/_next/static/chunks/b.js?dpl=x1y2", urls.first())
        assertTrue(urls.none { it.contains("evil") })
        assertEquals(39, PathFinder.scriptUrls(html, base).size)
    }

    @Test fun rankingPrefersNamedConstantsAndSkipsOtherFeatures() {
        val seen = listOf("/api/action-session", "/api/session-x", "/api/ui/bootstrap", "/api/turnstile-config", "/api/mapple/files/")
        val names = mapOf("/api/ui/bootstrap" to "UI_BOOTSTRAP_PATH")
        val rule = PathFinder.MAPPLE_RULES.first { it.field == "sessionPath" }
        assertEquals(listOf("/api/ui/bootstrap", "/api/session-x"), PathFinder.rank(rule, seen, names, emptySet()))
        // A value another field still uses is never a candidate.
        assertEquals(listOf("/api/session-x"), PathFinder.rank(rule, seen, names, setOf("/api/ui/bootstrap")))
        // Query strings and long values are not candidates.
        assertTrue(PathFinder.rank(rule, listOf("/api/session?t=1"), emptyMap(), emptySet()).isEmpty())
    }

    @Test fun budgetRefusesPastTheRequestCap() {
        val b = PathFinder.Budget(maxRequests = 2)
        val server = okhttp3.mockwebserver.MockWebServer()
        server.start()
        try {
            repeat(3) { server.enqueue(okhttp3.mockwebserver.MockResponse().setBody("x")) }
            val c = OkHttpClient.Builder().addInterceptor(b.interceptor).build()
            repeat(2) { c.newCall(okhttp3.Request.Builder().url(server.url("/")).build()).execute().close() }
            val e = runCatching { c.newCall(okhttp3.Request.Builder().url(server.url("/")).build()).execute() }.exceptionOrNull()
            assertTrue(e is PathFinder.BudgetSpent)
            assertEquals(2, server.requestCount)
        } finally { server.shutdown() }
    }
}
