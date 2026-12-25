package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.PersonResponse
import com.chitram.app.data.Progress
import com.chitram.app.data.ProgressStore
import com.chitram.app.data.RecentSearchStore
import com.chitram.app.data.CatalogTitles
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import com.chitram.app.data.SeasonResponse
import com.chitram.app.data.Title
import com.chitram.app.data.TitleFull
import com.chitram.app.ui.common.HomeRows
import com.chitram.app.ui.common.Row
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 1.1.0 parity: cast, person, seasons, recommendations. Real fixtures from 2026-11-20. */
class HomeV110Test {
    private val json = Api.json

    @Test fun castCreditsAndFacts() {
        val m = json.decodeFromString(TitleFull.serializer(), Fixtures.read("title_movie.json"))
        assertEquals(12, m.credits.size)
        val first = m.credits.first()
        assertEquals(108215L, first.id)
        assertEquals("Allu Arjun", first.name)
        assertEquals("Pushpa Raj", first.character)
        assertEquals("/T0for90ZpP77Fbz1Tptjn8kqms.jpg", first.profile)
        assertEquals(listOf("Sukumar"), m.director)
        assertEquals(listOf("India"), m.country)
        val tv = json.decodeFromString(TitleFull.serializer(), Fixtures.read("title_tv.json"))
        assertEquals("Peter Dinklage", tv.credits.first().name)
        assertEquals("Winter is coming.", tv.tagline)
        assertTrue(tv.director.isEmpty())
    }

    @Test fun personPage() {
        val p = json.decodeFromString(PersonResponse.serializer(), Fixtures.read("person.json"))
        assertEquals("Allu Arjun", p.person!!.name)
        assertEquals("Acting", p.person!!.knownFor)
        assertEquals(12, p.titles.size)
        assertEquals(690957L, p.titles.first().tmdbId)
        assertTrue(p.titles.all { it.mediaType == "movie" || it.mediaType == "tv" })
        // A missing person parses to an empty response, which the page shows as not found.
        assertNull(json.decodeFromString(PersonResponse.serializer(), "{}").person)
    }

    @Test fun seasonEpisodesHaveStillsAndOverviews() {
        val s = json.decodeFromString(SeasonResponse.serializer(), Fixtures.read("season.json"))
        assertTrue(s.episodes.isNotEmpty())
        val withStill = s.episodes.count { it.still != null }
        val withOverview = s.episodes.count { !it.overview.isNullOrBlank() }
        assertTrue("stills $withStill", withStill > 0)
        assertTrue("overviews $withOverview", withOverview > 0)
    }

    @Test fun similarAndExtraRows() {
        val sim = json.decodeFromString(CatalogTitles.serializer(), Fixtures.read("similar.json"))
        assertEquals(18, sim.titles.size)
        assertEquals("Irumudi", sim.titles.first().title)
        val genre = json.decodeFromString(CatalogTitles.serializer(), Fixtures.read("row_genre_28.json"))
        assertEquals("genre-28", json.parseToJsonElement(Fixtures.read("row_genre_28.json")).jsonObject["kind"]?.jsonPrimitive?.content)
        assertEquals(30, genre.titles.size)
        val up = json.decodeFromString(CatalogTitles.serializer(), Fixtures.read("row_upcoming.json"))
        assertEquals(18, up.titles.size)
    }

    @Test fun recsDedupeAndVisibility() {
        val base = HomeRows.plan(listOf("te", "hi"))
        val recs = listOf(Row("rec-a", "Because you watched A", rec = true), Row("rec-b", "B", rec = true), Row("rec-c", "C", rec = true))
        val kinds = HomeRows.withRecs(base, recs).map { it.kind }
        assertEquals(kinds.indexOf("series") + 1, kinds.indexOf("rec-a"))
        assertFalse(kinds.contains("rec-b"))
        assertFalse(kinds.contains("rec-c"))
        // The whole page, in order, with the one personalized row: Continue watching
        // first, Top 10 right after it (user, 2026-12-25).
        assertEquals(listOf("continue", "top10", "recent", "series", "rec-a", "genre-28", "genre-53", "genre-35", "upcoming", "list"), kinds)

        fun t(id: Long) = Title(id, "movie", "T$id")
        val raw = mapOf("top10" to listOf(t(1), t(2)), "recent" to listOf(t(2), t(3)), "trending" to listOf(t(3), t(4)))
        val rows = HomeRows.dedupe(listOf(Row("top10", "Popular", ranked = true), Row("recent", "Recent", thin = 2), Row("trending", "More", thin = 1)), raw)
        assertEquals(listOf(1L, 2L), rows[0].titles.map { it.tmdbId }) // ranked keeps all
        assertEquals(listOf(3L), rows[1].titles.map { it.tmdbId })
        assertEquals(listOf(3L, 4L), rows[2].titles.map { it.tmdbId })
        // Thin rows hide; personal rows hide when empty; failed rows show Retry.
        assertFalse(rows[1].copy(loading = false).shown) // hidden thin row claims no titles
        assertEquals(listOf(3L, 4L), rows[2].titles.map { it.tmdbId })
        assertFalse(Row("continue", "", loading = false).shown)
        assertTrue(Row("te", "", error = true).shown)
        assertFalse(Row("rec-x", "", error = true, rec = true).shown)

        // A limited ranked row (Top 10) shows and claims only its first `limit` titles.
        val pool = (1L..30L).map { t(it) }
        val capped = HomeRows.dedupe(listOf(Row("top10", "Top 10", ranked = true, limit = 10, thin = 4),
            Row("recent", "New", thin = 4)), mapOf("top10" to pool, "recent" to pool.subList(5, 25)))
        assertEquals((1L..10L).toList(), capped[0].titles.map { it.tmdbId })
        assertEquals((11L..25L).toList(), capped[1].titles.map { it.tmdbId })
    }

    @Test fun heroPoolAndSeeds() {
        fun t(id: Long, bd: String?) = Title(id, "movie", "T$id", backdrop = bd)
        val pool = HomeRows.heroPool(listOf(t(1, null), t(2, "/a"), t(3, "/b")), (4L..9L).map { t(it, "/x") })
        assertEquals(listOf(2L, 3L, 4L, 5L, 6L, 7L), pool.map { it.tmdbId })

        var now = 1L
        val s = ProgressStore(MemoryKeyValue()) { now++ }
        s.save(Progress("movie", 1, positionMs = 10_000, durationMs = 1_000_000, title = "Low")) // 1%: not a seed
        s.save(Progress("movie", 2, positionMs = 400_000, durationMs = 1_000_000, title = "Mid"))
        s.save(Progress("tv", 3, 1, 1, 990_000, 1_000_000, title = "Show"))
        s.save(Progress("tv", 3, 1, 2, 500_000, 1_000_000, title = "Show"))
        assertEquals(listOf(3L, 2L), s.seeds(3).map { it.tmdbId })
    }

    @Test fun recentSearches() {
        val r = RecentSearchStore(MemoryKeyValue())
        r.add("peddi"); r.add("x"); r.add("Pushpa"); r.add("PEDDI")
        assertEquals(listOf("PEDDI", "Pushpa"), r.all())
        (1..10).forEach { r.add("q$it") }
        assertEquals(RecentSearchStore.MAX, r.all().size)
        assertEquals("q10", r.all().first())
        r.clear(); assertTrue(r.all().isEmpty())
        assertNotNull(r)
    }
}
