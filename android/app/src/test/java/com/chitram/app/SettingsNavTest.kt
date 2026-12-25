package com.chitram.app

import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.ui.common.AppTab
import com.chitram.app.ui.common.AppTabs
import com.chitram.app.ui.common.Screen
import com.chitram.app.ui.common.SettingsModel
import com.chitram.app.ui.common.UpdateTap
import com.chitram.app.update.PromptAction
import com.chitram.app.update.Release
import com.chitram.app.update.UpdateState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Navigation and Settings spec (2026-12-24): 5 tabs become 4, Languages becomes
 * Settings. Browse is gone from the app (2026-12-25 search spec). Pins tab names, order,
 * the Settings groups and their rows, and the row values. Web twin: web/test.
 */
class SettingsNavTest {
    private fun src(rel: String) =
        listOf(File("src/main/java/com/chitram/app/$rel"), File("app/src/main/java/com/chitram/app/$rel")).first { it.exists() }.readText()

    private val rel = Release(versionCode = 111, versionName = "1.2.98", sha256 = "a".repeat(64), size = 10, url = "https://x/y.apk")

    // ---- Tabs ----------------------------------------------------------------

    @Test fun phoneTabsAreFourInOrder() {
        assertEquals(listOf("Home", "Search", "My list", "Settings"), AppTabs.PHONE.map { it.label })
    }

    @Test fun tvRailKeepsSearchFirst() {
        assertEquals(listOf("Search", "Home", "My list", "Settings"), AppTabs.TV.map { it.label })
        assertEquals(AppTabs.PHONE.toSet(), AppTabs.TV.toSet())
    }

    @Test fun browseAndLanguagesAreNotTabs() {
        val labels = (AppTabs.PHONE + AppTabs.TV).map { it.label }
        assertFalse("Browse" in labels)
        assertFalse("Languages" in labels)
    }

    @Test fun innerScreensLightTheirParentTab() {
        assertEquals(AppTab.Search, AppTabs.of(Screen.Search))
        assertEquals(AppTab.Settings, AppTabs.of(Screen.Settings))
        assertEquals(AppTab.Settings, AppTabs.of(Screen.Langs))
        assertEquals(AppTab.Home, AppTabs.of(Screen.Home))
        assertEquals(AppTab.MyList, AppTabs.of(Screen.MyList))
        assertNull(AppTabs.of(Screen.Detail("movie", 1)))
        assertNull(AppTabs.of(Screen.Person(1)))
    }

    @Test fun tabScreens() {
        assertEquals(Screen.Settings, AppTab.Settings.screen)
        assertEquals(Screen.Search, AppTab.Search.screen)
    }

    /** A tab press navigates unless the viewer is already on that exact tab screen. */
    @Test fun tabPressFromAnInnerScreenGoesToTheTab() {
        assertTrue(AppTabs.navigates(AppTab.Search, Screen.Person(1)))
        assertTrue(AppTabs.navigates(AppTab.Settings, Screen.Langs))
        assertFalse(AppTabs.navigates(AppTab.Search, Screen.Search))
        assertFalse(AppTabs.navigates(AppTab.Settings, Screen.Settings))
        assertTrue(AppTabs.navigates(AppTab.Home, Screen.Detail("movie", 1)))
    }

    // ---- Settings groups -------------------------------------------------------

    @Test fun settingsGroupsAndRows() {
        assertEquals("Settings", SettingsModel.TITLE)
        val g = SettingsModel.groups(updaterEnabled = true)
        assertEquals(listOf("Language", "App"), g.map { it.title })
        assertEquals(listOf("Languages"), g[0].rows.map { it.label })
        assertEquals(listOf("App updates", "Version"), g[1].rows.map { it.label })
        // No Playback group: fit and subtitles are remembered from the player only, never shown as settings.
        assertFalse(g.any { it.title == "Playback" })
    }

    @Test fun debugBuildHasNoUpdateRow() {
        val g = SettingsModel.groups(updaterEnabled = false)
        assertEquals(listOf("Version"), g[1].rows.map { it.label })
    }

    /** TV D-pad: top to bottom, only rows with an action take focus. */
    @Test fun dpadOrderIsTopToBottom() {
        assertEquals(listOf("languages", "updates"), SettingsModel.focusOrder(updaterEnabled = true))
        assertEquals(listOf("languages"), SettingsModel.focusOrder(updaterEnabled = false))
    }

    /** Back from the inner Languages screen lands on the row that opened it. */
    @Test fun focusReturnsToTheSameRow() {
        val order = SettingsModel.focusOrder(true)
        assertEquals("languages", SettingsModel.entry(null, order))
        assertEquals("updates", SettingsModel.entry("updates", order))
        assertEquals("languages", SettingsModel.entry("gone", order))
    }

    // ---- Values ----------------------------------------------------------------

    /** Web lib/settings.js languageSummary: 3 or fewer in full, else the first 2 and "+N". */
    @Test fun languagesValueIsPreferredFirstThreeNamesThenCount() {
        val p = LanguagePrefs(MemoryKeyValue()).also { it.seedDefault() }
        assertEquals("Telugu, Tamil +4", SettingsModel.languagesValue(p))
        p.saveChosen(listOf("hi", "te"))
        assertEquals("Telugu, Hindi", SettingsModel.languagesValue(p))
        p.saveChosen(listOf("kn", "ml", "hi", "ta"))
        assertEquals("Tamil, Hindi +2", SettingsModel.languagesValue(p))
        p.saveChosen(listOf("kn", "ml", "hi"))
        assertEquals("Hindi, Malayalam, Kannada", SettingsModel.languagesValue(p))
        p.saveChosen(listOf("ml"))
        assertEquals("Malayalam", SettingsModel.languagesValue(p))
        // An old Skip (nothing saved) means every language, Telugu first.
        p.save(emptyList())
        assertEquals("Telugu, Tamil +4", SettingsModel.languagesValue(p))
    }

    @Test fun languagesValuePure() {
        assertEquals("Telugu, Tamil +3", SettingsModel.languagesValue(listOf("Telugu", "Tamil", "Hindi", "Malayalam", "Kannada")))
        assertEquals("Telugu, Hindi +2", SettingsModel.languagesValue(listOf("Telugu", "Hindi", "Malayalam", "Kannada")))
        assertEquals("Telugu, Tamil, Hindi", SettingsModel.languagesValue(listOf("Telugu", "Tamil", "Hindi")))
        assertEquals("Hindi, Telugu", SettingsModel.languagesValue(listOf("Hindi", "Telugu")))
        assertEquals("", SettingsModel.languagesValue(emptyList()))
    }

    @Test fun updateValueEveryState() {
        assertEquals("Up to date", SettingsModel.updateValue(UpdateState.UpToDate))
        assertEquals("Checking", SettingsModel.updateValue(UpdateState.Checking))
        assertEquals("Version 1.2.98 available", SettingsModel.updateValue(UpdateState.Available(rel, false)))
        assertEquals("Could not check. Try again", SettingsModel.updateValue(UpdateState.Failed("Could not reach the update server.", null, false)))
        // Before any check this session: the existing action name.
        assertEquals("Check for updates", SettingsModel.updateValue(UpdateState.Idle))
        assertEquals("Downloading 50%", SettingsModel.updateValue(UpdateState.Downloading(rel, false, 5, 10)))
        assertEquals("Opening the installer", SettingsModel.updateValue(UpdateState.Installing(rel, false)))
        assertEquals("Version 1.2.98 available", SettingsModel.updateValue(UpdateState.NeedsPermission(rel, false, true)))
        assertEquals("Version 1.2.98 available", SettingsModel.updateValue(UpdateState.Failed("Download failed", rel, false)))
    }

    @Test fun updateRowRunsTheExistingUpdater() {
        assertEquals(UpdateTap.Check, SettingsModel.updateTap(UpdateState.Idle))
        assertEquals(UpdateTap.Check, SettingsModel.updateTap(UpdateState.UpToDate))
        assertEquals(UpdateTap.Check, SettingsModel.updateTap(UpdateState.Failed("x", null, false)))
        assertEquals(UpdateTap.None, SettingsModel.updateTap(UpdateState.Checking))
        assertEquals(UpdateTap.None, SettingsModel.updateTap(UpdateState.Downloading(rel, false, 1, 10)))
        assertEquals(UpdateTap.None, SettingsModel.updateTap(UpdateState.Installing(rel, false)))
        assertEquals(UpdateTap.Act(PromptAction.UPDATE), SettingsModel.updateTap(UpdateState.Available(rel, true)))
        assertEquals(UpdateTap.Act(PromptAction.RETRY_DOWNLOAD), SettingsModel.updateTap(UpdateState.Failed("x", rel, false)))
        assertEquals(UpdateTap.Act(PromptAction.OPEN_SETTINGS), SettingsModel.updateTap(UpdateState.NeedsPermission(rel, false, true)))
    }

    @Test fun updateDotAndItsLabel() {
        assertTrue(SettingsModel.hasUpdate(UpdateState.Available(rel, false)))
        assertTrue(SettingsModel.hasUpdate(UpdateState.Downloading(rel, false, 1, 10)))
        assertFalse(SettingsModel.hasUpdate(UpdateState.UpToDate))
        assertFalse(SettingsModel.hasUpdate(UpdateState.Idle))
        assertFalse(SettingsModel.hasUpdate(UpdateState.Failed("x", null, false)))
        assertEquals("Settings, update available", SettingsModel.tabLabel(AppTab.Settings, true))
        assertEquals("Settings", SettingsModel.tabLabel(AppTab.Settings, false))
        assertEquals("Home", SettingsModel.tabLabel(AppTab.Home, true))
    }

    // ---- Browse is gone (2026-12-25) -------------------------------------------

    @Test fun noBrowseScreenRemains() {
        assertFalse(Screen::class.java.classes.any { it.simpleName == "Browse" })
        for (f in listOf("ui/phone/PhoneApp.kt", "ui/tv/TvApp.kt", "ui/tv/TvNav.kt", "ui/common/Common.kt", "ui/common/Settings.kt",
                "ui/common/Vms.kt", "ui/common/SearchModel.kt", "data/Api.kt", "data/Models.kt", "data/DiscoveryContract.kt")) {
            val s = src(f)
            for (gone in listOf("Screen.Browse", "BrowseVm", "BrowseFilters", "BrowseOptions", "SUGGEST", "BROWSE", "seeAll", "/api/discover", "DiscoverResponse")) {
                assertFalse("$f still has $gone", s.contains(gone))
            }
        }
        assertFalse(listOf(File("src/main/java/com/chitram/app/data/Browse.kt"), File("app/src/main/java/com/chitram/app/data/Browse.kt")).any { it.exists() })
    }

    // ---- Source guards: both surfaces draw the shared lists ------------------------

    @Test fun phoneDrawsTheSharedTabsAndSettings() {
        val s = src("ui/phone/PhoneApp.kt")
        assertTrue(s.contains("AppTabs.PHONE.forEach"))
        assertFalse("no Browse tab", s.contains("Tab(Screen.Browse()"))
        assertFalse("no Languages tab", s.contains("\"Languages\", Icons"))
        assertTrue(s.contains("Screen.Settings -> PhoneSettings(nav)"))
        // My list empty state goes to Home.
        val list = s.substringAfter("private fun PhoneMyList(").substringBefore("\n}\n")
        assertTrue(list.contains("nav.tab(Screen.Home)"))
        val langs = s.substringAfter("private fun PhoneLangs(").substringBefore("\n}\n")
        assertTrue(langs.contains("\"Languages\""))
        assertFalse("update entry lives in Settings", langs.contains("UpdateEntry"))
    }

    @Test fun tvDrawsTheSharedRailAndSettings() {
        val s = src("ui/tv/TvApp.kt")
        assertTrue(s.contains("AppTabs.TV.map"))
        assertFalse(s.contains("RailDest(Screen.Browse()"))
        assertFalse(s.contains("RailDest(Screen.Langs"))
        assertTrue(s.contains("Screen.Settings -> TvSettings(nav, settingsAt)"))
        val langs = s.substringAfter("private fun TvLangs(").substringBefore("\n}\n")
        assertTrue(langs.contains("\"Languages\""))
        assertFalse(langs.contains("UpdateEntry"))
    }
}
