package com.chitram.app

import com.chitram.app.resolve.CastleResolver
import com.chitram.app.resolve.TitleMatch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Live 2026-12-23: Castle search "Jersey 2019" (TMDB 592898, Telugu) lists the
 * 2022 Hindi remake first, then the 2019 film, both titled "Jersey". The strict
 * pass ignored the year, so the remake won. Mirrors test/castletvYearMatch.test.js.
 */
class CastleYearMatchTest {
    private data class R(val id: String, val title: String, val year: Int? = null)
    private fun find(rows: List<R>, title: String, year: Int?) = TitleMatch.find(rows, title, year = year, getYear = { it.year }) { it.title }

    private val remake = R("6779220384624640", "Jersey", 2022)
    private val film = R("6690038511077376", "Jersey", 2019)
    private val shore = R("5791362819701760", "Jersey Shore Massacre", 2014)

    @Test fun jersey2019PicksTheFilmNotTheRemakeListedFirst() {
        assertEquals(film, find(listOf(remake, film, shore), "Jersey", 2019))
    }

    @Test fun oneYearOffStillMatches() {
        val off = film.copy(year = 2020)
        assertEquals(off, find(listOf(remake, off), "Jersey", 2019))
    }

    @Test fun exactYearBeatsOneOff() {
        val off = R("off", "Jersey", 2020)
        assertEquals(film, find(listOf(off, film), "Jersey", 2019))
    }

    @Test fun rowWithoutYearStillMatches() {
        val bare = R("bare", "Jersey")
        assertEquals(bare, find(listOf(remake, bare), "Jersey", 2019))
    }

    @Test fun onlyTheRemakeIsNoMatch() {
        assertNull(find(listOf(remake, shore), "Jersey", 2019))
    }

    @Test fun noYearKeepsTitleOnlyMatch() {
        assertEquals(remake, find(listOf(remake, film), "Jersey", null))
    }

    @Test fun publishYearReadsMsSecondsIsoAndYear() {
        assertEquals(2022, CastleResolver.publishYear("1650621600000"))
        assertEquals(2022, CastleResolver.publishYear("1650621600"))
        assertEquals(2019, CastleResolver.publishYear("2019-04-19T10:00:00Z"))
        assertEquals(2019, CastleResolver.publishYear("2019-04-19"))
        assertEquals(2019, CastleResolver.publishYear("2019"))
    }

    @Test fun publishYearOutOfRangeIsUnknown() {
        assertNull(CastleResolver.publishYear("0"))
        assertNull(CastleResolver.publishYear("soon"))
        assertNull(CastleResolver.publishYear("1850"))
        assertNull(CastleResolver.publishYear(32503680000000L.toString())) // year 3000
        assertNull(CastleResolver.publishYear(null))
    }

    @Test fun secondsAndIsoRowsStillPickTheRightFilm() {
        fun rows(t22: String, t19: String) = CastleResolver.rows(
            """{"code":200,"data":{"rows":[{"id":"r22","title":"Jersey","publishTime":"$t22"},{"id":"r19","title":"Jersey","publishTime":"$t19"}]}}""")
        for ((a, b) in listOf("1650621600" to "1555668000", "2022-04-22T10:00:00Z" to "2019-04-19T10:00:00Z")) {
            val hit = TitleMatch.find(rows(a, b), "Jersey", year = 2019, getYear = { it.year }) { it.title }
            assertEquals("r19", hit?.id)
        }
        val junk = CastleResolver.rows("""{"code":200,"data":{"rows":[{"id":"a","title":"Jersey","publishTime":"n/a"}]}}""")
        assertEquals("a", TitleMatch.find(junk, "Jersey", year = 2019, getYear = { it.year }) { it.title }?.id)
    }
}
