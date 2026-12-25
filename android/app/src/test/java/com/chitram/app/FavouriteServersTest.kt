package com.chitram.app

import com.chitram.app.data.FavouriteStore
import com.chitram.app.data.Favourites
import com.chitram.app.data.KeyValue
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.ProviderRecords
import com.chitram.app.ui.common.SettingsModel
import com.chitram.app.ui.tv.railStep
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Favourite servers (favourites spec): device-only storage, the Settings toggles on
 * phone and TV, the TV D-pad walk, and the star on the player's server rows.
 * Web twin: localStorage `chitram:favourite-providers:v1` and its tests.
 */
class FavouriteServersTest {
    private fun src(rel: String) =
        listOf(File("src/main/java/com/chitram/app/$rel"), File("app/src/main/java/com/chitram/app/$rel")).first { it.exists() }.readText()

    @After fun reset() { Favourites.set(emptySet()); ProviderRecords.use(ProviderRecords.SHIPPED) }

    // ---- Storage ---------------------------------------------------------------

    @Test fun storedAsAJsonArrayOfLowerCaseIdsUnderTheSharedKey() {
        val kv = MemoryKeyValue()
        val store = FavouriteStore(kv)
        assertEquals("favouriteProviders.v1", FavouriteStore.KEY)
        assertTrue(store.toggle("MultiMovies"))
        assertTrue(store.toggle("castletv"))
        assertEquals("[\"multimovies\",\"castletv\"]", kv.get(FavouriteStore.KEY))
        assertFalse(store.toggle("multimovies"))
        assertEquals(listOf("castletv"), store.ids())
        assertTrue(store.isFavourite("CastleTV"))
    }

    @Test fun brokenStoredDataMeansNoFavourites() {
        for (bad in listOf("{", "null", "{\"a\":1}", "42", "[1,true,null,{}]", "", "   ")) {
            val kv = MemoryKeyValue().apply { put(FavouriteStore.KEY, bad) }
            assertEquals(bad, emptyList<String>(), FavouriteStore(kv).ids())
        }
        // A valid id next to junk is kept; an id that is not an id is dropped.
        assertEquals(listOf("vidrift"), FavouriteStore.parse("[\"vidrift\", 3, \"../x\", \"VIDRIFT\"]"))
    }

    @Test fun unknownOrOffIdsStayStoredButDoNothing() {
        val kv = MemoryKeyValue().apply { put(FavouriteStore.KEY, "[\"gone\",\"vidrift\"]") }
        val store = FavouriteStore(kv)
        store.toggle("castletv")
        assertEquals(listOf("gone", "vidrift", "castletv"), store.ids())
        assertFalse(SettingsModel.favouriteRows().any { it.provider == "gone" })
    }

    @Test fun aStoreThatThrowsNeverCrashes() {
        val broken = object : KeyValue {
            override fun get(key: String): String? = throw IllegalStateException("blocked")
            override fun put(key: String, value: String?) = throw IllegalStateException("blocked")
        }
        val store = FavouriteStore(broken)
        assertEquals(emptyList<String>(), store.ids())
        store.toggle("vidrift")
        Favourites.begin(store)
        assertEquals(emptySet<String>(), Favourites.active)
    }

    @Test fun neverSentToTheServerOrAnalytics() {
        for (rel in listOf("data/Api.kt", "data/EventQueue.kt", "data/DeviceEvents.kt").filter { File("src/main/java/com/chitram/app/$it").exists() || File("app/src/main/java/com/chitram/app/$it").exists() }) {
            val s = src(rel)
            assertFalse(rel, s.contains("favourite", ignoreCase = true))
        }
    }

    // ---- Settings toggles ------------------------------------------------------

    @Test fun settingsListsEveryProviderThatIsOnWithItsLabel() {
        val rows = SettingsModel.favouriteRows()
        assertEquals(ProviderRecords.all().filter { it.on }.map { it.id }, rows.map { it.provider })
        assertEquals("VidBolt", rows.first { it.provider == "multimovies" }.label)
        assertTrue(rows.all { it.focusable && it.key == "fav:${it.provider}" })
        ProviderRecords.use(ProviderRecords.SHIPPED.mapValues { (k, v) -> if (k == "vidrift") v.copy(on = false) else v })
        assertFalse(SettingsModel.favouriteRows().any { it.provider == "vidrift" })
    }

    @Test fun theSectionSitsBetweenLanguageAndAppWithTheHelpLine() {
        val fav = SettingsModel.favouriteRows()
        val g = SettingsModel.groups(updaterEnabled = true, favourites = fav)
        assertEquals(listOf("Language", "Favourite servers", "App"), g.map { it.title })
        assertEquals("Favourites play first when they work well. Telugu always comes first.", g[1].help)
        assertEquals(fav, g[1].rows)
        assertEquals(listOf("Language", "App"), SettingsModel.groups(true).map { it.title })
    }

    @Test fun theToggleSaysItsState() {
        assertEquals("Favourite", SettingsModel.favouriteState(true))
        assertEquals("Not favourite", SettingsModel.favouriteState(false))
    }

    @Test fun phoneAndTvDrawTheStarToggles() {
        val phone = src("ui/phone/PhoneApp.kt")
        assertTrue(phone.contains("SettingsModel.groups(updater.isEnabled, favRows)"))
        assertTrue(phone.contains("FavouriteRow(r.label, on = id in favs)"))
        assertTrue(phone.contains("role = androidx.compose.ui.semantics.Role.Switch"))
        assertTrue(phone.contains("stateDescription = SettingsModel.favouriteState(on)"))
        assertTrue(phone.contains("heightIn(min = 56.dp)"))
        val tv = src("ui/tv/TvApp.kt")
        assertTrue(tv.contains("SettingsModel.focusOrder(updater.isEnabled, favRows)"))
        assertTrue(tv.contains("TvFavouriteRow(r.label, on = id in favs, modifier = mod)"))
        assertTrue(tv.contains("stateDescription = SettingsModel.favouriteState(on)"))
        // The list runs past one TV screen: it scrolls to the focused row.
        assertTrue(tv.contains("Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = GUTTER, end = END_GUTTER, top = TvWeb.DETAIL_TOP.px))"))
        // Both draw the focus ring, never an outline.
        assertTrue(Regex("""private fun TvFavouriteRow[\s\S]*?focusRing\(focused, FocusTarget.SettingsRow, isTv = true""").containsMatchIn(tv))
        assertTrue(Regex("""private fun FavouriteRow[\s\S]*?focusRing\(focused, FocusTarget.SettingsRow, isTv = false""").containsMatchIn(phone))
    }

    // ---- TV D-pad --------------------------------------------------------------

    /** Walks [order] with Up/Down the way TvSettings does (railStep), from [entry]. */
    private fun walk(order: List<String>, entry: String, keys: String): List<String> {
        var i = order.indexOf(entry)
        return keys.map { k -> i = railStep(i, if (k == 'U') -1 else 1, order.size); order[i] }
    }

    @Test fun dpadWalksEveryStarInVisualOrderAndStopsAtTheEnds() {
        val fav = SettingsModel.favouriteRows()
        val order = SettingsModel.focusOrder(updaterEnabled = true, favourites = fav)
        assertEquals(listOf("languages") + fav.map { it.key } + "updates", order)
        // First focus: the first row.
        assertEquals("languages", SettingsModel.entry(null, order))
        val down = walk(order, "languages", "D".repeat(order.size + 2))
        assertEquals(order.drop(1) + listOf("updates", "updates", "updates"), down)
        val up = walk(order, "updates", "U".repeat(order.size + 1))
        assertEquals(order.reversed().drop(1) + listOf("languages", "languages"), up)
        // Back from Languages lands on the same row; a gone favourite falls back to the first.
        assertEquals(fav[2].key, SettingsModel.entry(fav[2].key, order))
        assertEquals("languages", SettingsModel.entry("fav:gone", order))
    }

    @Test fun tvRowsWalkWithUpDownAndLeftOpensTheRail() {
        val tv = src("ui/tv/TvApp.kt")
        val body = Regex("""private fun TvSettings\([\s\S]*?\n}\n""").find(tv)!!.value
        // Every focusable row (favourites included) gets the same key handler.
        assertTrue(body.contains("val mod = reqs[r.key]?.let { fr ->"))
        assertTrue(body.contains("Key.DirectionUp, Key.DirectionDown ->"))
        assertTrue(body.contains("Key.DirectionLeft -> { railEntry.value?.requestFocusSafely(); true }"))
    }

    // ---- The player's server list ----------------------------------------------

    @Test fun serverRowsOfAFavouriteShowAFilledStar() {
        val vm = src("player/PlayerVm.kt")
        assertTrue(vm.contains("favourite = com.chitram.app.data.Favourites.of(source.provider)"))
        assertTrue(vm.contains("favourite = rows.any { com.chitram.app.data.Favourites.of(it.provider) }"))
        val screen = src("ui/common/PlayerScreen.kt")
        assertTrue(screen.contains("if (item.favourite) Icon(androidx.compose.material.icons.Icons.Filled.Star"))
        assertTrue(screen.contains("SettingsModel.FAVOURITE.takeIf { item.favourite }"))
        Favourites.set(setOf("MultiMovies"))
        assertTrue(Favourites.of("multimovies"))
        assertFalse(Favourites.of("vidrift"))
        assertFalse(Favourites.of(null))
    }

    @Test fun aNewTitleReadsTheStoredFavourites() {
        assertTrue(src("player/PlayerVm.kt").contains("com.chitram.app.data.Favourites.begin(g.favourites)"))
        assertTrue(src("App.kt").contains("com.chitram.app.data.Favourites.begin(favourites)"))
    }
}
