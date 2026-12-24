package com.chitram.app.ui.tv

import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.onFocusedBoundsChanged
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed as gridItemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreInterceptKeyBeforeSoftKeyboard
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import com.chitram.app.ui.common.TvScale
import com.chitram.app.ui.common.Rank
import com.chitram.app.ui.common.Attribution
import com.chitram.app.ui.common.RankBadge
import kotlin.math.roundToInt
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import com.chitram.app.ui.common.CatalogResume
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.tv.material3.Border
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.Card
import androidx.tv.material3.CardDefaults
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Glow
import androidx.tv.material3.LocalContentColor
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import androidx.tv.material3.darkColorScheme
import com.chitram.app.App
import com.chitram.app.update.run
import com.chitram.app.update.release
import com.chitram.app.update.mandatory
import com.chitram.app.data.BrowseFilters
import com.chitram.app.data.BrowseOptions
import com.chitram.app.data.Credit
import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.Progress
import com.chitram.app.data.Title
import com.chitram.app.ui.common.DetailFocus
import com.chitram.app.ui.common.Art
import com.chitram.app.data.Api
import com.chitram.app.ui.common.HeroTitle
import com.chitram.app.ui.common.rememberHeroLogo
import com.chitram.app.ui.common.BrowseVm
import com.chitram.app.ui.common.DetailVm
import com.chitram.app.ui.common.Focus
import com.chitram.app.ui.common.Btn
import com.chitram.app.ui.common.BtnPrimary
import com.chitram.app.ui.common.primaryPlay
import androidx.compose.ui.draw.drawWithContent
import com.chitram.app.ui.common.selectedMark
import com.chitram.app.ui.common.focusRing
import com.chitram.app.ui.common.AppTab
import com.chitram.app.ui.common.AppTabs
import com.chitram.app.ui.common.SettingsModel
import com.chitram.app.ui.common.tap
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.foundation.layout.offset
import com.chitram.app.ui.common.FocusTarget
import com.chitram.app.ui.common.focusWhenAttached
import com.chitram.app.ui.common.Glyphs
import com.chitram.app.ui.common.HomeVm
import com.chitram.app.ui.common.Nav
import com.chitram.app.ui.common.PersonVm
import com.chitram.app.ui.common.PlayerScreen
import com.chitram.app.ui.common.Row as HomeRow
import com.chitram.app.ui.common.Screen
import com.chitram.app.ui.common.SearchFocus
import com.chitram.app.ui.common.SearchVm
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.lazy.grid.LazyGridItemSpanScope
import com.chitram.app.ui.common.SearchStop
import com.chitram.app.ui.common.SearchBack
import com.chitram.app.ui.common.SearchPhase
import com.chitram.app.ui.common.SearchModel
import com.chitram.app.ui.common.Tok
import com.chitram.app.ui.common.langName
import com.chitram.app.ui.common.metaLine
import com.chitram.app.ui.common.runtimeText
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// ── Sizes: web TV CSS px -> dp/sp (see TvWeb in TvNav.kt for every source value).
private val Float.px: Dp get() = (this * TvWeb.CSS_PX_DP).dp
/** Hero title logo box in web CSS px (globals.css .title-logo at 1080p). */
private const val LOGO_MAX_W = 416f
private const val LOGO_MAX_H = 140f
private val Float.pxSp: TextUnit get() = (this * TvWeb.CSS_PX_DP).sp

private val RAIL_W = TvWeb.RAIL_W.px
private val RAIL_OPEN_W = TvWeb.RAIL_OPEN_W.px
/** Page side margin next to the rail (web --tv-gap). */
private val GUTTER = TvWeb.GUTTER.px
/** Right page margin: the 5% overscan safe area (TvWeb.SAFE_X), so nothing focusable ends past x 1824 of 1920. */
private val END_GUTTER = TvWeb.SAFE_X.px
private val CARD_W = TvWeb.CARD_W.px
private val POSTER_H = TvWeb.POSTER_H.px
private val CARD_GAP = TvWeb.CARD_GAP.px
private val FOCUS_PAD = TvWeb.FOCUS_PAD.px
private val FOCUS_PAD_X = TvWeb.FOCUS_PAD_X.px
/** A chip row: the side room for lift and ring, and the room above/below. */
private val CHIP_ROW_PAD = PaddingValues(horizontal = FOCUS_PAD_X, vertical = TvWeb.CHIP_ROW_PAD_Y.px)
private val RADIUS = androidx.compose.foundation.shape.RoundedCornerShape(TvWeb.RADIUS.px)

// ── Focus: pictures lift with a shape-matched ring, a soft shadow and a white title; controls invert
// to white with a pill ring (Common.kt focusRing, FocusTarget; 2026-12-21).
private val CardEase: Easing = CubicBezierEasing(.2f, .8f, .2f, 1f)
private val ControlEase: Easing = CubicBezierEasing(.16f, 1f, .3f, 1f)
private val cardGlow = Glow(elevationColor = Color.Black.copy(alpha = 0.75f), elevation = TvWeb.LIFT_SHADOW.px)
private val controlGlow = Glow(elevationColor = Color.Black.copy(alpha = 0.55f), elevation = TvWeb.GLOW.px)

/**
 * Web focus motion: scale from the centre with the web's duration and easing.
 * Cards: 1.07, 200ms, cubic-bezier(.2,.8,.2,1). Controls: 1.09 and 2px up,
 * 180ms, cubic-bezier(.16,1,.3,1). The focused item draws above its neighbours.
 */
@Composable
private fun Modifier.lift(focused: Boolean, scale: Float, ms: Int, easing: Easing, rise: Dp = 0.dp): Modifier {
    val f by animateFloatAsState(if (focused) 1f else 0f, tween(ms, easing = easing), label = "lift")
    return this.zIndex(if (focused) 1f else 0f).graphicsLayer {
        val s = 1f + (scale - 1f) * f
        scaleX = s; scaleY = s
        translationY = -rise.toPx() * f
    }
}

@Composable
private fun Modifier.cardLift(focused: Boolean) = lift(focused, Focus.Tv.pictureScale, Focus.Tv.pictureMs, CardEase)

@Composable
private fun Modifier.controlLift(focused: Boolean) = lift(focused, Focus.Tv.controlScale, Focus.Tv.controlMs, ControlEase, TvWeb.CONTROL_RISE.px)

/** Give a lazy row's focus padding back to the layout (web .rail padding + negative margin). */
private fun Modifier.bleedVertical(pad: Dp) = layout { m, c ->
    val p = pad.roundToPx()
    val placeable = m.measure(c.copy(maxHeight = if (c.hasBoundedHeight) c.maxHeight + 2 * p else Constraints.Infinity))
    layout(placeable.width, (placeable.height - 2 * p).coerceAtLeast(0)) { placeable.place(0, -p) }
}

/**
 * Every TV screen is the 960x540 dp design page (TvScale): 720p, 1080p and 4K at
 * any dpi (Jio and other boxes report 160 or 213) draw the same layout scaled to
 * the panel. LocalConfiguration follows, so code that reads screenWidthDp (home
 * focus geometry, player menus) agrees with the density.
 */
@Composable
private fun TvScaled(content: @Composable () -> Unit) {
    val cfg = LocalConfiguration.current
    val d = LocalDensity.current
    val wPx = (cfg.screenWidthDp * d.density).roundToInt()
    val hPx = (cfg.screenHeightDp * d.density).roundToInt()
    val s = TvScale.density(wPx, hPx)
    val scaled = remember(cfg, s) {
        android.content.res.Configuration(cfg).apply {
            screenWidthDp = (wPx / s).roundToInt()
            screenHeightDp = (hPx / s).roundToInt()
            smallestScreenWidthDp = minOf(screenWidthDp, screenHeightDp)
            densityDpi = (s * 160f).roundToInt()
        }
    }
    CompositionLocalProvider(LocalDensity provides Density(s, d.fontScale), LocalConfiguration provides scaled, content = content)
}

@Composable
@OptIn(ExperimentalComposeUiApi::class, ExperimentalFoundationApi::class)
fun TvApp(nav: Nav) = TvScaled {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Color.White, onPrimary = Tok.bg, background = Tok.bg, onBackground = Tok.text,
            surface = Tok.surface, onSurface = Tok.text, onSurfaceVariant = Tok.textMuted, border = Color.White,
        ),
    ) {
        // Where focus was on Home, so Back lands on the same card.
        val restore = remember { mutableStateOf<String?>(null) }
        // The search result opened last, so Back from its detail lands on it (not the first card).
        val searchOpened = remember { mutableStateOf<String?>(null) }
        // The Settings row focused last, so Back from Languages lands on it. Cleared on leaving Settings.
        val settingsAt = remember { mutableStateOf<String?>(null) }
        val homeList = rememberLazyListState()
        BackHandler(enabled = nav.stack.size > 1) { nav.pop() }
        val backDispatcher = androidx.activity.compose.LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    Box(Modifier.fillMaxSize().background(Tok.bg)) {
            val s = nav.top
            LaunchedEffect(s) { if (AppTabs.of(s) != AppTab.Settings) settingsAt.value = null }
            // Web AppNav is on every page; only the full-screen player and the
            // first-run language picker are drawn without it.
            val rail = s !is Screen.Player
            // Initial focus belongs to the page, never the rail. The rail is
            // composed from frame 0 while a page's controls arrive later (lazy
            // items, network), so any focus search in that gap (a key press, a
            // window-focus change) landed on the rail's first item, Search
            // (Fire TV, intermittent on Home). The rail stays unfocusable on each
            // screen entry until the page has held focus (Left then reaches it
            // as before) or the page gave up claiming it (an empty page).
            val content = remember { FocusRequester() }
            var contentHas by remember { mutableStateOf(false) }
            var railArmed by remember(s) { mutableStateOf(false) }
            // In-app update bar (update/UpdateBar.kt): top of the page, never over the
            // player, never takes focus by itself. Up from the page's top row enters it;
            // Down or Back returns to the item focused before (saveFocusedChild).
            val updater = App.instance.updater
            SideEffect { updater.playerOpen = s is Screen.Player }
            val barShown = updater.promptVisible(playerOpen = s is Screen.Player)
            val barModel = if (barShown) com.chitram.app.update.UpdateBar.model(updater.state, isTv = true) else null
            val barEntry = remember { FocusRequester() }
            val barHolding = remember { mutableStateOf(false) }
            var barH by remember { mutableIntStateOf(0) }
            // The page's focused node now and at the last Up press: unchanged at key-up = the top row.
            val upTrack = remember { arrayOfNulls<androidx.compose.ui.layout.LayoutCoordinates>(2) }
            fun barToPage() {
                barHolding.value = false
                if (!runCatching { content.restoreFocusedChild() }.getOrDefault(false)) content.requestFocusSafely()
            }
            // The bar went away (dismissed, installer opening) while it held focus: back to the page.
            LaunchedEffect(barModel != null) { if (barModel == null && barHolding.value) barToPage() }
            LaunchedEffect(s) {
                if (!rail) return@LaunchedEffect
                // The page claims its own main control first (Home: Watch now,
                // Detail: Play, Search: the field). Home waits on the network.
                delay(if (s == Screen.Home) 4000 else 500)
                // Nothing claimed: the page's first control, retried until it lands.
                // Not while the viewer is in the update bar.
                if (!contentHas && !barHolding.value) content.focusWhenAttached(landed = { contentHas })
                railArmed = true
            }
            CompositionLocalProvider(
                LocalLastFocus provides remember(s) { mutableStateOf<FocusRequester?>(null) },
            LocalContentEntry provides remember(s) { mutableStateOf<FocusRequester?>(null) },
                LocalRailEntry provides remember { mutableStateOf<FocusRequester?>(null) },
            ) {
                Box(
                    Modifier.fillMaxSize().padding(start = if (rail) RAIL_W else 0.dp)
                        .padding(top = if (barModel != null) with(LocalDensity.current) { barH.toDp() } else 0.dp)
                        .onFocusedBoundsChanged { upTrack[0] = it }
                        .focusRequester(content)
                        .onFocusChanged { contentHas = it.hasFocus; if (it.hasFocus) railArmed = true }
                    .onPreviewKeyEvent { e ->
                        if (e.key == Key.DirectionUp && barModel != null) {
                            // The page handles Up first; only if focus did not move does the bar take it.
                            // Saved on key-down, before the page or Compose's own Up search can move
                            // focus into the bar, so Down or Back returns here by either way in.
                            if (e.type == KeyEventType.KeyDown) {
                                if (contentHas) content.saveFocusedChild()
                                upTrack[1] = upTrack[0]; false
                            }
                            else if (e.type == KeyEventType.KeyUp && com.chitram.app.update.UpdateBarFocus.upToBar(
                                    barShown = true, pageHasFocus = contentHas, focusMoved = upTrack[1] == null || upTrack[1] !== upTrack[0])) {
                                content.saveFocusedChild()
                                barEntry.requestFocusSafely()
                                true
                            } else false
                        } else if (rail && s != Screen.Search && e.key == Key.Back) {
                            if (e.type == KeyEventType.KeyUp) {
                                if (nav.stack.size > 1) nav.pop() else backDispatcher?.onBackPressed()
                            }
                            true
                        } else false
                    }
                        .focusGroup(),
                ) {
                    when (s) {
                        Screen.Home -> TvHome(nav, restore, homeList)
                        Screen.Search -> TvSearch(nav, searchOpened)
                        Screen.MyList -> TvGrid(nav, "My list", App.instance.myList.all(), empty = "Titles you add show up here.")
                        Screen.Settings -> TvSettings(nav, settingsAt)
                        is Screen.Langs -> TvLangs { nav.pop() }
                        is Screen.Detail -> TvDetail(nav, s.type, s.id)
                        is Screen.Person -> TvPerson(nav, s.id, s.name)
                        is Screen.Browse -> TvBrowse(nav, s.initial)
                        is Screen.Player -> PlayerScreen(s.req, isTv = true, onBack = { nav.pop() })
                    }
                }
                // Under the rail in z-order, so the opened rail and its dim cover it.
                // Its own LocalLastFocus: Right from the rail returns to the page, not the bar.
                if (barModel != null) CompositionLocalProvider(LocalLastFocus provides remember { mutableStateOf<FocusRequester?>(null) }) {
                    TvUpdateBar(updater, barModel, barEntry, barHolding, toPage = ::barToPage,
                        modifier = Modifier.padding(start = if (rail) RAIL_W else 0.dp).fillMaxWidth().onSizeChanged { barH = it.height })
                }
                if (rail) TvRail(nav, s, railArmed)
            }
        }
    }
}

// ── Home ────────────────────────────────────────────────────────────────────

private const val HERO = "hero"

/**
 * Where every D-pad stop on Home sits, so Up/Down can pick the card directly
 * below the focused one (web dpad.js cardBelow) instead of a remembered column.
 */
private class NavGeo {
    private val reqs = HashMap<String, FocusRequester>()
    private val rects = HashMap<String, Rect>()
    private val rows = HashMap<String, HashSet<String>>()
    var at: String? = null

    fun requester(kind: String, key: String) = reqs.getOrPut("$kind|$key") { FocusRequester() }
    fun place(kind: String, key: String, r: Rect, target: Boolean) {
        rects["$kind|$key"] = r
        if (target) rows.getOrPut(kind) { HashSet() } += key
    }
    fun forget(kind: String, key: String) {
        rects.remove("$kind|$key"); reqs.remove("$kind|$key"); rows[kind]?.remove(key)
    }
    /** The stop's requester while it is composed, on screen or not; never creates one. */
    fun composed(kind: String, key: String): FocusRequester? = reqs["$kind|$key"]

    /** The on-screen stop in row [kind] under the focused one; null when none is laid out yet. */
    fun below(kind: String, viewLeft: Float, viewRight: Float): FocusRequester? {
        val src = at?.let { rects[it] } ?: return null
        val cands = rows[kind].orEmpty().mapNotNull { k ->
            rects["$kind|$k"]?.takeIf { it.right > viewLeft && it.left < viewRight }?.let { k to (it.left to it.right) }
        }
        return pickBelow(src.left, src.right, cands)?.let { reqs["$kind|$it"] }
    }
}

@Composable
private fun Modifier.navSlot(geo: NavGeo, kind: String, key: String, target: Boolean = true): Modifier {
    val fr = remember(kind, key) { geo.requester(kind, key) }
    DisposableEffect(kind, key) { onDispose { geo.forget(kind, key) } }
    return this.focusRequester(fr)
        .onGloballyPositioned { geo.place(kind, key, it.boundsInRoot(), target) }
        .onFocusChanged { if (it.isFocused) geo.at = "$kind|$key" }
}

@Composable
@OptIn(ExperimentalFoundationApi::class)
private fun TvHome(nav: Nav, restore: MutableState<String?>, listState: LazyListState) {
    val vm: HomeVm = viewModel()
    CatalogResume { vm.load() }
    val geo = remember { NavGeo() }
    val scope = rememberCoroutineScope()
    val pool = vm.heroTitles?.filter { it.backdrop != null }?.take(TvWeb.HERO_COUNT)
    val hasHero = !pool.isNullOrEmpty()
    var heroAt by remember { mutableIntStateOf(0) }
    val visible = vm.rows.filter { it.shown }
    val rowFocus = remember { HashMap<String, FocusRequester>() }
    val firstLoaded = visible.firstOrNull { !it.loading && it.titles.isNotEmpty() }
    // First visit: like web dpad.js, start on the page's main action (Watch
    // now) when the hero is up, else the first card of the first loaded row.
    LaunchedEffect(vm.heroTitles, firstLoaded?.kind) {
        if (restore.value != null || vm.heroTitles == null) return@LaunchedEffect
        if (hasHero) restore.value = "$HERO|watch"
        else firstLoaded?.let { restore.value = "${it.kind}|${it.titles.first().key}" }
    }

    // D-pad slots top to bottom: the hero's buttons, then each row.
    val slots = (if (hasHero) listOf(HERO) else emptyList()) + visible.map { it.kind }
    val focusable = (if (hasHero) listOf(true) else emptyList()) + visible.map { !it.loading && (it.error || it.titles.isNotEmpty()) }
    val density = LocalDensity.current
    val screenW = with(density) { LocalConfiguration.current.screenWidthDp.dp.toPx() }
    val railPx = with(density) { RAIL_W.toPx() }
    val goJob = remember { arrayOfNulls<Job>(1) }
    fun goTo(j: Int) {
        val kind = slots[j]
        val item = if (kind == HERO) 0 else 1 + visible.indexOfFirst { it.kind == kind }
        goJob[0]?.cancel()
        goJob[0] = scope.launch {
            // Animated, not a jump: an off-screen target row used to snap to the top.
            // The hero goes all the way to the page top. Its buttons sit at its bottom,
            // so a hero sliver can be "visible" with them clipped: a clipped stop has no
            // on-screen rect, below() found nothing, no scroll ran, and Up was dead.
            if (kind == HERO) {
                if (listState.firstVisibleItemIndex != 0 || listState.firstVisibleItemScrollOffset != 0) listState.animateScrollToItem(0)
            } else if (listState.layoutInfo.visibleItemsInfo.none { it.index == item }) listState.animateScrollToItem(item)
            // A target that was scrolled off is re-composed only now. Ask each frame
            // until focus has landed in the target slot (about a second at most).
            repeat(60) {
                withFrameNanos { }
                if (geo.at?.startsWith("$kind|") == true) return@launch
                val fr = geo.below(kind, railPx, screenW)
                    ?: if (kind == HERO) geo.composed(HERO, "watch") else rowFocus[kind]
                fr?.let { runCatching { it.requestFocus() } }
            }
        }
    }
    /** Up/Down from slot [kind]: always consumed, so focus never falls into the rail or off the page. */
    fun move(kind: String, dir: Int): Boolean {
        nextSlot(slots.indexOf(kind), dir, focusable)?.let { goTo(it) }
        return true
    }
    fun enter(kind: String) { slots.indexOf(kind).takeIf { it >= 0 }?.let { goTo(it) } }
    // Watch now gained focus: the page belongs at the very top (web
    // scrollTo(0)). Focus can land there without goTo's scroll finishing: the hero
    // re-composes mid-scroll and its restore effect requests Watch now, whose
    // bringIntoView (MinimalScroll, "nearest") cancels animateScrollToItem(0) and
    // stops as soon as the buttons show, leaving the hero half scrolled. Wait a
    // frame so that bringIntoView has started, then override it until offset 0.
    // Never skipped: keeps scrolling until the list has sat at offset 0 for 3
    // frames in a row (a late bringIntoView can still cancel an earlier scroll),
    // up to about a second. Shares goJob, so a later Down (goTo a row) cancels this.
    fun pinTop() {
        goJob[0]?.cancel()
        goJob[0] = scope.launch {
            var still = 0
            repeat(60) {
                withFrameNanos { }
                if (listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0) {
                    if (++still >= 3) return@launch
                } else {
                    still = 0
                    listState.animateScrollToItem(0)
                }
            }
        }
    }

    Box(Modifier.fillMaxSize()) {
        // Hero art runs under the rail (web .page-backdrop left: -rail-w) and
        // scrolls away with the hero, which lives in the list below.
        if (hasHero) {
            val heroH = TvWeb.HERO_H.px
            Box(
                Modifier.layout { m, c ->
                    val extra = RAIL_W.roundToPx()
                    val h = heroH.roundToPx()
                    val p = m.measure(Constraints.fixed(c.maxWidth + extra, h))
                    layout(c.maxWidth, h) {
                        val first = listState.firstVisibleItemIndex
                        if (first == 0) p.place(-extra, -listState.firstVisibleItemScrollOffset)
                    }
                },
            ) {
                // Web .home-hero-art fades in over .7s per slide.
                Crossfade(pool!![heroAt % pool.size], animationSpec = tween(700, easing = ControlEase), label = "hero") { t ->
                    Box(Modifier.fillMaxSize()) {
                        Art(t.backdrop, Api.BACKDROP_TV, Modifier.fillMaxSize(), alignment = BiasAlignment(0f, -0.64f))
                        // Web --hero-scrim / --hero-wash (globals.css "Home hero: ONE
                        // treatment"), same stops on phone, desktop, TV and here.
                        // Left wash behind the copy column.
                        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(
                            0f to Tok.bg.copy(alpha = 0.7f), 0.38f to Tok.bg.copy(alpha = 0.3f), 0.6f to Color.Transparent,
                        )))
                        // Bottom fade into the page.
                        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(
                            0f to Color.Transparent, 0.22f to Color.Transparent, 0.45f to Tok.bg.copy(alpha = 0.12f),
                            0.70f to Tok.bg.copy(alpha = 0.5f), 0.88f to Tok.bg.copy(alpha = 0.9f), 1f to Tok.bg,
                        )))
                        // Top fade: bg .85 -> 0 over the top 21%.
                        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(
                            0f to Tok.bg.copy(alpha = 0.85f), 0.21f to Color.Transparent,
                        )))
                    }
                }
            }
        }
        val rowScroll = CenterScroll
        CompositionLocalProvider(LocalBringIntoViewSpec provides rememberMinimalScroll()) {
            LazyColumn(state = listState, contentPadding = PaddingValues(bottom = 72.dp), verticalArrangement = Arrangement.spacedBy(TvWeb.ROW_GAP.px)) {
                item(key = HERO) {
                    if (vm.heroTitles == null) HeroSkeleton()
                    else if (hasHero) TvHero(pool!!, heroAt, onIndex = { heroAt = it }, nav, restore, geo, onDown = { move(HERO, 1) }, onFocusTop = { pinTop() })
                    else Brand(Modifier.padding(start = GUTTER, top = TvWeb.SAFE_Y.px, bottom = 9.dp))
                }
                itemsIndexed(visible, key = { _, r -> r.kind }) { _, row ->
                    val fr = rowFocus.getOrPut(row.kind) { FocusRequester() }
                    // Rows centre the focused card (web scrollIntoView inline:'center').
                    CompositionLocalProvider(LocalBringIntoViewSpec provides rowScroll) {
                        TvRow(row, nav, restore, geo, fr, onMove = { d -> move(row.kind, d) }, onEnter = { enter(row.kind) }, onRetry = { vm.retry(row.kind) })
                    }
                }

            }
        }
    }
}

@Composable
private fun Brand(modifier: Modifier = Modifier) {
    Text("Chitram", style = TextStyle(color = Tok.text, fontSize = TvWeb.BRAND.pxSp, fontWeight = FontWeight.ExtraLight), modifier = modifier)
}

@Composable
private fun HeroSkeleton() {
    Box(Modifier.fillMaxWidth().height(TvWeb.HERO_H.px).padding(start = GUTTER, bottom = TvWeb.HERO_PAD_BOTTOM.px), contentAlignment = Alignment.BottomStart) {
        Column(Modifier.widthIn(max = TvWeb.HERO_MAX_W.px), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.fillMaxWidth(0.62f).height(TvWeb.HERO_TITLE.px).background(Tok.surfaceSolid, RADIUS))
            Box(Modifier.width(80.dp).height(10.dp).background(Tok.surfaceSolid, RADIUS))
            Box(Modifier.fillMaxWidth(0.92f).height(11.dp).background(Tok.surfaceSolid, RADIUS))
            Row(horizontalArrangement = Arrangement.spacedBy(TvWeb.ACTION_GAP.px)) {
                Box(Modifier.width(95.dp).height(TvWeb.BTN_H.px).background(Tok.surfaceSolid, Tok.pill))
                Box(Modifier.width(80.dp).height(TvWeb.BTN_H.px).background(Tok.surfaceSolid, Tok.pill))
            }
        }
    }
}

/**
 * True when the system has animations turned off (Developer options animation
 * scale 0, or an accessibility "remove animations" setting). Mirrors the web
 * hero's prefers-reduced-motion check: the carousel must not move on its own.
 */
@Composable
private fun reducedMotion(): Boolean {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    return remember {
        runCatching {
            android.provider.Settings.Global.getFloat(
                ctx.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
        }.getOrDefault(false)
    }
}

/**
 * Web Hero.jsx on TV: a six-title spotlight that auto-advances every 8s and
 * pauses while it holds focus. Watch now opens the title (no My List here,
 * 2026-12-20). Right from Watch now shows the next title; Left leaves for the rail.
 * Under reduced motion it does not auto-advance; Left/Right still change slides.
 */
@Composable
@OptIn(ExperimentalComposeUiApi::class)
private fun TvHero(pool: List<Title>, at: Int, onIndex: (Int) -> Unit, nav: Nav, restore: MutableState<String?>, geo: NavGeo, onDown: () -> Boolean, onFocusTop: () -> Unit) {
    val i = at % pool.size
    val t = pool[i]
    var paused by remember { mutableStateOf(false) }
    val reduce = reducedMotion()
    val fill = remember { Animatable(0f) }
    LaunchedEffect(i, paused, pool.size, reduce) {
        if (pool.size < 2) return@LaunchedEffect
        // Reduced motion: hold the progress bar empty and never advance on a timer.
        if (reduce) { fill.snapTo(0f); return@LaunchedEffect }
        if (paused) { fill.snapTo(1f); return@LaunchedEffect }
        fill.snapTo(0f)
        fill.animateTo(1f, tween(TvWeb.HERO_ROTATE_MS.toInt(), easing = LinearEasing))
        onIndex((i + 1) % pool.size)
    }
    val density = LocalDensity.current
    var actionsH by remember { mutableStateOf(0.dp) }
    Box(Modifier.fillMaxWidth().height(TvWeb.HERO_H.px).onFocusChanged { paused = it.hasFocus }) {
        Brand(Modifier.padding(start = GUTTER, top = TvWeb.SAFE_Y.px))
        Crossfade(t, animationSpec = tween(400, easing = ControlEase), label = "hero-copy", modifier = Modifier.align(Alignment.BottomStart)) { shown ->
            // The copy ends above the button row: its measured height (at least
            // the web .btn min-height) plus the web .actions margin-top. A fixed
            // guess left the overview drawn through the buttons (Fire TV, 1.2.17).
            Column(
                Modifier.padding(start = GUTTER, end = END_GUTTER, top = TvWeb.HERO_PAD_TOP.px,
                    bottom = TvWeb.HERO_PAD_BOTTOM.px + actionsH.coerceAtLeast(TvWeb.BTN_H.px) + TvWeb.HERO_ACTIONS_TOP.px)
                    .widthIn(max = TvWeb.HERO_MAX_W.px),
            ) {
                // Web .title-logo: max 26rem x 140px at 1080p.
                HeroTitle(rememberHeroLogo(shown), shown.title, maxW = LOGO_MAX_W.px, maxH = LOGO_MAX_H.px) {
                    Text(shown.title, style = TextStyle(color = Tok.text, fontSize = TvWeb.HERO_TITLE.pxSp, lineHeight = TvWeb.HERO_TITLE.pxSp, fontWeight = FontWeight.Light),
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                MetaLine(shown.year, shown.rating, null, shown.originalLang, TvWeb.HERO_META, Modifier.padding(top = 7.dp))
                shown.overview?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = TextStyle(color = Tok.textSecondary, fontSize = TvWeb.HERO_OVERVIEW.pxSp, lineHeight = (TvWeb.HERO_OVERVIEW * 1.45f).pxSp),
                        maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 7.dp))
                }
            }
        }
        // Buttons outside the crossfade so focus is never torn down by a slide change.
        Row(
            Modifier.align(Alignment.BottomStart).padding(start = GUTTER, bottom = TvWeb.HERO_PAD_BOTTOM.px)
                .onSizeChanged { actionsH = with(density) { it.height.toDp() } }
                .onPreviewKeyEvent { e ->
                    if (e.type != KeyEventType.KeyDown) false
                    else when (e.key) {
                        Key.DirectionDown -> onDown()
                        Key.DirectionUp -> true // top of the page
                        else -> false
                    }
                },
            horizontalArrangement = Arrangement.spacedBy(TvWeb.ACTION_GAP.px),
        ) {
            val watch = remember { geo.requester(HERO, "watch") }
            // The hero is a lazy item: one requestFocus() a frame after composing
            // could throw (not attached yet, swallowed) and nothing retried, so the
            // next focus search took the rail. Retry each frame until Watch now holds it.
            if (restore.value == "$HERO|watch") LaunchedEffect(Unit) { watch.focusWhenAttached(landed = { geo.at == "$HERO|watch" }) }
            // The only action since My List left the home hero (2026-12-20): Right
            // from it shows the next title, Left leaves for the rail.
            TvButton("Watch now", primary = true, accent = true,
                modifier = Modifier.navSlot(geo, HERO, "watch").onFocusChanged { if (it.isFocused) onFocusTop() }.onPreviewKeyEvent { e ->
                    if (e.type == KeyEventType.KeyDown && e.key == Key.DirectionRight && pool.size > 1) { onIndex((i + 1) % pool.size); true } else false
                },
                icon = Icons.Filled.PlayArrow) {
                restore.value = "$HERO|watch"
                nav.push(Screen.Detail(t.mediaType, t.tmdbId))
            }
        }
        // Carousel indicator: centred bars, the active one fills over one interval.
        if (pool.size > 1) Row(
            Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp).width(100.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            pool.indices.forEach { k ->
                Box(Modifier.weight(1f).height(1.5.dp).clip(Tok.pill).background(Tok.fill3)) {
                    if (k == i) Box(Modifier.fillMaxHeight().fillMaxWidth(fill.value).background(Tok.text))
                }
            }
        }
    }
}

@Composable
private fun MetaLine(year: Int?, rating: Double?, extra: String?, lang: String?, cssPx: Float, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(metaLine(year, rating, extra), color = Tok.textSecondary, fontSize = cssPx.pxSp)
        langName(lang)?.let { LangBadge(it) }
    }
}

/** Web Badge on TV: 16px, padding 2px 8px, hairline border. */
@Composable
private fun LangBadge(text: String) {
    Text(text, color = Tok.text, fontSize = 16f.pxSp, fontWeight = FontWeight.Medium,
        modifier = Modifier.border(0.5.dp, Tok.fill3, androidx.compose.foundation.shape.RoundedCornerShape(3.dp)).padding(horizontal = 4.dp, vertical = 1.dp))
}

@Composable
@OptIn(ExperimentalComposeUiApi::class)
private fun TvRow(
    row: HomeRow, nav: Nav, restore: MutableState<String?>, geo: NavGeo, rowFocus: FocusRequester,
    onMove: (Int) -> Boolean, onEnter: () -> Unit, onRetry: () -> Unit,
) {
    val railEntry = LocalRailEntry.current
    Column {
        // Row head: label left, "See all" right (web .row-head). A refresh that
        // failed over last-good titles shows Retry here instead, in the same
        // focus slot, so the titles below stay usable and the journey is unchanged.
        val all = row.seeAll
        val hasMore = all != null || row.kind == "list"
        val staleWithTitles = row.error && row.titles.isNotEmpty()
        val headLink = staleWithTitles || (hasMore && !row.loading && row.titles.isNotEmpty())
        val seeAll = remember { FocusRequester() }
        // Min height = the "See all" pill, which lands only after the row loads; without
        // it the header grew a few px on load and every row below shifted.
        Row(Modifier.fillMaxWidth().padding(start = GUTTER, end = END_GUTTER, bottom = 6.dp).heightIn(min = TvWeb.CHIP_H.px), verticalAlignment = Alignment.CenterVertically) {
            Text(row.label, style = TextStyle(color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium),
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(bottom = TvWeb.ROW_LABEL_BOTTOM.px))
            if (headLink) {
                if (restore.value == "${row.kind}|see-all") LaunchedEffect(Unit) { seeAll.focusWhenAttached() }
                TvLink(if (staleWithTitles) "Retry" else "See all", TvWeb.SEE_ALL,
                    Modifier.focusRequester(seeAll).navSlot(geo, "see-all", row.kind, target = false).onPreviewKeyEvent { e ->
                        if (e.type != KeyEventType.KeyDown) false
                        else when (e.key) {
                            // Web: Down reaches this row's card under the link; Up the row above.
                            Key.DirectionDown -> { onEnter(); true }
                            Key.DirectionUp -> onMove(-1)
                            // Nothing focusable left of it on its line: open the rail.
                            Key.DirectionLeft -> { railEntry.value?.let { runCatching { it.requestFocus() } }; true }
                            Key.DirectionRight -> true
                            else -> false
                        }
                    }) {
                    if (staleWithTitles) onRetry()
                    else {
                        restore.value = "${row.kind}|see-all"
                        nav.push(if (all != null) Screen.Browse(all) else Screen.MyList)
                    }
                }
            }
        }
        LazyRow(
            modifier = Modifier
                .bleedVertical(FOCUS_PAD)
                .focusRequester(rowFocus)
                .focusRestorer()
                .onPreviewKeyEvent { e ->
                    if (e.type != KeyEventType.KeyDown) false
                    else when (e.key) {
                        Key.DirectionUp -> onMove(-1)
                        Key.DirectionDown -> onMove(1)
                        else -> false
                    }
                },
            // Room above and below for the focus lift and frame.
            contentPadding = PaddingValues(start = GUTTER, end = END_GUTTER, top = FOCUS_PAD, bottom = FOCUS_PAD),
            horizontalArrangement = Arrangement.spacedBy(CARD_GAP),
        ) {
            if (row.error && row.titles.isEmpty()) {
                item(key = "error") {
                    // An invisible card keeps the row as tall as a loaded one.
                    Box {
                        CardSkeleton(Modifier.alpha(0f))
                        Row(Modifier.height(POSTER_H), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Couldn’t load this section.", color = Tok.textMuted, fontSize = 16f.pxSp)
                            TvChip("Retry", modifier = Modifier.navSlot(geo, row.kind, "retry"), onClick = onRetry)
                        }
                    }
                }
            } else if (row.loading) {
                items(10) { CardSkeleton() }
            } else if (row.titles.isEmpty()) {
                // A kept row (HomeRows.keepShown) whose titles all moved up: hold its height.
                item(key = "reserve") { CardSkeleton(Modifier.alpha(0f)) }
            } else {
                itemsIndexed(row.titles, key = { _, t -> t.key }) { i, t ->
                    val rk = "${row.kind}|${t.key}"
                    val fr = remember(rk) { geo.requester(row.kind, t.key) }
                    if (restore.value == rk) LaunchedEffect(rk) { fr.focusWhenAttached() }
                    val last = i == row.titles.lastIndex
                    val mod = Modifier.navSlot(geo, row.kind, t.key).onPreviewKeyEvent { e ->
                        // Right from the last card reaches the row's head link (See all, or Retry when stale).
                        if (last && headLink && e.type == KeyEventType.KeyDown && e.key == Key.DirectionRight) { runCatching { seeAll.requestFocus() }; true } else false
                    }
                    PosterCard(t, mod, rank = Rank.of(row.kind, i), progress = row.progress[t.key]) {
                        restore.value = rk
                        nav.push(Screen.Detail(t.mediaType, t.tmdbId))
                    }
                }
            }
        }
    }
}

@Composable
private fun CardSkeleton(modifier: Modifier = Modifier) {
    // Blank text lines with PosterCard's sizes and line heights, so a loaded row is
    // exactly as tall as its skeleton and the rows below never shift.
    Column(modifier.width(CARD_W)) {
        Box(Modifier.size(CARD_W, POSTER_H).background(Tok.surfaceSolid, RADIUS))
        Text(" ", fontSize = TvWeb.CARD_TITLE.pxSp, lineHeight = (TvWeb.CARD_TITLE * 1.25f).pxSp, fontWeight = FontWeight.Medium, maxLines = 1,
            modifier = Modifier.padding(top = TvWeb.CARD_TITLE_TOP.px).fillMaxWidth(0.84f).background(Tok.surfaceSolid, RADIUS))
        Text(" ", fontSize = TvWeb.CARD_META.pxSp, lineHeight = (TvWeb.CARD_META * 1.35f).pxSp, minLines = 1, maxLines = 1,
            modifier = Modifier.padding(top = 2f.px).fillMaxWidth(0.4f).background(Tok.surfaceSolid, RADIUS))
    }
}

/**
 * Detail-page loading skeleton: the same poster + text-column shape as the loaded
 * "head" item, so Play and the title do not jump when the title lands. Static
 * block fill, matching CardSkeleton and the row skeletons (the TV app does not
 * animate its skeletons).
 */
@Composable
private fun DetailSkeleton() {
    fun Modifier.bar(wf: Float, h: Dp) = this.fillMaxWidth(wf).height(h).background(Tok.surfaceSolid, RADIUS)
    Row(Modifier.padding(start = GUTTER, end = END_GUTTER, top = TvWeb.DETAIL_PAD_TOP.px), verticalAlignment = Alignment.Bottom) {
        Box(Modifier.size(TvWeb.DETAIL_POSTER_W.px, (TvWeb.DETAIL_POSTER_W * 1.5f).px).background(Tok.surfaceSolid, RADIUS))
        Column(Modifier.padding(start = TvWeb.DETAIL_POSTER_GAP.px).fillMaxWidth(0.7f)) {
            Box(Modifier.bar(0.6f, TvWeb.DETAIL_TITLE.px))
            Box(Modifier.padding(top = 10.dp).bar(0.35f, TvWeb.TAGLINE.px))
            Box(Modifier.padding(top = 10.dp).bar(0.5f, TvWeb.DETAIL_META.px))
            Box(Modifier.padding(top = 14.dp).bar(0.95f, TvWeb.DETAIL_OVERVIEW.px))
            Box(Modifier.padding(top = 6.dp).bar(0.9f, TvWeb.DETAIL_OVERVIEW.px))
            Box(Modifier.padding(top = 6.dp).bar(0.7f, TvWeb.DETAIL_OVERVIEW.px))
        }
    }
}

/**
 * Web Card on TV: 2/3 poster, then one title line and one meta line (both
 * always reserved, so cards in a row line up), then the progress bar when
 * there is one. Focus scales the whole card 1.08 and draws the rounded-rect
 * ring off the poster (FocusTarget.Poster / Top10), the title turns white.
 */
@Composable
fun PosterCard(t: Title, modifier: Modifier = Modifier, rank: Int? = null, showType: Boolean = false, progress: Progress? = null, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    Column(Modifier.width(CARD_W).cardLift(focused)) {
        Card(
            onClick = onClick,
            modifier = modifier.returnTarget().focusRing(focused, if (rank != null) FocusTarget.Top10 else FocusTarget.Poster, isTv = true, corner = TvWeb.RADIUS.px).size(CARD_W, POSTER_H),
            shape = CardDefaults.shape(RADIUS),
            scale = CardDefaults.scale(focusedScale = 1f),
            // Same hairline focused or not: the ring (focusRing above) sits outside it.
            border = CardDefaults.border(border = Border(BorderStroke(0.5.dp, Tok.border), shape = RADIUS), focusedBorder = Border(BorderStroke(0.5.dp, Tok.border), shape = RADIUS)),
            glow = CardDefaults.glow(focusedGlow = cardGlow),
            colors = CardDefaults.colors(containerColor = Tok.surfaceSolid),
            interactionSource = src,
        ) {
            Box(Modifier.fillMaxSize()) {
                Art(t.poster, Api.POSTER_TV, Modifier.fillMaxSize(), t.title)
                if (t.poster == null) Text(t.title, color = Tok.textSecondary, fontSize = TvWeb.CARD_TITLE.pxSp, modifier = Modifier.padding(6.dp))
                if (showType && t.mediaType == "tv") Text("Series", color = Tok.text, fontSize = 16f.pxSp, fontWeight = FontWeight.Normal,
                    modifier = Modifier.align(Alignment.TopStart).padding(4.dp).background(Tok.bg.copy(alpha = 0.75f), RADIUS).padding(horizontal = 4.dp, vertical = 1.dp))
                if (rank != null) RankBadge(rank)
            }
        }
        Text(t.title, color = if (focused) Color.White else Tok.textSecondary, fontSize = TvWeb.CARD_TITLE.pxSp, lineHeight = (TvWeb.CARD_TITLE * 1.25f).pxSp,
            fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = TvWeb.CARD_TITLE_TOP.px))
        val ep = progress?.takeIf { it.mediaType == "tv" && it.episode > 0 }
        // Mixed grids (search, browse, My list) show the title's ORIGINAL language
        // and year: a metadata fact, not a claim the stream carries that audio.
        val meta = when {
            ep != null -> "S${ep.season}E${ep.episode}" + (ep.epTitle?.let { " · $it" } ?: "")
            showType -> listOfNotNull(langName(t.originalLang), t.year?.toString()).joinToString(" · ")
            else -> t.year?.toString().orEmpty()
        }
        Text(meta, color = Tok.textMuted, fontSize = TvWeb.CARD_META.pxSp, lineHeight = (TvWeb.CARD_META * 1.35f).pxSp, minLines = 1, maxLines = 1,
            overflow = TextOverflow.Ellipsis, fontWeight = if (ep != null) FontWeight.Medium else FontWeight.Normal, modifier = Modifier.padding(top = 2f.px))
        val pct = progress?.let { if (it.finished) 1f else it.pct } ?: 0f
        if (pct > 0f) Box(Modifier.padding(top = TvWeb.CARD_PROG_TOP.px).fillMaxWidth().height(TvWeb.CARD_PROG.px).clip(Tok.pill).background(Tok.fill3)) {
            Box(Modifier.fillMaxHeight().fillMaxWidth(pct).background(Tok.accent))
        }
    }
}

/** A text control (web .see-all, .detail-overview-toggle): inverts to white on focus, with the pill ring. */
@Composable
private fun TvLink(text: String, cssPx: Float, modifier: Modifier = Modifier, icon: ImageVector? = null, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    Surface(
        onClick = onClick,
        modifier = modifier.returnTarget().controlLift(focused).focusRing(focused, FocusTarget.Chip, isTv = true).heightIn(min = TvWeb.CHIP_H.px),
        shape = ClickableSurfaceDefaults.shape(Tok.pill),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        colors = ClickableSurfaceDefaults.colors(containerColor = Btn.bg, contentColor = Btn.fg, focusedContainerColor = Btn.bgFocus, focusedContentColor = Btn.fgFocus,
            pressedContainerColor = Btn.bgFocusPressed),
        glow = ClickableSurfaceDefaults.glow(focusedGlow = controlGlow),
        interactionSource = src,
    ) {
        Row(Modifier.heightIn(min = TvWeb.CHIP_H.px).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) Icon(icon, null, Modifier.padding(end = 3.dp).size(cssPx.px), tint = LocalContentColor.current)
            Text(text, fontSize = cssPx.pxSp, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
private fun TvChip(text: String, selected: Boolean = false, modifier: Modifier = Modifier, icon: ImageVector? = null, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    Surface(
        onClick = onClick,
        modifier = modifier.returnTarget().controlLift(focused).focusRing(focused, FocusTarget.Chip, isTv = true).selectedMark(selected, focused, isTv = true),
        shape = ClickableSurfaceDefaults.shape(Tok.pill),
        // The one button style (Btn): focus inverts to white with dark ink;
        // selected is the accent tint plus the underline bar, kept on focus.
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = Btn.container(focused = false, selected = selected),
            contentColor = Btn.content(focused = false, selected = selected),
            focusedContainerColor = Btn.bgFocus,
            focusedContentColor = Btn.fgFocus,
            pressedContainerColor = Btn.bgFocusPressed,
        ),
        border = ClickableSurfaceDefaults.border(border = Border.None, focusedBorder = Border.None),
        glow = ClickableSurfaceDefaults.glow(focusedGlow = controlGlow),
        interactionSource = src,
    ) {
        Row(Modifier.heightIn(min = TvWeb.CHIP_H.px).padding(horizontal = 18f.px, vertical = 10f.px), verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) Icon(icon, null, Modifier.padding(end = 4.dp).size(TvWeb.CHIP_FONT.px), tint = LocalContentColor.current)
            Text(text, fontSize = TvWeb.CHIP_FONT.pxSp, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
private fun TvButton(text: String, primary: Boolean, modifier: Modifier = Modifier, icon: ImageVector? = null, busy: Boolean = false, accent: Boolean = false, onClick: () -> Unit) {
    val iconOnly = text.isEmpty()
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val pressed by src.collectIsPressedAsState()
    // `accent`: the hero Play / Resume / Watch now only (BtnPrimary, web .btn-play).
    // The gradient, glow and fg are painted here; the container stays clear.
    val accentFill = if (accent) Modifier.primaryPlay(focused, pressed, Tok.pill, isTv = true, glowElevation = TvWeb.GLOW.px, lift = false) else Modifier
    Button(
        onClick = onClick,
        // Ring: the Play pill comes with primaryPlay; other buttons a pill, or a circle when icon-only.
        modifier = modifier.returnTarget().controlLift(focused)
            .then(if (accent) Modifier else Modifier.focusRing(focused, if (iconOnly) FocusTarget.IconButton else FocusTarget.Button, isTv = true))
            .then(accentFill).heightIn(min = TvWeb.BTN_H.px),
        shape = ButtonDefaults.shape(shape = Tok.pill),
        // The one button style (Btn). Focus: white fill, dark ink, lift and
        // shadow, plus the ring. `primary` (Play, Done) only orders and labels:
        // no white fill at rest (2026-12-20).
        scale = ButtonDefaults.scale(focusedScale = 1f),
        colors = if (accent) ButtonDefaults.colors(
            containerColor = Color.Transparent,
            contentColor = BtnPrimary.fg,
            focusedContainerColor = Color.Transparent,
            focusedContentColor = BtnPrimary.fg,
            pressedContainerColor = Color.Transparent,
            pressedContentColor = BtnPrimary.fg,
        ) else ButtonDefaults.colors(
            containerColor = Btn.bg,
            contentColor = Btn.fg,
            focusedContainerColor = Btn.bgFocus,
            focusedContentColor = Btn.fgFocus,
            pressedContainerColor = Btn.bgFocusPressed,
        ),
        border = ButtonDefaults.border(border = Border.None, focusedBorder = Border.None),
        glow = if (accent) ButtonDefaults.glow() else ButtonDefaults.glow(focusedGlow = controlGlow),
        contentPadding = if (iconOnly) PaddingValues(0.dp) else PaddingValues(horizontal = TvWeb.BTN_PAD_X.px),
        interactionSource = src,
    ) {
        // Icon-only (text ""): a round button, the glyph centred and a little larger.
        val glyph = if (iconOnly) (TvWeb.BTN_FONT * 1.3f).px else TvWeb.BTN_FONT.px
        val gap = if (iconOnly) Modifier else Modifier.padding(end = if (busy) 6.dp else 4.dp)
        if (busy) com.chitram.app.ui.common.RefreshGlyph(true, LocalContentColor.current, glyph, gap)
        else if (icon != null) Icon(icon, null, gap.size(glyph), tint = LocalContentColor.current)
        if (!iconOnly) Text(text, fontSize = TvWeb.BTN_FONT.pxSp, fontWeight = FontWeight.Medium)
    }
}

// ── Detail ──────────────────────────────────────────────────────────────────

@Composable
@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
private fun TvDetail(nav: Nav, type: String, id: Long) {
    val vm: DetailVm = viewModel(key = "detail-$type-$id")
    LaunchedEffect(type, id) { vm.load(type, id) }
    // P13: leaving before the dwell ends means no prewarm. A return re-arms it (load -> rewarm).
    DisposableEffect(type, id) { onDispose { vm.leftPage() } }
    val t = vm.full
    val playFocus = remember { FocusRequester() }
    // Down from the action row: the selected season chip, else episode 1 (geometry picked E2: Play sits right of the poster).
    val seasonFocus = remember { FocusRequester() }
    val firstEpFocus = remember { FocusRequester() }
    val railEntry = LocalRailEntry.current
    // P13: the page puts focus on Play itself when it opens; that first focus is not the
    // viewer's choice. A later focus on Play (the viewer moved back to it) starts the prewarm now.
    val playFocusCount = remember { intArrayOf(0) }
    Box(Modifier.fillMaxSize()) {
        // Hero backdrop, matched to the web .hero-art (owner, 2026-11-21: rewrite,
        // stop patching; refined to match the HOME carousel fade, which the owner
        // approved). The art starts at the very top (NO top padding, no black band)
        // and bleeds under the nav; the "Back"/wordmark sit over it. A tall top fade
        // (same stops as the home hero: bg .85 -> transparent over the top ~26%) eases
        // the art's top edge into the page so there is no hard cut. scrimBottom fades
        // the bottom, scrimLeft keeps the poster/text column legible. The art fills
        // most of the height so its bottom edge lands deep in scrimBottom's opaque zone.
        // 2026-11-24 (owner): the art fills the whole screen, and the scrims sit only
        // where text sits (left column, bottom edge), so the right and top stay clear.
        // Scrolling down to the rows dims the art (graphicsLayer alpha, no recomposition)
        // so rows never sit on a bright image.
        val detailList = rememberLazyListState()
        val dimPx = with(androidx.compose.ui.platform.LocalDensity.current) { 240.dp.toPx() }
        // Art runs under the rail, as on Home (web .page-backdrop left: -rail-w):
        // widen by the rail and place it left by the same amount. Content padding stays.
        Box(Modifier.layout { m, c ->
            val extra = RAIL_W.roundToPx()
            val p = m.measure(Constraints.fixed(c.maxWidth + extra, c.maxHeight))
            layout(c.maxWidth, c.maxHeight) { p.place(-extra, 0) }
        }.graphicsLayer {
            val off = if (detailList.firstVisibleItemIndex == 0) detailList.firstVisibleItemScrollOffset.toFloat() else if (detailList.firstVisibleItemIndex == 1) dimPx * 0.5f + detailList.firstVisibleItemScrollOffset else dimPx
            alpha = 1f - 0.7f * (off / dimPx).coerceIn(0f, 1f)
        }) {
            Art(t?.backdrop, Api.BACKDROP_TV, Modifier.fillMaxSize(), alignment = BiasAlignment(0f, -0.4f))
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Tok.bg.copy(alpha = 0.6f), 0.18f to Color.Transparent, 0.55f to Color.Transparent, 1f to Tok.bg)))
            Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0f to Tok.bg.copy(alpha = 0.92f), 0.38f to Tok.bg.copy(alpha = 0.6f), 0.62f to Color.Transparent)))
        }
        val scope = rememberCoroutineScope()
        // Focus Play, then pin the list to the top: focusing scrolls Play into
        // view and would otherwise clip the title.
        // Play lives in a lazy item, composed during the first measure pass, after
        // this effect starts: a bare requestFocus() threw (swallowed), nothing held
        // focus and the next D-pad press fell to the rail's first item (Search).
        // 2026-11-24 (owner: "focus on play and resume buttons on loading"): Play is
        // composed in the skeleton too, so focus is asked on entry, not when the
        // title lands (the skeleton held nothing and the root fallback took Back).
        // The same node stays through loading -> loaded and Play -> Resume.
        LaunchedEffect(type, id) { playFocus.focusWhenAttached(); detailList.scrollToItem(0) }
        if (t != null) LaunchedEffect(t.tmdbId) {
            if (DetailFocus.focusOnLoad(playFocusCount[0])) playFocus.focusWhenAttached()
            detailList.scrollToItem(0)
        }
        // OK on the skeleton's Play: open the player once the title lands.
        var playQueued by remember(type, id) { mutableStateOf(false) }
        if (t != null && playQueued) LaunchedEffect(t.tmdbId) {
            playQueued = false
            vm.playRequest()?.let { nav.push(Screen.Player(it)) }
        }
        // Compose's TV default pivots the focused item to 30% of the height,
        // which pushed the title off the top. Scroll only as far as needed and
        // return to the very top when Play takes focus.
        CompositionLocalProvider(LocalBringIntoViewSpec provides rememberMinimalScroll()) {
            LazyColumn(state = detailList, contentPadding = PaddingValues(top = TvWeb.DETAIL_TOP.px, bottom = 72.dp)) {
                // The wordmark top-right. No on-screen Back on TV (2026-12-20,
                // same as web TV): the remote's Back key pops. One item in both
                // the loading and the loaded state, so nothing remounts when the
                // title lands.
                item(key = "top") {
                    Row(Modifier.padding(start = GUTTER, end = END_GUTTER), verticalAlignment = Alignment.CenterVertically) {
                        Spacer(Modifier.weight(1f))
                        Brand()
                    }
                }
                item(key = "head") {
                    // An error still shows text; while loading, a skeleton shaped
                    // like the head (poster + title/meta/overview bars) in the same
                    // hero box, so the page and Play do not jump when the title lands.
                    // Same static block fill as CardSkeleton / the row skeletons.
                    if (t == null) {
                        Box(Modifier.fillMaxWidth().heightIn(min = (TvWeb.HERO_H - TvWeb.BTN_H - TvWeb.DETAIL_PAD_BOTTOM - 66f).px), contentAlignment = Alignment.BottomStart) {
                            if (vm.error != null) Text(vm.error!!, color = Tok.textMuted, fontSize = TvWeb.DETAIL_META.pxSp, modifier = Modifier.padding(start = GUTTER, top = 16.dp))
                            else DetailSkeleton()
                        }
                        return@item
                    }
                    Column(Modifier.padding(start = GUTTER, end = END_GUTTER)) {
                        // Hero: poster + text column, settled to the bottom of a 70vh block.
                        Box(Modifier.fillMaxWidth().heightIn(min = (TvWeb.HERO_H - TvWeb.BTN_H - TvWeb.DETAIL_PAD_BOTTOM - 66f).px), contentAlignment = Alignment.BottomStart) {
                            Row(Modifier.padding(top = TvWeb.DETAIL_PAD_TOP.px), verticalAlignment = Alignment.Bottom) {
                                if (t.poster != null) Box(Modifier.size(TvWeb.DETAIL_POSTER_W.px, (TvWeb.DETAIL_POSTER_W * 1.5f).px).clip(RADIUS).border(0.5.dp, Tok.border, RADIUS)) {
                                    Art(t.poster, Api.POSTER_TV, Modifier.fillMaxSize(), t.title)
                                }
                                Column(Modifier.padding(start = TvWeb.DETAIL_POSTER_GAP.px).fillMaxWidth(0.7f)) {
                                    HeroTitle(t.logo, t.title, maxW = LOGO_MAX_W.px, maxH = LOGO_MAX_H.px) {
                                        Text(t.title, style = TextStyle(color = Tok.text, fontSize = TvWeb.DETAIL_TITLE.pxSp, lineHeight = TvWeb.DETAIL_TITLE.pxSp, fontWeight = FontWeight.Light), maxLines = 2)
                                    }
                                    // Always reserved, so the lines below do not jump when it lands.
                                    Text(t.tagline.orEmpty(), color = Tok.textMuted, fontSize = TvWeb.TAGLINE.pxSp, fontStyle = FontStyle.Italic, lineHeight = (TvWeb.TAGLINE * 1.4f).pxSp,
                                        maxLines = 1, modifier = Modifier.padding(top = TvWeb.HERO_TAGLINE_TOP.px))
                                    val extra = listOfNotNull(
                                        runtimeText(t.runtimeMin),
                                        t.seasons?.takeIf { t.mediaType == "tv" && it > 0 }?.let { "$it season${if (it == 1) "" else "s"}" },
                                    ).joinToString("  ·  ")
                                    MetaLine(t.year, t.rating, extra.ifEmpty { null }, t.originalLang, TvWeb.DETAIL_META, Modifier.padding(top = TvWeb.HERO_META_TOP.px))
                                    var open by remember(t.tmdbId) { mutableStateOf(false) }
                                    var clamped by remember(t.tmdbId) { mutableStateOf(false) }
                                    Text(t.overview.orEmpty(), color = Tok.textSecondary, fontSize = TvWeb.DETAIL_OVERVIEW.pxSp, lineHeight = (TvWeb.DETAIL_OVERVIEW * 1.5f).pxSp,
                                        maxLines = if (open) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis,
                                        onTextLayout = { if (!open) clamped = it.hasVisualOverflow },
                                        // Web max-width 60ch: keeps the copy on the left scrim, off bright art.
                                        modifier = Modifier.padding(top = TvWeb.HERO_OVERVIEW_TOP.px).widthIn(max = TvWeb.DETAIL_OVERVIEW_MAX_W.px))
                                    // Read more only when the clamp hides text (web data-clamped).
                                    if (clamped || open) TvLink(if (open) "Show less" else "Read more", 15f) { open = !open }
                                }
                            }
                        }
                    }
                }
                item(key = "actions") {
                    // Lined up with the text column, clear of the poster (web padding-left 198px).
                    // While loading the skeleton has a poster box, so the row keeps the same start.
                    // Play is the same node in every state (DetailFocus): it holds focus from entry.
                    val failed = t == null && vm.error != null
                    Row(Modifier.padding(start = GUTTER + (if (t == null || t.poster != null) (TvWeb.DETAIL_POSTER_W + TvWeb.DETAIL_POSTER_GAP).px else 0.dp), top = TvWeb.HERO_ACTIONS_GAP.px, bottom = TvWeb.DETAIL_PAD_BOTTOM.px).onPreviewKeyEvent { e ->
                            val series = t != null && t.mediaType == "tv" && t.seasonList.isNotEmpty()
                            if (series && e.type == KeyEventType.KeyDown && e.key == Key.DirectionDown) {
                                val target = if (t!!.seasonList.count { it.number > 0 } > 1) seasonFocus else firstEpFocus
                                runCatching { target.requestFocus() }.isSuccess
                            } else false
                        },
                        horizontalArrangement = Arrangement.spacedBy(TvWeb.ACTION_GAP.px)) {
                        TvButton(DetailFocus.label(t != null, failed, vm.playLabel()), primary = true, accent = true, modifier = Modifier.focusRequester(playFocus)
                        .onPreviewKeyEvent { e ->
                            // Left of Play is the rail. Explicitly route
                            // horizontal exit to it.
                            if (e.type == KeyEventType.KeyDown && e.key == Key.DirectionLeft) {
                                railEntry.value?.let { it.requestFocus(); true } ?: false
                            } else false
                        }.onFocusChanged {
                            if (it.isFocused) {
                                scope.launch { detailList.animateScrollToItem(0) }
                                if (++playFocusCount[0] > 1) vm.playFocused()
                            }
                        }, icon = if (failed) Icons.Filled.Replay else Icons.Filled.PlayArrow) {
                            when (DetailFocus.press(t != null, failed)) {
                                DetailFocus.Press.PLAY -> vm.playRequest()?.let { nav.push(Screen.Player(it)) }
                                DetailFocus.Press.QUEUE -> playQueued = true
                                DetailFocus.Press.RETRY -> vm.retry()
                            }
                        }
                        if (t == null) return@Row
                        if (vm.canStartOver) TvButton("Start over", primary = false, icon = Icons.Filled.Replay) {
                            vm.playRequest(fromStart = true)?.let { nav.push(Screen.Player(it)) }
                        }
                        TvButton(if (vm.inList) "In My List" else "My List", primary = false, icon = if (vm.inList) Icons.Filled.Check else Icons.Filled.Add) { vm.toggleList() }
                        // Secondary, after Play and My List; stays focusable in cooldown (a press says when).
                        val rm = vm.refreshModel
                        val rNow = com.chitram.app.ui.common.rememberRefreshTick(rm)
                        val rLabel = rm.label(rNow)
                        val rNote = rm.noteAt(rNow) ?: if (rm.running) rm.chips() else ""
                        // Round icon after My List (owner 2026-11-24); its label is the focus/TalkBack text.
                        TvButton("", primary = false, icon = Icons.Filled.Refresh, busy = rm.running,
                            modifier = Modifier.width(TvWeb.BTN_H.px).semantics { contentDescription = listOf(rLabel, rNote).filter { it.isNotEmpty() }.joinToString(". ") }) { vm.refreshSources() }
                        if (rNote.isNotEmpty()) Text(rNote, color = Tok.textMuted, fontSize = TvWeb.BTN_FONT.pxSp, maxLines = 1,
                            modifier = Modifier.align(Alignment.CenterVertically).semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite })
                    }
                }
                if (t == null) return@LazyColumn
                if (t.mediaType == "tv" && t.seasonList.isNotEmpty()) {
                    item(key = "seasons") {
                        Column(Modifier.padding(top = TvWeb.ROW_GAP.px)) {
                            TvSection("Episodes")
                            val seasons = t.seasonList.filter { it.number > 0 }
                            if (seasons.size > 1) LazyRow(horizontalArrangement = Arrangement.spacedBy(5.dp), contentPadding = PaddingValues(start = GUTTER, end = END_GUTTER, top = 6.dp, bottom = 6.dp)) {
                                items(seasons, key = { it.number }) { s ->
                                    TvChip(s.name.ifEmpty { "Season ${s.number}" }, selected = s.number == vm.season,
                                        modifier = if (s.number == vm.season) Modifier.focusRequester(seasonFocus) else Modifier) { vm.selectSeason(s.number) }
                                }
                            }
                        }
                    }
                    item(key = "episodes") {
                        val epW = TvWeb.EP_W.px
                        val epH = (TvWeb.EP_W * 9f / 16f).px
                        CompositionLocalProvider(LocalBringIntoViewSpec provides CenterScroll) {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(CARD_GAP), contentPadding = PaddingValues(start = GUTTER, end = END_GUTTER, top = FOCUS_PAD, bottom = FOCUS_PAD), modifier = Modifier.bleedVertical(FOCUS_PAD / 2)) {
                                if (vm.episodesLoading) items(5) { Box(Modifier.size(epW, epH).background(Tok.surfaceSolid, RADIUS)) }
                                else itemsIndexed(vm.episodes, key = { _, it -> "${it.season}-${it.episode}" }) { i, ep ->
                                    val p = vm.episodeProgress(ep)
                                    val r = vm.resume
                                    val isNext = r != null && r.season == ep.season && r.episode == ep.episode
                                    val src = remember { MutableInteractionSource() }
                                    val focused by src.collectIsFocusedAsState()
                                    Column(Modifier.width(epW).cardLift(focused)) {
                                        Card(
                                            onClick = { vm.playRequest(ep)?.let { nav.push(Screen.Player(it)) } },
                                            modifier = Modifier.returnTarget().then(if (i == 0) Modifier.focusRequester(firstEpFocus) else Modifier).focusRing(focused, FocusTarget.Still, isTv = true, corner = TvWeb.RADIUS.px).size(epW, epH),
                                            shape = CardDefaults.shape(RADIUS),
                                            scale = CardDefaults.scale(focusedScale = 1f),
                                            border = CardDefaults.border(focusedBorder = Border.None),
                                            glow = CardDefaults.glow(focusedGlow = cardGlow),
                                            colors = CardDefaults.colors(containerColor = Tok.surfaceSolid),
                                            interactionSource = src,
                                        ) {
                                            Box(Modifier.fillMaxSize()) {
                                                Art(ep.still, "w300", Modifier.fillMaxSize())
                                                Text("E${ep.episode}", color = Tok.text, fontSize = 16f.pxSp, fontWeight = FontWeight.Normal,
                                                    modifier = Modifier.padding(4.dp).background(Tok.bg.copy(alpha = 0.7f), RADIUS).padding(horizontal = 4.dp, vertical = 1.dp))
                                                if (p != null) Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().height(TvWeb.CARD_PROG.px).background(Tok.fill3)) {
                                                    Box(Modifier.fillMaxHeight().fillMaxWidth(if (p.finished) 1f else p.pct).background(Tok.accent))
                                                }
                                            }
                                        }
                                        Text(ep.title.ifEmpty { "Episode ${ep.episode}" }, color = Tok.text, fontSize = TvWeb.EP_TITLE.pxSp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 5.dp))
                                        val meta = listOfNotNull(if (isNext) "Next up" else null, ep.runtimeMin?.let { "$it min" }, if (p?.finished == true) "Watched" else null).joinToString(" · ")
                                        if (meta.isNotEmpty()) Text(meta, color = if (isNext) Tok.accent else Tok.textMuted, fontSize = TvWeb.EP_META.pxSp)
                                        ep.overview?.let { Text(it, color = Tok.textMuted, fontSize = TvWeb.EP_META.pxSp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 1.dp)) }
                                    }
                                }
                            }
                        }
                    }
                }
                if (t.credits.isNotEmpty()) item(key = "cast") {
                    Column(Modifier.padding(top = TvWeb.ROW_GAP.px)) {
                        TvSection("Cast")
                        CompositionLocalProvider(LocalBringIntoViewSpec provides CenterScroll) {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(CARD_GAP), contentPadding = PaddingValues(start = GUTTER, end = END_GUTTER, top = FOCUS_PAD, bottom = FOCUS_PAD), modifier = Modifier.bleedVertical(FOCUS_PAD / 2)) {
                                items(t.credits, key = { it.id }) { c -> TvCastCard(c) { nav.push(Screen.Person(c.id, c.name)) } }
                            }
                        }
                    }
                }
                val sim = vm.similar
                if (sim == null || sim.isNotEmpty()) item(key = "similar") {
                    Column(Modifier.padding(top = TvWeb.ROW_GAP.px)) {
                        TvSection("More like this")
                        CompositionLocalProvider(LocalBringIntoViewSpec provides CenterScroll) {
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(CARD_GAP), contentPadding = PaddingValues(start = GUTTER, end = END_GUTTER, top = FOCUS_PAD, bottom = FOCUS_PAD), modifier = Modifier.bleedVertical(FOCUS_PAD)) {
                                if (sim == null) items(6) { CardSkeleton() }
                                else items(sim, key = { it.key }) { s -> PosterCard(s) { nav.push(Screen.Detail(s.mediaType, s.tmdbId)) } }
                            }
                        }
                    }
                }
                item(key = "facts") {
                    // Web .facts: Genres, Director, Writers, Country, under a hairline.
                    val facts = listOf("Genres" to t.genres.joinToString(" · "), "Director" to t.director.joinToString(", "),
                        "Writers" to t.writers.joinToString(", "), "Country" to t.country.joinToString(", ")).filter { it.second.isNotEmpty() }
                    // Nothing in the facts block takes focus, and the list scrolls only to
                    // the focused item, so Down from the last row never reached it (1.2.19).
                    // One plain focus stop brings the block, with its bottom room, into view.
                    // No focus visual: the block is reading content, not a control (user, 1.2.67).
                    // Up to four equal columns across the full content width; long values wrap.
                    if (facts.isNotEmpty()) Column(Modifier.returnTarget().onPreviewKeyEvent { e ->
                    if (e.type == KeyEventType.KeyDown && e.key == Key.DirectionLeft) {
                        railEntry.value?.let { it.requestFocus(); true } ?: false
                    } else false
                }.focusable()
                        .fillMaxWidth()
                        .padding(start = GUTTER, end = END_GUTTER, top = 40f.px, bottom = 48.dp)) {
                        Box(Modifier.fillMaxWidth().height(0.5.dp).background(Tok.border))
                        FlowRow(Modifier.fillMaxWidth().padding(top = 24f.px), maxItemsInEachRow = 4,
                            horizontalArrangement = Arrangement.spacedBy(32f.px), verticalArrangement = Arrangement.spacedBy(22f.px)) {
                            facts.forEach { (k, v) ->
                                Column(Modifier.weight(1f)) {
                                    Text(k.uppercase(), color = Tok.textDim, fontSize = TvWeb.FACT_K.pxSp, letterSpacing = (TvWeb.FACT_K * 0.15f).pxSp, modifier = Modifier.padding(bottom = 2.dp))
                                    Text(v, color = Tok.textSecondary, fontSize = TvWeb.FACT_V.pxSp, lineHeight = (TvWeb.FACT_V * 1.5f).pxSp)
                                }
                            }
                            // Empty slots keep every column a quarter wide when fewer than four facts exist.
                            repeat((4 - facts.size % 4) % 4) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        }
    }
}

/** Web .detail-back on TV: a pill with the back glyph, 56px tall, 21px label. */
@Composable
private fun TvSection(label: String) {
    Text(label, style = TextStyle(color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium),
        modifier = Modifier.padding(start = GUTTER, bottom = TvWeb.ROW_LABEL_BOTTOM.px))
}

@Composable
private fun TvCastCard(c: Credit, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val size = TvWeb.PERSON.px
    Column(Modifier.width(size).cardLift(focused), horizontalAlignment = Alignment.CenterHorizontally) {
        Surface(
            onClick = onClick,
            modifier = modifier.returnTarget().focusRing(focused, FocusTarget.Avatar, isTv = true).size(size),
            shape = ClickableSurfaceDefaults.shape(CircleShape),
            scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
            border = ClickableSurfaceDefaults.border(focusedBorder = Border.None),
            glow = ClickableSurfaceDefaults.glow(focusedGlow = cardGlow),
            colors = ClickableSurfaceDefaults.colors(containerColor = Tok.surfaceSolid, focusedContainerColor = Tok.surfaceSolid),
            interactionSource = src,
        ) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                if (c.profile != null) Art(c.profile, "w185", Modifier.fillMaxSize().clip(CircleShape), c.name)
                else Text(c.name.take(1), color = Tok.textSecondary, fontSize = 18.sp)
            }
        }
        Text(c.name, color = if (focused) Color.White else Tok.textSecondary, fontSize = TvWeb.PERSON_NAME.pxSp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 5.dp))
        c.character?.let { Text(it, color = Tok.textMuted, fontSize = TvWeb.PERSON_ROLE.pxSp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

private fun LazyGridScope.full(key: String, content: @Composable () -> Unit) =
    item(key = key, span = { GridItemSpan(maxLineSpan) }) { content() }

// ── Person, browse, search, list ────────────────────────────────────────────

@Composable
private fun TvPerson(nav: Nav, id: Long, name: String) {
    val vm: PersonVm = viewModel(key = "person-$id")
    LaunchedEffect(id) { vm.load(id) }
    val d = vm.data
    val first = remember { FocusRequester() }
    LaunchedEffect(d) { if (d?.titles?.isNotEmpty() == true) first.focusWhenAttached() }
    LazyVerticalGrid(
        GridCells.Adaptive(CARD_W), Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = GUTTER, end = END_GUTTER, top = TvWeb.DETAIL_TOP.px, bottom = 32.dp),
        horizontalArrangement = Arrangement.spacedBy(CARD_GAP), verticalArrangement = Arrangement.spacedBy(CARD_GAP),
    ) {
        full("head") {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 12.dp)) {
                val p = d?.person
                Box(Modifier.size(TvWeb.PERSON.px).clip(CircleShape).background(Tok.surfaceSolid), contentAlignment = Alignment.Center) {
                    if (p?.profile != null) Art(p.profile, "w185", Modifier.fillMaxSize(), p.name)
                    else Text((p?.name ?: name).take(1), color = Tok.textSecondary, fontSize = 18.sp)
                }
                Column(Modifier.padding(start = 12.dp)) {
                    Text(p?.name ?: name, style = TextStyle(color = Tok.text, fontSize = TvWeb.PAGE_TITLE.pxSp, fontWeight = FontWeight.ExtraLight))
                    p?.knownFor?.let { Text(it, color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp) }
                    when {
                        d == null -> Text("Loading", color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp)
                        d.person == null -> Text("That profile is not in the catalog.", color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp)
                        d.titles.isEmpty() -> Text("No titles to show.", color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp)
                        else -> Text("Known for", color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
        }
        val titles = d?.titles.orEmpty()
        gridItemsIndexed(titles, key = { _, t -> t.key }) { i, t ->
            PosterCard(t, if (i == 0) Modifier.focusRequester(first) else Modifier, showType = true) { nav.push(Screen.Detail(t.mediaType, t.tmdbId)) }
        }
    }
}

@Composable
private fun TvBrowse(nav: Nav, initial: BrowseFilters) {
    val vm: BrowseVm = viewModel(key = "browse-$initial")
    LaunchedEffect(initial) { vm.start(initial) }
    val f = vm.filters
    LazyVerticalGrid(
        GridCells.Adaptive(CARD_W), Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = GUTTER, end = END_GUTTER, top = TvWeb.DETAIL_TOP.px, bottom = 32.dp),
        horizontalArrangement = Arrangement.spacedBy(CARD_GAP), verticalArrangement = Arrangement.spacedBy(CARD_GAP),
    ) {
        full("head") {
            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Browse", style = TextStyle(color = Tok.text, fontSize = TvWeb.PAGE_TITLE.pxSp, fontWeight = FontWeight.ExtraLight), modifier = Modifier.padding(end = 10.dp))
                    Text(listOfNotNull(vm.total?.let { "%,d titles".format(it) }).joinToString(), color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp)
                }
                TvFilterRow("Type", listOf("movie" to "Movies", "tv" to "Series"), { it == f.type }) { vm.set(f.copy(type = it)) }
                TvFilterRow("Language", LanguagePrefs.LANGS.map { it.code to it.label }, { it in f.langs }) { c -> vm.set(f.copy(langs = if (c in f.langs) f.langs - c else f.langs + c)) }
                TvFilterRow("Genre", BrowseOptions.GENRES.map { it.id to it.name }, { it in f.genres }) { g -> vm.set(f.copy(genres = if (g in f.genres) f.genres - g else f.genres + g)) }
                TvFilterRow("Decade", BrowseOptions.DECADES.map { it.id to it.name }, { it == f.decade }) { d -> vm.set(f.copy(decade = if (f.decade == d) null else d)) }
                TvFilterRow("Rating", BrowseOptions.RATINGS.map { it to "★ $it+" }, { it == f.minRating }) { r -> vm.set(f.copy(minRating = if (f.minRating == r) null else r)) }
                TvFilterRow("Sort", BrowseOptions.SORTS.map { it.id to it.name }, { it == f.sort }) { vm.set(f.copy(sort = it)) }
                vm.error?.let { err ->
                    // A focusable Try again: D-pad reachable, and focused when the first page fails
                    // (a later page failing leaves focus on the grid the viewer is in).
                    val retry = remember { FocusRequester() }
                    if (vm.titles.isEmpty()) LaunchedEffect(err) { retry.focusWhenAttached() }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(err, color = Tok.danger, fontSize = TvWeb.SUMMARY.pxSp)
                        TvChip("Try again", modifier = Modifier.focusRequester(retry)) { vm.retry() }
                    }
                }
                if (vm.error == null && !vm.loading && vm.titles.isEmpty() && vm.total != null) Text("No titles match those filters. Try removing a filter.", color = Tok.textMuted, fontSize = 22f.pxSp)
            }
        }
        gridItemsIndexed(vm.titles, key = { _, t -> t.key }) { i, t ->
            // Nearing the end loads the next page.
            if (i >= vm.titles.size - 6) LaunchedEffect(vm.titles.size) { vm.loadMore() }
            PosterCard(t, showType = true) { nav.push(Screen.Detail(t.mediaType, t.tmdbId)) }
        }
        if (vm.loading) items(if (vm.titles.isEmpty()) 12 else 6, key = { "sk$it" }) { CardSkeleton() }
    }
}

@Composable
private fun <T> TvFilterRow(label: String, opts: List<Pair<T, String>>, on: (T) -> Boolean, pick: (T) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp, modifier = Modifier.width(60.dp))
        LazyRow(horizontalArrangement = Arrangement.spacedBy(5.dp), contentPadding = CHIP_ROW_PAD) {
            items(opts, key = { it.first.toString() }) { (id, name) -> TvChip(name, selected = on(id)) { pick(id) } }
        }
    }
}

/** [TvSearch] `opened` value while Browse, opened from the "Browse all" row, is on top. */
private const val BROWSE_ALL_KEY = "browse-all"

private val TV_SUGGEST = listOf(
    "Telugu" to BrowseFilters(langs = listOf("te")), "Tamil" to BrowseFilters(langs = listOf("ta")),
    "Kannada" to BrowseFilters(langs = listOf("kn")), "Action" to BrowseFilters(genres = listOf(28)),
    "Top rated" to BrowseFilters(sort = "vote_average.desc"),
)

@Composable
@OptIn(ExperimentalComposeUiApi::class)
private fun TvSearch(nav: Nav, opened: MutableState<String?>) {
    val vm: SearchVm = viewModel()
    CatalogResume { vm.refreshPreferences() }
    LaunchedEffect(Unit) { vm.loadTrending() }
    val field = remember { FocusRequester() }
    // Attached to the TOP RESULT (2026-12-20 redesign): the first result the remote reaches.
    val firstCard = remember { FocusRequester() }
    // The first poster under the top result: where Down from the top result lands.
    val firstGroupCard = remember { FocusRequester() }
    val retry = remember { FocusRequester() }
    val recentEntry = remember { FocusRequester() }
    // First chip of the trending (or browse fallback) row.
    val suggestEntry = remember { FocusRequester() }
    // The Browse action of the no-results message.
    val browseEntry = remember { FocusRequester() }
    // The empty state's first row, "Browse all".
    val browseAll = remember { FocusRequester() }
    val clearBtn = remember { FocusRequester() }
    val openedCard = remember { FocusRequester() }
    val railEntry = LocalRailEntry.current
    val contentEntry = LocalContentEntry.current
    val grid = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    val kb = LocalSoftwareKeyboardController.current
    var fieldFocused by remember { mutableStateOf(false) }
    // Back (SearchModel.back): close the keypad (and drop into results), then clear
    // the query with focus in the field, then leave the screen. Never the rail.
    // Why the field handles Back itself: Compose UI 1.7 maps Back KeyDown to a
    // FocusDirection.Exit focus search at the root (AndroidComposeView.keyInputModifier).
    // That moved focus out of the field onto the rail's Search item and consumed
    // KeyDown, so no BackHandler ever ran. The field's onPreviewKeyEvent sees Back
    // before that root handler, and consuming it stops the Exit search.
    // Set by the IME action or D-pad Down: focus the first result once results are in.
    var toResults by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    var firstPlacedFor by remember { mutableStateOf<String?>(null) }
    var firstFocused by remember { mutableStateOf(false) }
    // The field owns its cursor (TvNav.syncSearchField): text from outside lands with
    // the cursor at 0 (safe before the field lays it out); openKeyboard moves it to the end.
    var fieldValue by remember { mutableStateOf(syncSearchField(null, vm.query)) }
    val shown = syncSearchField(fieldValue, vm.query)
    if (shown !== fieldValue) fieldValue = shown
    // Open the keyboard on the whole old query, cursor at the end, so Backspace clears it.
    fun openKeyboard() { fieldValue = openSearchField(fieldValue); editing = true; kb?.show() }
    val windowFocused = androidx.compose.ui.platform.LocalWindowInfo.current.isWindowFocused
    val phase = vm.phase
    val sections = vm.sections
    val terms = SearchModel.trendingTerms(vm.trending)
    // Back from Detail: the card that was opened, when it is still in the results.
    val openedAt = SearchModel.gridIndex(sections, opened.value)
    val entry = when (searchEntry(vm.query, vm.resultsFor, vm.loading, vm.results.size, vm.error != null, vm.recent.size)) {
        SearchEntry.RESULT -> if (openedAt > 0) openedCard else firstCard
        // Back from Browse: the "Browse all" row that opened it.
        SearchEntry.RECENT -> if (opened.value == BROWSE_ALL_KEY) browseAll else recentEntry
        SearchEntry.SUGGESTION -> if (opened.value == BROWSE_ALL_KEY) browseAll else suggestEntry
        SearchEntry.RETRY -> retry
        SearchEntry.FIELD -> field
    }
    SideEffect { contentEntry.value = entry }
    LaunchedEffect(Unit) {
        if (entry === openedCard) grid.scrollToItem(openedAt)
        entry.focusWhenAttached()
    }
    LaunchedEffect(editing) {
        if (editing) { field.focusWhenAttached(landed = { fieldFocused }); kb?.show() }
    }
    LaunchedEffect(toResults, vm.query, vm.resultsFor, vm.loading, vm.results, firstPlacedFor, windowFocused) {
        if (SearchFocus.ready(toResults, vm.query, vm.resultsFor, vm.loading, vm.results.size) && windowFocused) {
            // Scroll even when the top result is offscreen; placement then re-runs this effect.
            grid.scrollToItem(0)
            if (SearchFocus.ready(toResults, vm.query, vm.resultsFor, vm.loading, vm.results.size, firstPlacedFor, windowFocused)) {
                firstCard.focusWhenAttached(landed = { firstFocused })
            }
        }
    }
    fun hasResults() = vm.query.trim().length >= SearchModel.MIN_QUERY
    fun goToResults() {
        editing = false
        kb?.hide()
        vm.submit()
        toResults = hasResults()
        if (!toResults) contentEntry.value?.requestFocus()
    }
    // CLEAR: empty the query, focus the field (keyboard closed; OK opens it).
    fun clearQuery() {
        vm.onQuery(""); opened.value = null; fieldValue = syncSearchField(null, ""); toResults = false; editing = false
        scope.launch { field.focusWhenAttached(landed = { fieldFocused }) }
    }
    fun onBack() {
        when (SearchModel.back(editing, vm.query)) {
            SearchBack.CLOSE_KEYBOARD -> goToResults()
            SearchBack.CLEAR -> clearQuery()
            SearchBack.EXIT -> if (nav.stack.size > 1) nav.pop()
        }
    }
    fun downFromField() {
        when (SearchModel.downFromField(phase, vm.recent.size, terms.size, sections)) {
            SearchStop.RETRY -> { kb?.hide(); runCatching { retry.requestFocus() } }
            SearchStop.BROWSE_ALL -> browseAll.requestFocusSafely()
            SearchStop.RECENT -> runCatching { recentEntry.requestFocus() }
            SearchStop.TRENDING -> runCatching { suggestEntry.requestFocus() }
            SearchStop.BROWSE -> runCatching { (if (phase == SearchPhase.EMPTY) browseEntry else suggestEntry).requestFocus() }
            // Results, or still loading: hand off to the top result once it is placed.
            SearchStop.TOP, SearchStop.FIELD, SearchStop.FIRST_CARD -> if (hasResults()) goToResults() else contentEntry.value?.requestFocus()
        }
    }
    Column(Modifier.fillMaxSize().padding(start = GUTTER, end = END_GUTTER, top = TvWeb.DETAIL_TOP.px)
        .onPreviewKeyEvent { e ->
            if (!fieldFocused && e.key == Key.Back) {
                if (e.type == KeyEventType.KeyUp) onBack()
                true
            } else false
        }) {
        val searchSize = TvWeb.SEARCH_INPUT.pxSp
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicTextField(
            value = fieldValue,
            onValueChange = {
                // Cursor-only changes (focus loss) keep the keyboard as it is.
                val typed = it.text != fieldValue.text
                fieldValue = it
                if (typed) { vm.onQuery(it.text); opened.value = null; toResults = false; editing = true }
            },
            singleLine = true,
            readOnly = !editing,
            textStyle = TextStyle(color = Tok.text, fontSize = searchSize),
            cursorBrush = SolidColor(Color.White),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, showKeyboardOnFocus = false),
            // The IME action closes the keyboard and moves to the first result.
            // While the keyboard is open it keeps D-pad Down for itself.
            keyboardActions = KeyboardActions(onSearch = { goToResults() }, onDone = { goToResults() }, onGo = { goToResults() }, onNext = { goToResults() }),
            modifier = Modifier
                .widthIn(max = 440.dp).fillMaxWidth()
                .focusRequester(field)
                .onFocusChanged { fieldFocused = it.isFocused }
                .onPreInterceptKeyBeforeSoftKeyboard { e ->
                    // Intercept before Amazon IME consumes Back and redirects focus.
                    if (e.key == Key.Back && editing) {
                        if (e.type == KeyEventType.KeyUp) goToResults()
                        true
                    } else false
                }
                .onPreviewKeyEvent { e ->
                    when {
                        // Back: consumed here (both edges) so the root Exit focus
                        // search never runs and never reaches the rail. Act on KeyUp.
                        e.key == Key.Back && e.type == KeyEventType.KeyDown -> true
                        e.key == Key.Back && e.type == KeyEventType.KeyUp -> { onBack(); true }
                        // D-pad Down leaves the field for the first thing under it.
                        e.type == KeyEventType.KeyDown && e.key == Key.DirectionDown -> { downFromField(); true }
                        // Left/Right belong to the field (cursor / on-screen keyboard),
                        // not to focus movement: without this, Left escaped to the rail
                        // and re-opened it every time, which made typing navigation bad.
                        editing && (e.key == Key.DirectionLeft || e.key == Key.DirectionRight) -> true
                        e.type == KeyEventType.KeyDown && e.key == Key.DirectionLeft -> {
                            railEntry.value?.requestFocus(); true
                        }
                        // Right reaches Clear when there is text, else the content.
                        e.type == KeyEventType.KeyDown && e.key == Key.DirectionRight -> {
                            if (vm.query.isNotEmpty()) runCatching { clearBtn.requestFocus() } else contentEntry.value?.requestFocus()
                            true
                        }
                        // D-pad centre opens the on-screen keyboard.
                        e.type == KeyEventType.KeyUp && (e.key == Key.DirectionCenter || e.key == Key.Enter) -> { openKeyboard(); true }
                        else -> false
                    }
                },
            decorationBox = { inner ->
                // No ring (web .search-field:has(:focus)): focus brightens the box and
                // draws a white underline. The hairline edge stays the same.
                val lit by animateFloatAsState(if (fieldFocused) 1f else 0f, tween(TvWeb.CONTROL_MS, easing = ControlEase), label = "field")
                Row(
                    Modifier.background(if (lit > 0.5f) Btn.bgHover else Tok.surfaceSolid, Tok.pill)
                        .border(0.5.dp, Tok.border, Tok.pill)
                        .drawWithContent {
                            drawContent()
                            if (lit > 0.5f) {
                                val h = Btn.selMarkHeight(true).toPx()
                                drawRect(Color.White, topLeft = androidx.compose.ui.geometry.Offset(size.height / 2f, size.height - h),
                                    size = androidx.compose.ui.geometry.Size(size.width - size.height, h))
                            }
                        }
                        .padding(start = 16f.px, end = 8f.px, top = 12f.px, bottom = 12f.px),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Filled.Search, null, tint = Tok.textMuted, modifier = Modifier.padding(end = 6.dp).size(28f.px))
                    Box(Modifier.weight(1f)) {
                        if (vm.query.isEmpty()) Text("Search movies, shows and people", color = Tok.textDim, fontSize = searchSize, maxLines = 1)
                        inner()
                    }
                }
            },
        )
        // Clear (phone has the same X): empties the query and opens the keyboard on the empty field.
        if (vm.query.isNotEmpty()) TvChip("Clear", icon = Icons.Filled.Close, modifier = Modifier.focusRequester(clearBtn)) {
            // The chip leaves with the text: focus goes to the field even when editing was already set.
            vm.onQuery(""); fieldValue = syncSearchField(null, ""); toResults = false; editing = true
            scope.launch { field.focusWhenAttached(landed = { fieldFocused }) }
        }
        }
        Spacer(Modifier.height(10.dp))
        val q = vm.query.trim()
        when (phase) {
            SearchPhase.ERROR -> {
                val err = vm.error!!
                // Focus moves to Try again when the error shows, unless the viewer is still
                // typing in the field (D-pad Down then reaches it).
                LaunchedEffect(err, toResults, windowFocused) { if (vm.results.isEmpty() && windowFocused && (toResults || !fieldFocused)) retry.focusWhenAttached() }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(err, color = Tok.danger, fontSize = TvWeb.SUMMARY.pxSp)
                    TvChip("Try again", modifier = Modifier.focusRequester(retry).onFocusChanged { if (it.isFocused) toResults = false }) { vm.retry() }
                }
            }
            SearchPhase.LOADING -> Text("Searching for “$q”", color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp)
            // Only when the empty result is FOR the current query: never flash
            // "no results" during the debounce of a newer query (SearchModel.phase).
            SearchPhase.EMPTY -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val lang = SearchModel.firstLanguage(vm.languages)
                Text("No results for “${vm.resultsFor}”", color = Tok.text, fontSize = 22f.pxSp)
                Text("Check the spelling, try fewer words, or browse ${lang.label} titles.", color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(5.dp), contentPadding = CHIP_ROW_PAD) {
                    item(key = "browse") { TvChip("Browse", modifier = Modifier.focusRequester(browseEntry)) { nav.push(Screen.Browse(BrowseFilters(langs = listOf(lang.code)))) } }
                    items(SearchModel.trendingTerms(vm.trending, 6), key = { "try-$it" }) { term -> TvChip(term, icon = Icons.Filled.Search) { vm.onQuery(term); vm.submit(); toResults = true } }
                }
            }
            SearchPhase.RESULTS -> Text("${vm.results.size} results for “${vm.resultsFor}”", color = Tok.textMuted, fontSize = TvWeb.SUMMARY.pxSp)
            SearchPhase.IDLE -> Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                // First row: Browse (no longer a rail entry). Up: the field; Down: recent, else trending.
                Box(Modifier.widthIn(max = 520.dp).padding(horizontal = FOCUS_PAD_X / 2, vertical = 4.dp)) {
                    TvSettingsRow(SearchModel.BROWSE_ALL, "", chevron = true, sub = SearchModel.BROWSE_ALL_SUB, icon = Icons.Filled.Tune,
                        modifier = Modifier.focusRequester(browseAll).onPreviewKeyEvent { e ->
                            if (e.type != KeyEventType.KeyDown) false
                            else when (e.key) {
                                Key.DirectionUp -> { field.requestFocusSafely(); true }
                                Key.DirectionDown -> { (if (vm.recent.isNotEmpty()) recentEntry else suggestEntry).requestFocusSafely(); true }
                                Key.DirectionLeft -> { railEntry.value?.requestFocusSafely(); true }
                                Key.DirectionRight -> true
                                else -> false
                            }
                        }) { opened.value = BROWSE_ALL_KEY; nav.push(Screen.Browse()) }
                }
                if (vm.recent.isNotEmpty()) {
                    Text("Recent searches", color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium)
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(5.dp), contentPadding = CHIP_ROW_PAD) {
                        items(vm.recent, key = { it }) { r -> TvChip(r, icon = Icons.Filled.Search, modifier = if (r == vm.recent.firstOrNull()) Modifier.focusRequester(recentEntry) else Modifier) { vm.onQuery(r); vm.submit(); toResults = true } }
                        item(key = "clear") { TvChip("Clear all") { vm.clearRecent(); scope.launch { suggestEntry.focusWhenAttached() } } }
                    }
                }
                Text(if (terms.isNotEmpty()) "Trending searches" else "Browse instead", color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(5.dp), contentPadding = CHIP_ROW_PAD) {
                    if (terms.isNotEmpty()) items(terms, key = { "term-$it" }) { term ->
                        TvChip(term, icon = Icons.Filled.Search, modifier = if (term == terms.first()) Modifier.focusRequester(suggestEntry) else Modifier) { vm.onQuery(term); vm.submit(); toResults = true }
                    } else items(TV_SUGGEST, key = { it.first }) { (label, f) -> TvChip(label, modifier = if (label == TV_SUGGEST.first().first) Modifier.focusRequester(suggestEntry) else Modifier) { nav.push(Screen.Browse(f)) } }
                }
            }
        }
        // Room for the focus lift inside the grid's clip: the 1.08 card scale grows the
        // ~328px poster ~13px up, plus the 3px ring at a 3px offset, ~20px. FOCUS_PAD (30px)
        // keeps the first row's ring off the result count; FOCUS_PAD_X (22px) the first column's side.
        LazyVerticalGrid(GridCells.Adaptive(CARD_W), state = grid, horizontalArrangement = Arrangement.spacedBy(CARD_GAP), verticalArrangement = Arrangement.spacedBy(CARD_GAP), contentPadding = PaddingValues(vertical = FOCUS_PAD, horizontal = FOCUS_PAD_X)) {
            val full: (LazyGridItemSpanScope) -> GridItemSpan = { GridItemSpan(it.maxLineSpan) }
            val top = sections.top
            when {
                phase == SearchPhase.LOADING -> {
                    item(key = "top-sk", span = full) { TvTopResultSkeleton() }
                    items(6, key = { "sk$it" }) { CardSkeleton() }
                }
                top != null && (phase == SearchPhase.RESULTS || phase == SearchPhase.ERROR) -> {
                    // Grid order = SearchModel.gridIndex: top result, then label + posters per group.
                    item(key = "top-${top.key}", span = full) {
                        TvTopResult(top, Modifier.focusRequester(firstCard)
                            .onGloballyPositioned { firstPlacedFor = vm.resultsFor }
                            .onFocusChanged { firstFocused = it.isFocused; if (it.isFocused) toResults = false }
                            .onPreviewKeyEvent { e ->
                                if (e.type != KeyEventType.KeyDown) false
                                else when (e.key) {
                                    Key.DirectionUp -> { runCatching { field.requestFocus() }; true }
                                    Key.DirectionDown -> SearchModel.downFromTop(sections)?.let { runCatching { firstGroupCard.requestFocus() }; true } ?: true
                                    else -> false
                                }
                            }) {
                            opened.value = top.key; vm.remember(); nav.push(searchTarget(top))
                        }
                    }
                    for (g in sections.groups) {
                        item(key = "label-${g.key}", span = full) {
                            Row(verticalAlignment = Alignment.Bottom, modifier = Modifier.padding(top = 10.dp)) {
                                Text(g.label, color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium)
                                Text("${g.items.size}", color = Tok.textDim, fontSize = TvWeb.SUMMARY.pxSp, modifier = Modifier.padding(start = 6.dp))
                            }
                        }
                        gridItemsIndexed(g.items, key = { _, t -> "${g.key}-${t.key}" }) { _, t ->
                            val m = Modifier
                                .then(if (t.key == opened.value) Modifier.focusRequester(openedCard) else Modifier)
                                .then(if (t.key == sections.firstCard?.key) Modifier.focusRequester(firstGroupCard) else Modifier)
                            // People: round photo cards in the same grid, so the D-pad
                            // walks them in visual order like the posters above.
                            if (g.key == "person") Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                                TvCastCard(Credit(t.tmdbId, t.title, SearchModel.personRole(t), t.poster), m) {
                                    opened.value = t.key; vm.remember(); nav.push(searchTarget(t))
                                }
                            }
                            else PosterCard(t, m, showType = true) {
                                opened.value = t.key; vm.remember(); nav.push(searchTarget(t))
                            }
                        }
                    }
                }
                phase == SearchPhase.IDLE && (vm.trendingLoading || vm.trending.isNotEmpty()) -> {
                    item(key = "trending-label", span = full) {
                        Text(SearchModel.trendingLabel(vm.languages), color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium)
                    }
                    if (vm.trending.isEmpty()) items(6, key = { "tsk$it" }) { CardSkeleton() }
                    else gridItemsIndexed(vm.trending.take(12), key = { _, t -> "t-${t.key}" }) { _, t ->
                        PosterCard(t, showType = true) { nav.push(Screen.Detail(t.mediaType, t.tmdbId)) }
                    }
                }
            }
        }
    }
}

/** Language chip: a label, never hidden (web .lang-chip, TV --text-xs 13px). */
@Composable
private fun TvLangChip(label: String) {
    Text(label, color = Tok.text, fontSize = 13f.pxSp, modifier = Modifier.background(Tok.fill2, Tok.pill).padding(horizontal = 10f.px, vertical = 2f.px))
}

/**
 * The best match as one wide card (web components/search/TopResult.jsx). One focus
 * stop. Focus: fill, the rounded-rect ring, the card shadow and half the control lift (SearchModel.wideCardScale).
 * The card hugs its content (art + a 62ch text column), as on the web.
 */
@Composable
private fun TvTopResult(t: Title, modifier: Modifier = Modifier, onClick: () -> Unit) {
    if (t.mediaType == "person") { TvPersonTop(t, modifier, onClick); return }
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val scale = SearchModel.wideCardScale(Focus.Tv)
    Surface(
        onClick = onClick,
        // The lift comes before the ring, so the ring scales with the card (web .search-top).
        modifier = modifier.returnTarget().lift(focused, scale, Focus.Tv.controlMs, ControlEase)
            .focusRing(focused, FocusTarget.TopResult, isTv = true, corner = 16f.px)
            .semantics { contentDescription = listOfNotNull(t.title, t.year?.toString()).joinToString(", ") },
        shape = ClickableSurfaceDefaults.shape(androidx.compose.foundation.shape.RoundedCornerShape(16f.px)),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        colors = ClickableSurfaceDefaults.colors(containerColor = Tok.fill1, contentColor = Tok.text, focusedContainerColor = Tok.fill3, focusedContentColor = Tok.text, pressedContainerColor = Tok.fill2),
        border = ClickableSurfaceDefaults.border(border = Border.None, focusedBorder = Border.None),
        glow = ClickableSurfaceDefaults.glow(focusedGlow = cardGlow),
        interactionSource = src,
    ) {
        Row(Modifier.padding(12f.px), verticalAlignment = Alignment.CenterVertically) {
            val wide = t.backdrop != null
            Box(Modifier.width(if (wide) 576f.px else 192f.px).aspectRatio(if (wide) 16f / 9f else 2f / 3f).clip(RADIUS).background(Tok.surfaceSolid)) {
                Art(t.backdrop ?: t.poster, if (wide) Api.BACKDROP_PHONE else Api.POSTER_TV, Modifier.fillMaxSize())
            }
            Column(Modifier.padding(start = 24f.px, end = 16f.px).widthIn(max = 700f.px), verticalArrangement = Arrangement.spacedBy(8f.px)) {
                Text("TOP RESULT", color = Tok.textMuted, fontSize = 13f.pxSp, letterSpacing = 1.sp)
                Text(t.title, color = if (focused) Color.White else Tok.text, fontSize = 34f.pxSp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12f.px)) {
                    langName(t.originalLang)?.let { TvLangChip(it) }
                    t.year?.let { Text("$it", color = Tok.textMuted, fontSize = 15f.pxSp) }
                    Text(if (t.mediaType == "tv") "Series" else "Movie", color = Tok.textMuted, fontSize = 15f.pxSp)
                    t.rating?.takeIf { it > 0 }?.let { Text(String.format(java.util.Locale.US, "%.1f rating", it), color = Tok.textMuted, fontSize = 15f.pxSp) }
                }
                t.overview?.takeIf { it.isNotBlank() }?.let {
                    Text(it, color = Tok.textSecondary, fontSize = 20f.pxSp, lineHeight = 31f.pxSp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/** Where a search result opens: the person page for people, the details page for titles. */
private fun searchTarget(t: Title): Screen =
    if (t.mediaType == "person") Screen.Person(t.tmdbId, t.title) else Screen.Detail(t.mediaType, t.tmdbId)

/** A well-known person as the top result: a round photo, the name and what they are known for. */
@Composable
private fun TvPersonTop(t: Title, modifier: Modifier, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    Surface(
        onClick = onClick,
        modifier = modifier.returnTarget().lift(focused, SearchModel.wideCardScale(Focus.Tv), Focus.Tv.controlMs, ControlEase)
            .focusRing(focused, FocusTarget.TopResult, isTv = true, corner = 16f.px)
            .semantics { contentDescription = t.title },
        shape = ClickableSurfaceDefaults.shape(androidx.compose.foundation.shape.RoundedCornerShape(16f.px)),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        colors = ClickableSurfaceDefaults.colors(containerColor = Tok.fill1, contentColor = Tok.text, focusedContainerColor = Tok.fill3, focusedContentColor = Tok.text, pressedContainerColor = Tok.fill2),
        border = ClickableSurfaceDefaults.border(border = Border.None, focusedBorder = Border.None),
        glow = ClickableSurfaceDefaults.glow(focusedGlow = cardGlow),
        interactionSource = src,
    ) {
        Row(Modifier.padding(12f.px), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(200f.px).clip(CircleShape).background(Tok.surfaceSolid), contentAlignment = Alignment.Center) {
                if (t.poster != null) Art(t.poster, "w185", Modifier.fillMaxSize().clip(CircleShape), t.title)
                else Text(t.title.take(1), color = Tok.textSecondary, fontSize = 40f.pxSp)
            }
            Column(Modifier.padding(start = 24f.px, end = 16f.px).widthIn(max = 700f.px), verticalArrangement = Arrangement.spacedBy(8f.px)) {
                Text("TOP RESULT", color = Tok.textMuted, fontSize = 13f.pxSp, letterSpacing = 1.sp)
                Text(t.title, color = if (focused) Color.White else Tok.text, fontSize = 34f.pxSp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("Person", color = Tok.textMuted, fontSize = 15f.pxSp)
                t.overview?.takeIf { it.isNotBlank() }?.let {
                    Text(it, color = Tok.textSecondary, fontSize = 20f.pxSp, lineHeight = 31f.pxSp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
private fun TvTopResultSkeleton() {
    Row(Modifier.background(Tok.fill1, androidx.compose.foundation.shape.RoundedCornerShape(16f.px)).padding(12f.px), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(576f.px).aspectRatio(16f / 9f).background(Tok.surfaceSolid, RADIUS))
        Column(Modifier.padding(start = 24f.px, end = 16f.px).width(600f.px), verticalArrangement = Arrangement.spacedBy(12f.px)) {
            Box(Modifier.fillMaxWidth(0.22f).height(13f.px).background(Tok.surfaceSolid, RADIUS))
            Box(Modifier.fillMaxWidth(0.58f).height(34f.px).background(Tok.surfaceSolid, RADIUS))
            Box(Modifier.fillMaxWidth(0.36f).height(15f.px).background(Tok.surfaceSolid, RADIUS))
            Box(Modifier.fillMaxWidth(0.88f).height(20f.px).background(Tok.surfaceSolid, RADIUS))
            Box(Modifier.fillMaxWidth(0.72f).height(20f.px).background(Tok.surfaceSolid, RADIUS))
        }
    }
}

@Composable
private fun TvGrid(nav: Nav, title: String, titles: List<Title>, empty: String) {
    Column(Modifier.fillMaxSize().padding(start = GUTTER, end = END_GUTTER, top = TvWeb.DETAIL_TOP.px)) {
        Text(title, style = TextStyle(color = Tok.text, fontSize = TvWeb.PAGE_TITLE.pxSp, fontWeight = FontWeight.ExtraLight), modifier = Modifier.padding(bottom = 10.dp))
        if (titles.isEmpty()) Text(empty, color = Tok.textMuted, fontSize = 22f.pxSp)
        // Same lift room as TvSearch: FOCUS_PAD / FOCUS_PAD_X clear the card scale and ring overflow.
        LazyVerticalGrid(GridCells.Adaptive(CARD_W), horizontalArrangement = Arrangement.spacedBy(CARD_GAP), verticalArrangement = Arrangement.spacedBy(CARD_GAP), contentPadding = PaddingValues(vertical = FOCUS_PAD, horizontal = FOCUS_PAD_X)) {
            items(titles, key = { it.key }) { t -> PosterCard(t) { nav.push(Screen.Detail(t.mediaType, t.tmdbId)) } }
        }
    }
}

@Composable
private fun TvLangs(onDone: () -> Unit) {
    val prefs = App.instance.prefs
    // Settings > Languages opens this; first run seeds every language.
    val chosen = remember { mutableStateListOf<String>().apply { addAll(prefs.langs()) } }
    val first = remember { FocusRequester() }
    LaunchedEffect(Unit) { first.focusWhenAttached() }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        // Web .lang-modal on TV: min(760px,90vw) wide, --space-8 padding, 34px title, 20px hint.
        Column(Modifier.widthIn(max = 380.dp).background(Tok.surface, Tok.radiusLg).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text("Languages", style = TextStyle(color = Tok.text, fontSize = 34f.pxSp, fontWeight = FontWeight.ExtraLight))
            Text("Pick the languages you watch.", color = Tok.textMuted, fontSize = 20f.pxSp, modifier = Modifier.padding(top = 3.dp, bottom = 12.dp))
            FlowRowCompat {
                LanguagePrefs.LANGS.forEachIndexed { i, l ->
                    val on = l.code in chosen
                    TvChip(if (on) "✓ ${l.label}" else l.label, selected = on, modifier = if (i == 0) Modifier.focusRequester(first) else Modifier) {
                        if (on) chosen.remove(l.code) else chosen.add(l.code)
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(TvWeb.ACTION_GAP.px)) {
                TvButton(if (chosen.isEmpty()) "Done" else "Done (${chosen.size})", primary = true) {
                    prefs.saveChosen(chosen); onDone()
                }
                TvButton("Cancel", primary = false) { onDone() }
            }
        }
    }
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun FlowRowCompat(content: @Composable () -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(6.dp)) { content() }
}

/**
 * Scroll only as far as needed to show the focused item (web block:'nearest').
 * The focused rect is the card's poster only. Its title, meta and progress lines
 * and the focus lift sit outside it, so a bare 'nearest' left the last row's card
 * half cut at the bottom edge. [lead]/[trail] (px) widen the rect to cover them.
 */
@OptIn(ExperimentalFoundationApi::class)
private class MinimalScroll(private val lead: Float, private val trail: Float) : BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float {
        val padded = size + lead + trail
        return if (padded <= containerSize) nearest(offset - lead, padded, containerSize) else nearest(offset, size, containerSize)
    }
    private fun nearest(offset: Float, size: Float, containerSize: Float): Float {
        val trailing = offset + size
        return when {
            offset >= 0 && trailing <= containerSize -> 0f
            offset < 0 && trailing > containerSize -> 0f
            kotlin.math.abs(offset) < kotlin.math.abs(trailing - containerSize) -> offset
            else -> trailing - containerSize
        }
    }
}

/** Lead: the focus lift above a card. Trail: an episode card's text (title, meta, two overview lines) plus the lift. */
@Composable
@OptIn(ExperimentalFoundationApi::class)
private fun rememberMinimalScroll(): BringIntoViewSpec {
    val d = LocalDensity.current
    return remember(d) { with(d) { MinimalScroll(FOCUS_PAD.toPx(), (140f.px).toPx()) } }
}

/** Centre the focused card in its row (web scrollIntoView inline:'center'); the list clamps at its ends. */
@OptIn(ExperimentalFoundationApi::class)
private val CenterScroll = object : BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float =
        offset + size / 2f - containerSize / 2f
}

// ── Left rail ───────────────────────────────────────────────────────────────

private data class RailDest(val tab: AppTab, val icon: ImageVector) {
    val screen: Screen get() = tab.screen
    val label: String get() = tab.label
}

private val RAIL_ICONS = mapOf(
    AppTab.Search to Icons.Filled.Search, AppTab.Home to Icons.Filled.Home,
    AppTab.MyList to Icons.Filled.Bookmark, AppTab.Settings to Icons.Filled.Settings,
)

// AppTabs.TV: Search first (top of a TV rail), Home, My list, Settings. Browse
// opens from Search and lights it; Languages is inside Settings.
private val RAIL = AppTabs.TV.map { RailDest(it, RAIL_ICONS.getValue(it)) }

private fun RailDest.matches(s: Screen) = AppTabs.of(s) == tab

/**
 * Left rail (web nav.css, Netflix / Hotstar style). Collapsed: icons on a
 * translucent fade, width reserved so it never covers a poster. With focus it
 * opens to icon + label over a 50% black dim of the page, entering on the
 * current destination. Up/Down stay inside it (no wrap), Left goes nowhere,
 * Right returns to exactly where the viewer was in the page.
 */
@Composable
@OptIn(ExperimentalComposeUiApi::class)
private fun TvRail(nav: Nav, top: Screen, armed: Boolean) {
    var open by remember { mutableStateOf(false) }
    val railTween = tween<Dp>(TvWeb.RAIL_MS, easing = ControlEase)
    val width by animateDpAsState(if (open) RAIL_OPEN_W else RAIL_W, railTween, label = "rail")
    val openness by animateFloatAsState(if (open) 1f else 0f, tween(TvWeb.RAIL_MS, easing = ControlEase), label = "rail-open")
    // Which rail item is the current destination, or -1 on a screen that is not a
    // rail destination (Detail, Person). `current` drives the highlight and the
    // onClick navigate-guard; `entryIdx` (never -1) is only where focus lands when
    // the rail is entered. Conflating the two made Search unclickable from Detail:
    // current coerced to 0 (= Search), so `i != current` was false and the Search
    // tap never navigated.
    val current = RAIL.indexOfFirst { it.matches(top) }
    val entryIdx = railEntryIndex(current, nav.stack.asReversed().map { screen ->
        RAIL.indexOfFirst { it.matches(screen) }
    })
    val reqs = remember { List(RAIL.size) { FocusRequester() } }
    var at by remember { mutableIntStateOf(entryIdx) }
    val scope = rememberCoroutineScope()
    val last = LocalLastFocus.current
    val entry = LocalRailEntry.current
    val contentEntry = LocalContentEntry.current
    SideEffect { entry.value = reqs[entryIdx] }
    val focusManager = LocalFocusManager.current
    // Back to the item that had focus before the rail; if it is gone (a new
    // screen), the nearest item to the right.
    fun toContent() {
        last.value?.let { runCatching { it.requestFocus() } }
        scope.launch {
            withFrameNanos { }
            if (open) contentEntry.value?.let { runCatching { it.requestFocus() } }
            withFrameNanos { }
            if (open) focusManager.moveFocus(FocusDirection.Right)
        }
    }
    // The page behind dims instead of reflowing (web box-shadow 0 0 0 100vmax black .5).
    if (openness > 0f) Box(Modifier.fillMaxSize().graphicsLayer { alpha = openness }.background(Color.Black.copy(alpha = 0.5f)))
    val closedFade = Brush.horizontalGradient(0f to Tok.bg.copy(alpha = 0.72f), 0.75f to Tok.bg.copy(alpha = 0.38f), 1f to Tok.bg.copy(alpha = 0f))
    val openFade = Brush.horizontalGradient(0f to Tok.bg.copy(alpha = 0.98f), 0.8f to Tok.bg.copy(alpha = 0.94f), 1f to Tok.bg.copy(alpha = 0.85f))
    Box(Modifier.fillMaxHeight().width(width).clipToBounds()) {
        Box(Modifier.fillMaxSize().background(closedFade))
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = openness }.background(openFade))
        Column(
            Modifier.fillMaxSize()
                .onFocusChanged { open = it.hasFocus }
                .focusProperties { enter = { reqs[entryIdx] } }
                .focusGroup()
                .onPreviewKeyEvent { e ->
                    if (e.type != KeyEventType.KeyDown) false
                    else when (e.key) {
                        Key.DirectionRight -> { toContent(); true }
                        Key.DirectionLeft -> true
                        Key.DirectionUp, Key.DirectionDown -> {
                            val next = railStep(at, if (e.key == Key.DirectionUp) -1 else 1, RAIL.size)
                            if (next != at) runCatching { reqs[next].requestFocus() }
                            true
                        }
                        else -> false
                    }
                }
                .padding(start = TvWeb.RAIL_X.px, end = 4f.px),
            verticalArrangement = Arrangement.spacedBy(TvWeb.RAIL_ITEM_GAP.px, Alignment.CenterVertically),
        ) {
            val updateDot = SettingsModel.hasUpdate(App.instance.updater.state)
            RAIL.forEachIndexed { i, d ->
                RailButton(d, selected = i == current, openness = openness, open = open, dot = updateDot && d.tab == AppTab.Settings,
                    // Never a default focus target: focusable once the page has held
                    // focus (see TvApp), and while the rail already holds it, so a
                    // tab switch does not tear focus out from under the viewer.
                    modifier = Modifier.focusProperties { canFocus = open || (armed && i == entryIdx) }
                        .focusRequester(reqs[i]).onFocusChanged { if (it.isFocused) at = i }) {
                    // Navigate whenever the tapped item is not already the current
                    // destination. On a non-rail screen (Detail) current is -1, so
                    // every rail tap navigates, Search included.
                    // From Browse (Search lit) or Languages (Settings lit) the tab still goes to its own screen.
                    if (AppTabs.navigates(d.tab, top)) nav.tab(d.screen)
                    // Hand focus to the new screen once it has composed, unless
                    // the screen already took it (Home restores, Search focuses its field).
                    scope.launch {
                        withFrameNanos { }; withFrameNanos { }
                        if (open) { last.value = null; toContent() }
                    }
                }
            }
        }
    }
}

@Composable
private fun RailButton(d: RailDest, selected: Boolean, openness: Float, open: Boolean, dot: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    // Web nav.css "Open rail" (2026-12-20). Collapsed: plain icons, the current
    // destination white, no circle. Open: the focused row gets one soft pill
    // behind icon and label (Btn.navFocusBg), the active page an accent bar at
    // the left edge, the other rows dim. Focused: an inner pill ring (FocusTarget.NavRow,
    // inside, because the rail column clips). No scale.
    Surface(
        onClick = onClick,
        modifier = modifier.fillMaxWidth().height(TvWeb.RAIL_ICON.px).drawWithContent {
            drawContent()
            if (selected && open) {
                val w = Btn.navActiveBarWidth.toPx()
                drawRoundRect(Btn.navActiveBar, topLeft = androidx.compose.ui.geometry.Offset(0f, size.height * 0.25f),
                    size = androidx.compose.ui.geometry.Size(w, size.height * 0.5f), cornerRadius = androidx.compose.ui.geometry.CornerRadius(w / 2f))
            }
        }.focusRing(focused, FocusTarget.NavRow, isTv = true),
        shape = ClickableSurfaceDefaults.shape(Tok.pill),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = Color.Transparent,
            contentColor = if (selected) Color.White else if (open) Btn.navDim else Tok.textMuted,
            focusedContainerColor = Btn.navFocusBg,
            focusedContentColor = Color.White,
            pressedContainerColor = Btn.navFocusBg,
        ),
        glow = ClickableSurfaceDefaults.glow(),
        interactionSource = src,
    ) {
        Row(Modifier.fillMaxSize().padding(horizontal = TvWeb.RAIL_ITEM_PAD.px), verticalAlignment = Alignment.CenterVertically) {
            Box {
                Icon(d.icon, contentDescription = SettingsModel.tabLabel(d.tab, dot), tint = LocalContentColor.current, modifier = Modifier.size(TvWeb.RAIL_GLYPH.px))
                // Update available: a small accent dot on the Settings glyph (phone twin: the tab dot).
                if (dot) Box(Modifier.align(Alignment.TopEnd).offset(x = 2.dp, y = (-1).dp).size(5.dp).background(Tok.accent, CircleShape))
            }
            // Label fades in as the rail opens (web .app-nav-label opacity).
            Text(d.label, fontSize = TvWeb.RAIL_LABEL.pxSp, fontWeight = FontWeight.Medium, maxLines = 1, softWrap = false,
                modifier = Modifier.padding(start = TvWeb.RAIL_LABEL_GAP.px).graphicsLayer { alpha = openness })
        }
    }
}

/** The content item that last had focus, so Right from the rail returns to it. */
private val LocalLastFocus = staticCompositionLocalOf { mutableStateOf<FocusRequester?>(null) }

/** The rail's current destination, so Left from a control with nothing beside it opens the rail. */
private val LocalRailEntry = staticCompositionLocalOf { mutableStateOf<FocusRequester?>(null) }

/** Marks a focusable as a place the rail can hand focus back to. */
@Composable
private fun Modifier.returnTarget(): Modifier {
    val me = remember { FocusRequester() }
    val last = LocalLastFocus.current
    return this.focusRequester(me).onFocusChanged { if (it.isFocused) last.value = me }
}

private val LocalContentEntry = staticCompositionLocalOf { mutableStateOf<FocusRequester?>(null) }

private fun FocusRequester.requestFocusSafely() { runCatching { requestFocus() } }

/**
 * The update bar on TV (update/UpdateBar.kt), top of the page. It never takes
 * focus by itself (UpdateBarFocus.FOCUS_ON_SHOW). Entered with Up from the
 * page's top row; Left/Right walk Update and Dismiss and stop at the ends; Up
 * stays; Down and Back return to where the viewer was. If its buttons change
 * while it holds focus, focus stays on the same slot, or goes back to the
 * page when none is left. Text sizes are the TV body sizes (readable at 3 m).
 */
@Composable
@OptIn(ExperimentalComposeUiApi::class)
private fun TvUpdateBar(
    updater: com.chitram.app.update.Updater,
    m: com.chitram.app.update.BarModel,
    entry: FocusRequester,
    holding: MutableState<Boolean>,
    toPage: () -> Unit,
    modifier: Modifier,
) {
    val stops = m.stops
    val reqs = remember(stops, m.actions) { List(stops) { FocusRequester() } }
    var idx by remember { mutableIntStateOf(0) }
    LaunchedEffect(stops, m.actions) {
        when (val mv = com.chitram.app.update.UpdateBarFocus.afterChange(holding.value, idx, stops)) {
            is com.chitram.app.update.UpdateBarFocus.Move.To -> { idx = mv.index; reqs[mv.index].focusWhenAttached() }
            com.chitram.app.update.UpdateBarFocus.Move.Page -> toPage()
            else -> Unit
        }
    }
    Row(
        modifier.background(Tok.surfaceSolid)
            .padding(start = GUTTER, end = END_GUTTER, top = 10f.px, bottom = 10f.px)
            .focusRequester(entry)
            .focusProperties { enter = { reqs.getOrNull(idx.coerceIn(0, (stops - 1).coerceAtLeast(0))) ?: FocusRequester.Cancel } }
            .onFocusChanged { if (it.hasFocus) holding.value = true }
            .onPreviewKeyEvent { e ->
                val k = when (e.key) {
                    Key.DirectionLeft -> com.chitram.app.update.UpdateBarFocus.Key.LEFT
                    Key.DirectionRight -> com.chitram.app.update.UpdateBarFocus.Key.RIGHT
                    Key.DirectionUp -> com.chitram.app.update.UpdateBarFocus.Key.UP
                    Key.DirectionDown -> com.chitram.app.update.UpdateBarFocus.Key.DOWN
                    Key.Back -> com.chitram.app.update.UpdateBarFocus.Key.BACK
                    else -> com.chitram.app.update.UpdateBarFocus.Key.OTHER
                }
                if (k == com.chitram.app.update.UpdateBarFocus.Key.OTHER) return@onPreviewKeyEvent false
                // Back acts on key-up (as the page does); the rest on key-down. Both halves are consumed.
                val acts = if (k == com.chitram.app.update.UpdateBarFocus.Key.BACK) e.type == KeyEventType.KeyUp else e.type == KeyEventType.KeyDown
                if (acts) when (val mv = com.chitram.app.update.UpdateBarFocus.onKey(k, idx, stops)) {
                    is com.chitram.app.update.UpdateBarFocus.Move.To -> { idx = mv.index; reqs.getOrNull(mv.index)?.requestFocusSafely() }
                    com.chitram.app.update.UpdateBarFocus.Move.Page -> toPage()
                    else -> Unit
                }
                true
            }
            .focusGroup(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(m.title, color = Tok.text, fontSize = 24f.pxSp, fontWeight = FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (m.detail != null) Text(m.detail, color = Tok.textSecondary, fontSize = 20f.pxSp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
            if (m.progress != null) Box(Modifier.padding(top = 6.dp).fillMaxWidth().height(4.dp).background(Btn.bg, Tok.pill)) {
                Box(Modifier.fillMaxWidth(m.progress).height(4.dp).background(Color.White, Tok.pill))
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(TvWeb.ACTION_GAP.px), verticalAlignment = Alignment.CenterVertically) {
            m.actions.forEachIndexed { i, a ->
                TvButton(a.label, primary = i == 0, modifier = Modifier.focusRequester(reqs[i]).onFocusChanged { if (it.isFocused) idx = i }) {
                    updater.run(a)
                }
            }
            if (m.dismissible) {
                val i = m.actions.size
                TvButton("", primary = false, icon = Icons.Filled.Close,
                    modifier = Modifier.focusRequester(reqs[i]).onFocusChanged { if (it.isFocused) idx = i }
                        .size(TvWeb.BTN_H.px).semantics { contentDescription = com.chitram.app.update.UpdateText.DISMISS }) {
                    updater.dismiss()
                }
            }
        }
    }
}

/**
 * Settings (2026-12-24, was the Languages rail entry; phone twin: PhoneSettings).
 * Groups from SettingsModel. D-pad: Up/Down walk the action rows top to bottom
 * and stop at the ends; Left opens the rail. Focus lands on the row focused
 * last ([at]: Back from Languages), else the first row.
 */
@Composable
private fun TvSettings(nav: Nav, at: MutableState<String?>) {
    val updater = App.instance.updater
    val st = updater.state
    val order = SettingsModel.focusOrder(updater.isEnabled)
    val reqs = remember(order) { order.associateWith { FocusRequester() } }
    val entry = reqs.getValue(SettingsModel.entry(at.value, order))
    val contentEntry = LocalContentEntry.current
    val railEntry = LocalRailEntry.current
    SideEffect { contentEntry.value = entry }
    LaunchedEffect(Unit) { entry.focusWhenAttached() }
    val langs = remember { SettingsModel.languagesValue(App.instance.prefs) }
    Column(Modifier.fillMaxSize().padding(start = GUTTER, end = END_GUTTER, top = TvWeb.DETAIL_TOP.px)) {
        Text(SettingsModel.TITLE, style = TextStyle(color = Tok.text, fontSize = TvWeb.PAGE_TITLE.pxSp, fontWeight = FontWeight.ExtraLight), modifier = Modifier.padding(bottom = 10.dp))
        // Room for the ring (3px at a 3px offset) on every side of the rows.
        Column(Modifier.widthIn(max = 520.dp).padding(horizontal = FOCUS_PAD_X / 2)) {
            SettingsModel.groups(updater.isEnabled).forEach { g ->
                Text(g.title, color = Tok.textSecondary, fontSize = TvWeb.ROW_LABEL.pxSp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 12.dp, bottom = 6.dp))
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    g.rows.forEach { r ->
                        val mod = reqs[r.key]?.let { fr ->
                            Modifier.focusRequester(fr).onFocusChanged { if (it.isFocused) at.value = r.key }
                                .onPreviewKeyEvent { e ->
                                    if (e.type != KeyEventType.KeyDown) false
                                    else when (e.key) {
                                        Key.DirectionUp, Key.DirectionDown -> {
                                            val i = order.indexOf(r.key)
                                            val next = railStep(i, if (e.key == Key.DirectionUp) -1 else 1, order.size)
                                            if (next != i) reqs.getValue(order[next]).requestFocusSafely()
                                            true
                                        }
                                        Key.DirectionRight -> true
                                        Key.DirectionLeft -> { railEntry.value?.requestFocusSafely(); true }
                                        else -> false
                                    }
                                }
                        } ?: Modifier
                        when (r.key) {
                            "languages" -> TvSettingsRow(r.label, langs, chevron = true, modifier = mod) { nav.push(Screen.Langs) }
                            "updates" -> {
                                val tap = SettingsModel.updateTap(st)
                                TvSettingsRow(r.label, SettingsModel.updateValue(st), dot = SettingsModel.hasUpdate(st), modifier = mod) { updater.tap(tap) }
                            }
                            "version" -> TvSettingsRow(r.label, updater.currentName, modifier = mod, onClick = null)
                        }
                    }
                }
            }
        }
        // Web .lang-modal-credit on TV: --text-sm 15px, muted. Was in the Languages panel.
        Text(Attribution.TMDB, color = Tok.textMuted, fontSize = 15f.pxSp, modifier = Modifier.padding(top = 16.dp))
    }
}

/**
 * One TV Settings row: label, value (ellipsized), optional chevron, at least
 * 72 web px (36 dp) high. Focus: the one button style (white fill, dark ink)
 * plus the rounded-rect ring, no scale. [onClick] null: a plain, unfocusable row.
 */
@Composable
private fun TvSettingsRow(label: String, value: String, chevron: Boolean = false, dot: Boolean = false, sub: String? = null, icon: ImageVector? = null, modifier: Modifier = Modifier, onClick: (() -> Unit)?) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val content: @Composable (Color, Color) -> Unit = { ink, valueInk ->
        Row(Modifier.fillMaxWidth().heightIn(min = 72f.px).padding(horizontal = 20f.px), verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) Icon(icon, contentDescription = null, tint = valueInk, modifier = Modifier.padding(end = 20f.px).size(32f.px))
            if (sub != null) Column(Modifier.weight(1f).padding(vertical = 10f.px)) {
                Text(label, color = ink, fontSize = TvWeb.BTN_FONT.pxSp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(sub, color = valueInk, fontSize = TvWeb.SUMMARY.pxSp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            } else {
                Text(label, color = ink, fontSize = TvWeb.BTN_FONT.pxSp, fontWeight = FontWeight.Medium, maxLines = 1, softWrap = false)
                Spacer(Modifier.width(24f.px))
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                    if (dot) Box(Modifier.padding(end = 10f.px).size(12f.px).background(Tok.accent, CircleShape))
                    Text(value, color = valueInk, fontSize = TvWeb.BTN_FONT.pxSp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                }
            }
            if (chevron) Icon(Icons.Filled.ChevronRight, contentDescription = null, tint = valueInk, modifier = Modifier.padding(start = 8f.px).size(32f.px))
        }
    }
    if (onClick == null) {
        Box(modifier.fillMaxWidth().background(Tok.surface, RADIUS).semantics(mergeDescendants = true) {}) { content(Tok.text, Tok.textMuted) }
        return
    }
    Surface(
        onClick = onClick,
        modifier = modifier.returnTarget().fillMaxWidth().focusRing(focused, FocusTarget.TopResult, isTv = true, corner = TvWeb.RADIUS.px),
        shape = ClickableSurfaceDefaults.shape(RADIUS),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = Tok.surface, contentColor = Tok.text,
            focusedContainerColor = Btn.bgFocus, focusedContentColor = Btn.fgFocus,
            pressedContainerColor = Btn.bgFocusPressed,
        ),
        glow = ClickableSurfaceDefaults.glow(),
        interactionSource = src,
    ) {
        content(if (focused) Btn.fgFocus else Tok.text, if (focused) Btn.fgFocus else Tok.textMuted)
    }
}
