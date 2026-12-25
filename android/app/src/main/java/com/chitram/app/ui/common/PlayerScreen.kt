package com.chitram.app.ui.common

import android.app.Activity
import android.os.Build
import android.view.WindowManager
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Shape
import com.chitram.app.App
import com.chitram.app.data.VideoFit
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.view.SurfaceView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import kotlin.math.abs
import kotlin.math.roundToInt
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.chitram.app.player.LoadingModel
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.key
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import android.widget.Toast
import com.chitram.app.player.WvcCast
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.zIndex
import com.chitram.app.player.CueStyle
import androidx.compose.ui.unit.em
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.graphics.toArgb
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import com.chitram.app.player.MenuItem
import com.chitram.app.player.PlayRequest
import com.chitram.app.player.PlayerRemote
import com.chitram.app.player.PlayerVm
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import android.graphics.Bitmap
import android.os.Handler
import android.os.HandlerThread
import android.view.PixelCopy
import androidx.compose.ui.unit.Constraints
import com.chitram.app.player.AutoFit
import kotlinx.coroutines.launch
import androidx.compose.runtime.rememberCoroutineScope

private enum class Menu(val title: String) { Server("Server"), Audio("Audio"), Quality("Quality"), Subtitles("Subtitles"), Picture("Picture") }

/**
 * Player for both shells. D-pad: when the bar is hidden, Left/Right seek 10s
 * and Center toggles play. When shown, focus moves across the buttons.
 * Touch: tap toggles the controls, double-tap a side seeks 10s, the bar scrubs.
 */
@Composable
fun PlayerScreen(req: PlayRequest, isTv: Boolean, onBack: () -> Unit) {
    // One focus spec per mode (ring, lift, motion), the same values as the web tokens.
    CompositionLocalProvider(LocalFocusSpec provides Focus.spec(isTv)) { PlayerScreenBody(req, isTv, onBack) }
}

@Composable
private fun PlayerScreenBody(req: PlayRequest, isTv: Boolean, onBack: () -> Unit) {
    val vm: PlayerVm = viewModel()
    LaunchedEffect(req) { vm.start(req) }
    val view = LocalView.current
    val activity = LocalContext.current as? Activity

    DisposableEffect(Unit) {
        view.keepScreenOn = true
        val window = activity?.window
        // Edge to edge, explicitly: the player must never sit inside the bar insets.
        window?.let { WindowCompat.setDecorFitsSystemWindows(it, false) }
        val ctl = window?.let { WindowCompat.getInsetsController(it, view) }
        ctl?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        ctl?.hide(WindowInsetsCompat.Type.systemBars())
        val oldOrientation = activity?.requestedOrientation
        if (!isTv) activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        // Draw into the notch / cutout too, so the picture can use the whole panel.
        val oldCutout = window?.attributes?.let { if (Build.VERSION.SDK_INT >= 28) it.layoutInDisplayCutoutMode else null }
        if (window != null && Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        onDispose {
            vm.leave()
            view.keepScreenOn = false
            ctl?.show(WindowInsetsCompat.Type.systemBars())
            if (window != null && oldCutout != null && Build.VERSION.SDK_INT >= 28) window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = oldCutout }
            if (!isTv && oldOrientation != null) activity.requestedOrientation = oldOrientation
        }
    }

    // Hide the bars again on every resume. Some phones (OxygenOS among them)
    // bring the status and gesture bars back after the shade, a call or an
    // app switch, and they then stay on top of the picture.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val obs = LifecycleEventObserver { _, e ->
            if (e == Lifecycle.Event.ON_RESUME) activity?.window?.let {
                WindowCompat.getInsetsController(it, view).hide(WindowInsetsCompat.Type.systemBars())
            }
            // P23: a re-cast Android blocked while WVC was in front goes out now.
            if (e == Lifecycle.Event.ON_RESUME) vm.onUiResumed()
            // Subtitle lines from a file follow the position only while the player is on screen.
            if (e == Lifecycle.Event.ON_START) vm.onUiVisible(true)
            if (e == Lifecycle.Event.ON_STOP) vm.onUiVisible(false)
        }
        lifecycle.addObserver(obs)
        onDispose { lifecycle.removeObserver(obs) }
    }

    // What is on screen now: the request, or the episode the player rolled on to.
    val now = vm.request ?: req
    var controls by remember { mutableStateOf(true) }
    var menu by remember { mutableStateOf<Menu?>(null) }
    var serverProvider by remember { mutableStateOf<String?>(null) }
    // Where each menu button sits, so its sheet opens just above it (phone).
    val menuAnchors = remember { mutableStateMapOf<Menu, Rect>() }
    var lastInput by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var seekHint by remember { mutableIntStateOf(0) } // -1 back, 1 forward, for the double-tap badge
    // Seek-bar thumbnails: the playing row's own, else borrowed from another row of the same
    // title and episode whose VTT fits the film's length (ThumbBorrow). Fetched after the first
    // frame and only while the main buffer has room; kept while the bar hides.
    fun filmKey(r: PlayRequest?) = r?.let { com.chitram.app.player.ThumbBorrow.key(it.type, it.id, it.season, it.episode) }
    val playingKey = filmKey(vm.request)
    // Rows carry the request they were loaded for (vm.sourcesFor): an older request's rows are refused.
    val listKey = filmKey(vm.sourcesFor).orEmpty()
    val tilePx = with(LocalDensity.current) { (if (isTv) 240 else 140).dp.roundToPx() }
    val thumbTrack = com.chitram.app.player.rememberSeekThumbs(
        own = vm.current?.thumbnails, rowKey = vm.current?.let { com.chitram.app.player.DirectRoute.key(it) },
        playingKey = playingKey, rows = vm.sources.map { com.chitram.app.player.ThumbBorrow.Row(listKey, it.thumbnails) },
        framed = vm.framed, durationMs = vm.durationMs, boxPx = tilePx,
    ) { com.chitram.app.player.SeekPreviewRules.mainHasRoom(vm.framed, vm.buffering, vm.positionMs, vm.bufferedMs, vm.durationMs) }
    val playerPrefs = App.instance.playerPrefs
    // Every film starts in Fit (largest real picture, nothing cut); a hand choice
    // holds for this film only and is not saved (PlayerPrefs.fitFor).
    var fit by remember { mutableStateOf(playerPrefs.fitFor(isTv)) }
    // What Auto resolves to on this screen right now ("width" or "contain"), for the menu and icon.
    var autoAs by remember { mutableStateOf("") }   // "" until the frame size is known: the menu says "Auto"
    val playFocus = remember { FocusRequester() }
    val seekFocus = remember { FocusRequester() }
    val remote = remember { PlayerRemote() }
    // TV scrub (PlayerRemote.TvScrub): keys move only the marker; one seek after the key-up.
    val scrub = remember { PlayerRemote.TvScrub() }
    val hold = remember { PlayerRemote.HoldSeek() }
    var scrubTick by remember { mutableIntStateOf(0) }
    fun scrubKey(sign: Int, repeat: Int) {
        // Phone: headset and media keys seek at once, as before (the 700 ms scrub is TV only).
        if (!PlayerRemote.scrubs(isTv)) { vm.seekBy(sign * PlayerRemote.seekStepMs(0)); return }
        scrub.keyDown(PlayerRemote.scrubStep(sign, repeat, hold.step(repeat), vm.durationMs), vm.positionMs, vm.durationMs)
        scrubTick++
    }
    // A new title or episode cancels a pending scrub; a source switch in the same film keeps it.
    val scrubFilm = vm.request?.let { com.chitram.app.player.ThumbBorrow.key(it.type, it.id, it.season, it.episode) }
    SideEffect { if (scrub.bind(scrubFilm)) scrubTick++ }
    fun scrubLost() { scrub.lost()?.let { vm.seekTo(it) }; scrubTick++ }
    LaunchedEffect(scrubTick) {
        val wait = scrub.waitMs(android.os.SystemClock.uptimeMillis()) ?: return@LaunchedEffect
        delay(wait)
        scrub.due(android.os.SystemClock.uptimeMillis())?.let { vm.seekTo(it) }
        scrubTick++
    }
    // A key-up that never comes (window or app lost) ends the scrub with no seek.
    val windowInfo = androidx.compose.ui.platform.LocalWindowInfo.current
    LaunchedEffect(windowInfo) { androidx.compose.runtime.snapshotFlow { windowInfo.isWindowFocused }.collect { if (!it && scrub.active) scrubLost() } }
    DisposableEffect(lifecycle) {
        val obs = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_PAUSE && scrub.active) scrubLost() }
        lifecycle.addObserver(obs)
        onDispose { lifecycle.removeObserver(obs) }
    }
    var seekOnReveal by remember { mutableStateOf(false) }
    val rootFocus = remember { FocusRequester() }
    // TV: each sheet's button, so closing a sheet hands focus back to the button
    // that opened it, not to Play/Pause.
    val menuFocus = remember { Menu.entries.associateWith { FocusRequester() } }
    var returnTo by remember { mutableStateOf<Menu?>(null) }
    // Loading-screen Details panel (LoadingModel rows).
    var details by remember { mutableStateOf(false) }
    // Before the first frame the loading screen owns the screen, also in Playing.
    val loading = vm.phase is PlayerVm.Phase.Resolving || (vm.phase is PlayerVm.Phase.Playing && !vm.framed)
    fun poke() { lastInput = System.currentTimeMillis() }

    // Auto-hide the controls after 4s of no input while playing (5s on TV).
    LaunchedEffect(controls, menu, vm.isPlaying, lastInput, scrubTick) {
        // Never while a scrub is pending: a slow or silent held key must not lose the bar.
        if (controls && menu == null && vm.isPlaying && !scrub.active) {
            delay(PlayerUi.hideMs(isTv))
            controls = false
        }
    }
    LaunchedEffect(controls, menu, vm.phase, vm.framed) {
        if (vm.phase !is PlayerVm.Phase.Playing || !vm.framed) return@LaunchedEffect
        details = false
        if (isTv && controls && menu == null) {
            // A sheet just closed: back to its button. Otherwise (bar shown) Play/Pause.
            val back = returnTo?.let { menuFocus.getValue(it) }
            returnTo = null
            (back ?: if (seekOnReveal) seekFocus else playFocus).focusWhenAttached()
            return@LaunchedEffect
        }
        runCatching { if (controls && menu == null) playFocus.requestFocus() else if (!controls) { seekOnReveal = false; rootFocus.requestFocus() } }
    }
    LaunchedEffect(seekHint, lastInput) { if (seekHint != 0) { delay(600); seekHint = 0 } }

    val back: () -> Unit = {
        android.util.Log.i("Chitram", "[back] menu=$menu provider=$serverProvider details=$details")
        // The first Back hides visible controls, playing or paused (user 2026-12-20).
        when (PlayerRemote.back(details, menu == Menu.Server && serverProvider != null, menu != null,
                vm.nextUp != null, controls, framed = vm.phase is PlayerVm.Phase.Playing && vm.framed, scrubbing = scrub.active)) {
            PlayerRemote.Back.CANCEL_SCRUB -> { scrub.cancel(); scrubTick++ }
            PlayerRemote.Back.CLOSE_DETAILS -> details = false
            PlayerRemote.Back.SERVER_UP -> serverProvider = null
            PlayerRemote.Back.CLOSE_MENU -> menu = null
            PlayerRemote.Back.DISMISS_NEXT -> vm.dismissNext()
            PlayerRemote.Back.HIDE_CONTROLS -> controls = false
            PlayerRemote.Back.EXIT -> onBack()
        }
    }
    // Touch and gesture back. The remote's Back key is handled in the preview
    // handler below: with a button focused, Compose otherwise spends Back on
    // moving focus out of the bar and the viewer has to press it again.
    BackHandler { back() }

    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusRequester(rootFocus)
            .onPreviewKeyEvent { e ->
                if (e.key == Key.Back) {
                    if (e.type == KeyEventType.KeyUp) { poke(); back() }
                    return@onPreviewKeyEvent true
                }
                // TV scrub: the key-up starts the settle timer; OK commits on its own key-up.
                val isScrubKey = e.key == Key.DirectionLeft || e.key == Key.DirectionRight || e.key == Key.MediaRewind || e.key == Key.MediaFastForward
                if (isScrubKey && e.type == KeyEventType.KeyUp && scrub.held) { scrub.keyUp(android.os.SystemClock.uptimeMillis()); scrubTick++ }
                // Not on the next-episode card or a sheet: there OK is theirs (it starts the next episode).
                if ((e.key == Key.DirectionCenter || e.key == Key.Enter || e.key == Key.NumPadEnter) &&
                    PlayerRemote.okTakesScrub(scrub.active, overlay = menu != null || vm.nextUp != null)) {
                    if (e.type == KeyEventType.KeyDown && scrub.okDown()) { poke(); return@onPreviewKeyEvent true }
                    if (e.type == KeyEventType.KeyUp) scrub.okUp()?.let { vm.seekTo(it); scrubTick++; return@onPreviewKeyEvent true }
                }
                val button = when (e.key) {
                    Key.DirectionLeft -> PlayerRemote.Button.LEFT
                    Key.DirectionRight -> PlayerRemote.Button.RIGHT
                    Key.DirectionCenter, Key.Enter -> PlayerRemote.Button.SELECT
                    Key.DirectionUp -> PlayerRemote.Button.UP
                    Key.DirectionDown -> PlayerRemote.Button.DOWN
                    Key.Menu -> PlayerRemote.Button.MENU
                    Key.MediaPlayPause -> PlayerRemote.Button.TOGGLE
                    Key.MediaPlay -> PlayerRemote.Button.PLAY
                    Key.MediaPause -> PlayerRemote.Button.PAUSE
                    Key.MediaFastForward -> PlayerRemote.Button.FORWARD
                    Key.MediaRewind -> PlayerRemote.Button.REWIND
                    else -> PlayerRemote.Button.OTHER
                }
                val decision = remote.handle(button, e.type == KeyEventType.KeyDown, e.nativeKeyEvent.repeatCount,
                    hidden = !controls, playable = vm.phase is PlayerVm.Phase.Playing && vm.framed,
                    overlay = menu != null || vm.nextUp != null)
                if (e.type == KeyEventType.KeyDown) poke()
                when (decision.action) {
                    PlayerRemote.Action.TOGGLE -> vm.togglePlay()
                    PlayerRemote.Action.PLAY -> vm.play()
                    PlayerRemote.Action.PAUSE -> vm.pause()
                    // Hidden-bar Left/Right and RW/FF: the same scrub as the bar, no seek until key-up.
                    PlayerRemote.Action.SEEK_BACK -> scrubKey(-1, e.nativeKeyEvent.repeatCount)
                    PlayerRemote.Action.SEEK_FORWARD -> scrubKey(1, e.nativeKeyEvent.repeatCount)
                    else -> Unit
                }
                if (decision.reveal) {
                    val alreadyVisible = controls
                    seekOnReveal = decision.focus == PlayerRemote.Focus.SEEK
                    controls = true
                    if (isTv && alreadyVisible) {
                        runCatching { (if (seekOnReveal) seekFocus else playFocus).requestFocus() }
                    }
                }
                decision.consumed
            }
            .focusable()
            .then(
                if (isTv) Modifier.clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { poke(); controls = !controls }
                else Modifier.pointerInput(Unit) {
                    // Pinch out fills the screen, pinch in shows the whole picture.
                    awaitEachGesture {
                        awaitFirstDown(requireUnconsumed = false)
                        var zoom = 1f
                        do {
                            val ev = awaitPointerEvent()
                            if (ev.changes.count { it.pressed } >= 2) zoom *= ev.calculateZoom()
                        } while (ev.changes.any { it.pressed })
                        val pick = when { zoom > 1.15f -> VideoFit.Fill; zoom < 0.87f -> VideoFit.Fit; else -> null }
                        if (pick != null && pick != fit) { fit = pick; poke() }
                    }
                }.pointerInput(Unit) {
                    detectTapGestures(
                        onTap = { poke(); if (menu != null) menu = null else controls = !controls },
                        onDoubleTap = { o ->
                            poke()
                            val dir = if (o.x < size.width / 2f) -1 else 1
                            vm.seekBy(dir * 10_000L)
                            seekHint = dir
                        },
                    )
                },
            ),
    ) {
        // Video surface, placed from the REAL picture (player/AutoFit.kt, same
        // maths as web autoFit.js): baked bars found by sampling the surface are
        // taken off before the fit, so Fit shows the largest picture with nothing
        // cut, Fit width spans the width, Fill covers the screen, Stretch fills
        // it. The frame rect may overhang the screen; the box clips it. Every
        // input (screen size, rotation, frame size, bars, fit) recomposes this.
        val vs = vm.videoSize
        val frameW = if (vs.width > 0 && vs.height > 0) vs.width * AutoFit.safePar(vs.pixelWidthHeightRatio).toDouble() else 1920.0
        val frameH = if (vs.width > 0 && vs.height > 0) vs.height.toDouble() else 1080.0
        var surfaceView by remember { mutableStateOf<SurfaceView?>(null) }
        // Seek-preview frames made on the device (FrameGrab.kt): free copies of the main video.
        val appCtx = LocalContext.current.applicationContext
        val lowRam = remember { com.chitram.app.player.ThumbnailFetch.lowRam(appCtx) }
        val totalMem = remember { com.chitram.app.player.PreviewFrames.totalMem(appCtx) }
        val previewFrames = com.chitram.app.player.rememberPreviewFrames(vm, surfaceView, lowRam, isTv, totalMem)
        BoxWithConstraints(Modifier.fillMaxSize().clipToBounds()) {
            val sw = maxWidth.value.toDouble(); val sh = maxHeight.value.toDouble()
            // Sample only when removing bars can change the size here (re-checked on
            // resize, rotation, fit and frame change).
            val sample = vs.width > 0 && AutoFit.shouldSample(AutoFit.modeOf(fit), sw, sh, frameW, frameH)
            val found = rememberBakedBars(vm, surfaceView, sample)
            // Auto is decided ONCE from the real bars and that mode drives the layout,
            // so the picture grows smoothly into full width; deciding from the
            // smoothed bars mid-growth would jump from whole to full width.
            val resolved = AutoFit.resolveFit("auto", sw, sh, frameW, frameH, found)
            val shown = if (vs.width > 0 && vs.height > 0) resolved else ""
            SideEffect { if (autoAs != shown) autoAs = shown }
            val bars = smoothBars(found)
            val mode = AutoFit.resolveFit(AutoFit.modeOf(fit), sw, sh, frameW, frameH, found)
            val lay = AutoFit.fitBox(mode, sw, sh, frameW, frameH, bars)
            AndroidView(
                factory = { ctx -> SurfaceView(ctx).also { vm.player.setVideoSurfaceView(it); surfaceView = it } },
                onRelease = { vm.player.clearVideoSurfaceView(it); surfaceView = null },
                modifier = Modifier.layout { m, c ->
                    val r = lay.raster
                    val p = m.measure(Constraints.fixed(r.w.dp.roundToPx().coerceAtLeast(1), r.h.dp.roundToPx().coerceAtLeast(1)))
                    layout(c.maxWidth, c.maxHeight) { p.place(r.x.dp.roundToPx(), r.y.dp.roundToPx()) }
                },
            )
        }

        if (vm.cues.isNotEmpty()) {
            // HubCloud caption look (CueStyle): size and gap are shares of the player
            // height, no box, a four-shadow edge. Rises above the controls only while
            // they are actually drawn (same condition as Controls below).
            val barUp = controls && (isTv || LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE) &&
                vm.phase is PlayerVm.Phase.Playing && vm.framed && vm.nextUp == null
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val h = maxHeight.value
                val density = LocalDensity.current
                val fontDp = CueStyle.fontDp(h, isTv)
                val controlsDp = if (!barUp) 0f else if (isTv) CueStyle.TV_CONTROLS_DP else CueStyle.PHONE_CONTROLS_DP
                val bottom by animateDpAsState(CueStyle.bottomDp(h, controlsDp).dp, tween(250), label = "cueBottom")
                // Exact share of the height: undo the system font scale that sp would add.
                val base = TextStyle(
                    color = CueStyle.COLOR, fontSize = (fontDp / density.fontScale).sp, fontWeight = FontWeight.Medium,
                    lineHeight = (fontDp * CueStyle.LINE_HEIGHT / density.fontScale).sp, letterSpacing = 0.005.em, textAlign = TextAlign.Center,
                )
                val edge = with(density) { CueStyle.edge(fontDp.dp.toPx(), 1.dp.toPx()) }
                Box(Modifier.align(Alignment.BottomCenter).padding(bottom = bottom, start = maxWidth * 0.06f, end = maxWidth * 0.06f).fillMaxWidth(0.8f)) {
                    // One pass per shadow, then the plain fill on top so no shadow darkens a glyph.
                    // Only the fill is in the semantics tree, so a screen reader reads the cue once.
                    edge.forEach { sh -> BasicText(vm.cues, style = base.copy(shadow = sh), modifier = Modifier.fillMaxWidth().clearAndSetSemantics {}) }
                    BasicText(vm.cues, style = base, modifier = Modifier.fillMaxWidth())
                }
            }
        }

        if (loading || vm.phase is PlayerVm.Phase.Failed) {
            LoadingScreen(now, vm, isTv, details, onDetails = { details = it }, onChooseServer = { details = false; serverProvider = null; menu = Menu.Server }, onBack = onBack)
        } else {
            val note = vm.notice
            if (vm.buffering || note.isNotEmpty()) {
                val count = vm.sources.size
                CenterNote(note, sub = if (note.isNotEmpty() && count > 1 && !vm.offline) "${vm.attempts.size.coerceAtLeast(1)} of $count tried" else "")
            }
        }

        if (seekHint != 0) {
            Box(Modifier.fillMaxSize(), contentAlignment = if (seekHint < 0) Alignment.CenterStart else Alignment.CenterEnd) {
                Box(Modifier.padding(horizontal = 72.dp).size(72.dp).background(Color.Black.copy(alpha = 0.45f), Tok.pill), contentAlignment = Alignment.Center) {
                    Glyph(if (seekHint < 0) Glyphs.seekBack else Glyphs.seekFwd, contentDescription = null, tint = Color.White, size = 36.dp, numeral = "10")
                }
            }
        }

        // A phone can still be portrait for a few frames before the forced landscape lands.
        // The control row cannot fit that width, so wait for landscape before drawing it.
        val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
        if (controls && (isTv || landscape) && vm.phase is PlayerVm.Phase.Playing && vm.framed && vm.nextUp == null) {
            Controls(vm, now, isTv, playFocus, seekFocus, menuFocus, fit, onFit = { fit = fit.next(); poke() }, autoAs = autoAs, onMenu = { menu = it; returnTo = it; serverProvider = null; poke() }, onBack = onBack, poke = ::poke,
                onAnchor = { k, r -> if (menuAnchors[k] != r) menuAnchors[k] = r }, thumbs = thumbTrack,
                seek = SeekInput(scrubTick.let { scrub.target }, ::scrubKey, ::scrubLost, previewFrames))
        }

        vm.nextUp?.let { next -> NextUpCard(next, isTv, onPlay = { vm.start(next) }, onDismiss = { vm.dismissNext(); controls = true }) }

        // Live countdown and auto-hiding result line on the "Refresh sources" row.
        var refreshTick by remember { mutableLongStateOf(System.currentTimeMillis()) }
        LaunchedEffect(menu == Menu.Server) { while (menu == Menu.Server) { refreshTick = System.currentTimeMillis(); delay(500) } }
        menu?.let { m ->
            // Servers rows name at most three languages, then "+N" (PlayerVm.serverItems,
            // LanguageSummary); MenuItem.a11y gives TalkBack every language.
            val items = when (m) {
                Menu.Server -> vm.serverItems(serverProvider, refreshTick)
                Menu.Audio -> vm.audioItems()
                Menu.Quality -> vm.qualityItems()
                Menu.Subtitles -> vm.subtitleItems()
                Menu.Picture -> fitItems(fit, autoAs)
            }
            // 1.2.67: every provider the device can resolve has a Check row with the real reason.
            val checkName = if (m == Menu.Server) serverProvider?.let { com.chitram.app.resolve.OnDeviceResolver.nameFor(it) } else null
            val shown = if (checkName != null) items + MenuItem("check:$checkName", if (vm.checking == checkName) "Checking sources…" else "Check for more streams", vm.checkNotes[checkName] ?: "Current playback continues") else items
            MenuPanel(m, shown, isTv, anchor = if (vm.phase is PlayerVm.Phase.Playing) menuAnchors[m] else null, titleOverride = if (m == Menu.Server) serverProvider else null,
                onUp = if (m == Menu.Server && serverProvider != null) ({ serverProvider = null }) else null,
                onClose = { menu = null }, onPick = { key ->
                    when (menuTap(shown.firstOrNull { it.key == key })) {
                        MenuTap.Drill -> {
                            serverProvider = key.removePrefix("group:")
                            if (serverProvider.equals("netmirror", true) && vm.serverItems(serverProvider).isEmpty()) vm.checkNetmirror()
                        }
                        MenuTap.Check -> vm.checkProvider(key.removePrefix("check:"))
                        // Stays in the list; focus stays on the row (same key) through refreshing and cooldown.
                        MenuTap.Refresh -> { vm.refreshSources(); refreshTick = System.currentTimeMillis() }
                        // TV picture fit: apply and stay in the sheet. Row keys do not change,
                        // so focus stays on the picked row (never falls to Play/Pause).
                        MenuTap.Fit -> VideoFit.parse(key.removePrefix(FIT_KEY))?.let { fit = it }
                        // A2: the selected row is already playing; just close.
                        MenuTap.Close -> menu = null
                        // TV, sheet opened from the bar: apply and stay in the sheet; focus
                        // follows the new selection (MenuPanel). Re-tap closes (A2 above).
                        // Phones, and a server picked on the loading screen, close as before.
                        MenuTap.Choose -> { vm.choose(key); if (!(isTv && vm.phase is PlayerVm.Phase.Playing && vm.framed)) menu = null }
                    }
                    poke()
                })
        }
    }
}

private fun subtitleFor(r: PlayRequest): String? =
    if (r.type == "tv" && r.season > 0) "S${r.season} E${r.episode}" + (r.epTitle?.let { " · $it" } ?: "") else null

/** Backdrop, dimmed. No blur: the Fire TV stick pays for every blur pass. */
@Composable
private fun DimArt(r: PlayRequest) {
    if (r.backdrop == null) return
    Box(Modifier.fillMaxSize()) {
        Art(r.backdrop, "w780", Modifier.fillMaxSize().alpha(0.35f))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.5f), Color.Black.copy(alpha = 0.85f)))))
    }
}

@Composable
private fun BackChip(isTv: Boolean, onBack: () -> Unit, modifier: Modifier = Modifier) {
    PillButton("Back", modifier = modifier, icon = Glyphs.back, onClick = onBack)
}

/**
 * The loading-screen buttons, in the order [LoadingScreen] shows them. When this set
 * changes, a button may have gone while it held TV focus (review-2 finding 6).
 */
internal fun loadingButtons(v: LoadingModel.View, isTv: Boolean): List<String> {
    val failed = v.phase == LoadingModel.Phase.FAILED
    return buildList {
        if (failed) { add(LoadingModel.Copy.TRY_AGAIN); if (v.showPickSource) add(LoadingModel.Copy.PICK_SOURCE); add("Back") } else if (isTv) add("Back")
        if (v.showChooser) add("Choose a server")
        if (v.showTryAgain && !failed) add("Try again")
        add("Details")
    }
}

/**
 * Loading screen and end card, driven by LoadingModel (loading-ux spec, same
 * copy as the web). Back and Details from 0s. No Try again while anything is
 * loading. TV focus starts on Details and never jumps when a button appears.
 */
@Composable
private fun LoadingScreen(r: PlayRequest, vm: PlayerVm, isTv: Boolean, details: Boolean, onDetails: (Boolean) -> Unit, onChooseServer: () -> Unit, onBack: () -> Unit) {
    var tick by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { tick = System.currentTimeMillis(); delay(500) } }
    val v = vm.loadingView(tick)
    val failed = v.phase == LoadingModel.Phase.FAILED
    val detailsFocus = remember { FocusRequester() }
    val retryFocus = remember { FocusRequester() }
    var focusRow by remember { mutableStateOf<String?>(null) }
    // Initial TV focus: Details while loading; Refresh sources on the failure card (LoadingModel.tvFocus).
    // Also when a button goes (SERVICE_DOWN's Try again once the probe passes or rows land):
    // focus on a vanished button would be lost.
    val buttons = loadingButtons(v, isTv)
    var shown by remember { mutableStateOf<Pair<Boolean, List<String>>?>(null) }
    LaunchedEffect(failed, buttons) {
        val before = shown
        shown = failed to buttons
        // First show, the end card coming or going, or a button gone: never only because one appeared.
        val refocus = before == null || before.first != failed || (before.second - buttons.toSet()).isNotEmpty()
        if (isTv && refocus) runCatching { if (LoadingModel.tvFocus(v) == LoadingModel.Focus.REFRESH) retryFocus.requestFocus() else detailsFocus.requestFocus() }
    }
    var wasOpen by remember { mutableStateOf(false) }
    LaunchedEffect(details) {
        if (isTv && wasOpen && !details) runCatching { detailsFocus.requestFocus() }
        wasOpen = details
    }
    Box(Modifier.fillMaxSize()) {
        DimArt(r)
        Row(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxHeight()) {
                if (!isTv) BackChip(false, onBack, Modifier.padding(16.dp))
                Column(Modifier.align(Alignment.Center).padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    if (failed) BasicText("!", style = TextStyle(color = Tok.text, fontSize = 30.sp, fontWeight = FontWeight.SemiBold), modifier = Modifier.clearAndSetSemantics { })
                    else RenderThreadSpinner(PlayerUi.Loader.size(isTv), Modifier.clearAndSetSemantics { })
                    val nameSize = if (isTv) 26.sp else 20.sp
                    PlayerLogo(r.logo, nameSize, bar = false, modifier = Modifier.padding(top = 20.dp)) {
                        BasicText(r.title, style = TextStyle(color = Tok.text, fontSize = nameSize, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    subtitleFor(r)?.let { BasicText(it, style = TextStyle(color = Tok.textMuted, fontSize = 14.sp), modifier = Modifier.padding(top = 4.dp)) }
                    // Only the headline is a live region: TalkBack hears a phase change, not a tick.
                    BasicText(
                        v.headline,
                        style = TextStyle(color = Tok.text, fontSize = if (isTv) 19.sp else 16.sp, textAlign = TextAlign.Center),
                        modifier = Modifier.padding(top = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    if (v.detail.isNotEmpty()) {
                        val ticking = v.phase == LoadingModel.Phase.FINDING
                        BasicText(
                            v.detail,
                            style = TextStyle(color = Tok.textMuted, fontSize = 14.sp, textAlign = TextAlign.Center),
                            modifier = Modifier.padding(top = 4.dp).then(if (ticking) Modifier.clearAndSetSemantics { } else Modifier),
                        )
                    }
                    Row(Modifier.padding(top = 20.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        // End card (owner 2026-11-24): Try again (TV focus; a full re-resolve, no
                        // cooldown), Pick a source when rows were tried, then Back.
                        if (failed) {
                            PillButton(LoadingModel.Copy.TRY_AGAIN, primary = true, icon = Glyphs.restart, modifier = Modifier.focusRequester(retryFocus), onClick = { vm.retry() })
                            if (v.showPickSource) PillButton(LoadingModel.Copy.PICK_SOURCE, icon = Glyphs.server) { onChooseServer() }
                            PillButton("Back", icon = Glyphs.back, onClick = onBack)
                        } else if (isTv) PillButton("Back", icon = Glyphs.back, onClick = onBack)
                        if (v.showChooser) PillButton("Choose a server", icon = Glyphs.server) {
                            onChooseServer()
                        }
                        if (v.showTryAgain && !failed) PillButton("Try again", icon = Glyphs.restart, modifier = Modifier.focusRequester(retryFocus), onClick = { vm.retry() })
                        PillButton(
                            "Details",
                            modifier = Modifier.focusRequester(detailsFocus).semantics { stateDescription = if (details) "Expanded" else "Collapsed" },
                            trailingIcon = if (details) Glyphs.chevronUp else Glyphs.chevronDown,
                        ) { focusRow = null; onDetails(!details) }
                    }
                }
            }
            if (details) LoadingDetails(v, isTv, focusRow, onPick = { onDetails(false); vm.playSource(it) }, onClose = { onDetails(false) })
        }
    }
}

/** Details: one row per source (or per search check), in try order. Rows that can play are focusable. */
@Composable
private fun LoadingDetails(v: LoadingModel.View, isTv: Boolean, focusId: String?, onPick: (String) -> Unit, onClose: () -> Unit) {
    val first = remember { FocusRequester() }
    val target = focusId ?: v.rows.firstOrNull { it.clickable }?.id
    LaunchedEffect(Unit) { if (isTv && target != null) runCatching { first.requestFocus() } }
    // Phones: the panel ends after its last row (same height cap as the player sheets), no empty band below.
    // Plain Box, not BoxWithConstraints: its subcomposed content went stale on the player sheets (dead taps/back).
    val screen = LocalConfiguration.current
    Box(Modifier.fillMaxWidth(0.4f).fillMaxHeight(), contentAlignment = Alignment.Center) {
    val layout = playerMenuLayout(screen.screenWidthDp.toFloat().coerceAtLeast(1f), screen.screenHeightDp.toFloat().coerceAtLeast(1f), isTv)
    Column(
        Modifier.fillMaxWidth()
            .then(if (isTv) Modifier.fillMaxHeight() else Modifier.padding(vertical = layout.inset.dp).heightIn(max = layout.height.dp).clip(Tok.radiusLg))
            .background(PlayerUi.panelBg)
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.End))
            .onPreviewKeyEvent { e ->
                if (e.type == KeyEventType.KeyDown && e.key == Key.DirectionLeft) { onClose(); true } else false
            }
            .padding(vertical = if (isTv) 24.dp else 4.dp),
    ) {
        BasicText("Sources", style = TextStyle(color = Tok.text, fontSize = if (isTv) 20.sp else 14.sp, fontWeight = FontWeight.SemiBold), modifier = Modifier.padding(horizontal = if (isTv) 18.dp else 14.dp, vertical = if (isTv) 6.dp else 8.dp))
        LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = isTv)) {
            items(v.rows, key = { it.id }) { row ->
                val src = remember { MutableInteractionSource() }
                val focused by src.collectIsFocusedAsState()
                val mark = when (row.state) {
                    LoadingModel.RowState.WAITING -> "○"
                    LoadingModel.RowState.CHECKING -> "◌"
                    LoadingModel.RowState.STARTING -> "●"
                    LoadingModel.RowState.PLAYING -> "✓"
                    LoadingModel.RowState.SKIPPED -> "-"
                    LoadingModel.RowState.FAILED -> "✕"
                    LoadingModel.RowState.LEFT -> "○"
                }
                Column(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 2.dp)
                        .then(if (row.id == target) Modifier.focusRequester(first) else Modifier)
                        .then(
                            if (row.clickable) Modifier.controlFocus(focused, Tok.radiusMd, lift = false).clip(Tok.radiusMd)
                                .background(PlayerUi.rowContainer(focused))
                                .clickable(interactionSource = src, indication = null) { onPick(row.id) }
                            else Modifier,
                        )
                        .semantics(mergeDescendants = true) {
                            contentDescription = row.description
                            if (row.clickable) role = Role.Button
                        }
                        .then(if (isTv) Modifier.padding(horizontal = 10.dp, vertical = 7.dp) else Modifier.heightIn(min = 40.dp).padding(horizontal = 10.dp, vertical = 4.dp)),
                    verticalArrangement = Arrangement.Center,
                ) {
                    val ink = PlayerUi.controlContent(focused)
                    // Wraps, never cut: the title carries the language (Rule 1).
                    BasicText("$mark ${row.title}", style = if (isTv) TextStyle(color = ink, fontSize = 17.sp) else TextStyle(color = ink, fontSize = 14.sp, lineHeight = 17.sp, lineHeightStyle = TightLines))
                    BasicText(
                        row.status + if (focused && isTv) " · OK to play" else "",
                        style = if (isTv) TextStyle(color = PlayerUi.rowDetail(focused), fontSize = 14.sp)
                            else TextStyle(color = PlayerUi.rowDetail(focused), fontSize = 12.sp, lineHeight = 14.sp, lineHeightStyle = TightLines),
                        modifier = Modifier.padding(start = 16.dp, top = if (isTv) 1.dp else 0.dp),
                    )
                }
            }
        }
        BasicText(v.footer, style = TextStyle(color = Tok.textMuted, fontSize = 12.sp), modifier = Modifier.padding(horizontal = if (isTv) 18.dp else 14.dp, vertical = if (isTv) 6.dp else 4.dp).clearAndSetSemantics { })
    }
    }
}

/** Phone sheet text: trims the font's extra leading so a row's name and detail sit together. */
private val TightLines = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.Both)

/**
 * The loader ring (PlayerUi.Loader, web .loader-ring). Compose animations tick on the
 * main thread, so a busy main thread (a merge, a parse) froze the old Compose spinner.
 * res/drawable/loader_ring_<size>.xml is an AnimatedVectorDrawable, which API 24+
 * (minSdk 25) animates on the render thread, so it keeps turning while main is busy.
 * It animates only rotation and alpha: a static track, an accent head with a fading
 * tail, and a one-off fade-in.
 */
@Composable
private fun RenderThreadSpinner(size: Dp, modifier: Modifier = Modifier) {
    val res = PlayerUi.Loader.drawable(size) ?: com.chitram.app.R.drawable.loader_ring_44
    AndroidView(
        factory = { ctx -> android.widget.ImageView(ctx).apply {
            importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            val d = ctx.getDrawable(res)
            setImageDrawable(d)
            (d as? android.graphics.drawable.Animatable)?.start()
        } },
        // An ImageView only pauses an endless vector on detach; stop it with the view.
        onRelease = { (it.drawable as? android.graphics.drawable.Animatable)?.stop() },
        modifier = modifier.size(size),
    )
}

/**
 * The film's name in the player: the TMDB title logo when the title has one, else
 * [text] (web components/player/PlayerTitle.jsx). [bar]: the top bar, else the loading
 * screen; the slot is [font] x PlayerUi.Logo.BAR_H / LOAD_H high, so the logo hugs the
 * line it replaces and nothing moves when it lands. No logo, a failed load or a slow
 * one: the text. The text stays composed under the logo (alpha only), so TalkBack still
 * reads the film's name; the image itself has no description. A dark logo is drawn white.
 */
@Composable
private fun PlayerLogo(logo: String?, font: TextUnit, bar: Boolean, modifier: Modifier = Modifier, text: @Composable () -> Unit) {
    // Read once: a logo that arrives later never changes the slot under the user.
    val path = remember { logo }
    val url = com.chitram.app.data.Api.image(path, com.chitram.app.data.Api.LOGO)
    // The bar leaves composition with the controls: a logo seen before shows at once,
    // with no second pixel scan and no text-to-logo fade on every reveal.
    var shown by remember(url) { mutableStateOf(url != null && url in logoDark) }
    var failed by remember(url) { mutableStateOf(false) }
    var dark by remember(url) { mutableStateOf(logoDark[url] == true) }
    // First open: the slot stays quiet for LogoBook.HOLD_MS, so a fast decode never
    // draws the text first (web PlayerTitle is-holding). The text stays composed for TalkBack.
    var holdOver by remember(url) { mutableStateOf(url == null || url in logoDark) }
    androidx.compose.runtime.LaunchedEffect(url) { if (!holdOver) { kotlinx.coroutines.delay(com.chitram.app.data.LogoBook.HOLD_MS); holdOver = true } }
    if (url == null || failed) { Box(modifier) { text() }; return }
    val h = (font.value * if (bar) PlayerUi.Logo.BAR_H else PlayerUi.Logo.LOAD_H).dp
    val w = (font.value * if (bar) PlayerUi.Logo.BAR_W else PlayerUi.Logo.LOAD_W).dp
    val fade by androidx.compose.animation.core.animateFloatAsState(if (shown) 1f else 0f, tween(PlayerUi.Logo.FADE_MS), label = "logo")
    val align = if (bar) Alignment.CenterStart else Alignment.Center
    Box(modifier.then(if (bar) Modifier.fillMaxWidth() else Modifier.widthIn(max = w).fillMaxWidth()).height(h), contentAlignment = align) {
        Box(Modifier.graphicsLayer { alpha = if (holdOver) 1f - fade else 0f }) { text() }
        coil.compose.AsyncImage(
            // allowHardware(false): the pixels are read once to test for a dark logo.
            model = coil.request.ImageRequest.Builder(LocalContext.current).data(url).size(coil.size.Size.ORIGINAL).allowHardware(false).build(),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            alignment = align,
            colorFilter = if (dark) androidx.compose.ui.graphics.ColorFilter.tint(Color.White) else null,
            modifier = Modifier.widthIn(max = w).fillMaxWidth().height(h).graphicsLayer { alpha = fade }.clearAndSetSemantics { },
            onSuccess = { st ->
                if (url !in logoDark) logoDark[url] = runCatching { logoIsDark((st.result.drawable as android.graphics.drawable.BitmapDrawable).bitmap) }.getOrDefault(false)
                dark = logoDark[url] == true
                shown = true
            },
            onError = { failed = true },
        )
    }
}

/** Logo url -> drawn white. Main thread only; one small entry per film played. */
private val logoDark = HashMap<String, Boolean>()

/** Scale to PlayerUi.Logo.SAMPLE_W wide and test the pixels (PlayerUi.Logo.isDark). */
private fun logoIsDark(b: android.graphics.Bitmap): Boolean {
    if (b.width <= 0 || b.height <= 0) return false
    val w = PlayerUi.Logo.SAMPLE_W
    val h = (b.height * w / b.width).coerceAtLeast(1)
    val small = android.graphics.Bitmap.createScaledBitmap(b, w, h, true)
    val px = IntArray(w * h)
    small.getPixels(px, 0, w, 0, 0, w, h)
    if (small !== b) small.recycle()
    return PlayerUi.Logo.isDark(px)
}

@Composable
private fun CenterNote(text: String, sub: String) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.background(Color.Black.copy(alpha = if (text.isEmpty()) 0f else 0.5f), Tok.radiusLg).padding(20.dp)) {
            RenderThreadSpinner(PlayerUi.Loader.bufferSize)
            if (text.isNotEmpty()) BasicText(text, style = TextStyle(color = Tok.text, fontSize = 16.sp), modifier = Modifier.padding(top = 12.dp))
            if (sub.isNotEmpty()) BasicText(sub, style = TextStyle(color = Tok.textMuted, fontSize = 13.sp), modifier = Modifier.padding(top = 4.dp))
        }
    }
}

/**
 * Control layout, after the web desktop player (PlayerControls.jsx) and the
 * MX Player convention:
 * - top: back, title and episode, source chip on the right;
 * - bottom: one seek line with the time on its left and the length on its
 *   right, then a row with play and the 10 s skips on the left and the
 *   secondary actions (next, server, audio, quality, subtitles, fit) on the
 *   right. No centre play: double-tap owns the middle of the picture.
 * Phone and TV share the structure; TV only scales the targets up.
 */
@Composable
private fun Controls(
    vm: PlayerVm, r: PlayRequest, isTv: Boolean, playFocus: FocusRequester, seekFocus: FocusRequester,
    menuFocus: Map<Menu, FocusRequester>,
    fit: VideoFit, onFit: () -> Unit, autoAs: String = "",
    onMenu: (Menu) -> Unit, onBack: () -> Unit, poke: () -> Unit,
    onAnchor: (Menu, Rect) -> Unit = { _, _ -> },
    thumbs: com.chitram.app.player.ThumbnailTrack? = null,
    seek: SeekInput = SeekInput(),
) {
    val m = CtlMetrics.of(isTv)
    fun anchor(k: Menu) = Modifier.onGloballyPositioned { onAnchor(k, it.boundsInRoot()) }.focusRequester(menuFocus.getValue(k))
    val next = vm.nextEpisode
    // Buttons carry their own padding round the glyph, so the row starts that
    // much further out: glyph edges then line up with the time text.
    val inset = m.side - (m.target - m.glyph) / 2
    // Full screen, same bounds as the video. No display-cutout padding: in
    // landscape a phone's camera cutout sits on one short edge, so that inset
    // pushed every control in from that side only (about 48dp on a Pixel 6,
    // more on OnePlus) while the other side kept 20dp. The punch hole sits at
    // mid-height, clear of the top and bottom rows.
    Box(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.7f), Color.Transparent)))
                .padding(start = if (isTv) m.side else inset, end = m.side, top = if (isTv) 24.dp else 6.dp, bottom = 32.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (!isTv) CtlButton(Glyphs.back, "Back", m, onClick = onBack)
            Column(Modifier.weight(1f).padding(start = if (isTv) 0.dp else 4.dp, end = 12.dp)) {
                PlayerLogo(r.logo, m.title, bar = true) {
                    BasicText(r.title, style = TextStyle(color = Tok.text, fontSize = m.title, fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                subtitleFor(r)?.let { BasicText(it, style = TextStyle(color = Tok.textSecondary, fontSize = m.small), maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
            vm.current?.let { s ->
                // The language actually playing, not the source's first listed one.
                val lang = vm.audioLabel()
                // The server's own name ("VidBolt"), as the Server sheet shows it, never the provider id.
                BasicText(listOfNotNull(com.chitram.app.data.ProviderFamilies.label(s) ?: s.provider, lang).joinToString(" · "), style = TextStyle(color = PlayerUi.fgRest, fontSize = m.small),
                    maxLines = 1, modifier = Modifier.background(Color.Black.copy(alpha = 0.45f), Tok.pill).padding(horizontal = 12.dp, vertical = 5.dp))
            }
            // Cast to TV through Web Video Caster. Phone only: the TV layout has no use for it.
            if (!isTv && vm.current != null) {
                val ctx = LocalContext.current
                val castScope = rememberCoroutineScope()
                Spacer(Modifier.width(8.dp))
                CtlButton(Glyphs.cast, "Cast to TV", m) {
                    castScope.launch {
                        val spec = vm.castSpec() ?: return@launch
                        when (WvcCast.open(ctx, spec)) {
                            is WvcCast.Launch.Wvc -> spec.hint?.let { Toast.makeText(ctx, it, Toast.LENGTH_LONG).show() }
                            is WvcCast.Launch.Store -> Toast.makeText(ctx, "Install Web Video Caster to cast to your TV", Toast.LENGTH_LONG).show()
                            null -> Toast.makeText(ctx, "Could not open Web Video Caster", Toast.LENGTH_LONG).show()
                        }
                    }
                }
            }
        }

        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.4f), Color.Black.copy(alpha = 0.78f))))
                .padding(top = 24.dp, bottom = if (isTv) 20.dp else 6.dp),
        ) {
            // Time | seek line | length. Tap the length for time remaining.
            var remaining by remember { mutableStateOf(false) }
            Row(Modifier.fillMaxWidth().padding(horizontal = m.side), verticalAlignment = Alignment.CenterVertically) {
                val tw = Modifier.width(m.timeWidth)
                BasicText(fmtTime(vm.positionMs), style = TextStyle(color = Tok.text, fontSize = m.time, fontWeight = FontWeight.Medium), modifier = tw)
                Box(Modifier.weight(1f).padding(horizontal = 12.dp)) { SeekBar(vm, isTv, seekFocus, poke, thumbs, seek) }
                BasicText(
                    when { vm.durationMs <= 0 -> "--:--"; remaining -> "-" + fmtTime(vm.durationMs - vm.positionMs); else -> fmtTime(vm.durationMs) },
                    style = TextStyle(color = Tok.text, fontSize = m.time, fontWeight = FontWeight.Medium, textAlign = TextAlign.End),
                    modifier = tw.then(if (isTv) Modifier else Modifier.clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { remaining = !remaining; poke() }),
                )
            }
            BoxWithConstraints(Modifier.fillMaxWidth().padding(start = inset, end = inset, top = if (isTv) 4.dp else 0.dp)) {
                // Labels only where all of them fit at full size; icons always do.
                // Need: about 840dp on TV and 700dp on a phone. The Next episode pill
                // adds about 100dp; on TV the Picture label and some gap make room for it.
                val labels = maxWidth >= if (isTv) (if (next != null) 870.dp else 850.dp) else (if (next != null) 800.dp else 700.dp)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (isTv && next != null) 8.dp else m.gap)) {
                    CtlButton(if (vm.isPlaying) Glyphs.pause else Glyphs.play, if (vm.isPlaying) "Pause" else "Play", m, primary = true,
                        modifier = Modifier.focusRequester(playFocus)) { vm.togglePlay(); poke() }
                    CtlButton(Glyphs.seekBack, "Back 10 seconds", m, numeral = "10") { vm.seekBy(-10_000); poke() }
                    CtlButton(Glyphs.seekFwd, "Forward 10 seconds", m, numeral = "10") { vm.seekBy(10_000); poke() }
                    Spacer(Modifier.weight(1f))
                    if (next != null) CtlButton(Glyphs.next, "Next episode", m, label = "Next") { vm.start(next) }
                    CtlButton(Glyphs.server, "Server", m, modifier = anchor(Menu.Server), label = if (labels) "Server" else null) { onMenu(Menu.Server) }
                    CtlButton(Glyphs.audio, "Audio", m, modifier = anchor(Menu.Audio), label = if (labels) "Audio" else null) { onMenu(Menu.Audio) }
                    CtlButton(Glyphs.quality, "Quality", m, modifier = anchor(Menu.Quality), label = if (labels) "Quality" else null) { onMenu(Menu.Quality) }
                    CtlButton(Glyphs.subtitles, "Subtitles", m, modifier = anchor(Menu.Subtitles), label = if (labels) "Subtitles" else null) { onMenu(Menu.Subtitles) }
                    // Picture fit. Phone: one press cycles the modes and the label names the current one.
                    // TV: a list, as on web TV. It sat below the quality rows, off screen, and a stored
                    // Fill cuts the sides of a wide film (owner, 2026-12-25; it was removed in 1.1.3).
                    // The Next pill takes the room of this label, so then it is an icon.
                    val fitGlyph = when (fit) { VideoFit.Auto -> if (autoAs == "width") Glyphs.fitCover else Glyphs.fitContain; VideoFit.Fit -> Glyphs.fitContain; VideoFit.Fill, VideoFit.FitWidth -> Glyphs.fitCover; VideoFit.Stretch -> Glyphs.fitFill }
                    val fitText = fitName(fit, autoAs)
                    if (isTv) CtlButton(fitGlyph, "Picture: $fitText", m, modifier = anchor(Menu.Picture), label = if (labels && next == null) "Picture" else null) { onMenu(Menu.Picture) }
                    else CtlButton(fitGlyph, "Picture: $fitText", m, label = fitText, onClick = onFit)
                }
            }
        }
    }
}

/**
 * Bar sizes per form factor. Slim on purpose (owner, 2026-12-25: "bulky"): the focus
 * highlight is as high as the target. Phone keeps 44dp, --player-hit-touch. PlayerUiTest.
 */
internal class CtlMetrics(
    val side: Dp, val target: Dp, val primary: Dp, val glyph: Dp, val primaryGlyph: Dp, val gap: Dp,
    val title: TextUnit, val small: TextUnit, val time: TextUnit, val label: TextUnit, val timeWidth: Dp,
) {
    companion object {
        private val phone = CtlMetrics(20.dp, 44.dp, 44.dp, 20.dp, 24.dp, 4.dp, 17.sp, 13.sp, 13.sp, 13.sp, 58.dp)
        private val tv = CtlMetrics(48.dp, 40.dp, 40.dp, 20.dp, 22.dp, 10.dp, 24.sp, 15.sp, 15.sp, 15.sp, 76.dp)
        fun of(isTv: Boolean) = if (isTv) tv else phone
    }
}

/**
 * Progress with buffered range and a knob. Touch: tap or drag to seek; the
 * seek happens on release. TV: the line takes focus (Up from the buttons) and
 * Left/Right then seek 10 s. Focus shows as a thicker line and a bigger knob,
 * no outline round the bar.
 *
 * Seek preview (docs/api/thumbnails.md): while a finger drags, or while a TV
 * scrub is pending, the picture for that time sits above the bar with the time
 * under it. TV keys move only the marker (PlayerRemote.TvScrub); the film keeps
 * playing and seeks once, after the key-up. Picture order: a frame made on the
 * device for that bucket, the sprite tile (own or borrowed), the last picture
 * shown, a dark placeholder, the time only.
 */
@Composable
private fun SeekBar(vm: PlayerVm, isTv: Boolean, seekFocus: FocusRequester, poke: () -> Unit,
    thumbs: com.chitram.app.player.ThumbnailTrack? = null, seek: SeekInput = SeekInput()) {
    val dur = vm.durationMs
    var drag by remember { mutableStateOf<Float?>(null) }
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    // Focus leaving the bar mid-scrub (not the first unfocused report) ends it (TvScrub.lost).
    var hadFocus by remember { mutableStateOf(false) }
    LaunchedEffect(focused) { if (focused) hadFocus = true else if (hadFocus) { hadFocus = false; seek.onLost() } }
    val target = if (isTv && dur > 0) seek.target else -1L
    // The real progress keeps moving underneath; the knob follows the held target.
    val frac = if (dur > 0) (vm.positionMs.toFloat() / dur).coerceIn(0f, 1f) else 0f
    val knobFrac = drag ?: if (target >= 0) (target.toFloat() / dur).coerceIn(0f, 1f) else frac
    val buf = if (dur > 0) (vm.bufferedMs.toFloat() / dur).coerceIn(0f, 1f) else 0f
    BoxWithConstraints(
        Modifier.fillMaxWidth().height(if (isTv) 28.dp else 32.dp)
            .then(
                if (isTv) Modifier.focusRequester(seekFocus)
                .onPreviewKeyEvent { e ->
                        if (!focused || e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                        when (e.key) {
                            // Held: the marker step grows with hold time (PlayerRemote.seekStepMs).
                            Key.DirectionLeft -> { seek.onKey(-1, e.nativeKeyEvent.repeatCount); poke(); true }
                            Key.DirectionRight -> { seek.onKey(1, e.nativeKeyEvent.repeatCount); poke(); true }
                            else -> false
                        }
                    }
                    .focusable(interactionSource = src)
                else if (dur <= 0) Modifier
                else Modifier
                    .pointerInput(dur) {
                        detectTapGestures { o -> poke(); vm.seekTo((o.x / size.width * dur).toLong()) }
                    }
                    .pointerInput(dur) {
                        detectHorizontalDragGestures(
                            onDragStart = { o -> drag = (o.x / size.width).coerceIn(0f, 1f); poke() },
                            onHorizontalDrag = { ch, _ -> drag = (ch.position.x / size.width).coerceIn(0f, 1f); poke() },
                            onDragEnd = { drag?.let { vm.seekTo((it * dur).toLong()) }; drag = null },
                            onDragCancel = { drag = null },
                        )
                    },
            ),
        contentAlignment = Alignment.CenterStart,
    ) {
        val w = maxWidth
        val active = drag != null || focused
        // Web .pctl-track: a thin white line on a faint track, buffered in between.
        val line = when { focused -> 8.dp; isTv -> 5.dp; drag != null -> 5.dp; else -> 3.dp }
        Box(Modifier.fillMaxWidth().height(line).clip(Tok.pill).background(Color.White.copy(alpha = 0.2f))) {
            Box(Modifier.fillMaxHeight().fillMaxWidth(buf).background(Color.White.copy(alpha = 0.34f)))
            Box(Modifier.fillMaxHeight().fillMaxWidth(frac).background(Color.White))
        }
        val knob = when { focused -> 26.dp; active -> 18.dp; isTv -> 16.dp; else -> 14.dp }
        Box(Modifier.offset(x = (w - knob) * knobFrac).size(knob).shadow(3.dp, Tok.pill).background(Color.White, Tok.pill))
        val previewMs = when { dur <= 0 -> -1L; drag != null -> (drag!! * dur).toLong(); target >= 0 -> target; else -> -1L }
        PreviewGrab(vm, seek.frames, previewMs, drag != null)
        if (previewMs >= 0) SeekPreview(thumbs, seek.frames, previewMs, (previewMs.toFloat() / dur).coerceIn(0f, 1f), w, isTv, barHalf = if (isTv) 14.dp else 16.dp)
    }
}

/** TV scrub state and device frames for the seek bar; PlayerScreen owns them. */
internal class SeekInput(
    val target: Long = -1L,
    val onKey: (sign: Int, repeat: Int) -> Unit = { _, _ -> },
    val onLost: () -> Unit = {},
    val frames: com.chitram.app.player.PreviewFrames? = null,
)

/**
 * Asks the second decoder (FrameGrab.kt) for the frame of the previewed bucket:
 * only for a direct row (SeekPreviewRules.grabbable), not on a low-RAM device,
 * after the first frame, with room in the main buffer. Drag waits for a 120 ms
 * rest; a TV step asks at once. A newer bucket cancels the older request. The
 * decoder lives while the bar is up and is released on hide, source switch and exit.
 */
@Composable
private fun PreviewGrab(vm: PlayerVm, frames: com.chitram.app.player.PreviewFrames?, previewMs: Long, drag: Boolean) {
    val ctx = LocalContext.current.applicationContext
    val row = vm.current
    val rowKey = row?.let { com.chitram.app.player.DirectRoute.key(it) + "|" + it.url }
    val grabber = remember(rowKey) { arrayOfNulls<com.chitram.app.player.FrameGrabber>(1) }
    val lastStart = remember(rowKey) { longArrayOf(-1L) }
    fun drop() { grabber[0]?.release(); grabber[0] = null }
    DisposableEffect(rowKey) { onDispose { drop() } }
    // Released before a main source or quality switch and on a main error (PlayerVm.stopPreviews).
    DisposableEffect(rowKey) {
        val stop: () -> Unit = { drop() }
        vm.addPreviewStop(stop)
        onDispose { vm.removePreviewStop(stop) }
    }
    // Released when the app goes to the background.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, rowKey) {
        val obs = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_PAUSE || e == Lifecycle.Event.ON_STOP) drop() }
        lifecycle.addObserver(obs)
        onDispose { lifecycle.removeObserver(obs) }
    }
    val f = frames ?: return
    if (row == null || !com.chitram.app.player.SeekPreviewRules.grabbable(row) || !f.secondDecoder) return
    // Room in the main buffer, re-checked twice a second: the decoder's loads stop when it is lost.
    LaunchedEffect(rowKey) {
        while (true) {
            grabber[0]?.room = com.chitram.app.player.SeekPreviewRules.mainHasRoom(vm.framed, vm.buffering, vm.positionMs, vm.bufferedMs, vm.durationMs)
            delay(500)
        }
    }
    val bucket = if (previewMs >= 0) f.bucketOf(previewMs) else -1L
    LaunchedEffect(rowKey, bucket) {
        if (bucket < 0 || f.has(bucket)) return@LaunchedEffect
        // Drag rests 120 ms; a held key starts at most one grab per 500 ms. A newer bucket cancels this one.
        delay(com.chitram.app.player.SeekPreviewRules.grabWaitMs(drag, android.os.SystemClock.uptimeMillis(), lastStart[0]))
        if (!com.chitram.app.player.SeekPreviewRules.mainHasRoom(vm.framed, vm.buffering, vm.positionMs, vm.bufferedMs, vm.durationMs)) return@LaunchedEffect
        val g = grabber[0] ?: runCatching {
            com.chitram.app.player.FrameGrabber(ctx, vm.previewSourceFor(row), com.chitram.app.player.SeekPreviewRules.frameWidthPx(f.lowRam))
        }.getOrNull()?.also { grabber[0] = it } ?: return@LaunchedEffect
        if (g.dead) return@LaunchedEffect
        lastStart[0] = android.os.SystemClock.uptimeMillis()
        g.grab(bucket)?.let { f.put(bucket, it) }
    }
}

/** The picture and time above the seek bar at [frac] of width [w], kept inside the bar. */
@Composable
private fun SeekPreview(track: com.chitram.app.player.ThumbnailTrack?, frames: com.chitram.app.player.PreviewFrames?,
    ms: Long, frac: Float, w: Dp, isTv: Boolean, barHalf: Dp) {
    val cue = track?.let { com.chitram.app.player.ThumbVtt.cueAt(it.cues, ms) }
    // Scrub direction, so the tile ahead decodes first.
    var lastMs by remember { mutableLongStateOf(ms) }
    val dir = if (ms >= lastMs) 1 else -1
    SideEffect { lastMs = ms }
    var tile by remember(track) { mutableStateOf<Pair<com.chitram.app.player.ThumbVtt.Cue, android.graphics.Bitmap>?>(null) }
    LaunchedEffect(cue, track?.spritesReady) {
        if (cue == null || track == null) return@LaunchedEffect
        track.tile(cue)?.let { tile = cue to it }
        track.prefetch(cue, dir)
    }
    val frame = frames?.let { it.version; it.frameAt(ms) }
    val fresh = com.chitram.app.player.SeekPreviewRules.pick(frame, tile?.takeIf { it.first == cue }?.second)
    // The last picture stays until the new one is decoded: no flicker, no box jump.
    var shown by remember(track, frames) { mutableStateOf<android.graphics.Bitmap?>(null) }
    val pic = com.chitram.app.player.SeekPreviewRules.nextShown(shown, fresh)
    SideEffect { if (fresh != null && fresh !== shown) shown = fresh }
    // The box is sized before any tile decodes: the first tile's own aspect from xywh
    // (140 dp wide on a phone, 240 on TV) once a sprite is on disk, else the video's aspect
    // once a device frame exists. A sprite can take over 60 s direct (COVERAGE 3 of 10), so
    // until one lands the time (or a device frame) shows, never an empty box.
    val spriteOnDisk = (track?.spritesReady ?: 0) > 0
    val box = com.chitram.app.player.ThumbVtt.previewDp(track?.firstTile?.takeIf { spriteOnDisk }, isTv)
        ?: com.chitram.app.player.SeekPreviewRules.boxDp(null, frames?.aspect ?: 0f, (frames?.let { it.version; it.count } ?: 0) > 0, isTv)
    val hasBox = box != null
    val boxW = box?.first?.dp ?: 0.dp
    val boxH = box?.second?.dp ?: 0.dp
    val label = if (isTv) 30.dp else 24.dp
    val total = if (hasBox) boxH + 4.dp + label else label
    val width = if (hasBox) boxW else 72.dp
    val x = (w * frac - width / 2).coerceIn(0.dp, maxOf(0.dp, w - width))
    Column(
        // requiredHeight: the bar's Box caps children at 28/32 dp, which squeezed the
        // tile to 140x32 (4.4:1). Overflowing content is centred, as the offset assumes.
        Modifier.offset(x = x, y = -(total / 2 + barHalf + 6.dp)).width(width).requiredHeight(total).zIndex(2f),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (hasBox) {
            val shape = RoundedCornerShape(4.dp)
            val boxMod = Modifier.size(boxW, boxH).clip(shape).border(1.dp, Color.White.copy(alpha = 0.25f), shape)
            if (pic != null) androidx.compose.foundation.Image(
                bitmap = pic.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop, modifier = boxMod,
            ) else Box(boxMod.background(Color.Black.copy(alpha = 0.72f)))
            Spacer(Modifier.height(4.dp))
        }
        BasicText(fmtTime(ms), style = TextStyle(color = Color.White, fontSize = if (isTv) 17.sp else 13.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center),
            modifier = Modifier.height(label).background(Color.Black.copy(alpha = 0.72f), RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 3.dp))
    }
}

/**
 * A player control: a round icon target, or a pill with a label. Focus is the
 * app's one control focus (white fill, dark ink, shadow, lift; see Focus).
 */
@Composable
private fun CtlButton(
    icon: ImageVector, description: String, m: CtlMetrics,
    modifier: Modifier = Modifier, label: String? = null, primary: Boolean = false, numeral: String? = null, onClick: () -> Unit,
) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    // The player style (PlayerUi): nothing at rest, a white fill with dark ink on focus.
    // The play disc stands out by size, not by a brighter fill.
    val bg = PlayerUi.controlContainer(focused)
    val fg = PlayerUi.controlContent(focused)
    val h = if (primary) m.primary else m.target
    val shape = Tok.pill
    Row(
        modifier
            .height(h)
            .then(if (label == null) Modifier.width(h) else Modifier)
            .controlFocus(focused, shape)
            .clip(shape)
            .background(bg)
            .clickable(interactionSource = src, indication = null, onClick = onClick)
            .padding(horizontal = if (label == null) 0.dp else 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Glyph(icon, contentDescription = description, tint = fg, size = if (primary) m.primaryGlyph else m.glyph, numeral = numeral)
        if (label != null) BasicText(label, style = TextStyle(color = fg, fontSize = m.label, fontWeight = FontWeight.Medium), maxLines = 1, modifier = Modifier.padding(start = 6.dp))
    }
}

/** End-of-episode card with a 10 s autoplay countdown (web overlays.jsx NextUp). */
@Composable
private fun NextUpCard(next: PlayRequest, isTv: Boolean, onPlay: () -> Unit, onDismiss: () -> Unit) {
    var left by remember(next) { mutableIntStateOf(10) }
    val f = remember { FocusRequester() }
    LaunchedEffect(next) { runCatching { f.requestFocus() } }
    LaunchedEffect(next, left) {
        if (left <= 0) { onPlay(); return@LaunchedEffect }
        delay(1000); left--
    }
    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.displayCutout).padding(if (isTv) 48.dp else 24.dp), contentAlignment = Alignment.BottomEnd) {
        Column(Modifier.background(PlayerUi.panelBg, Tok.radiusLg).padding(20.dp)) {
            BasicText("Next episode", style = TextStyle(color = Tok.textMuted, fontSize = 13.sp))
            BasicText(subtitleFor(next) ?: next.title, style = TextStyle(color = Tok.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold), modifier = Modifier.padding(top = 4.dp, bottom = 14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PillButton("Play next · ${left}s", primary = true, icon = Glyphs.play, modifier = Modifier.focusRequester(f), onClick = onPlay)
                PillButton("Not now", onClick = onDismiss)
            }
        }
    }
}

/** Player card and screen buttons (PlayerUi): nothing at rest, a white fill with dark ink on focus. No ring. */
@Composable
fun PillButton(text: String, modifier: Modifier = Modifier, primary: Boolean = false, icon: ImageVector? = null, busy: Boolean = false, trailingIcon: ImageVector? = null, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val bg = PlayerUi.controlContainer(focused)
    val fg = PlayerUi.controlContent(focused)
    Row(
        modifier
            .controlFocus(focused, Tok.pill)
            .clip(Tok.pill)
            .background(bg)
            .clickable(interactionSource = src, indication = null, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (busy) CircularProgressIndicator(color = fg, strokeWidth = 2.dp, modifier = Modifier.size(16.dp).clearAndSetSemantics { })
        else if (icon != null) Icon(icon, contentDescription = null, tint = fg, modifier = Modifier.size(18.dp).padding(end = 2.dp))
        BasicText(text, style = TextStyle(color = fg, fontSize = 15.sp, fontWeight = FontWeight.Medium), modifier = Modifier.padding(start = if (icon != null || busy) 4.dp else 0.dp))
        // Fixed box, centred by the Row: a text glyph (⌃/⌄) rides its own baseline instead.
        if (trailingIcon != null) Box(Modifier.padding(start = 6.dp).size(16.dp), contentAlignment = Alignment.Center) {
            Icon(trailingIcon, contentDescription = null, tint = fg, modifier = Modifier.size(16.dp))
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun MenuPanel(menu: Menu, items: List<MenuItem>, isTv: Boolean, anchor: Rect? = null, titleOverride: String? = null, onUp: (() -> Unit)? = null, onClose: () -> Unit, onPick: (String) -> Unit) {
    val title = titleOverride ?: menu.title
    val icon = when (menu) { Menu.Server -> Glyphs.server; Menu.Audio -> Glyphs.audio; Menu.Quality -> Glyphs.quality; Menu.Subtitles -> Glyphs.subtitles; Menu.Picture -> Glyphs.fitContain }
    val first = remember(title) { FocusRequester() }
    val closeFocus = remember { FocusRequester() }
    var picks by remember(title) { mutableIntStateOf(0) }
    val prioritizeFirst = menu == Menu.Server || menu == Menu.Audio
    val start = menuStartIndex(items, prioritizeFirst, picks)
    val scroll = key(title) { rememberScrollState() }
    val scope = rememberCoroutineScope()
    var scrolledTo by remember(title) { mutableStateOf(false) }
    // TV only: on touch a focused row pulls the list back to it when late rows arrive (dead scroll).
    // No rows (empty level): focus the close button so focus never stays on the control behind the scrim.
    LaunchedEffect(title, items.isEmpty()) { if (isTv) { if (items.isEmpty()) closeFocus.focusWhenAttached() else first.focusWhenAttached() } }
    // TV: a pick keeps the sheet open; when the selection moves, focus the new
    // selected row, so it never falls to the controls behind the scrim.
    val selectedKey = items.firstOrNull { it.selected }?.key
    LaunchedEffect(selectedKey) { if (isTv && picks > 0 && selectedKey != null) first.focusWhenAttached() }
    // Registered last, so the open sheet takes Back before the player does, whatever holds focus.
    BackHandler {
        android.util.Log.i("Chitram", "[back] menupanel up=${onUp != null}")
        (onUp ?: onClose)()
    }
    // Plain Box, not BoxWithConstraints: on device the subcomposed rows kept drawing the old level after a tap
    // or Back changed state (the BackHandler outside saw the new level), so taps and Back looked dead.
    val screen = LocalConfiguration.current
    val screenW = screen.screenWidthDp.toFloat().coerceAtLeast(1f)
    // Phone landscape and TV with a known button: a popover just above that button (YouTube/Netflix style).
    val anchored = menuAnchored(anchor != null, isTv, screenW, screen.screenHeightDp.toFloat())
    val tvMenu = if (anchored && isTv) tvAnchoredMenu(screenW, screen.screenHeightDp.toFloat().coerceAtLeast(1f)) else null
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = if (anchored) 0.2f else 0.4f))
            // The scrim closes on tap but never takes D-pad focus.
            .focusProperties { canFocus = false }
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClose),
        contentAlignment = Alignment.Center,
    ) {
        val layout = playerMenuLayout(screenW, screen.screenHeightDp.toFloat().coerceAtLeast(1f), isTv)
        val shape = if (layout.bottomSheet) RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp) else if (isTv && !anchored) RoundedCornerShape(0.dp) else Tok.radiusLg
        Column(
            // Anchored (phone landscape, TV): just above its button. Otherwise TV keeps its right-edge panel.
            (if (anchored) Modifier.layout { measurable, c ->
                // Centre on the button, keep inside the screen, bottom edge 8dp above the button.
                val margin = (tvMenu?.margin ?: layout.inset).dp.roundToPx()
                val bottom = (anchor!!.top - 8.dp.toPx()).roundToInt()
                val p = measurable.measure(c.copy(minWidth = 0, minHeight = 0, maxHeight = minOf(c.maxHeight, (bottom - margin).coerceAtLeast(0))))
                val x = (anchor.center.x - p.width / 2f).roundToInt().coerceIn(margin, (c.maxWidth - p.width - margin).coerceAtLeast(margin))
                val y = (bottom - p.height).coerceAtLeast(margin)
                layout(c.maxWidth, c.maxHeight) { p.place(x, y) }
            } else Modifier.align(if (layout.bottomSheet) Alignment.BottomCenter else if (isTv) Alignment.CenterEnd else Alignment.Center)
                .padding(layout.inset.dp))
                // Phone side panel sizes to its widest row; TV and the portrait bottom sheet keep fixed widths.
                .then(if (tvMenu != null) Modifier.widthIn(min = tvMenu.minWidth.dp, max = tvMenu.maxWidth.dp).width(IntrinsicSize.Max)
                    else if (isTv || layout.bottomSheet) Modifier.width(layout.width.dp)
                    else Modifier.widthIn(min = 200.dp, max = minOf(360f, screenW - layout.inset * 2).dp).width(IntrinsicSize.Max))
                .heightIn(max = (tvMenu?.maxHeight ?: layout.height).dp)
                .clip(shape).background(PlayerUi.panelBg)
                .focusProperties { canFocus = false }
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { }
                // TV: D-pad focus stays inside the open sheet; the controls behind the scrim are unreachable.
                .then(if (isTv) Modifier.focusProperties { exit = { FocusRequester.Cancel } }.focusGroup() else Modifier)
                .windowInsetsPadding(WindowInsets.displayCutout.only(if (layout.bottomSheet) WindowInsetsSides.Bottom else WindowInsetsSides.End))
                .padding(top = if (isTv && !anchored) 24.dp else 0.dp),
        ) {
            if (layout.bottomSheet) Box(Modifier.fillMaxWidth().padding(top = 6.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.width(36.dp).height(4.dp).clip(Tok.pill).background(Tok.fill3))
            }
            val headIcon = if (isTv) 20.dp else 16.dp
            Row(Modifier.fillMaxWidth().heightIn(min = if (isTv) 44.dp else 40.dp).padding(horizontal = if (isTv) 8.dp else 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onUp != null) {
                    // Back arrow: no box at rest, a round hit target shown only by the
                    // white fill on focus, the chevron on the rows' check column.
                    val pui = PlayerUi.sizes(isTv)
                    val upSource = remember { MutableInteractionSource() }
                    val upFocused by upSource.collectIsFocusedAsState()
                    Box(Modifier.size(pui.backHit).clip(androidx.compose.foundation.shape.CircleShape)
                        .background(PlayerUi.controlContainer(upFocused))
                        .clickable(interactionSource = upSource, indication = null, onClick = onUp)
                        .semantics { contentDescription = "Back to servers" }, contentAlignment = Alignment.Center) {
                        Icon(Glyphs.back, contentDescription = null, tint = PlayerUi.mark(upFocused), modifier = Modifier.size(pui.chevron))
                    }
                }
                Icon(icon, contentDescription = null, tint = Tok.textSecondary, modifier = Modifier.padding(start = 4.dp).size(if (isTv) 18.dp else 16.dp))
                BasicText(title, style = TextStyle(color = Tok.text, fontSize = if (isTv) 20.sp else 14.sp, fontWeight = FontWeight.SemiBold), modifier = Modifier.weight(1f).padding(horizontal = if (isTv) 10.dp else 8.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                val closeSource = remember { MutableInteractionSource() }
                val closeFocused by closeSource.collectIsFocusedAsState()
                // A plain icon, no fill; none on TV, where Back is the remote key
                // (kept for an empty level, so focus has somewhere to land).
                if (!(isTv && items.isNotEmpty())) Box(Modifier.size(if (isTv) 48.dp else 40.dp).focusRequester(closeFocus).controlFocus(closeFocused, Tok.radiusMd)
                    .clip(Tok.radiusMd).background(PlayerUi.controlContainer(closeFocused))
                    .clickable(interactionSource = closeSource, indication = null, onClick = onClose)
                    .semantics { contentDescription = "Close $title" }, contentAlignment = Alignment.Center) {
                    Icon(Glyphs.close, contentDescription = null, tint = PlayerUi.controlContent(closeFocused), modifier = Modifier.size(headIcon))
                }
            }
            if (items.isEmpty()) BasicText("Nothing to choose here.", style = TextStyle(color = Tok.textMuted, fontSize = 14.sp), modifier = Modifier.padding(24.dp))
            // A plain scrolling Column: the phone panel's IntrinsicSize.Max width needs intrinsic measurement, which LazyColumn lacks.
            Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(scroll).padding(horizontal = if (isTv) 6.dp else 4.dp, vertical = if (isTv) 4.dp else 2.dp)) {
                items.forEachIndexed { i, item -> key(item.key) {
                    val src = remember { MutableInteractionSource() }
                    val focused by src.collectIsFocusedAsState()
                    // Audio rows sit under "In this stream" / "Other servers".
                    if (item.group.isNotEmpty() && (i == 0 || items[i - 1].group != item.group)) BasicText(item.group,
                        style = TextStyle(color = Tok.textMuted, fontSize = if (isTv) 13.sp else 11.sp, fontWeight = FontWeight.Medium),
                        modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = if (i == 0) 4.dp else if (isTv) 10.dp else 8.dp, bottom = 2.dp))
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = if (isTv) 2.dp else 0.dp)
                            .then(if (i == start) Modifier.focusRequester(first) else Modifier)
                            // Open with the selected row in view, once; later rows never pull the list back.
                            .then(if (i == start && start > 0 && menuNeedsInitialScroll(prioritizeFirst,picks,scrolledTo)) Modifier.onGloballyPositioned { c ->
                                if (!scrolledTo) { scrolledTo = true; val y = c.positionInParent().y.toInt(); scope.launch { scroll.scrollTo(y) } }
                            } else Modifier)
                            .controlFocus(focused, Tok.radiusMd, lift = false)
                            .clip(Tok.radiusMd)
                            // No fill for the selected row (active server, audio, subtitle):
                            // its check mark and white text mark it.
                            .background(PlayerUi.rowContainer(focused))
                            // Press feedback on touch only; TV keeps the white focus fill.
                            .clickable(interactionSource = src, indication = if (isTv) null else ripple(color = Color.White)) { picks++; onPick(item.key) }
                            .semantics {
                                if (item.key == com.chitram.app.player.REFRESH_KEY) { contentDescription = "${item.label}. ${item.detail}"; role = Role.Button; liveRegion = LiveRegionMode.Polite }
                                else {
                                    stateDescription = if (item.selected) "Selected" else "Not selected"
                                    // "+N" on a Servers row: TalkBack hears every language.
                                    item.a11y.takeIf { it.isNotEmpty() }?.let { contentDescription = "${item.label}. ${item.detail}. $it" }
                                }
                            }
                            .heightIn(min = if (isTv) 44.dp else 40.dp)
                            .padding(horizontal = if (isTv) 12.dp else 10.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(if (isTv) 20.dp else 16.dp), contentAlignment = Alignment.Center) {
                            // "Refresh sources": a small spinner while it runs, the refresh glyph otherwise.
                            if (item.key == com.chitram.app.player.REFRESH_KEY) {
                                if (item.label == com.chitram.app.player.RefreshModel.Copy.RUNNING) CircularProgressIndicator(color = if (focused) PlayerUi.focusFg else Tok.accent, strokeWidth = 2.dp, modifier = Modifier.size(if (isTv) 16.dp else 13.dp).clearAndSetSemantics { })
                                else Icon(Glyphs.restart, contentDescription = null, tint = PlayerUi.controlContent(focused), modifier = Modifier.size(if (isTv) 18.dp else 14.dp))
                            } else if (item.selected) Icon(Glyphs.check, contentDescription = "Selected", tint = PlayerUi.mark(focused), modifier = Modifier.size(if (isTv) 18.dp else 14.dp))
                        }
                        Spacer(Modifier.width(if (isTv) 12.dp else 8.dp))
                        Column(Modifier.weight(1f)) {
                            val labelColor = PlayerUi.rowContent(item.selected, focused, item.dim)
                            val weight = if (item.selected) FontWeight.Medium else FontWeight.Normal
                            BasicText(item.label, style = if (isTv) TextStyle(color = labelColor, fontSize = 17.sp, lineHeight = 21.sp, lineHeightStyle = TightLines, fontWeight = weight)
                                else TextStyle(color = labelColor, fontSize = 14.sp, lineHeight = 17.sp, lineHeightStyle = TightLines, fontWeight = weight), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            val detailColor = PlayerUi.rowDetail(focused)
                            val detailStyle = if (isTv) TextStyle(color = detailColor, fontSize = 13.sp, lineHeight = 16.sp, lineHeightStyle = TightLines)
                                else TextStyle(color = detailColor, fontSize = 12.sp, lineHeight = 14.sp, lineHeightStyle = TightLines)
                            // Server cards (provider rows and the rows inside one): ONE line, never
                            // taller (2026-12-24, user). Only the language names give way, with an
                            // ellipsis; count, quality and tags stay whole. No visible "+N" (user:
                            // "keep it compact slim"). TalkBack still hears every language (a11y
                            // above) and the Audio menu offers all of them.
                            // Web twin: player.css .pmenu-oneline.
                            val oneLine = menu == Menu.Server && (item.key.startsWith("src:") || item.key.startsWith("group:"))
                            if (item.detail.isNotEmpty() && oneLine) {
                                val line = com.chitram.app.player.LanguageSummary.line(item.detail)
                                Row(Modifier.fillMaxWidth().clipToBounds(), verticalAlignment = Alignment.CenterVertically) {
                                    if (line.before.isNotEmpty()) BasicText(line.before, style = detailStyle, maxLines = 1, softWrap = false)
                                    if (line.names.isNotEmpty()) BasicText(line.names, style = detailStyle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                    if (line.after.isNotEmpty()) BasicText(line.after, style = detailStyle, maxLines = 1, softWrap = false)
                                }
                            }
                            else if (item.detail.isNotEmpty()) BasicText(item.detail, style = detailStyle)  // Rule 1: wraps, never cut
                        }
                    }
                } }
            }
        }
    }
}


/**
 * Growing to a crop takes [AutoFit.GROW_MS]; releasing one is instant. With
 * system animations off (the Android reduced-motion setting) it snaps.
 */
@Composable
internal fun smoothBars(target: AutoFit.Bars): AutoFit.Bars {
    val ctx = LocalContext.current
    val motion = remember { android.provider.Settings.Global.getFloat(ctx.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f }
    fun spec(grow: Boolean): androidx.compose.animation.core.AnimationSpec<Float> =
        if (grow && motion) tween(AutoFit.GROW_MS) else androidx.compose.animation.core.snap()
    var last by remember { mutableStateOf(target) }
    val grow = target.top + target.left > last.top + last.left
    SideEffect { last = target }
    val v by androidx.compose.animation.core.animateFloatAsState(target.top.toFloat(), spec(grow), label = "barV")
    val h by androidx.compose.animation.core.animateFloatAsState(target.left.toFloat(), spec(grow), label = "barH")
    return AutoFit.Bars(v.toDouble(), v.toDouble(), h.toDouble(), h.toDouble())
}

/** Sure results per file, kept across plays (bounded, least recently used dropped). */
internal object BarStore {
    private const val PREFS = "chitram_autofit"
    private var memory: AutoFit.BarMemory? = null
    @Synchronized fun get(ctx: android.content.Context): AutoFit.BarMemory =
        memory ?: AutoFit.BarMemory.decode(ctx.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE).getString("bars", null)).also { memory = it }
    fun save(ctx: android.content.Context) {
        val m = memory ?: return
        ctx.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE).edit().putString("bars", m.encode()).apply()
    }
}

/** One file: title (and episode), provider, row; the frame size is added by memoryKey. */
internal fun barFile(vm: PlayerVm): Triple<String, String, String>? {
    val r = vm.request ?: return null
    val s = vm.current ?: return null
    val title = "${r.type}/${r.id}" + if (r.season != 0 || r.episode != 0) "/${r.season}x${r.episode}" else ""
    return Triple(title, s.provider, s.label)
}

/**
 * Baked bars of the playing film, from small PixelCopy samples of the surface
 * (64x64, scaled by the copy itself). The copy calls back on its own thread and
 * the pixels are read on Dispatchers.Default, so the main thread only waits in
 * suspension. CopyGuard makes it fail safe: an error, a throw, a secure surface
 * or a copy over COPY_LIMIT_MS means plain fit and no more copies for this row.
 * Runs only while [sample] (AutoFit.shouldSample) and the film plays.
 */
@Composable
internal fun rememberBakedBars(vm: PlayerVm, surface: SurfaceView?, sample: Boolean): AutoFit.Bars {
    val ctx = LocalContext.current.applicationContext
    var bars by remember { mutableStateOf(AutoFit.NO_BARS) }
    val row = vm.current
    val tracker = remember(row) { AutoFit.BarTracker() }
    // One failure ends sampling for the row (plain fit), even if sampling is re-armed.
    var deadForRow by remember(row) { mutableStateOf(false) }
    LaunchedEffect(row) { bars = AutoFit.NO_BARS }
    LaunchedEffect(surface, row, sample) {
        val sv = surface ?: return@LaunchedEffect
        if (!sample || deadForRow) return@LaunchedEffect
        val guard = AutoFit.CopyGuard()
        val g = AutoFit.GRID
        val thread = HandlerThread("chitram-autofit").apply { start() }
        val handler = Handler(thread.looper)
        val bmp = Bitmap.createBitmap(g, g, Bitmap.Config.ARGB_8888)
        val px = IntArray(g * g)
        var remembered = false; var forgotten = false
        var lastT = -1.0; var lastWall = 0L
        fun key(): String? {
            val f = barFile(vm) ?: return null
            val vz = vm.videoSize
            return if (vz.width > 0) AutoFit.memoryKey(f.first, f.second, f.third, vz.width, vz.height) else null
        }
        // Same file seen before: start from its sure result, checked from the first frame.
        if (tracker.samples == 0 && !tracker.sure && !tracker.vetoed) {
            key()?.let { k -> BarStore.get(ctx).get(k)?.let { (pv, ph) -> tracker.prime(pv, ph); bars = tracker.bars } }
        }
        try {
            while (!guard.dead) {
                delay(if (!tracker.sure && tracker.samples < AutoFit.FAST_SAMPLES) AutoFit.FAST_MS else AutoFit.SLOW_MS)
                if (!vm.player.isPlaying || !vm.framed || vm.videoSize.width <= 0) continue
                // One copy at a time on this surface: the seek-preview frames share the gate.
                if (!com.chitram.app.player.SeekPreviewRules.surfaceGate.tryAcquire(android.os.SystemClock.uptimeMillis())) continue
                if (!guard.start()) { com.chitram.app.player.SeekPreviewRules.surfaceGate.release(); break }
                val t = vm.player.currentPosition / 1000.0
                val t0 = android.os.SystemClock.uptimeMillis()
                // A jump the clock does not explain is a seek: the next vote is a new scene.
                if (lastT >= 0 && abs((t - lastT) - (t0 - lastWall) / 1000.0) > 3.0) tracker.seek()
                lastT = t; lastWall = t0
                val code = withTimeoutOrNull(AutoFit.COPY_LIMIT_MS) {
                    suspendCancellableCoroutine { cont ->
                        try {
                            PixelCopy.request(sv, bmp, { r ->
                                com.chitram.app.player.SeekPreviewRules.surfaceGate.release()
                                if (guard.callback() === AutoFit.CopyGuard.Free) { bmp.recycle(); thread.quitSafely() }
                                else if (cont.isActive) cont.resume(r)
                            }, handler)
                        } catch (e: Exception) {
                            com.chitram.app.player.SeekPreviewRules.surfaceGate.release()
                            guard.fail() // unsupported or invalid surface
                            if (cont.isActive) cont.resume(-1)
                        }
                    }
                }
                if (code == null) { guard.timeout(); break }
                if (!guard.dead && !guard.result(code == PixelCopy.SUCCESS, android.os.SystemClock.uptimeMillis() - t0)) break
                if (guard.dead) break
                val scan = withContext(Dispatchers.Default) {
                    bmp.getPixels(px, 0, g, 0, 0, g, g)
                    AutoFit.scanFrame(AutoFit.lumaFromArgb(px))
                }
                val vz = vm.videoSize
                tracker.push(scan, t, if (vz.height > 0) vz.width * AutoFit.safePar(vz.pixelWidthHeightRatio).toDouble() / vz.height else 16.0 / 9.0)
                val b = tracker.bars
                if (b != bars) bars = b
                key()?.let { k ->
                    if (tracker.vetoed && !forgotten) { forgotten = true; BarStore.get(ctx).drop(k); BarStore.save(ctx) }
                    val (pv, ph) = tracker.proven
                    if (!remembered && (pv > 0 || ph > 0)) { remembered = true; BarStore.get(ctx).put(k, pv to ph); BarStore.save(ctx) }
                }
            }
            if (guard.dead) { deadForRow = true; bars = AutoFit.NO_BARS }
        } finally {
            // A copy still in flight frees the bitmap and the thread from its callback;
            // the delayed quit covers a callback that never comes.
            if (guard.close()) { bmp.recycle(); thread.quitSafely() } else handler.postDelayed({ thread.quitSafely() }, 5_000)
        }
    }
    // Bars count only while they are being checked: with sampling off nothing would release a
    // crop, so bars found in Fill would keep cutting a full-frame scene after going back to Auto.
    return if (sample) bars else AutoFit.NO_BARS
}
