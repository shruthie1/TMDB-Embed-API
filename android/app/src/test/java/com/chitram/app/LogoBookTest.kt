package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.LogoBook
import com.chitram.app.data.LogoView
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.logoView
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

/**
 * User 2026-12-25: "title icons are not getting cached every time I open it is
 * reloading which is initially showing some English text and then moving to
 * title icon when it fetches". Rows carry no logo, so the Home hero drew the
 * text until /full answered. The device now notes each title's logo (LogoBook,
 * web twin lib/logoBook.js) and a title seen before draws it in the first frame.
 */
class LogoBookTest {
    @After fun reset() { LogoBook.shared = null }

    private val direct = java.util.concurrent.Executor { it.run() }

    private class CountingKv : com.chitram.app.data.KeyValue {
        var puts = 0
        var last: String? = null
        override fun get(key: String): String? = last
        override fun put(key: String, value: String?) { puts += 1; last = value }
    }

    /** Review 2026-12-25: note() encoded and wrote the whole store on the caller's (Main) thread. */
    @Test fun savesRunOffTheCallerInOrderAndOnlyWhenSomethingChanged() {
        val kv = CountingKv()
        val queue = ArrayList<Runnable>()
        var t = 0L
        val book = LogoBook(kv, java.util.concurrent.Executor { queue.add(it) }) { t }
        book.note("movie", 1, "/a.png")
        book.note("movie", 2, "/b.png")
        assertEquals("no write on the caller's thread", 0, kv.puts)
        assertEquals("memory is updated at once", "/a.png", book.get("movie", 1)!!.p)
        assertEquals("a burst queues one save", 1, queue.size)
        queue.removeAt(0).run()
        assertEquals(1, kv.puts)
        assertTrue("the save writes the latest state", kv.last!!.contains("/b.png"))
        t += 1000
        book.note("movie", 1, "/a.png")
        assertEquals("same logo again: no save", 0, queue.size)
        book.note("movie", 1, "/c.png")
        assertEquals(1, queue.size)
        queue.removeAt(0).run()
        assertTrue(kv.last!!.contains("/c.png"))
    }

    @Test fun notesSurviveARestart() {
        val kv = MemoryKeyValue()
        LogoBook(kv, direct).note("movie", 42, "/k.png")
        val again = LogoBook(kv, direct)
        assertEquals("/k.png", again.get("movie", 42)!!.p)
        assertNull(again.get("movie", 7))
    }

    @Test fun aTitleWithNoLogoIsNotedAsNone() {
        val book = LogoBook(MemoryKeyValue())
        book.note("tv", 9, null)
        assertEquals("", book.get("tv", 9)!!.p)
    }

    @Test fun boundedLeastRecentlyUsedGoesFirst() {
        var t = 1000L
        val kv = MemoryKeyValue()
        val book = LogoBook(kv, direct) { t }
        for (i in 1..LogoBook.MAX + 20) { t += 1; book.note("movie", i.toLong(), "/l$i.png") }
        t += 1; book.note("movie", 1, "/l1.png") // used again: kept
        val reloaded = LogoBook(kv, direct) { t }
        assertEquals(LogoBook.MAX, reloaded.size())
        assertNotNull(reloaded.get("movie", 1))
        assertNull(reloaded.get("movie", 2))
        assertNotNull(reloaded.get("movie", (LogoBook.MAX + 20).toLong()))
        assertTrue("stored blob stays small", kv.map[LogoBook.KEY]!!.length < 40_000)
    }

    @Test fun theDecodedShapeIsKeptSoTheBoxDoesNotJump() {
        val book = LogoBook(MemoryKeyValue())
        book.note("movie", 42, "/k.png")
        assertNull(book.ratioOf("/k.png"))
        book.noteRatio("/k.png", 2.5f)
        assertEquals(2.5f, book.ratioOf("/k.png")!!, 0.001f)
        // A new answer with the same logo keeps the shape.
        book.note("movie", 42, "/k.png")
        assertEquals(2.5f, book.ratioOf("/k.png")!!, 0.001f)
    }

    @Test fun oldNotesAreRefreshed() {
        var t = 0L
        val book = LogoBook(MemoryKeyValue(), direct) { t }
        book.note("movie", 1, "/a.png")
        assertFalse(book.isStale(book.get("movie", 1)!!))
        t += LogoBook.STALE_MS + 1
        assertTrue(book.isStale(book.get("movie", 1)!!))
    }

    @Test fun heroSlotRule() {
        val url = "https://image.tmdb.org/t/p/w500/k.png"
        // Seen before: the logo from the first frame, never the text first.
        assertEquals(LogoView.LOGO, logoView(url, pending = false, failed = false, loaded = false, holdOver = false))
        // Never seen, record on the way: quiet, then the text after the hold.
        assertEquals(LogoView.QUIET, logoView(null, pending = true, failed = false, loaded = false, holdOver = false))
        assertEquals(LogoView.TEXT, logoView(null, pending = true, failed = false, loaded = false, holdOver = true))
        // No logo, a failed image, a slow image after the hold: the text.
        assertEquals(LogoView.TEXT, logoView(null, pending = false, failed = false, loaded = false, holdOver = false))
        assertEquals(LogoView.TEXT, logoView(url, pending = false, failed = true, loaded = false, holdOver = false))
        assertEquals(LogoView.TEXT, logoView(url, pending = false, failed = false, loaded = false, holdOver = true))
        assertEquals(LogoView.LOGO, logoView(url, pending = false, failed = false, loaded = true, holdOver = true))
        assertEquals(800L, LogoBook.HOLD_MS)
    }

    @Test fun everyFullAnswerNotesTheLogo() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setHeader("Cache-Control", "public, max-age=300")
            .setBody("""{"tmdbId":42,"mediaType":"movie","title":"Kubera","logo":"/k.png"}"""))
        server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setHeader("Cache-Control", "public, max-age=300")
            .setBody("""{"tmdbId":7,"mediaType":"movie","title":"Plain","logo":null}"""))
        server.start()
        try {
            val book = LogoBook(MemoryKeyValue())
            LogoBook.shared = book
            val base = server.url("").toString().trimEnd('/')
            val api = Api(Api.buildClient(), base, Api.httpCache(Files.createTempDirectory("chitram-logo").toFile()), vmBase = base)
            api.titleFull("movie", 42)
            api.titleFull("movie", 7)
            assertEquals("/k.png", book.get("movie", 42)!!.p)
            assertEquals("", book.get("movie", 7)!!.p)
        } finally { server.shutdown() }
    }

    /**
     * Review 2026-12-25: with TMDB down /full answers the short record, which has no
     * `logo` field. It said "no logo" and the hero showed text for a week. Nothing is
     * noted now; a real `"logo": null` still is.
     */
    @Test fun aShortRecordWithoutTheLogoFieldNotesNothing() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setHeader("Cache-Control", "public, max-age=300")
            .setBody("""{"tmdbId":42,"mediaType":"movie","title":"Kubera"}"""))
        server.start()
        try {
            val book = LogoBook(MemoryKeyValue())
            LogoBook.shared = book
            val base = server.url("").toString().trimEnd('/')
            val api = Api(Api.buildClient(), base, Api.httpCache(Files.createTempDirectory("chitram-logo").toFile()), vmBase = base)
            assertEquals("Kubera", api.titleFull("movie", 42).title)
            assertNull(book.get("movie", 42))
        } finally { server.shutdown() }
    }

    private fun src(path: String) = listOf(File("src/main/java/com/chitram/app/$path"), File("app/src/main/java/com/chitram/app/$path")).first { it.exists() }.readText()

    @Test fun heroAndPlayerUseTheBookAndTheHold() {
        val common = src("ui/common/Common.kt")
        val hero = common.substringAfter("fun HeroTitle(logo: String?").substringBefore("fun rememberHeroLogo")
        assertTrue("HeroTitle follows logoView", hero.contains("logoView(url, pending, failed, loaded, holdOver)"))
        assertTrue("the noted shape sizes the box before decode", hero.contains("ratioOf(logo)"))
        assertFalse("no text drawn under a known logo while it decodes", hero.contains("if (!shown) text()"))
        val remember = common.substringAfter("fun rememberHeroLogo").substringBefore("sealed interface Screen")
        assertTrue("Home hero reads the note first", remember.contains("LogoBook.shared") && remember.contains("book?.get(t.mediaType, t.tmdbId)"))
        val player = src("ui/common/PlayerScreen.kt").substringAfter("private fun PlayerLogo").substringBefore("private val logoDark")
        assertTrue("player logo holds quietly on a first open", player.contains("LogoBook.HOLD_MS") && player.contains("if (holdOver) 1f - fade else 0f"))
        assertTrue("App installs the book", src("App.kt").contains("LogoBook.shared = "))
    }
}
