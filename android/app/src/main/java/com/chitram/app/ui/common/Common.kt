package com.chitram.app.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.runtime.staticCompositionLocalOf
import com.chitram.app.ui.tv.TvWeb
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.chitram.app.data.Api
import com.chitram.app.player.PlayRequest

/** Dark tokens from web/app/tokens.css. */
object Tok {
    val bg = Color(0xFF06070C)
    val surface = Color(0xFF141623)
    val surfaceSolid = Color(0xFF11131E)
    val fill1 = Color(0x0FFFFFFF)
    val fill2 = Color(0x1AFFFFFF)
    val fill3 = Color(0x2EFFFFFF)
    val border = Color(0x1FFFFFFF)
    val text = Color(0xFFEEF0FA)
    val textSecondary = Color(0xFFC9CCDB)
    val textMuted = Color(0xFF9497AA)
    val textDim = Color(0xFF6B6E80)
    val accent = Color(0xFF22D3EE) // --color-accent: progress, active tab (not focus)
    val accentFrom = Color(0xFF7C5CFF)
    val danger = Color(0xFFE08B84)
    val radiusMd = RoundedCornerShape(10.dp)
    val radiusLg = RoundedCornerShape(16.dp)
    val pill = RoundedCornerShape(999.dp)
    val scrimBottom = Brush.verticalGradient(listOf(Color.Transparent, bg.copy(alpha = 0.7f), bg))
    val scrimTop = Brush.verticalGradient(listOf(bg.copy(alpha = 0.85f), Color.Transparent))
    val scrimLeft = Brush.horizontalGradient(listOf(bg, bg.copy(alpha = 0.75f), Color.Transparent))
}

/**
 * One focus language for every D-pad / keyboard target, the same as the web
 * (tokens.css, buttons.css, cards.css). No outline, ring or border on focus,
 * anywhere (2026-12-20 user decision):
 * - Pictures (posters, stills, cast photos): lift (pictureScale), a soft dark
 *   drop shadow, full brightness, the title under it turns white.
 * - Controls (buttons, chips, menu rows, player buttons): the [Btn] style.
 *   Rest: translucent white. Focus: white fill, dark ink, lift (controlScale).
 *   No always-filled primary.
 * - Navigation rail: plain icons; open, the focused row gets a soft pill
 *   ([Btn.navFocusBg]) and the active page an accent bar.
 */
object Focus {
    val fill get() = Btn.bgFocus
    val ink get() = Btn.fgFocus
    /** Web --focus-glow on TV: 0 12px 32px black at .55. */
    val shadow = Color.Black.copy(alpha = 0.55f)
    val shadowElevation = 14.dp
    /** Selected but not focused (filter chip, season): the shared selected tint. */
    val selectedFill get() = Btn.selBg

    /** Phone (and any non-TV screen): web tokens.css :root. --btn-scale-focus 1.04 (controls),
     *  --card-scale-focus 1.05 (pictures), --duration-base 180ms, cards.css --lift-ms 200ms. */
    val Phone = FocusSpec(pictureScale = 1.05f, controlScale = 1.04f, pictureMs = 200, controlMs = 180)
    /** TV: web tokens.css [data-tv="true"]. TvWeb holds the CSS figures. */
    val Tv = FocusSpec(pictureScale = TvWeb.CARD_SCALE, controlScale = TvWeb.CONTROL_SCALE, pictureMs = TvWeb.CARD_MS, controlMs = TvWeb.CONTROL_MS)
    fun spec(isTv: Boolean) = if (isTv) Tv else Phone
}

/**
 * The focus lift and motion of one mode. Same values as the web tokens
 * (FocusSpecTest checks them against web/app/tokens.css), so a focused control
 * looks and moves the same on the web, the phone APK and the TV APK. No ring.
 */
data class FocusSpec(
    /** Posters, stills, cast photos (--card-scale-focus). */
    val pictureScale: Float,
    /** Buttons, chips, pills, player buttons (--btn-scale-focus). List rows do not scale. */
    val controlScale: Float,
    val pictureMs: Int,
    val controlMs: Int,
)

/**
 * Buttons: one style (web tokens.css --btn-* / --sel-* / --nav-*, buttons.css).
 * Every button, chip, menu row, player control and picker row. FocusSpecTest
 * keeps these equal to tokens.css.
 */
object Btn {
    /** --btn-bg white .14: rest. */
    val bg = Color.White.copy(alpha = 0.14f)
    /** --btn-bg-hover white .24 (mouse only on web). */
    val bgHover = Color.White.copy(alpha = 0.24f)
    /** --btn-bg-pressed white .08. */
    val bgPressed = Color.White.copy(alpha = 0.08f)
    val fg = Tok.text
    /** --btn-bg-focus white, --btn-fg-focus the page ink. */
    val bgFocus = Color.White
    val bgFocusPressed = Color.White.copy(alpha = 0.82f)
    val fgFocus = Tok.bg
    /** --btn-disabled-opacity. */
    const val disabledAlpha = 0.4f
    /** --sel-bg accent .22, --sel-mark accent; on the white focus fill the mark is dark (--sel-mark-focus). */
    val selBg = Tok.accent.copy(alpha = 0.22f)
    val selFg = Tok.text
    val selMark = Tok.accent
    val selMarkFocus = Tok.bg
    /** --sel-mark-w 40%; --sel-mark-h 2px phone, 3px TV (1.5dp); --sel-mark-inset 4px phone, 6px TV (3dp). */
    const val selMarkWidthFraction = 0.4f
    fun selMarkHeight(isTv: Boolean): Dp = if (isTv) 1.5.dp else 2.dp
    fun selMarkInset(isTv: Boolean): Dp = if (isTv) 3.dp else 4.dp
    /** --nav-focus-bg white .14: the TV open rail's focused row. --nav-active-bar accent, 3px (1.5dp). --nav-dim white .6. */
    val navFocusBg = Color.White.copy(alpha = 0.14f)
    val navActiveBar = Tok.accent
    val navActiveBarWidth = 1.5.dp
    val navDim = Color.White.copy(alpha = 0.6f)

    fun container(focused: Boolean, selected: Boolean = false, pressed: Boolean = false): Color = when {
        focused && pressed -> bgFocusPressed
        focused -> bgFocus
        pressed -> bgPressed
        selected -> selBg
        else -> bg
    }
    fun content(focused: Boolean, selected: Boolean = false): Color = if (focused) fgFocus else if (selected) selFg else fg
    fun mark(focused: Boolean): Color = if (focused) selMarkFocus else selMark
}

/**
 * Primary Play (web --btn-primary-*, buttons.css .btn-play; 2026-12-20 user
 * request, "use gradients"). ONLY Play / Resume / Watch now on the details hero
 * and the home hero; every other control keeps [Btn]. The accent gradient at
 * 120deg (CSS angle), white ink. Focus: lighter stops, the control lift and a
 * soft accent glow. PrimaryPlayTest keeps these equal to tokens.css.
 */
object BtnPrimary {
    /** --rgb-accent-from / --rgb-accent-to: rest (--color-accent-gradient). */
    val from = Tok.accentFrom
    val to = Tok.accent
    /** --rgb-btn-primary-hover-*: mouse hover only on web. */
    val hoverFrom = Color(138, 108, 255)
    val hoverTo = Color(70, 222, 244)
    /** --rgb-btn-primary-focus-*: keyboard / D-pad focus. */
    val focusFrom = Color(149, 123, 255)
    val focusTo = Color(103, 232, 249)
    /** --rgb-btn-primary-pressed-*. */
    val pressedFrom = Color(106, 74, 230)
    val pressedTo = Color(20, 184, 210)
    /** --btn-primary-fg: --color-on-accent. */
    val fg = Color.White
    /** --btn-primary-glow: 0 0 28px accent-from at .6 (blur only, no spread). */
    val glow = Tok.accentFrom.copy(alpha = 0.6f)
    const val GLOW_BLUR_CSS_PX = 28f
    /** CSS gradient angle: 0deg points up, clockwise. */
    const val ANGLE_DEG = 120f

    /** --btn-primary-scale-focus: var(--focus-scale), 1.04 phone, 1.08 TV. */
    fun scale(isTv: Boolean): Float = Focus.spec(isTv).controlScale

    /** Web order: focus beats hover; focused and pressed is the rest pair (:focus:active). */
    fun stops(focused: Boolean = false, pressed: Boolean = false, hovered: Boolean = false): Pair<Color, Color> = when {
        focused && pressed -> from to to
        focused -> focusFrom to focusTo
        pressed -> pressedFrom to pressedTo
        hovered -> hoverFrom to hoverTo
        else -> from to to
    }

    /** The CSS gradient line for a w x h box: through the centre, |w sin a| + |h cos a| long. */
    fun line(w: Float, h: Float): Pair<androidx.compose.ui.geometry.Offset, androidx.compose.ui.geometry.Offset> {
        val a = Math.toRadians(ANGLE_DEG.toDouble())
        val dx = kotlin.math.sin(a).toFloat()
        val dy = -kotlin.math.cos(a).toFloat()
        val half = (kotlin.math.abs(w * dx) + kotlin.math.abs(h * dy)) / 2f
        val c = androidx.compose.ui.geometry.Offset(w / 2f, h / 2f)
        val d = androidx.compose.ui.geometry.Offset(dx * half, dy * half)
        return (c - d) to (c + d)
    }

    /** Brush.linearGradient on the CSS line, sized to the drawn box. */
    fun brush(focused: Boolean = false, pressed: Boolean = false, hovered: Boolean = false): Brush {
        val (a, b) = stops(focused, pressed, hovered)
        return object : androidx.compose.ui.graphics.ShaderBrush() {
            override fun createShader(size: androidx.compose.ui.geometry.Size): androidx.compose.ui.graphics.Shader {
                val (s, e) = line(size.width, size.height)
                return androidx.compose.ui.graphics.LinearGradientShader(s, e, listOf(a, b))
            }
        }
    }
}

/**
 * Fill, glow and lift of a primary Play. The caller sets a transparent
 * container and [BtnPrimary.fg] content; this paints the gradient behind it.
 * `lift` off: the caller already lifts (TV pages use their own controlLift).
 */
@Composable
fun Modifier.primaryPlay(focused: Boolean, pressed: Boolean, shape: Shape, isTv: Boolean, glowElevation: Dp, lift: Boolean = true): Modifier {
    val spec = Focus.spec(isTv)
    val f by animateFloatAsState(if (focused && lift) 1f else 0f, tween(spec.controlMs, easing = ControlLiftEase), label = "primaryPlay")
    val lifted = if (f > 0f) this.graphicsLayer { val s = 1f + (BtnPrimary.scale(isTv) - 1f) * f; scaleX = s; scaleY = s } else this
    val glowing = if (focused) lifted.shadow(glowElevation, shape, clip = false, ambientColor = BtnPrimary.glow, spotColor = BtnPrimary.glow) else lifted
    return glowing.background(BtnPrimary.brush(focused = focused, pressed = pressed), shape)
}

/**
 * The selected underline bar (web --sel-mark): centred at the bottom, 40% wide.
 * Kept when focus moves away; dark on the white focus fill.
 */
fun Modifier.selectedMark(selected: Boolean, focused: Boolean, isTv: Boolean): Modifier =
    if (!selected) this else this.drawWithContent {
        drawContent()
        val h = Btn.selMarkHeight(isTv).toPx()
        val w = size.width * Btn.selMarkWidthFraction
        val y = size.height - Btn.selMarkInset(isTv).toPx() - h
        drawRoundRect(Btn.mark(focused), topLeft = androidx.compose.ui.geometry.Offset((size.width - w) / 2f, y),
            size = androidx.compose.ui.geometry.Size(w, h), cornerRadius = androidx.compose.ui.geometry.CornerRadius(h / 2f))
    }

/** The spec for the screen being drawn; PlayerScreen provides Focus.spec(isTv). */
val LocalFocusSpec = staticCompositionLocalOf { Focus.Phone }

/** Web --ease-out cubic-bezier(.16,1,.3,1): the control lift easing on every surface. */
private val ControlLiftEase = CubicBezierEasing(.16f, 1f, .3f, 1f)

/**
 * The control half of the focus style for plain Compose controls (player
 * buttons, menu rows, pills). The caller paints Focus.fill / Focus.ink; this
 * adds the shared shadow and, unless `lift` is off for list rows, the scale.
 * TV-material surfaces take the same Focus values through their own params.
 */
@Composable
fun Modifier.controlFocus(focused: Boolean, shape: Shape, lift: Boolean = true): Modifier {
    val spec = LocalFocusSpec.current
    // Animated like the TV pages and the web (.focusable transition), not a snap.
    val f by animateFloatAsState(if (focused && lift) 1f else 0f, tween(spec.controlMs, easing = ControlLiftEase), label = "controlFocus")
    val lifted = if (f > 0f) this.graphicsLayer { val s = 1f + (spec.controlScale - 1f) * f; scaleX = s; scaleY = s } else this
    return if (!focused) lifted
    else lifted.shadow(Focus.shadowElevation, shape, clip = false, ambientColor = Focus.shadow, spotColor = Focus.shadow)
}

/** Warm Coil's memory and disk caches for these (path, TMDB size) pairs. */
fun prefetchArt(ctx: android.content.Context, vararg art: Pair<String?, String>) {
    val loader = coil.Coil.imageLoader(ctx)
    for ((path, size) in art) Api.image(path, size)?.let { loader.enqueue(ImageRequest.Builder(ctx).data(it).screenBound(ctx, size).build()) }
}

/**
 * `original` (the Fire TV hero, 3640x2048) decodes down to the screen, never
 * full size: 3640x2048 ARGB is ~30 MB, the screen (1920x1080) ~8 MB. INEXACT
 * lets Coil sample by a power of two first, then scale to fit.
 */
private fun ImageRequest.Builder.screenBound(ctx: android.content.Context, size: String): ImageRequest.Builder {
    val dm = ctx.resources.displayMetrics
    val (w, h) = Api.decodeBound(size, dm.widthPixels, dm.heightPixels) ?: return this
    return size(w, h).precision(coil.size.Precision.INEXACT).scale(coil.size.Scale.FILL)
}

/**
 * Image with a solid placeholder; no crossfade (cheap on the Fire TV).
 * `fallback`: a second path tried if the first fails to load, so a dead
 * source shows the other poster rather than an empty box.
 */
@Composable
fun Art(path: String?, size: String, modifier: Modifier = Modifier, contentDescription: String? = null, alignment: androidx.compose.ui.Alignment = androidx.compose.ui.Alignment.Center, fallback: String? = null) {
    var failed by androidx.compose.runtime.remember(path) { androidx.compose.runtime.mutableStateOf(false) }
    val url = Api.image(if (failed && fallback != null) fallback else path, size)
    Box(modifier.background(Tok.surfaceSolid)) {
        if (url != null) {
            AsyncImage(
                model = ImageRequest.Builder(LocalContext.current).data(url).screenBound(LocalContext.current, size).build(),
                contentDescription = contentDescription,
                contentScale = ContentScale.Crop,
                alignment = alignment,
                modifier = Modifier.fillMaxSize(),
                onError = { if (fallback != null && !failed) failed = true },
            )
        }
    }
}

/**
 * Hero title: the TMDB logo when there is one, else [text]. The text shows
 * until the logo has decoded, and again if it fails, so the hero is never
 * blank. The logo keeps its aspect inside [maxW] x [maxH], anchored bottom-left
 * where the text starts. It fills that box (2026-12-19): at its own size a w500 png
 * is 500 px / density, 167 dp on a 360 dp phone and 250 dp on a tablet, so the box
 * that scales with the screen (PhoneSizing.heroLogo) never mattered.
 */
@Composable
fun HeroTitle(logo: String?, title: String, maxW: androidx.compose.ui.unit.Dp, maxH: androidx.compose.ui.unit.Dp, text: @Composable () -> Unit) {
    val url = Api.image(logo, Api.LOGO)
    var shown by androidx.compose.runtime.remember(url) { androidx.compose.runtime.mutableStateOf(false) }
    var failed by androidx.compose.runtime.remember(url) { androidx.compose.runtime.mutableStateOf(false) }
    var ratio by androidx.compose.runtime.remember(url) { androidx.compose.runtime.mutableStateOf<Float?>(null) }
    if (url == null || failed) { text(); return }
    Box {
        if (!shown) text()
        AsyncImage(
            // A w500 png is small: decode it whole, independent of the box size.
            model = ImageRequest.Builder(LocalContext.current).data(url).size(coil.size.Size.ORIGINAL).build(),
            contentDescription = title,
            contentScale = ContentScale.Fit,
            alignment = androidx.compose.ui.Alignment.BottomStart,
            modifier = Modifier.sizeIn(maxWidth = maxW, maxHeight = maxH)
                .then(ratio?.let { Modifier.aspectRatio(it) } ?: Modifier)
                .graphicsLayer { alpha = if (shown) 1f else 0f },
            onSuccess = { s ->
                val px = s.painter.intrinsicSize
                if (px.width > 0f && px.height > 0f && px.width.isFinite() && px.height.isFinite()) ratio = px.width / px.height
                shown = true
            },
            onError = { failed = true },
        )
    }
}

/**
 * Logo path for a home-hero title. Row titles carry none, so read the full
 * record: the same /full url the detail screen opens next (OkHttp catalog
 * cache, 1 h). Null while loading, on error, or when the title has no logo.
 */
@Composable
fun rememberHeroLogo(t: com.chitram.app.data.Title): String? =
    androidx.compose.runtime.produceState<String?>(null, t.key) {
        value = runCatching { com.chitram.app.App.instance.api.titleFull(t.mediaType, t.tmdbId).logo }.getOrNull()
    }.value

sealed interface Screen {
    data object Home : Screen
    data object Search : Screen
    data object MyList : Screen
    data object Langs : Screen
    /**
     * `poster`: the TMDB path the opener already shows, reused so the header is a cache hit.
     * `title`/`backdrop`: the tapped card's, shown at once while the title loads.
     */
    data class Detail(val type: String, val id: Long, val poster: String? = null, val title: String? = null, val backdrop: String? = null) : Screen
    data class Person(val id: Long, val name: String = "") : Screen
    /** Browse with filters; `initial` comes from a row's "See all". */
    data class Browse(val initial: com.chitram.app.data.BrowseFilters = com.chitram.app.data.BrowseFilters()) : Screen
    data class Player(val req: PlayRequest) : Screen
}

/** A plain back stack. No navigation library: fewer classes, smaller APK. */
class Nav(start: Screen) {
    val stack = mutableStateListOf(start)
    val top: Screen get() = stack.last()
    init { moved() }
    fun push(s: Screen) { stack.add(s); moved() }
    fun replaceAll(s: Screen) { stack.clear(); stack.add(s); moved() }
    fun tab(s: Screen) { stack.clear(); stack.add(Screen.Home); if (s != Screen.Home) stack.add(s); moved() }
    fun pop(): Boolean = if (stack.size > 1) { stack.removeAt(stack.lastIndex); moved(); true } else false
    /** The screen a main-thread freeze is tagged with (FreezeMeter). */
    private fun moved() { com.chitram.app.player.FreezeWatch.meter.screen = top.javaClass.simpleName }
}

fun fmtTime(ms: Long): String {
    val s = (ms / 1000).coerceAtLeast(0)
    val h = s / 3600; val m = (s % 3600) / 60; val sec = s % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%d:%02d".format(m, sec)
}

fun runtimeText(min: Int?): String? = when {
    min == null || min <= 0 -> null
    min >= 60 -> "${min / 60}h ${min % 60}m"
    else -> "${min}m"
}

/** Language name for a code, e.g. "te" -> "Telugu", "en" -> "English". */
fun langName(code: String?): String? = when {
    code.isNullOrEmpty() -> null
    // TMDB codes that are not ISO 639-1 (visual QA 2026-12-19: a series showed "cn").
    code == "xx" -> null
    else -> com.chitram.app.data.LanguagePrefs.LANGS.firstOrNull { it.code == code }?.label
        ?: TMDB_LANGS[code]
        ?: java.util.Locale(code).getDisplayLanguage(java.util.Locale.ENGLISH).takeIf { it.isNotEmpty() && it != code }
        ?: code
}

/** TMDB original_language values that java.util.Locale does not name. */
private val TMDB_LANGS = mapOf("cn" to "Cantonese", "sh" to "Serbo-Croatian", "mo" to "Moldavian")

fun metaLine(year: Int?, rating: Double?, extra: String? = null): String =
    listOfNotNull(year?.toString(), rating?.takeIf { it > 0 }?.let { "★ %.1f".format(it) }, extra).joinToString("  ·  ")

/**
 * TV: focus this requester once its node is attached, and keep asking until
 * focus has landed. A requester on a lazy item is not attached until a later
 * frame (requestFocus() throws until then), and a single try lost the race to
 * whatever took focus first (Fire TV: the rail's Search item, 1.2.18).
 * [landed] says whether the target holds focus; without it, the first request
 * that does not throw counts. Tries for up to [frames] frames.
 */
suspend fun androidx.compose.ui.focus.FocusRequester.focusWhenAttached(frames: Int = 30, landed: (() -> Boolean)? = null): Boolean {
    repeat(frames) {
        androidx.compose.runtime.withFrameNanos { }
        if (landed?.invoke() == true) return true
        val asked = runCatching { requestFocus() }.isSuccess
        if (asked && landed == null) return true
    }
    androidx.compose.runtime.withFrameNanos { }
    return landed?.invoke() == true
}

/**
 * Clock for a "Refresh sources" control: ticks every 500 ms while it is
 * refreshing, cooling down or showing a result line (live countdown, auto-hide),
 * then stops.
 */
@Composable
fun rememberRefreshTick(m: com.chitram.app.player.RefreshModel): Long {
    var now by androidx.compose.runtime.remember { androidx.compose.runtime.mutableLongStateOf(System.currentTimeMillis()) }
    androidx.compose.runtime.LaunchedEffect(m) {
        while (true) {
            now = System.currentTimeMillis()
            if (!(m.running || m.readyAt > now || m.noteUntil > now)) break
            kotlinx.coroutines.delay(500)
        }
    }
    return now
}

/** The "Refresh sources" button glyph: a small spinner while it runs, the refresh icon otherwise. */
@Composable
fun RefreshGlyph(running: Boolean, tint: Color, size: androidx.compose.ui.unit.Dp, modifier: Modifier = Modifier) {
    if (running) androidx.compose.material3.CircularProgressIndicator(color = tint, strokeWidth = 2.dp, modifier = modifier.size(size))
    else androidx.compose.material3.Icon(androidx.compose.material.icons.Icons.Filled.Refresh, contentDescription = null, tint = tint, modifier = modifier.size(size))
}
