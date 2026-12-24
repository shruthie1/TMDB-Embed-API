package com.chitram.app.ui.phone

import android.content.res.Configuration
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.BookmarkBorder
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.ui.semantics.selected
import com.chitram.app.ui.common.Btn
import com.chitram.app.ui.common.Rank
import com.chitram.app.ui.common.RankBadge
import com.chitram.app.ui.common.BtnPrimary
import com.chitram.app.ui.common.primaryPlay
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.RowScope
import com.chitram.app.ui.common.selectedMark
import com.chitram.app.ui.common.focusRing
import com.chitram.app.ui.common.AppTab
import com.chitram.app.ui.common.AppTabs
import com.chitram.app.ui.common.SettingsModel
import com.chitram.app.ui.common.UpdateTap
import com.chitram.app.ui.common.tap
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.semantics.heading
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.Settings
import com.chitram.app.ui.common.FocusTarget
import com.chitram.app.ui.common.CatalogResume
import androidx.lifecycle.viewmodel.compose.viewModel
import com.chitram.app.App
import com.chitram.app.update.run
import com.chitram.app.update.release
import com.chitram.app.update.mandatory
import com.chitram.app.ui.common.prefetchArt
import com.chitram.app.ui.common.HeroTitle
import com.chitram.app.ui.common.rememberHeroLogo
import com.chitram.app.data.Api
import com.chitram.app.data.BrowseFilters
import com.chitram.app.data.BrowseOptions
import com.chitram.app.data.Credit
import com.chitram.app.data.Episode
import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.Progress
import com.chitram.app.data.Title
import com.chitram.app.ui.common.Art
import com.chitram.app.ui.common.BrowseVm
import com.chitram.app.ui.common.DetailVm
import com.chitram.app.ui.common.HomeVm
import com.chitram.app.ui.common.Nav
import com.chitram.app.ui.common.PersonVm
import com.chitram.app.ui.common.PlayerScreen
import com.chitram.app.ui.common.Row as HomeRow
import com.chitram.app.ui.common.Screen
import com.chitram.app.ui.common.SearchVm
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.focusRequester
import com.chitram.app.ui.common.SearchGroup
import com.chitram.app.ui.common.SearchBack
import com.chitram.app.ui.common.SearchPhase
import com.chitram.app.ui.common.SearchModel
import com.chitram.app.ui.common.Tok
import com.chitram.app.ui.common.Attribution
import com.chitram.app.ui.common.Focus
import com.chitram.app.ui.common.langName
import com.chitram.app.ui.common.runtimeText
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.onConsumedWindowInsetsChanged
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalDensity
import com.chitram.app.ui.common.DetailLayout
import com.chitram.app.ui.common.PhoneSizing
import kotlinx.coroutines.delay

private val GUTTER = 16.dp
// Card width: PhoneSizing.cardWidth of the space a row gets (was a fixed 112 dp).

@Composable
fun PhoneApp(nav: Nav) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Color.White, onPrimary = Tok.bg, background = Tok.bg, onBackground = Tok.text,
            surface = Tok.bg, onSurface = Tok.text, surfaceVariant = Tok.surface, onSurfaceVariant = Tok.textMuted,
            secondaryContainer = Tok.fill2, onSecondaryContainer = Tok.text, outline = Tok.border,
            surfaceContainerLow = Tok.surfaceSolid, surfaceContainer = Tok.surfaceSolid,
        ),
    ) {
        BackHandler(enabled = nav.stack.size > 1) { nav.pop() }
        val top = nav.top
        // The updater never starts the installer over the player (update/Updater.kt).
        val updater = App.instance.updater
        androidx.compose.runtime.SideEffect { updater.playerOpen = top is Screen.Player }
        // Remember the Home list before the Player return: state remembered after it
        // leaves the composition while the player is up, and Home came back at the top.
        val homeList = rememberLazyListState()
        if (top is Screen.Player) {
            PlayerScreen(top.req, isTv = false, onBack = { nav.pop() })
            return@MaterialTheme
        }
        // Tabs and their inner screens (Browse under Search, Languages under Settings).
        val showBar = AppTabs.of(top) != null
        // In-app update bar (update/UpdateBar.kt): at the top of every screen, never over the player (returned above).
        val barShown = updater.promptVisible(playerOpen = false)
        Column(Modifier.fillMaxSize().background(Tok.bg)) {
        if (barShown) PhoneUpdateBar(updater)
        // While the bar shows it owns the status bar inset: screens below pad none.
        Box(Modifier.weight(1f).fillMaxWidth().then(if (barShown) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) {
        // Edge to edge: each screen owns its top inset (the backdrop runs under
        // the status bar). Scaffold adds none, so nothing is padded twice.
        Scaffold(
            containerColor = Tok.bg,
            contentWindowInsets = WindowInsets(0),
            bottomBar = {
                if (showBar) NavigationBar(containerColor = Tok.bg.copy(alpha = 0.97f), tonalElevation = 0.dp) {
                    val lit = AppTabs.of(top)
                    val updateDot = SettingsModel.hasUpdate(App.instance.updater.state)
                    AppTabs.PHONE.forEach { tab ->
                        val on = tab == lit
                        val (onIcon, offIcon) = TAB_ICONS.getValue(tab)
                        val dot = updateDot && tab == AppTab.Settings
                        NavigationBarItem(
                            // From an inner screen (Browse, Languages) the lit tab still goes to its own screen.
                            selected = on, onClick = { if (AppTabs.navigates(tab, top)) nav.tab(tab.screen) },
                            icon = {
                                Box {
                                    Icon(if (on) onIcon else offIcon, contentDescription = SettingsModel.tabLabel(tab, dot))
                                    // Update available: a small accent dot, announced in the label above.
                                    if (dot) Box(Modifier.align(Alignment.TopEnd).offset(x = 3.dp, y = (-1).dp).size(8.dp).background(Tok.accent, CircleShape))
                                }
                            },
                            label = { Text(tab.label, fontSize = 11.sp, lineHeight = 13.sp, maxLines = 1, softWrap = false) },
                            // Web .tab.on: white icon and label, no coloured pill. White is
                            // the one selection colour, as on chips and TV focus.
                            colors = NavigationBarItemDefaults.colors(selectedIconColor = Color.White, indicatorColor = Color.Transparent, unselectedIconColor = Tok.textMuted, unselectedTextColor = Tok.textMuted, selectedTextColor = Color.White),
                        )
                    }
                }
            },
        ) { pad ->
            // Landscape: keep content clear of the camera cutout and a side nav bar.
            // Detail pads its own content so its backdrop can run under them.
            // Plain padding, not windowInsetsPadding: nothing is consumed, so each screen's
            // own statusBarsPadding still sees the status bar.
            val sideInsets = WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal).asPaddingValues()
            val ld = LocalLayoutDirection.current
            val sides = if (top is Screen.Detail) Modifier else Modifier.padding(start = sideInsets.calculateStartPadding(ld), end = sideInsets.calculateEndPadding(ld))
            Box(Modifier.fillMaxSize().padding(bottom = pad.calculateBottomPadding()).background(Tok.bg).then(sides)) {
                when (top) {
                    Screen.Home -> PhoneHome(nav, homeList)
                    Screen.Search -> PhoneSearch(nav)
                    Screen.MyList -> PhoneMyList(nav)
                    is Screen.Browse -> PhoneBrowse(nav, top.initial)
                    Screen.Settings -> PhoneSettings(nav)
                    is Screen.Langs -> PhoneLangs { nav.pop() }
                    is Screen.Detail -> PhoneDetail(nav, top.type, top.id, top.poster, top.title, top.backdrop)
                    is Screen.Person -> PhonePerson(nav, top.id, top.name)
                    is Screen.Player -> Unit
                }
            }
        }
        }
        }
    }
}

/**
 * The update bar (update/UpdateBar.kt) at the top of the app: the state in
 * one or two lines, the action, and Dismiss when the update is optional.
 * It sits under the status bar and the side insets; 48 dp targets; the text
 * is a polite live region, so TalkBack reads each new state once.
 */
@Composable
private fun PhoneUpdateBar(updater: com.chitram.app.update.Updater) {
    val m = com.chitram.app.update.UpdateBar.model(updater.state, isTv = false) ?: return
    Column(
        Modifier.fillMaxWidth().background(Tok.surfaceSolid)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)),
    ) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = GUTTER, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(
                Modifier.weight(1f).padding(end = 8.dp).semantics(mergeDescendants = true) {
                    liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite
                },
            ) {
                Text(m.title, color = Tok.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                // Progress is read from the bar below, not announced on every percent.
                if (m.detail != null && m.progress == null) Text(m.detail, color = Tok.textSecondary, fontSize = 13.sp, maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            }
            if (m.progress != null && m.detail != null) Text(m.detail, color = Tok.textMuted, fontSize = 13.sp, modifier = Modifier.padding(end = 8.dp))
            m.actions.forEach { a -> PhoneUpdateBtn(a.label) { updater.run(a) } }
            if (m.dismissible) androidx.compose.material3.IconButton(onClick = { updater.dismiss() }, modifier = Modifier.size(48.dp)) {
                Icon(Icons.Filled.Close, contentDescription = com.chitram.app.update.UpdateText.DISMISS, tint = Tok.textSecondary)
            }
        }
        if (m.progress != null) androidx.compose.material3.LinearProgressIndicator(
            progress = { m.progress },
            modifier = Modifier.fillMaxWidth().height(3.dp), color = Color.White, trackColor = Btn.bg,
        )
    }
}

/** The one button style (Btn), pill, with the pill focus ring for keyboard or D-pad use. */
@Composable
private fun PhoneUpdateBtn(text: String, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    Button(
        onClick = onClick, interactionSource = src,
        modifier = Modifier.heightIn(min = 48.dp).focusRing(focused, FocusTarget.Button, isTv = false),
        shape = Tok.pill,
        colors = ButtonDefaults.buttonColors(containerColor = if (focused) Btn.bgFocus else Btn.bg, contentColor = if (focused) Btn.fgFocus else Btn.fg),
    ) { Text(text, fontWeight = FontWeight.Medium) }
}

/** Each tab's icon: filled when lit, outlined at rest. */
private val TAB_ICONS: Map<AppTab, Pair<ImageVector, ImageVector>> = mapOf(
    AppTab.Home to (Icons.Filled.Home to Icons.Outlined.Home),
    AppTab.Search to (Icons.Filled.Search to Icons.Outlined.Search),
    AppTab.MyList to (Icons.Filled.Bookmark to Icons.Filled.BookmarkBorder),
    AppTab.Settings to (Icons.Filled.Settings to Icons.Outlined.Settings),
)

private fun Nav.open(t: Title) {
    // The detail header shows the poster (w500) and backdrop (w1280) only after
    // the title API answers, which takes seconds. Fetch both now, at the same
    // URLs, so they are cache hits by then. A title opened from the hero has
    // only its backdrop cached, which is why the small poster used to lag.
    prefetchArt(App.instance, t.poster to Api.POSTER_PHONE, t.backdrop to Api.BACKDROP_PHONE)
    push(Screen.Detail(t.mediaType, t.tmdbId, t.poster, t.title.takeIf { it.isNotBlank() }, t.backdrop))
}

// ---- Home -------------------------------------------------------------------

@Composable
private fun PhoneHome(nav: Nav, listState: LazyListState) {
    val vm: HomeVm = viewModel()
    CatalogResume { vm.load() }
    val shown = vm.rows.filter { it.shown }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // Sizes follow the space above the tab bar (PhoneSizing): the hero leaves room for the
        // first row, cards show a set count plus a peek, logo and wordmark scale with width.
        val w = maxWidth.value; val h = maxHeight.value
        val wide = DetailLayout.mode(w, h) == DetailLayout.Mode.WIDE
        val heroH = PhoneSizing.heroHeight(w, h).dp
        val (logoW, logoH) = PhoneSizing.heroLogo(w, h)
        val cardW = PhoneSizing.cardWidth(w, h).dp
        val markSp = PhoneSizing.wordmarkSp(w, h).sp
        LazyColumn(state = listState, contentPadding = PaddingValues(bottom = 48.dp), verticalArrangement = Arrangement.spacedBy(22.dp)) {
            item(key = "hero") { Box { HeroCarousel(vm.heroTitles, nav, heroH, wide, logoW.dp, logoH.dp); HomeHeader(nav, markSp) } }
            items(shown, key = { it.kind }) { row -> PhoneRow(row, nav, cardW, onRetry = { vm.retry(row.kind) }) }

        }
        // Once the hero scrolls away, a solid strip keeps the status bar readable.
        val scrolled by remember { derivedStateOf { listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 300 } }
        if (scrolled) Spacer(Modifier.fillMaxWidth().background(Tok.bg).windowInsetsTopHeight(WindowInsets.statusBars))
    }
}

/** Only the app name, over the hero, below the status bar. It scrolls away with the hero; Languages is a bottom tab. */
@Composable
private fun HomeHeader(nav: Nav, markSp: TextUnit) {
    Row(
        Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Tok.bg.copy(alpha = 0.75f), Color.Transparent)))
            .statusBarsPadding().padding(start = GUTTER, end = 4.dp, top = 4.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("Chitram", fontSize = markSp, fontWeight = FontWeight.Bold, color = Tok.text, modifier = Modifier.weight(1f).padding(vertical = 12.dp))
    }
}

/**
 * True when the system has animations turned off (animation scale 0 or an
 * accessibility "remove animations" setting). Mirrors the web hero's
 * prefers-reduced-motion check so the carousel does not move on its own.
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
 * Primary Play (BtnPrimary, web .btn-play): the accent gradient, white ink;
 * on keyboard / D-pad focus lighter stops, the 1.04 lift, the pill ring and an accent glow.
 * Only the home hero Watch now and the details Play / Resume use it.
 */
@Composable
private fun PrimaryPlayButton(onClick: () -> Unit, modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val pressed by src.collectIsPressedAsState()
    val shape = ButtonDefaults.shape
    Button(
        onClick = onClick,
        modifier = modifier.primaryPlay(focused, pressed, shape, isTv = false, glowElevation = 14.dp),
        shape = shape,
        colors = ButtonDefaults.buttonColors(containerColor = Color.Transparent, contentColor = BtnPrimary.fg),
        interactionSource = src,
        content = content,
    )
}

/** Web Hero: up to 6 titles, swipe, auto-advance every 8 s, dots. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun HeroCarousel(titles: List<Title>?, nav: Nav, height: Dp, wide: Boolean, logoW: Dp, logoH: Dp) {
    // PhoneSizing.heroHeight: 4:5 of the width at most in portrait, at most 72% of the
    // height in landscape, and short enough that the first row shows below it.
    val mod = Modifier.fillMaxWidth().height(height)
    if (titles == null) {
        Box(mod.background(Tok.surfaceSolid))
        return
    }
    if (titles.isEmpty()) { Spacer(Modifier.statusBarsPadding().height(56.dp)); return }
    val pager = rememberPagerState { titles.size }
    // Reduced motion (system animations off): do not auto-advance. Mirrors the
    // web hero's prefers-reduced-motion pause; swipe still changes slides.
    val reduce = reducedMotion()
    LaunchedEffect(pager.currentPage, pager.isScrollInProgress, titles.size, reduce) {
        if (titles.size < 2 || pager.isScrollInProgress || reduce) return@LaunchedEffect
        delay(8000)
        pager.animateScrollToPage((pager.currentPage + 1) % titles.size)
    }
    Box(mod) {
        HorizontalPager(pager, Modifier.fillMaxSize(), key = { titles[it].key }) { i ->
            val t = titles[i]
            Box(Modifier.fillMaxSize().clickable { nav.open(t) }) {
                Art(t.backdrop, Api.BACKDROP_PHONE, Modifier.fillMaxSize(), alignment = BiasAlignment(0f, -0.6f))
                Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.35f to Color.Transparent, 0.75f to Tok.bg.copy(alpha = 0.75f), 1f to Tok.bg)))
                if (wide) Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0f to Tok.bg.copy(alpha = 0.8f), 0.45f to Color.Transparent)))
                Column(Modifier.align(Alignment.BottomStart).padding(start = GUTTER, end = GUTTER, bottom = 34.dp).then(if (wide) Modifier.widthIn(max = 460.dp) else Modifier)) {
                    HeroTitle(rememberHeroLogo(t), t.title, maxW = logoW, maxH = logoH) {
                        Text(t.title, fontSize = 30.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold, color = Tok.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    MetaRow(t.year, null, t.rating, t.originalLang, Modifier.padding(top = 8.dp))
                    if (!wide) t.overview?.let { Text(it, color = Tok.textSecondary, fontSize = 14.sp, lineHeight = 20.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 8.dp)) }
                    // One action: no My List on the home hero (2026-12-20); the details page keeps it.
                    Row(Modifier.padding(top = 14.dp)) {
                        PrimaryPlayButton(onClick = { nav.open(t) }, modifier = Modifier.fillMaxWidth()) {
                            Icon(Icons.Filled.PlayArrow, null, Modifier.size(20.dp)); Spacer(Modifier.width(6.dp)); Text("Watch now", fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }
        }
        if (titles.size > 1) Row(Modifier.align(Alignment.BottomStart).padding(start = GUTTER, bottom = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            repeat(titles.size) { k ->
                // The active dot grows instead of snapping (200 ms, the TV card lift time).
                val on = k == pager.currentPage
                val w by animateDpAsState(if (on) 22.dp else 10.dp, tween(200), label = "hero-dot")
                val c by animateColorAsState(if (on) Tok.text else Tok.fill3, tween(200), label = "hero-dot-color")
                Box(Modifier.height(4.dp).width(w).background(c, Tok.pill))
            }
        }
    }
}

@Composable
private fun MetaRow(year: Int?, runtimeMin: Int?, rating: Double?, lang: String?, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        year?.let { Text("$it", color = Tok.textSecondary, fontSize = 13.sp) }
        runtimeText(runtimeMin)?.let { Text(it, color = Tok.textSecondary, fontSize = 13.sp) }
        rating?.takeIf { it > 0 }?.let {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Star, null, Modifier.size(14.dp), tint = Color(0xFFF5C518))
                Text(" %.1f".format(it), color = Tok.textSecondary, fontSize = 13.sp)
            }
        }
        langName(lang)?.let { Badge(it) }
    }
}

@Composable
private fun Badge(text: String) {
    Text(text, color = Tok.text, fontSize = 11.sp, fontWeight = FontWeight.Medium,
        modifier = Modifier.border(1.dp, Tok.fill3, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 1.dp))
}

@Composable
private fun RowHeader(label: String, onSeeAll: (() -> Unit)? = null, action: String = "See all", onRetry: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(start = GUTTER, end = 4.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Tok.text, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        // A refresh failed but the shown titles are still good: a Retry in the
        // header, so the row stays usable and nothing shifts below it.
        if (onRetry != null) TextButton(onClick = onRetry, contentPadding = PaddingValues(horizontal = 12.dp)) {
            Icon(Icons.Filled.Replay, null, Modifier.size(16.dp), tint = Tok.textMuted)
            Spacer(Modifier.width(4.dp)); Text("Retry", color = Tok.textMuted, fontSize = 13.sp)
        } else if (onSeeAll != null) TextButton(onClick = onSeeAll, contentPadding = PaddingValues(horizontal = 12.dp)) {
            Text(action, color = Tok.textMuted, fontSize = 13.sp)
            Icon(Icons.Filled.ChevronRight, null, Modifier.size(16.dp), tint = Tok.textMuted)
        }
    }
}

@Composable
private fun PhoneRow(row: HomeRow, nav: Nav, cardW: Dp, onRetry: () -> Unit) {
    Column {
        val seeAll: (() -> Unit)? = when {
            row.kind == "list" -> ({ nav.tab(Screen.MyList) })
            row.seeAll != null && !row.loading && !row.error -> ({ nav.push(Screen.Browse(row.seeAll)) })
            else -> null
        }
        // A failed refresh with last-good titles stays usable: the titles show
        // and Retry moves into the header, so nothing below the header shifts.
        val staleWithTitles = row.error && row.titles.isNotEmpty()
        RowHeader(row.label, seeAll, onRetry = if (staleWithTitles) onRetry else null)
        // Every state is one card tall (an invisible skeleton reserves it), so a row
        // never changes height as it loads, fails or loses titles, and Home stays put.
        if (row.error && row.titles.isEmpty()) {
            Box(Modifier.padding(horizontal = GUTTER), contentAlignment = Alignment.CenterStart) {
                CardSkeleton(cardW, Modifier.alpha(0f))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Couldn't load this section.", color = Tok.textMuted, fontSize = 14.sp)
                    TextButton(onClick = onRetry) { Text("Retry", color = Color.White) }
                }
            }
            return@Column
        }
        LazyRow(contentPadding = PaddingValues(horizontal = GUTTER), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (row.loading) items(6) { CardSkeleton(cardW) }
            else if (row.titles.isEmpty()) item(key = "reserve") { CardSkeleton(cardW, Modifier.alpha(0f)) }
            else itemsIndexed(row.titles, key = { _, t -> t.key }) { i, t ->
                PosterCard(t, Modifier.width(cardW), progress = row.progress[t.key], rank = Rank.of(row.kind, i)) { nav.open(t) }
            }
        }
    }
}

@Composable
private fun CardSkeleton(width: Dp, modifier: Modifier = Modifier) {
    // Same lines as PosterCard (12 sp title, 11 sp meta, 6 dp gap), so a loaded row
    // is exactly as tall as its skeleton. The pills are blank text lines.
    Column(modifier.width(width)) {
        Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f).background(Tok.surfaceSolid, Tok.radiusMd))
        Text(" ", fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, modifier = Modifier.padding(top = 6.dp).fillMaxWidth(0.8f).background(Tok.fill1, Tok.pill))
        Text(" ", fontSize = 11.sp, maxLines = 1, modifier = Modifier.fillMaxWidth(0.4f).background(Tok.fill1, Tok.pill))
    }
}

/**
 * Web Card: poster, title, a meta line (year, or S/E for Continue watching),
 * progress bar, Top 10 rank, and a Series tag in mixed grids.
 */
@Composable
private fun PosterCard(t: Title, modifier: Modifier = Modifier, progress: Progress? = null, rank: Int? = null, showType: Boolean = false, onClick: () -> Unit) {
    Column(modifier.clickable(onClick = onClick)) {
        Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(Tok.radiusMd)) {
            Art(t.poster, Api.POSTER_PHONE, Modifier.fillMaxSize(), t.title)
            if (t.poster == null) Text(t.title, color = Tok.textSecondary, fontSize = 12.sp, modifier = Modifier.padding(8.dp))
            if (showType && t.mediaType == "tv") Text("Series", color = Tok.text, fontSize = 10.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.TopStart).padding(6.dp).background(Tok.bg.copy(alpha = 0.75f), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
            if (rank != null) RankBadge(rank)
            if (progress != null) Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().height(3.dp).background(Tok.fill3)) {
                Box(Modifier.fillMaxHeight().fillMaxWidth(progress.pct).background(Tok.accent))
            }
        }
        Text(t.title, color = Tok.text, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp))
        // Mixed grids (search, browse, My list) state the title's ORIGINAL
        // language and year: a metadata fact, not a claim the stream has that
        // audio. Home rows keep year, or S/E for Continue watching.
        val meta = when {
            progress != null && progress.mediaType == "tv" -> "S${progress.season} E${progress.episode}" + (progress.epTitle?.let { " · $it" } ?: "")
            showType -> listOfNotNull(langName(t.originalLang), t.year?.toString()).joinToString(" · ")
            else -> t.year?.toString() ?: ""
        }
        Text(meta, color = Tok.textMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

// ---- Detail -----------------------------------------------------------------

@Composable
private fun BackButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
    Row(
        // The one button style (web .detail-back): translucent pill, no outline, 16dp icon.
        modifier.clip(Tok.pill).background(Btn.bg).clickable(onClick = onClick).padding(start = 10.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Btn.fg, modifier = Modifier.size(16.dp))
        Text("Back", color = Btn.fg, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 6.dp))
    }
}

@Composable
private fun PhoneDetail(nav: Nav, type: String, id: Long, rowPoster: String? = null, cardTitle: String? = null, cardBackdrop: String? = null) {
    val vm: DetailVm = viewModel(key = "detail-$type-$id")
    LaunchedEffect(type, id) { vm.load(type, id) }
    // P13: leaving before the dwell ends means no prewarm. A return re-arms it (load -> rewarm).
    androidx.compose.runtime.DisposableEffect(type, id) { onDispose { vm.leftPage() } }
    var toast by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(toast) { if (toast != null) { delay(2200); toast = null } }
    val t = vm.full
    // Detail -> Detail (a related card) stays in the same composable slot; key the
    // list state to the title so the new title opens at the top.
    val detailList = key(type, id) { rememberLazyListState() }
    // Hoisted: rotation swaps the hero layout, which would reset a flag kept inside it.
    var overviewOpen by rememberSaveable(type, id) { mutableStateOf(false) }
    // Refresh sources: a round icon in the action row; its progress and result show as the toast pill.
    val rm = vm.refreshModel
    val rNow = com.chitram.app.ui.common.rememberRefreshTick(rm)
    val rLabel = rm.label(rNow)
    val rNote = rm.noteAt(rNow) ?: if (rm.running) rm.chips() else ""
    val refresh = RefreshAction(rm.running, listOf(rLabel, rNote).filter { it.isNotEmpty() }.joinToString(". ")) { vm.refreshSources() }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // Wide (landscape): the backdrop fills the first screen and the actions sit
        // beside the poster, above the fold. Tall (portrait): 16:9 art on top.
        val wide = DetailLayout.mode(maxWidth.value, maxHeight.value) == DetailLayout.Mode.WIDE
        // Nothing scrolls under the system navigation bar (owner: Cast ran under it).
        val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
        val heroH = DetailLayout.wideHeroHeight(maxHeight.value, navBottom.value).dp
        // Side insets (camera cutout, a landscape nav bar on the right) pad the content;
        // the backdrop still runs under them.
        val ld = LocalLayoutDirection.current
        val side = WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal).asPaddingValues()
        val sideS = side.calculateStartPadding(ld)
        val sideE = side.calculateEndPadding(ld)
        val padS = sideS + GUTTER
        val cardW = PhoneSizing.cardWidth(maxWidth.value - sideS.value - sideE.value, maxHeight.value).dp
        val padE = sideE + GUTTER
        val pastPx = with(LocalDensity.current) { (if (wide) heroH * 0.7f else 150.dp).roundToPx() }
        val pastArt by remember(detailList, pastPx) { derivedStateOf { detailList.firstVisibleItemIndex > 0 || detailList.firstVisibleItemScrollOffset > pastPx } }
        if (t == null) {
            // Never blank: the loaded layout's shape, with the tapped card's art and title.
            DetailSkeleton(cardTitle, cardBackdrop, rowPoster, vm.error, wide, heroH, padS, padE) { vm.retry() }
        } else LazyColumn(state = detailList, modifier = Modifier.fillMaxSize().padding(bottom = navBottom), contentPadding = PaddingValues(bottom = 40.dp)) {
            item(key = "art") {
                val posterArt: @Composable () -> Unit = {
                    // The title API sends the metahub small poster here; it is a cache
                    // miss at open time (measured 0.6-0.8 s). The row's TMDB w500 path
                    // is already in Coil's cache, so it shows at once; metahub is the
                    // fallback, and the only source when the opener had no poster.
                    Art(rowPoster ?: t.poster, Api.POSTER_PHONE, Modifier.fillMaxSize(), fallback = t.poster.takeIf { rowPoster != null })
                }
                if (wide) WideHero(t.backdrop, heroH, padS, padE, posterArt) {
                    HeroTitle(t.logo, t.title, maxW = 240.dp, maxH = 56.dp) {
                        Text(t.title, fontSize = 24.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold, color = Tok.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    t.tagline?.takeIf { it.isNotBlank() }?.let { Text(it, color = Tok.textMuted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp)) }
                    Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        MetaRow(t.year, t.runtimeMin, t.rating, t.originalLang)
                        if (t.mediaType == "tv" && (t.seasons ?: 0) > 0) Text("  ·  ${t.seasons} season${if (t.seasons == 1) "" else "s"}", color = Tok.textMuted, fontSize = 13.sp, maxLines = 1)
                    }
                    DetailActions(vm, nav, wide = true, refresh, Modifier.padding(top = 12.dp)) { toast = it }
                } else TallHero(t.backdrop, padS, padE, posterArt) {
                    HeroTitle(t.logo, t.title, maxW = 220.dp, maxH = 80.dp) {
                        Text(t.title, fontSize = 24.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold, color = Tok.text, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    }
                    t.tagline?.takeIf { it.isNotBlank() }?.let { Text(it, color = Tok.textMuted, fontSize = 13.sp, maxLines = 2, modifier = Modifier.padding(top = 4.dp)) }
                }
            }
            item(key = "head") {
                Column(Modifier.padding(start = padS, end = padE)) {
                    if (!wide) {
                        MetaRow(t.year, t.runtimeMin, t.rating, t.originalLang, Modifier.padding(top = 14.dp))
                        if (t.mediaType == "tv" && (t.seasons ?: 0) > 0) Text("${t.seasons} season${if (t.seasons == 1) "" else "s"}", color = Tok.textMuted, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
                        DetailActions(vm, nav, wide = false, refresh, Modifier.padding(top = 16.dp)) { toast = it }
                    }
                    t.overview?.takeIf { it.isNotBlank() }?.let { ov ->
                        Column(Modifier.widthIn(max = 640.dp)) {
                            Text(ov, color = Tok.textSecondary, fontSize = 14.sp, lineHeight = 21.sp, maxLines = if (overviewOpen) Int.MAX_VALUE else if (wide) 3 else 4, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = if (wide) 4.dp else 16.dp))
                            if (ov.length > 180) Text(if (overviewOpen) "Show less" else "Read more", color = Tok.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.clickable { overviewOpen = !overviewOpen }.padding(vertical = 6.dp))
                        }
                    }
                }
            }
            // Rows scroll inside the side insets, so cards never pass under a side nav bar.
            val rowPad = PaddingValues(horizontal = GUTTER)
            val rowClip = Modifier.padding(start = sideS, end = sideE)
            if (t.mediaType == "tv") {
                item(key = "eps-head") {
                    Column(Modifier.padding(top = 22.dp)) {
                        Box(Modifier.padding(start = sideS, end = sideE)) { RowHeader("Episodes") }
                        val seasons = t.seasonList.filter { it.number > 0 }
                        if (seasons.size > 1) LazyRow(rowClip, contentPadding = rowPad, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(seasons, key = { it.number }) { s ->
                                FilterChip(
                                    selected = s.number == vm.season, onClick = { vm.selectSeason(s.number) },
                                    label = { Text(s.name.ifEmpty { "Season ${s.number}" }) },
                                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = Color.White, selectedLabelColor = Tok.bg, labelColor = Tok.text, containerColor = Tok.fill1),
                                )
                            }
                        }
                    }
                }
                if (vm.episodesLoading) items(3, key = { "eps-sk-$it" }) {
                    Row(Modifier.padding(start = padS, end = padE, top = 8.dp, bottom = 8.dp)) {
                        Box(Modifier.size(132.dp, 74.dp).background(Tok.surfaceSolid, Tok.radiusMd))
                        Column(Modifier.padding(start = 12.dp)) {
                            Box(Modifier.width(140.dp).height(12.dp).background(Tok.fill1, Tok.pill))
                            Box(Modifier.padding(top = 8.dp).width(80.dp).height(10.dp).background(Tok.fill1, Tok.pill))
                        }
                    }
                } else items(vm.episodes, key = { "ep-${it.season}-${it.episode}" }) { ep ->
                    val r = vm.resume
                    Box(Modifier.padding(start = sideS, end = sideE)) {
                        EpisodeItem(ep, vm.episodeProgress(ep), isNext = r != null && r.season == ep.season && r.episode == ep.episode) {
                            vm.playRequest(ep)?.let { nav.push(Screen.Player(it)) }
                        }
                    }
                }
            }
            if (t.credits.isNotEmpty()) item(key = "cast") {
                Column(Modifier.padding(top = 24.dp)) {
                    Box(Modifier.padding(start = sideS, end = sideE)) { RowHeader("Cast") }
                    LazyRow(rowClip, contentPadding = rowPad, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        items(t.credits, key = { it.id }) { p -> CastCard(p) { nav.push(Screen.Person(p.id, p.name)) } }
                    }
                }
            }
            val sim = vm.similar
            if (sim == null || sim.isNotEmpty()) item(key = "similar") {
                Column(Modifier.padding(top = 24.dp)) {
                    Box(Modifier.padding(start = sideS, end = sideE)) { RowHeader("More like this") }
                    LazyRow(rowClip, contentPadding = rowPad, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (sim == null) items(6) { CardSkeleton(cardW) }
                        else items(sim, key = { it.key }) { s -> PosterCard(s, Modifier.width(cardW)) { nav.open(s) } }
                    }
                }
            }
            item(key = "facts") {
                // Two facts per row, label over value; a long value wraps inside its cell.
                val facts = listOf(
                    "Genres" to t.genres.joinToString(" · "),
                    "Director" to t.director.joinToString(", "),
                    "Writers" to t.writers.joinToString(", "),
                    "Country" to t.country.joinToString(", "),
                ).filter { it.second.isNotBlank() }
                Column(Modifier.padding(start = padS, end = padE, top = 24.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    facts.chunked(2).forEach { pair ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                            pair.forEach { (k, v) -> Box(Modifier.weight(1f)) { Fact(k, v) } }
                            if (pair.size == 1) Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        }
        // Solid bar once the backdrop scrolls away, so text never runs under Back or the clock.
        if (pastArt && t != null) Row(
            Modifier.fillMaxWidth().background(Tok.bg).statusBarsPadding().height(56.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Spacer(Modifier.width(sideS + 112.dp))
            Text(t.title, color = Tok.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(end = padE))
        }
        BackButton({ nav.pop() }, Modifier.statusBarsPadding().padding(start = sideS + 12.dp, top = 8.dp))
        (toast ?: rNote.ifEmpty { null })?.let {
            Text(it, color = Tok.bg, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(start = padS, end = padE, bottom = 24.dp)
                    .background(Color.White, Tok.pill).padding(horizontal = 18.dp, vertical = 10.dp)
                    .semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite })
        }
    }
}

/** Refresh sources, drawn as a round icon: [desc] is its label plus the result line. */
private class RefreshAction(val running: Boolean, val desc: String, val onClick: () -> Unit)

/**
 * Detail actions. Tall: Play full width, then one row of Start over, My List and the
 * round Refresh icon. Wide: all four in one row beside the poster (owner 2026-11-24).
 * No Start over without a resume point: the row is My List + Refresh.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DetailActions(vm: DetailVm, nav: Nav, wide: Boolean, refresh: RefreshAction, modifier: Modifier = Modifier, onToast: (String) -> Unit) {
    // The one button style (Btn, web buttons.css) for every action but Play,
    // which is the accent gradient (BtnPrimary, web .btn-play). No outline.
    val outline: androidx.compose.foundation.BorderStroke? = null
    val btnColors = ButtonDefaults.outlinedButtonColors(containerColor = Btn.bg, contentColor = Btn.fg)
    val h = 44.dp
    val play = @Composable { m: Modifier ->
        PrimaryPlayButton(
            onClick = { vm.playRequest()?.let { nav.push(Screen.Player(it)) } },
            modifier = m,
        ) { Icon(Icons.Filled.PlayArrow, null); Spacer(Modifier.width(6.dp)); Text(vm.playLabel(), fontWeight = FontWeight.Medium, fontSize = 16.sp, maxLines = 1) }
    }
    val startOver = @Composable { m: Modifier ->
        OutlinedButton(onClick = { vm.playRequest(fromStart = true)?.let { nav.push(Screen.Player(it)) } }, modifier = m.height(h), border = outline, colors = btnColors, contentPadding = PaddingValues(horizontal = 14.dp)) {
            Icon(Icons.Filled.Replay, null, Modifier.size(18.dp), tint = Tok.text); Spacer(Modifier.width(6.dp)); Text("Start over", color = Tok.text, maxLines = 1)
        }
    }
    val myList = @Composable { m: Modifier ->
        OutlinedButton(onClick = { onToast(if (vm.toggleList()) "Added to My List" else "Removed from My List") }, modifier = m.height(h), border = outline, colors = btnColors, contentPadding = PaddingValues(horizontal = 14.dp)) {
            Icon(if (vm.inList) Icons.Filled.Check else Icons.Filled.Add, null, Modifier.size(18.dp), tint = Tok.text); Spacer(Modifier.width(6.dp))
            Text(if (vm.inList) "In My List" else "My List", color = Tok.text, maxLines = 1)
        }
    }
    val refreshIcon = @Composable {
        OutlinedIconButton(onClick = refresh.onClick, modifier = Modifier.size(h).semantics { contentDescription = refresh.desc }, border = outline,
            colors = IconButtonDefaults.outlinedIconButtonColors(containerColor = Btn.bg, contentColor = Btn.fg)) {
            com.chitram.app.ui.common.RefreshGlyph(refresh.running, Tok.text, 18.dp)
        }
    }
    if (wide) FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        play(Modifier.height(h).widthIn(min = 140.dp))
        if (vm.canStartOver) startOver(Modifier)
        myList(Modifier)
        refreshIcon()
    } else Column(modifier) {
        play(Modifier.fillMaxWidth().height(48.dp))
        Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (vm.canStartOver) startOver(Modifier.weight(1f))
            myList(Modifier.weight(1f))
            refreshIcon()
        }
    }
}

/** Portrait hero: the art starts below the status bar, 15% lower (owner 2026-11-20), poster overlaps its fade. */
@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun TallHero(backdrop: String?, padS: Dp, padE: Dp, poster: @Composable () -> Unit, text: @Composable ColumnScope.() -> Unit) {
    // The update bar consumes the status bar inset while it shows: do not pad it twice.
    var consumed by remember { mutableStateOf(WindowInsets(0)) }
    BoxWithConstraints(Modifier.fillMaxWidth().onConsumedWindowInsetsChanged { consumed = it }) {
        val artH = DetailLayout.tallArtHeight(maxWidth.value).dp
        val topInset = WindowInsets.statusBars.exclude(consumed).asPaddingValues().calculateTopPadding()
        val drop = artH * 0.15f
        Box(Modifier.fillMaxWidth().height(topInset + artH + 96.dp)) {
            val art = Modifier.padding(top = topInset + drop).fillMaxWidth().height(artH)
            if (backdrop != null) Art(backdrop, Api.BACKDROP_PHONE, art, alignment = BiasAlignment(0f, -0.85f)) else Box(art.background(Tok.surfaceSolid))
            // Light fades only at the two edges: the art stays clear in the middle
            // (owner 2026-11-24: the old 70%/60% stops washed it out).
            Box(art.background(Brush.verticalGradient(0f to Tok.bg, 0.12f to Color.Transparent, 0.62f to Color.Transparent, 0.86f to Tok.bg.copy(alpha = 0.75f), 1f to Tok.bg)))
            Row(Modifier.align(Alignment.BottomStart).padding(start = padS, end = padE), verticalAlignment = Alignment.Bottom) {
                Box(Modifier.width(104.dp).aspectRatio(2f / 3f).clip(Tok.radiusMd).background(Tok.surfaceSolid).border(1.dp, Tok.border, Tok.radiusMd)) { poster() }
                Column(Modifier.padding(start = 14.dp).weight(1f), content = text)
            }
        }
    }
}

/**
 * Landscape hero: the backdrop fills the whole first screen, under the status
 * and navigation bars. Scrims only where text sits: a left fade behind the
 * poster/text column and a bottom fade into the page; the right and top of the
 * art stay clear. Content sits bottom-left inside the side insets.
 */
@Composable
private fun WideHero(backdrop: String?, height: Dp, padS: Dp, padE: Dp, poster: @Composable () -> Unit, text: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxWidth().height(height)) {
        if (backdrop != null) Art(backdrop, Api.BACKDROP_PHONE, Modifier.fillMaxSize(), alignment = BiasAlignment(0f, -0.4f)) else Box(Modifier.fillMaxSize().background(Tok.surfaceSolid))
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0f to Tok.bg.copy(alpha = 0.9f), 0.4f to Tok.bg.copy(alpha = 0.55f), 0.65f to Color.Transparent)))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Tok.bg.copy(alpha = 0.45f), 0.2f to Color.Transparent, 0.6f to Color.Transparent, 1f to Tok.bg)))
        Row(Modifier.align(Alignment.BottomStart).padding(start = padS, end = padE, bottom = DetailLayout.WIDE_BOTTOM.dp).widthIn(max = 720.dp), verticalAlignment = Alignment.Bottom) {
            Box(Modifier.width(DetailLayout.WIDE_POSTER_W.dp).aspectRatio(2f / 3f).clip(Tok.radiusMd).background(Tok.surfaceSolid).border(1.dp, Tok.border, Tok.radiusMd)) { poster() }
            Column(Modifier.padding(start = 16.dp).weight(1f), content = text)
        }
    }
}

/**
 * Detail loading state, like the TV DetailSkeleton: the same backdrop block, poster,
 * title, meta, Play and My List buttons and overview lines as the loaded page, so
 * nothing jumps when the title lands. Art and title come from the tapped card when
 * known (both are Coil cache hits). On error the message and Try again replace
 * the overview lines.
 */
@Composable
private fun DetailSkeleton(title: String?, backdrop: String?, poster: String?, error: String?, wide: Boolean, heroH: Dp, padS: Dp, padE: Dp, onRetry: () -> Unit) {
    val pill = Tok.surfaceSolid
    val posterArt: @Composable () -> Unit = { if (poster != null) Art(poster, Api.POSTER_PHONE, Modifier.fillMaxSize(), title) }
    val titleText: @Composable ColumnScope.() -> Unit = {
        if (!title.isNullOrBlank()) Text(title, fontSize = 24.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold, color = Tok.text, maxLines = if (wide) 2 else 3, overflow = TextOverflow.Ellipsis)
        else Box(Modifier.fillMaxWidth(0.7f).height(24.dp).background(pill, Tok.radiusMd))
    }
    val errorOrLines: @Composable ColumnScope.() -> Unit = {
        if (error == null) {
            if (!wide) listOf(1f, 0.95f, 0.9f, 0.6f).forEachIndexed { i, w ->
                Box(Modifier.padding(top = if (i == 0) 20.dp else 8.dp).fillMaxWidth(w).height(13.dp).background(pill, Tok.pill))
            }
        } else {
            Text(error, color = Tok.textMuted, fontSize = 14.sp, modifier = Modifier.padding(top = if (wide) 8.dp else 20.dp))
            TextButton(onClick = onRetry, contentPadding = PaddingValues(0.dp)) { Text("Try again", color = Color.White) }
        }
    }
    if (wide) WideHero(backdrop, heroH, padS, padE, posterArt) {
        titleText()
        Box(Modifier.padding(top = 10.dp).width(160.dp).height(14.dp).background(pill, Tok.pill))
        Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.width(140.dp).height(44.dp).background(pill, Tok.pill))
            Box(Modifier.width(110.dp).height(44.dp).background(pill, Tok.pill))
            Box(Modifier.size(44.dp).background(pill, CircleShape))
        }
        errorOrLines()
    } else Column(Modifier.fillMaxSize()) {
        TallHero(backdrop, padS, padE, posterArt, titleText)
        Column(Modifier.padding(start = padS, end = padE)) {
            Box(Modifier.padding(top = 14.dp).width(160.dp).height(14.dp).background(pill, Tok.pill))
            Box(Modifier.fillMaxWidth().padding(top = 16.dp).height(48.dp).background(pill, Tok.pill))
            Box(Modifier.fillMaxWidth().padding(top = 8.dp).height(44.dp).background(pill, Tok.pill))
            errorOrLines()
        }
    }
}

@Composable
private fun Fact(k: String, v: String) {
    if (v.isBlank()) return
    Column {
        Text(k, color = Tok.textMuted, fontSize = 12.sp)
        Text(v, color = Tok.textSecondary, fontSize = 14.sp, lineHeight = 20.sp)
    }
}

@Composable
private fun EpisodeItem(ep: Episode, p: Progress?, isNext: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).background(if (isNext) Tok.fill1 else Color.Transparent).padding(horizontal = GUTTER, vertical = 10.dp),
    ) {
        Box(Modifier.size(132.dp, 74.dp).clip(Tok.radiusMd)) {
            Art(ep.still, "w300", Modifier.fillMaxSize())
            if (ep.still == null) Icon(Icons.Filled.PlayArrow, null, Modifier.align(Alignment.Center), tint = Tok.textMuted)
            Text("E${ep.episode}", color = Tok.text, fontSize = 11.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.TopStart).padding(5.dp).background(Tok.bg.copy(alpha = 0.7f), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
            if (p != null && p.pct > 0.02f) Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().height(3.dp).background(Tok.fill3)) {
                Box(Modifier.fillMaxHeight().fillMaxWidth(if (p.finished) 1f else p.pct).background(Tok.accent))
            }
        }
        Column(Modifier.padding(start = 12.dp).weight(1f)) {
            Text(ep.title.ifEmpty { "Episode ${ep.episode}" }, color = Tok.text, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            val left = p?.takeIf { !it.finished }?.let { (it.durationMs - it.positionMs) / 60_000 }?.takeIf { it > 0 }
            val meta = listOfNotNull(
                if (isNext) "Next up" else null,
                ep.runtimeMin?.let { "$it min" },
                if (p?.finished == true) "Watched" else null,
                left?.let { "${runtimeText(it.toInt())} left" },
                ep.airDate?.take(4)?.takeIf { p == null },
            ).joinToString(" · ")
            if (meta.isNotEmpty()) Text(meta, color = if (isNext) Tok.accent else Tok.textMuted, fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp))
            ep.overview?.takeIf { it.isNotBlank() }?.let { Text(it, color = Tok.textMuted, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp)) }
        }
    }
}

@Composable
private fun CastCard(p: Credit, onClick: () -> Unit) {
    Column(Modifier.width(80.dp).clickable(onClick = onClick), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(74.dp).clip(CircleShape).background(Tok.surfaceSolid), contentAlignment = Alignment.Center) {
            if (p.profile != null) Art(p.profile, "w185", Modifier.fillMaxSize(), p.name)
            else Text(p.name.take(1), color = Tok.textSecondary, fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
        }
        Text(p.name, color = Tok.text, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis, lineHeight = 15.sp,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.padding(top = 6.dp))
        p.character?.takeIf { it.isNotBlank() }?.let {
            Text(it, color = Tok.textMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        }
    }
}

// ---- Grids: Person, Browse, Search, My list ---------------------------------

private fun LazyGridScope.full(key: String, content: @Composable () -> Unit) =
    item(key = key, span = { GridItemSpan(maxLineSpan) }) { content() }

@Composable
private fun TitleGrid(header: LazyGridScope.() -> Unit, titles: List<Title>, nav: Nav, onOpen: (Title) -> Unit = { nav.open(it) }, footer: LazyGridScope.() -> Unit = {}) {
    LazyVerticalGrid(
        GridCells.Adaptive(104.dp), Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = GUTTER, end = GUTTER, bottom = 24.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        header()
        items(titles, key = { it.key }) { t -> PosterCard(t, showType = true) { onOpen(t) } }
        footer()
    }
}

@Composable
private fun PageTitle(text: String, trailing: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().statusBarsPadding().padding(top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, fontSize = 26.sp, fontWeight = FontWeight.Bold, color = Tok.text, modifier = Modifier.weight(1f))
        trailing()
    }
}

@Composable
private fun EmptyState(title: String, hint: String, action: String? = null, onAction: () -> Unit = {}) {
    Column(Modifier.fillMaxWidth().padding(vertical = 48.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, color = Tok.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Text(hint, color = Tok.textMuted, fontSize = 14.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.padding(top = 6.dp))
        if (action != null) OutlinedButton(onClick = onAction, modifier = Modifier.padding(top = 16.dp), border = androidx.compose.foundation.BorderStroke(1.dp, Tok.border)) { Text(action, color = Tok.text) }
    }
}

@Composable
private fun PhonePerson(nav: Nav, id: Long, name: String) {
    val vm: PersonVm = viewModel(key = "person-$id")
    LaunchedEffect(id) { vm.load(id) }
    val d = vm.data
    Box(Modifier.fillMaxSize()) {
        TitleGrid(header = {
            full("head") {
                Column(Modifier.statusBarsPadding().padding(top = 56.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val p = d?.person
                        Box(Modifier.size(96.dp).clip(CircleShape).background(Tok.surfaceSolid), contentAlignment = Alignment.Center) {
                            if (p?.profile != null) Art(p.profile, "w185", Modifier.fillMaxSize(), p.name)
                            else Text((p?.name ?: name).take(1), color = Tok.textSecondary, fontSize = 32.sp)
                        }
                        Column(Modifier.padding(start = 16.dp)) {
                            Text(p?.name ?: name, fontSize = 24.sp, fontWeight = FontWeight.Bold, color = Tok.text)
                            p?.knownFor?.let { Text(it, color = Tok.textMuted, fontSize = 14.sp, modifier = Modifier.padding(top = 4.dp)) }
                            // Loading: a blank line where the department lands, so the name does not move.
                            if (d == null) Text(" ", fontSize = 14.sp, maxLines = 1, modifier = Modifier.padding(top = 4.dp).width(96.dp).background(Tok.surfaceSolid, Tok.pill))
                        }
                    }
                    when {
                        // Loading: the loaded page's "Known for" label; the grid below shows card skeletons.
                        d == null -> Text("Known for", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Tok.text, modifier = Modifier.padding(top = 20.dp, bottom = 4.dp))
                        d.person == null -> EmptyState("Person not found", "That profile is not in the catalog.")
                        d.titles.isEmpty() -> EmptyState("No titles to show", "Nothing in the catalog lists this person in a leading role.")
                        else -> Text("Known for", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = Tok.text, modifier = Modifier.padding(top = 20.dp, bottom = 4.dp))
                    }
                }
            }
        }, titles = d?.titles.orEmpty(), nav = nav, footer = {
            if (d == null) items(12, key = { "sk$it" }) { CardSkeleton(104.dp) }
            full("navpad") { Spacer(Modifier.windowInsetsBottomHeight(WindowInsets.navigationBars)) }
        })
        Box(Modifier.fillMaxWidth().background(Tok.bg).statusBarsPadding().height(56.dp))
        BackButton({ nav.pop() }, Modifier.statusBarsPadding().padding(start = 12.dp, top = 8.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Chip(text: String, on: Boolean = false, onRemove: (() -> Unit)? = null, onClick: () -> Unit) {
    Row(
        // The one button style: translucent at rest; selected is the accent tint
        // plus the underline bar (web .chip[aria-pressed=true]).
        Modifier.clip(Tok.pill).background(Btn.container(focused = false, selected = on)).selectedMark(on, focused = false, isTv = false)
            .semantics { selected = on }
            .clickable(onClick = onClick).padding(start = 14.dp, end = if (onRemove != null) 6.dp else 14.dp, top = 7.dp, bottom = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, color = Btn.content(focused = false, selected = on), fontSize = 13.sp, fontWeight = FontWeight.Medium)
        if (onRemove != null) Icon(Icons.Filled.Close, "Remove $text", Modifier.padding(start = 4.dp).size(16.dp).clickable(onClick = onRemove), tint = Tok.textMuted)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Chips(content: @Composable () -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PhoneBrowse(nav: Nav, initial: BrowseFilters) {
    val vm: BrowseVm = viewModel(key = "browse-$initial")
    LaunchedEffect(initial) { vm.start(initial) }
    var panel by remember { mutableStateOf(false) }
    val f = vm.filters
    TitleGrid(header = {
        full("head") {
            Column {
                PageTitle("Browse") {
                    OutlinedButton(onClick = { panel = true }, border = androidx.compose.foundation.BorderStroke(1.dp, Tok.border)) {
                        Icon(Icons.Filled.Tune, null, Modifier.size(18.dp), tint = Tok.text); Spacer(Modifier.width(6.dp)); Text("Filters", color = Tok.text)
                    }
                }
                Chips {
                    Chip("Movies", on = f.type == "movie") { vm.set(f.copy(type = "movie")) }
                    Chip("Series", on = f.type == "tv") { vm.set(f.copy(type = "tv")) }
                    f.active().forEach { (label, without) -> Chip(label, on = true, onRemove = { vm.set(without) }) { vm.set(without) } }
                }
                Text(
                    listOfNotNull(vm.total?.let { "%,d titles".format(it) }, BrowseOptions.SORTS.firstOrNull { it.id == f.sort }?.name).joinToString(" · "),
                    color = Tok.textMuted, fontSize = 13.sp, modifier = Modifier.padding(top = 10.dp, bottom = 4.dp),
                )
            }
        }
        if (vm.error != null) full("err") {
            if (vm.titles.isEmpty()) EmptyState("Couldn't load titles", vm.error!!, "Try again") { vm.retry() }
            else Row(Modifier.fillMaxWidth().padding(horizontal = GUTTER, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(vm.error!!, color = Tok.textMuted, fontSize = 14.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { vm.retry() }) {
                    Icon(Icons.Filled.Replay, null, Modifier.size(16.dp), tint = Tok.text)
                    Spacer(Modifier.width(4.dp)); Text("Retry", color = Tok.text)
                }
            }
        }
        else if (!vm.loading && vm.titles.isEmpty() && vm.total != null) full("empty") {
            EmptyState("No titles match those filters", "Try removing a filter, or widen the decade.", "Clear filters") { vm.set(f.cleared()) }
        }
    }, titles = vm.titles, nav = nav, footer = {
        if (vm.loading && vm.titles.isEmpty()) items(12, key = { "sk$it" }) { CardSkeleton(104.dp) }
        if (vm.error == null && vm.titles.isNotEmpty() && (vm.hasMore || vm.loading)) full("more") {
            // Reaching the end loads the next page (web "Load more").
            LaunchedEffect(vm.titles.size) { vm.loadMore() }
            Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Tok.accent, strokeWidth = 3.dp, modifier = Modifier.size(28.dp)) }
        }
    })
    if (panel) {
        ModalBottomSheet(onDismissRequest = { panel = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Tok.surface) {
            FilterPanel(f, onSet = { vm.set(it) }, total = vm.total, onDone = { panel = false })
        }
    }
}

@Composable
private fun FilterPanel(f: BrowseFilters, onSet: (BrowseFilters) -> Unit, total: Int?, onDone: () -> Unit) {
    Column(Modifier.padding(horizontal = 20.dp).navigationBarsPadding().padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Filters", fontSize = 20.sp, fontWeight = FontWeight.Bold, color = Tok.text)
        Group("Type") {
            Chip("Movies", f.type == "movie") { onSet(f.copy(type = "movie")) }
            Chip("Series", f.type == "tv") { onSet(f.copy(type = "tv")) }
        }
        Group("Language") {
            LanguagePrefs.LANGS.forEach { l -> val on = l.code in f.langs; Chip(l.label, on) { onSet(f.copy(langs = if (on) f.langs - l.code else f.langs + l.code)) } }
        }
        Group("Genre") {
            BrowseOptions.GENRES.forEach { g -> val on = g.id in f.genres; Chip(g.name, on) { onSet(f.copy(genres = if (on) f.genres - g.id else f.genres + g.id)) } }
        }
        Group("Decade") { BrowseOptions.DECADES.forEach { d -> Chip(d.name, f.decade == d.id) { onSet(f.copy(decade = if (f.decade == d.id) null else d.id)) } } }
        Group("Minimum rating") { BrowseOptions.RATINGS.forEach { r -> Chip("★ $r+", f.minRating == r) { onSet(f.copy(minRating = if (f.minRating == r) null else r)) } } }
        Group("Sort by") { BrowseOptions.SORTS.forEach { s -> Chip(s.name, f.sort == s.id) { onSet(f.copy(sort = s.id)) } } }
        Button(onClick = onDone, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = Tok.bg)) {
            Text(total?.let { "Show %,d titles".format(it) } ?: "Done", fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun Group(label: String, content: @Composable () -> Unit) {
    Column {
        Text(label, color = Tok.textMuted, fontSize = 12.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(bottom = 8.dp))
        Chips(content)
    }
}

/** Web search page "Browse instead" chips: shown when trending is unavailable. */
private val SUGGEST = listOf(
    "Telugu" to BrowseFilters(langs = listOf("te")), "Tamil" to BrowseFilters(langs = listOf("ta")),
    "Kannada" to BrowseFilters(langs = listOf("kn")), "Action" to BrowseFilters(genres = listOf(28)),
    "Top rated" to BrowseFilters(sort = "vote_average.desc"),
)

/**
 * Search (2026-12-20 redesign, web app/search/page.jsx). Before typing: recent
 * searches and trending. While typing: skeleton, then the top result as a wide
 * card and Movies / Shows grids. Rules: ui/common/SearchModel.kt.
 */
@Composable
private fun PhoneSearch(nav: Nav) {
    val vm: SearchVm = viewModel()
    CatalogResume { vm.refreshPreferences() }
    val kb = LocalSoftwareKeyboardController.current
    val field = remember { androidx.compose.ui.focus.FocusRequester() }
    LaunchedEffect(Unit) {
        vm.loadTrending()
        // Autofocus an empty field with the keyboard up, as streaming apps do.
        if (vm.query.isEmpty()) { runCatching { field.requestFocus() }; kb?.show() }
    }
    // Back: the IME closes itself first; then Back clears the query; then it leaves.
    BackHandler(enabled = SearchModel.back(keyboardOpen = false, query = vm.query) == SearchBack.CLEAR) {
        vm.onQuery(""); runCatching { field.requestFocus() }
    }
    val phase = vm.phase
    val sections = vm.sections
    val terms = SearchModel.trendingTerms(vm.trending)
    val langs = vm.languages
    val q = vm.query.trim()
    // A person result opens the person page; titles open the details page.
    val open: (Title) -> Unit = {
        vm.remember()
        if (it.mediaType == "person") nav.push(Screen.Person(it.tmdbId, it.title)) else nav.open(it)
    }
    TitleGrid(header = {
        full("field") { PhoneSearchField(vm.query, vm::onQuery, field) { kb?.hide(); vm.submit() } }
        when (phase) {
            SearchPhase.IDLE -> {
                full("browse-all") {
                    Box(Modifier.padding(top = 12.dp)) {
                        SettingsRow(SearchModel.BROWSE_ALL, sub = SearchModel.BROWSE_ALL_SUB, icon = Icons.Filled.Tune) { nav.push(Screen.Browse()) }
                    }
                }
                if (vm.recent.isNotEmpty()) full("recent") {
                    Column(Modifier.padding(top = 12.dp)) {
                        SearchLabel("Recent searches") { Chip("Clear all") { vm.clearRecent() } }
                        Chips { vm.recent.forEach { r -> Chip(r, onRemove = { vm.forget(r) }) { vm.onQuery(r) } } }
                    }
                }
                full("trending-terms") {
                    Column(Modifier.padding(top = 12.dp)) {
                        SearchLabel(if (terms.isNotEmpty()) "Trending searches" else "Browse instead")
                        Chips {
                            when {
                                terms.isNotEmpty() -> terms.forEach { term -> Chip(term) { vm.onQuery(term) } }
                                vm.trendingLoading -> repeat(5) { Box(Modifier.size(88.dp, 32.dp).background(Tok.surfaceSolid, Tok.pill)) }
                                else -> SUGGEST.forEach { (label, f) -> Chip(label) { nav.push(Screen.Browse(f)) } }
                            }
                        }
                    }
                }
                if (vm.trendingLoading || vm.trending.isNotEmpty()) {
                    full("trending-head") { Box(Modifier.padding(top = 12.dp)) { SearchLabel(SearchModel.trendingLabel(langs)) } }
                    if (vm.trending.isEmpty()) items(6, key = { "tsk$it" }) { CardSkeleton(104.dp) }
                    else items(vm.trending.take(12), key = { "t-${it.key}" }) { t -> PosterCard(t, showType = true) { nav.open(t) } }
                }
            }
            SearchPhase.LOADING -> {
                full("sum") { SearchSummary("Searching for “$q”") }
                full("top-sk") { PhoneTopSkeleton() }
                full("g-sk") { Box(Modifier.padding(top = 12.dp).size(96.dp, 16.dp).background(Tok.surfaceSolid, Tok.pill)) }
                items(6, key = { "sk$it" }) { CardSkeleton(104.dp) }
            }
            SearchPhase.ERROR -> full("err") {
                SearchMessage(if (vm.results.isEmpty()) "Search unavailable" else "Partial search results", vm.error.orEmpty(), "Try again") { vm.retry() }
            }
            SearchPhase.EMPTY -> full("none") {
                val lang = SearchModel.firstLanguage(langs)
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                    SearchMessage("No results for “$q”", "Check the spelling, try fewer words, or browse ${lang.label} titles.", "Browse") {
                        nav.push(Screen.Browse(BrowseFilters(langs = listOf(lang.code))))
                    }
                    val tries = SearchModel.trendingTerms(vm.trending, 6)
                    if (tries.isNotEmpty()) {
                        Text("Try one of these", color = Tok.textSecondary, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(bottom = 8.dp))
                        Chips { tries.forEach { term -> Chip(term) { vm.onQuery(term) } } }
                    }
                }
            }
            SearchPhase.RESULTS -> full("sum") { SearchSummary("${vm.results.size} result${if (vm.results.size == 1) "" else "s"} for “${vm.resultsFor}”") }
        }
        val top = sections.top
        if (top != null && (phase == SearchPhase.RESULTS || phase == SearchPhase.ERROR)) {
            full("top") { if (top.mediaType == "person") PhonePersonTop(top) { open(top) } else PhoneTopResult(top) { open(top) } }
            sections.groups.forEach { g ->
                full("g-${g.key}") { GroupLabel(g) }
                items(g.items, key = { "${g.key}-${it.key}" }) { t ->
                    if (g.key == "person") Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                        CastCard(Credit(t.tmdbId, t.title, SearchModel.personRole(t), t.poster)) { open(t) }
                    }
                    else PosterCard(t, showType = true) { open(t) }
                }
            }
        }
    }, titles = emptyList(), nav = nav)
}

/** The field: a pill with no outline. Focus brightens it and draws the white underline (web .search-field). */
@Composable
private fun PhoneSearchField(value: String, onValue: (String) -> Unit, focus: androidx.compose.ui.focus.FocusRequester, onSubmit: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    androidx.compose.foundation.text.BasicTextField(
        value = value, onValueChange = onValue, singleLine = true, interactionSource = src,
        textStyle = androidx.compose.ui.text.TextStyle(color = Tok.text, fontSize = 16.sp),
        cursorBrush = androidx.compose.ui.graphics.SolidColor(Color.White),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false),
        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { onSubmit() }),
        modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(top = 12.dp, bottom = 4.dp)
            .focusRequester(focus).semantics { contentDescription = "Search films and series" },
        decorationBox = { inner ->
            Row(
                Modifier.fillMaxWidth().clip(Tok.pill).background(if (focused) Btn.bgHover else Tok.surfaceSolid)
                    .drawWithContent {
                        drawContent()
                        if (focused) {
                            val h = Btn.selMarkHeight(false).toPx()
                            drawRect(Color.White, topLeft = androidx.compose.ui.geometry.Offset(size.height / 2f, size.height - h),
                                size = androidx.compose.ui.geometry.Size(size.width - size.height, h))
                        }
                    }
                    .padding(start = 14.dp, end = 4.dp).heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Filled.Search, null, tint = Tok.textMuted, modifier = Modifier.size(20.dp))
                Box(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                    if (value.isEmpty()) Text("Search movies, shows and people", color = Tok.textDim, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    inner()
                }
                if (value.isNotEmpty()) IconButton(onClick = { onValue(""); runCatching { focus.requestFocus() } }) {
                    Icon(Icons.Filled.Close, "Clear search", tint = Tok.textMuted)
                }
            }
        },
    )
}

@Composable
private fun SearchLabel(text: String, trailing: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, fontSize = 15.sp, fontWeight = FontWeight.Medium, color = Tok.text, modifier = Modifier.weight(1f))
        trailing()
    }
}

@Composable
private fun SearchSummary(text: String) {
    Text(text, color = Tok.textMuted, fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp, bottom = 8.dp).semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite })
}

@Composable
private fun GroupLabel(g: SearchGroup) {
    Row(Modifier.padding(top = 18.dp, bottom = 2.dp), verticalAlignment = Alignment.Bottom) {
        Text(g.label, fontSize = 15.sp, fontWeight = FontWeight.Medium, color = Tok.text)
        Text("${g.items.size}", fontSize = 13.sp, color = Tok.textDim, modifier = Modifier.padding(start = 8.dp))
    }
}

/** Message with one action in the one button style (Chip), no outline. */
@Composable
private fun SearchMessage(title: String, hint: String, action: String, onAction: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(Icons.Filled.Search, null, tint = Tok.textMuted, modifier = Modifier.size(26.dp))
        Text(title, color = Tok.text, fontSize = 17.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 10.dp))
        if (hint.isNotEmpty()) Text(hint, color = Tok.textMuted, fontSize = 14.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.padding(top = 6.dp))
        Box(Modifier.padding(top = 16.dp)) { Chip(action, onClick = onAction) }
    }
}

/** Language chip: a label, never hidden (web .lang-chip). */
@Composable
private fun LangChip(label: String) {
    Text(label, color = Tok.text, fontSize = 11.sp, modifier = Modifier.background(Tok.fill2, Tok.pill).padding(horizontal = 10.dp, vertical = 2.dp))
}

/** The best match as a wide card (web components/search/TopResult.jsx). */
@Composable
private fun PhoneTopResult(t: Title, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val scale = SearchModel.wideCardScale(Focus.Phone)
    Column(
        Modifier.fillMaxWidth().padding(top = 4.dp)
            .graphicsLayer { if (focused) { scaleX = scale; scaleY = scale } }
            .focusRing(focused, FocusTarget.TopResult, isTv = false, corner = 16.dp)
            .clip(Tok.radiusLg).background(if (focused) Tok.fill3 else Tok.fill1)
            .clickable(interactionSource = src, indication = null, onClick = onClick)
            .semantics { contentDescription = listOfNotNull(t.title, t.year?.toString()).joinToString(", ") }
            .padding(8.dp),
    ) {
        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).clip(Tok.radiusMd).background(Tok.surfaceSolid)) {
            Art(t.backdrop ?: t.poster, if (t.backdrop != null) Api.BACKDROP_PHONE else Api.POSTER_PHONE, Modifier.fillMaxSize())
        }
        Column(Modifier.padding(start = 4.dp, end = 4.dp, top = 12.dp, bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("TOP RESULT", color = Tok.textMuted, fontSize = 11.sp, letterSpacing = 0.9.sp)
            Text(t.title, color = Tok.text, fontSize = 20.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                langName(t.originalLang)?.let { LangChip(it) }
                t.year?.let { Text("$it", color = Tok.textMuted, fontSize = 13.sp) }
                Text(if (t.mediaType == "tv") "Series" else "Movie", color = Tok.textMuted, fontSize = 13.sp)
                t.rating?.takeIf { it > 0 }?.let { Text(String.format(java.util.Locale.US, "%.1f rating", it), color = Tok.textMuted, fontSize = 13.sp) }
            }
            t.overview?.takeIf { it.isNotBlank() }?.let {
                Text(it, color = Tok.textSecondary, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** A well-known person searched by exact name: round photo, name, what they are known for. */
@Composable
private fun PhonePersonTop(t: Title, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val scale = SearchModel.wideCardScale(Focus.Phone)
    Row(
        Modifier.fillMaxWidth().padding(top = 4.dp)
            .graphicsLayer { if (focused) { scaleX = scale; scaleY = scale } }
            .focusRing(focused, FocusTarget.TopResult, isTv = false, corner = 16.dp)
            .clip(Tok.radiusLg).background(if (focused) Tok.fill3 else Tok.fill1)
            .clickable(interactionSource = src, indication = null, onClick = onClick)
            .semantics { contentDescription = t.title }
            .padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(104.dp).clip(CircleShape).background(Tok.surfaceSolid), contentAlignment = Alignment.Center) {
            if (t.poster != null) Art(t.poster, "w185", Modifier.fillMaxSize(), t.title)
            else Text(t.title.take(1), color = Tok.textSecondary, fontSize = 30.sp)
        }
        Column(Modifier.padding(start = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("TOP RESULT", color = Tok.textMuted, fontSize = 11.sp, letterSpacing = 0.9.sp)
            Text(t.title, color = Tok.text, fontSize = 20.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text("Person", color = Tok.textMuted, fontSize = 13.sp)
            t.overview?.takeIf { it.isNotBlank() }?.let {
                Text(it, color = Tok.textSecondary, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun PhoneTopSkeleton() {
    Column(Modifier.fillMaxWidth().padding(top = 4.dp).clip(Tok.radiusLg).background(Tok.fill1).padding(8.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).background(Tok.surfaceSolid, Tok.radiusMd))
        Column(Modifier.padding(4.dp, 12.dp, 4.dp, 6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.fillMaxWidth(0.22f).height(11.dp).background(Tok.surfaceSolid, Tok.pill))
            Box(Modifier.fillMaxWidth(0.6f).height(20.dp).background(Tok.surfaceSolid, Tok.pill))
            Box(Modifier.fillMaxWidth(0.4f).height(13.dp).background(Tok.surfaceSolid, Tok.pill))
            Box(Modifier.fillMaxWidth(0.9f).height(13.dp).background(Tok.surfaceSolid, Tok.pill))
        }
    }
}

@Composable
private fun PhoneMyList(nav: Nav) {
    val titles = remember { App.instance.myList.all() }
    TitleGrid(header = {
        full("head") { PageTitle("My list") }
        if (titles.isEmpty()) full("empty") {
            EmptyState("Nothing saved yet", "Add a film or series with + My List and it will appear here.", "Browse titles") { nav.push(Screen.Browse()) }
        }
    }, titles = titles, nav = nav)
}

@Composable
private fun PhoneLangs(onDone: () -> Unit) {
    val prefs = App.instance.prefs
    // Settings > Languages opens this; first run seeds every language.
    val chosen = remember { mutableStateListOf<String>().apply { addAll(prefs.langs()) } }
    // An inner screen of the Settings tab: the bottom bar owns the navigation inset.
    Column(Modifier.fillMaxSize().statusBarsPadding().padding(24.dp), verticalArrangement = Arrangement.Center) {
        Text("Languages", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = Tok.text)
        Text("Pick the languages you watch. Rows and search rank these first.", color = Tok.textMuted, modifier = Modifier.padding(top = 6.dp, bottom = 20.dp))
        Chips {
            LanguagePrefs.LANGS.forEach { l ->
                val on = l.code in chosen
                Chip(if (on) "✓ ${l.label}" else l.label, on) { if (on) chosen.remove(l.code) else chosen.add(l.code) }
            }
        }
        Spacer(Modifier.height(28.dp))
        Button(onClick = { prefs.saveChosen(chosen); onDone() }, modifier = Modifier.fillMaxWidth().height(48.dp), colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = Tok.bg)) {
            Text(if (chosen.isEmpty()) "Done" else "Done (${chosen.size})", fontWeight = FontWeight.SemiBold)
        }
        TextButton(onClick = onDone, modifier = Modifier.fillMaxWidth()) { Text("Cancel", color = Tok.textSecondary) }
    }
}

/**
 * Settings (2026-12-24, was the Languages tab): Language > Languages, App >
 * App updates and Version (SettingsModel). Rows: label, value, chevron.
 */
@Composable
private fun PhoneSettings(nav: Nav) {
    val updater = App.instance.updater
    val st = updater.state
    // Re-read on return from the Languages screen.
    val langs = remember(nav.stack.size) { SettingsModel.languagesValue(App.instance.prefs) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = GUTTER)) {
        PageTitle(SettingsModel.TITLE)
        SettingsModel.groups(updater.isEnabled).forEach { g ->
            Text(g.title, color = Tok.textMuted, fontSize = 12.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 4.dp, top = 12.dp, bottom = 8.dp).semantics { heading() })
            Column(Modifier.fillMaxWidth().background(Tok.surfaceSolid, Tok.radiusLg)) {
                g.rows.forEachIndexed { i, r ->
                    if (i > 0) Box(Modifier.padding(start = 16.dp).fillMaxWidth().height(0.5.dp).background(Tok.border))
                    when (r.key) {
                        "languages" -> SettingsRow(r.label, value = langs) { nav.push(Screen.Langs) }
                        "updates" -> {
                            val tap = SettingsModel.updateTap(st)
                            SettingsRow(r.label, value = SettingsModel.updateValue(st), chevron = false, dot = SettingsModel.hasUpdate(st),
                                onClick = if (tap == UpdateTap.None) null else ({ updater.tap(tap) }))
                        }
                        "version" -> SettingsRow(r.label, value = updater.currentName, chevron = false, onClick = null)
                    }
                }
            }
        }
        // Web .lang-modal-credit: --text-xs, muted, centred. Was on the Languages tab.
        Text(Attribution.TMDB, color = Tok.textMuted, fontSize = 11.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 24.dp, bottom = 16.dp))
    }
}

/**
 * One Settings-style row, at least 56 dp: label (one line), optional sub line,
 * value (ellipsized), chevron. Also the Search "Browse all" row. Keyboard focus
 * draws the rounded-rect ring; the screen reader reads label and value as one.
 */
@Composable
private fun SettingsRow(label: String, value: String? = null, sub: String? = null, icon: ImageVector? = null, chevron: Boolean = true, dot: Boolean = false, onClick: (() -> Unit)?) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val tap = if (onClick != null) Modifier.clickable(interactionSource = src, indication = androidx.compose.material3.ripple(), role = androidx.compose.ui.semantics.Role.Button, onClick = onClick)
        else Modifier.semantics(mergeDescendants = true) {}
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .focusRing(focused, FocusTarget.TopResult, isTv = false, corner = 16.dp)
            .clip(Tok.radiusLg).then(tap)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = Tok.textSecondary, modifier = Modifier.padding(end = 14.dp).size(24.dp))
        if (sub != null) Column(Modifier.weight(1f)) {
            Text(label, color = Tok.text, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(sub, color = Tok.textMuted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
        } else {
            Text(label, color = Tok.text, fontSize = 16.sp, maxLines = 1, softWrap = false)
            Spacer(Modifier.width(16.dp))
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                if (dot) Box(Modifier.padding(end = 8.dp).size(8.dp).background(Tok.accent, CircleShape))
                Text(value.orEmpty(), color = Tok.textMuted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            }
        }
        if (chevron) Icon(Icons.Filled.ChevronRight, contentDescription = null, tint = Tok.textMuted, modifier = Modifier.padding(start = 8.dp).size(20.dp))
    }
}
