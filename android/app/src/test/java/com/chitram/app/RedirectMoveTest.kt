package com.chitram.app

import com.chitram.app.resolve.RedirectMove
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Same table as the server's test/redirectMove.test.js. */
class RedirectMoveTest {
    @Test fun sameBrandSamePathHttpsIsACandidate() {
        for ((from, to, want) in listOf(
            Triple("https://m1.multimovies.bar/api/search?q=RRR", "https://m1.multimovies.living/api/search?q=RRR", "https://m1.multimovies.living"),
            Triple("https://hdplay4u.tv/watch/tt8178634?embed=1", "https://hdplay4u.net/watch/tt8178634?embed=1", "https://hdplay4u.net"),
            Triple("https://embed.vidrift.net/embed/movie/1", "https://player.vidrift.in/embed/movie/1", "https://player.vidrift.in"),
        )) for (status in listOf(301, 302, 307, 308)) assertEquals("$status $to", want, RedirectMove.candidate(from, status, to)?.origin)
        assertNull(RedirectMove.candidate("https://hdplay4u.tv/x", 301, "/y"))
    }

    @Test fun everyOtherRedirectIsRefusedAndNamed() {
        val from = "https://m1.multimovies.bar/movie/rrr-10105"
        for ((to, why) in listOf(
            "https://evil-multimovies.com/movie/rrr-10105" to "brand",
            "https://multimovies.evil.com/movie/rrr-10105" to "brand",
            "https://m1.multimovies.bar.evil.example/movie/rrr-10105" to "brand",
            "https://multimovies.co.uk/movie/rrr-10105" to "suffix",
            "http://m1.multimovies.living/movie/rrr-10105" to "https",
            "https://m1.multimovies.living:8443/movie/rrr-10105" to "public",
            // Review 2026-12-24 finding 7: a trailing-dot name is refused.
            "https://m1.multimovies.living./movie/rrr-10105" to "public",
            "https://user:pw@m1.multimovies.living/movie/rrr-10105" to "public",
            "https://m1.multimovies.living/" to "path",
            "https://m1.multimovies.living/login?next=/movie/rrr-10105" to "path",
        )) {
            val m = RedirectMove.candidate(from, 301, to)!!
            assertNull(to, m.origin)
            assertTrue("$to: ${m.refused}", m.refused!!.contains(why))
        }
        assertNull(RedirectMove.candidate(from, 200, "https://m1.multimovies.living/movie/rrr-10105"))
        assertNull(RedirectMove.candidate(from, 303, "https://m1.multimovies.living/movie/rrr-10105"))
        assertNull(RedirectMove.candidate(from, 301, null))
        assertTrue(RedirectMove.candidate("https://vidout.pages.dev/movie/1", 301, "https://vidout.workers.dev/movie/1")!!.refused!!.contains("suffix"))
    }

    @Test fun describeMatchesTheServerText() {
        assertEquals("HTTP 301 moved to hdplay4u.net",
            RedirectMove.describe(RedirectMove.candidate("https://hdplay4u.tv/watch/tt1?embed=1", 301, "https://hdplay4u.net/watch/tt1?embed=1")!!))
        assertEquals("HTTP 301 moved to other.example, needs approval (different brand)",
            RedirectMove.describe(RedirectMove.candidate("https://hdplay4u.tv/watch/tt1?embed=1", 301, "https://other.example/watch/tt1?embed=1")!!))
    }
}
