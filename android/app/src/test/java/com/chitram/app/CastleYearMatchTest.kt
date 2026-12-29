package com.chitram.app

import com.chitram.app.engine.CatalogueParts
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
        assertEquals(2022, CatalogueParts.publishYear("1650621600000"))
        assertEquals(2022, CatalogueParts.publishYear("1650621600"))
        assertEquals(2019, CatalogueParts.publishYear("2019-04-19T10:00:00Z"))
        assertEquals(2019, CatalogueParts.publishYear("2019-04-19"))
        assertEquals(2019, CatalogueParts.publishYear("2019"))
    }

    @Test fun publishYearOutOfRangeIsUnknown() {
        assertNull(CatalogueParts.publishYear("0"))
        assertNull(CatalogueParts.publishYear("soon"))
        assertNull(CatalogueParts.publishYear("1850"))
        assertNull(CatalogueParts.publishYear(32503680000000L.toString())) // year 3000
        assertNull(CatalogueParts.publishYear(null))
    }

}
