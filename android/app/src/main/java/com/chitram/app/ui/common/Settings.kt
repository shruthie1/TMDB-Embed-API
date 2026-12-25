package com.chitram.app.ui.common

import com.chitram.app.data.LanguagePrefs
import com.chitram.app.update.PromptAction
import com.chitram.app.update.UpdateState
import com.chitram.app.update.UpdateText
import com.chitram.app.update.release
import com.chitram.app.update.run

/**
 * The app's tabs (2026-12-24 spec: 5 tabs become 4). Languages is an inner
 * screen of Settings. Phone and TV draw these lists; SettingsNavTest pins them.
 */
enum class AppTab(val label: String, val screen: Screen) {
    Home("Home", Screen.Home),
    Search("Search", Screen.Search),
    MyList("My list", Screen.MyList),
    Settings("Settings", Screen.Settings),
}

object AppTabs {
    /** Phone bottom bar: Home, Search, My list, Settings. */
    val PHONE = listOf(AppTab.Home, AppTab.Search, AppTab.MyList, AppTab.Settings)

    /** TV rail: Search first (the TV order rule), then Home, My list, Settings. */
    val TV = listOf(AppTab.Search, AppTab.Home, AppTab.MyList, AppTab.Settings)

    /** The tab lit for [s]: inner screens light their parent; Detail and Person light none. */
    fun of(s: Screen): AppTab? = when (s) {
        Screen.Home -> AppTab.Home
        Screen.Search -> AppTab.Search
        Screen.MyList -> AppTab.MyList
        Screen.Settings, Screen.Langs -> AppTab.Settings
        else -> null
    }

    /** A tab press moves unless [top] is already the tab's own screen. */
    fun navigates(tab: AppTab, top: Screen): Boolean = top != tab.screen
}

/** What a press on the App updates row does. Every path is the existing updater. */
sealed interface UpdateTap {
    data object Check : UpdateTap
    data class Act(val action: PromptAction) : UpdateTap
    data object None : UpdateTap
}

/**
 * The Settings screen: groups, rows and values. Only what exists today: the
 * languages choice, the updater and the installed version. No Playback group:
 * fit and subtitles are remembered from the player and shown nowhere else.
 */
object SettingsModel {
    const val TITLE = "Settings"
    const val LANGUAGES = "Languages"
    const val APP_UPDATES = "App updates"
    const val VERSION = "Version"

    /** Favourite servers (docs/provider-architecture.md section 6). Same words on web. */
    const val FAVOURITES = "Favourite servers"
    const val FAVOURITES_HELP = "Favourites play first when they work well. Telugu always comes first."
    const val FAVOURITE = "Favourite"
    const val NOT_FAVOURITE = "Not favourite"

    /** [provider]: the provider id of a Favourite servers row, null for other rows. */
    data class Row(val key: String, val label: String, val focusable: Boolean, val provider: String? = null)
    data class Group(val title: String, val rows: List<Row>, val help: String? = null)

    /**
     * One star toggle per provider that is on for the APK, in record order, showing the
     * record's label. The key is `fav:<id>`; the stored value is the id.
     */
    fun favouriteRows(records: Collection<com.chitram.app.data.ProviderRecord> = com.chitram.app.data.ProviderRecords.all()): List<Row> =
        records.filter { it.on }.map { Row("fav:${it.id}", it.label, true, it.id) }

    fun groups(updaterEnabled: Boolean, favourites: List<Row> = emptyList()): List<Group> = listOfNotNull(
        Group("Language", listOf(Row("languages", LANGUAGES, true))),
        Group(FAVOURITES, favourites, FAVOURITES_HELP).takeIf { favourites.isNotEmpty() },
        // A debug build cannot update itself (another package id): no update row there.
        Group("App", listOfNotNull(Row("updates", APP_UPDATES, true).takeIf { updaterEnabled }, Row("version", VERSION, false))),
    )

    /** TV D-pad stops, top to bottom. */
    fun focusOrder(updaterEnabled: Boolean, favourites: List<Row> = emptyList()): List<String> =
        groups(updaterEnabled, favourites).flatMap { g -> g.rows.filter { it.focusable }.map { it.key } }

    /** Spoken state of a star toggle. */
    fun favouriteState(on: Boolean): String = if (on) FAVOURITE else NOT_FAVOURITE

    /** The row focus lands on: the one last focused (Back from an inner screen), else the first. */
    fun entry(last: String?, order: List<String>): String = last?.takeIf { it in order } ?: order.first()

    /** Web lib/settings.js languageSummary: 3 or fewer in full, else the first 2 and "+N" ("Telugu, Hindi +2"). */
    fun languagesValue(names: List<String>): String =
        if (names.size <= 3) names.joinToString(", ") else "${names.take(2).joinToString(", ")} +${names.size - 2}"

    /** The choice the rows and search use, the preferred language first. */
    fun languagesValue(prefs: LanguagePrefs): String {
        val names = prefs.effective().map { LanguagePrefs.label(it) }
        val preferred = prefs.preferredAudio()
        return languagesValue(names.filter { it == preferred } + names.filter { it != preferred })
    }

    fun updateValue(st: UpdateState): String = when (st) {
        UpdateState.Idle -> "Check for updates"
        UpdateState.Checking -> "Checking"
        UpdateState.UpToDate -> "Up to date"
        is UpdateState.Downloading -> UpdateText.progress(st.done, st.total)
        is UpdateState.Installing -> "Opening the installer"
        is UpdateState.Ready -> "Ready to install"
        is UpdateState.Failed -> if (st.release == null) "Could not check. Try again" else available(st)
        is UpdateState.Available, is UpdateState.NeedsPermission -> available(st)
    }

    private fun available(st: UpdateState) = "Version ${st.release?.versionName.orEmpty()} available"

    fun updateTap(st: UpdateState): UpdateTap = when (st) {
        UpdateState.Checking, is UpdateState.Downloading, is UpdateState.Installing -> UpdateTap.None
        UpdateState.Idle, UpdateState.UpToDate -> UpdateTap.Check
        is UpdateState.Failed -> if (st.release == null) UpdateTap.Check else act(st)
        is UpdateState.Available, is UpdateState.NeedsPermission, is UpdateState.Ready -> act(st)
    }

    private fun act(st: UpdateState): UpdateTap = PromptAction.of(st).firstOrNull()?.let { UpdateTap.Act(it) } ?: UpdateTap.None

    /** The dot on the Settings tab: an update is offered (the bar's condition, ignoring Dismiss). */
    fun hasUpdate(st: UpdateState): Boolean = st.release != null

    /** The tab's accessible name; the dot is announced, not only drawn. */
    fun tabLabel(tab: AppTab, hasUpdate: Boolean): String =
        if (tab == AppTab.Settings && hasUpdate) "${tab.label}, update available" else tab.label
}

/** Runs a Settings row press through the existing updater. */
fun com.chitram.app.update.Updater.tap(t: UpdateTap) {
    when (t) {
        UpdateTap.Check -> checkNow()
        is UpdateTap.Act -> run(t.action)
        UpdateTap.None -> Unit
    }
}
