package com.chitram.app.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription

/**
 * TMDB API terms: the app shows this notice at the foot of the Languages
 * screen (phone and TV), as web does in its languages dialog (PrefsPicker.jsx
 * TMDB_NOTICE; web test/tmdbAttribution.test.js keeps the two equal). Text only:
 * no official TMDB logo file could be fetched (2026-12-21).
 */
/**
 * Page end (user 2026-12-25: 96-132px of blank page under the last row on web,
 * 48-120 dp in the APK). Every page list ends one gap under its last content.
 * Web: --page-end / --page-end-phone in web/app/tokens.css (test/pageEnd.test.js).
 * Phone 16 dp, the gutter (the tab bar sits outside the list). TV 40 css px
 * (20 dp at TvWeb.CSS_PX_DP), room for the focused card's ring and lift.
 */
object PageEnd {
    const val PHONE_DP = 16f
    const val TV_CSS_PX = 40f
}

object Attribution {
    const val TMDB = "This product uses the TMDB API but is not endorsed or certified by TMDB."
}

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
 * (tokens.css, buttons.css, cards.css). Focus = the existing lift plus a ring
 * shaped for each component (2026-12-21 user feedback on 1.2.91: "card and
 * person just increasing size is not so highlighted on TV"). Never at rest.
 * - Pictures (posters, Top 10, stills): lift (pictureScale), a rounded-rect
 *   ring off the card, a soft drop shadow, the title under it turns white.
 * - Avatars: lift and a round ring; the name turns white.
 * - Controls (buttons, chips): the [Btn] style plus a pill ring (round for an
 *   icon-only button). Primary Play: its gradient plus the pill ring.
 * - Navigation rail: plain icons; open, the focused row gets a soft pill
 *   ([Btn.navFocusBg]) with an inner ring, and the active page an accent bar.
 * The player keeps its own focus style (PlayerUi, controlFocus).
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

    /**
     * The focus ring (web --focus-ring-*, tokens.css). A white stroke at an
     * offset from the component, with the gap painted in the page ink, so the
     * ring reads on bright and dark art. Phone 2dp / 2dp (web 2px / 2px); TV 3
     * CSS px / 3 CSS px = 1.5dp / 1.5dp on the 960dp TV page (TvWeb.RING,
     * TvWeb.RING_OFFSET). FocusSpecTest keeps these equal to tokens.css.
     */
    object Ring {
        /** --focus-ring-color white. */
        val color = Color.White
        /** --focus-ring-gap: the page ink. */
        val gap get() = Tok.bg
        val Phone = RingSpec(width = 2.dp, offset = 2.dp)
        val Tv = RingSpec(width = (TvWeb.RING * TvWeb.CSS_PX_DP).dp, offset = (TvWeb.RING_OFFSET * TvWeb.CSS_PX_DP).dp)
        fun spec(isTv: Boolean) = if (isTv) Tv else Phone
    }

    /**
     * The card ring (web --card-focus-ring-*, 2026-12-25 user: the card outline
     * was thick white; slimmer and silver). Posters, Top 10, Continue watching,
     * stills and cast ([FocusTarget.card]). Silver 196 201 209 (web --rgb-silver),
     * 12.1:1 on the page ink. Phone 1.5dp / 2dp; TV 2 CSS px / 2 CSS px = 1dp / 1dp
     * (TvWeb.CARD_RING). Buttons, chips, nav and settings keep [Ring].
     */
    object CardRing {
        val color = Color(196, 201, 209)
        val gap get() = Tok.bg
        val Phone = RingSpec(width = 1.5.dp, offset = 2.dp)
        val Tv = RingSpec(width = (TvWeb.CARD_RING * TvWeb.CSS_PX_DP).dp, offset = (TvWeb.CARD_RING_OFFSET * TvWeb.CSS_PX_DP).dp)
        fun spec(isTv: Boolean) = if (isTv) Tv else Phone
    }

    /** The ring a target takes: the silver card ring for pictures, the white ring for controls. */
    fun ringFor(target: FocusTarget, isTv: Boolean) = if (target.card) CardRing.spec(isTv) else Ring.spec(isTv)
    fun ringColor(target: FocusTarget) = if (target.card) CardRing.color else Ring.color
}

/** Ring width and its gap from the component (web --focus-ring-w, --focus-ring-offset). */
data class RingSpec(val width: Dp, val offset: Dp)

/** How a ring follows its component: the shape the web gets from each border-radius. */
enum class RingShape {
    /** Outside a rounded rect, concentric: corner + offset (posters, stills, panels, tiles). */
    RoundedRect,
    /** Outside a circle (avatars, icon-only buttons). */
    Circle,
    /** Outside a pill (buttons, chips, Play). */
    Pill,
    /** Inside a pill, no gap: the TV rail row, whose column clips anything outside. */
    InsetPill,
}

/** Every focusable kind and its ring shape (web: cards.css, buttons.css, search.css, nav.css). */
enum class FocusTarget(val ring: RingShape, val card: Boolean = false) {
    Poster(RingShape.RoundedRect, card = true),
    Top10(RingShape.RoundedRect, card = true),
    Still(RingShape.RoundedRect, card = true),
    LangTile(RingShape.RoundedRect),
    SettingsRow(RingShape.RoundedRect),
    Avatar(RingShape.Circle, card = true),
    IconButton(RingShape.Circle),
    Button(RingShape.Pill),
    Play(RingShape.Pill),
    Chip(RingShape.Pill),
    NavRow(RingShape.InsetPill),
}

/** One stroked round rect: [outset] past the bounds (negative = inside), stroke width, corner radius. */
data class RingStroke(val outset: Float, val stroke: Float, val corner: Float)

/**
 * The ring for a w x h component, in px: the gap stroke (null for an inset
 * ring) and the ring stroke. Pure, so FocusSpecTest checks the shapes.
 */
fun ringGeometry(shape: RingShape, w: Float, h: Float, corner: Float, width: Float, offset: Float): Pair<RingStroke?, RingStroke> {
    val half = kotlin.math.min(w, h) / 2f
    if (shape == RingShape.InsetPill) return null to RingStroke(-width / 2f, width, (half - width / 2f).coerceAtLeast(0f))
    val base = if (shape == RingShape.RoundedRect) corner.coerceIn(0f, half) else half
    val gap = RingStroke(offset / 2f, offset, base + offset / 2f)
    val ring = RingStroke(offset + width / 2f, width, base + offset + width / 2f)
    return gap to ring
}

/**
 * The shape-matched focus ring, drawn only while focused. Place it after any
 * lift (so it scales with the component) and before any clip (it draws
 * outside the bounds). [corner]: the component's radius, for RoundedRect.
 */
fun Modifier.focusRing(focused: Boolean, target: FocusTarget, isTv: Boolean, corner: Dp = 0.dp): Modifier =
    if (!focused) this else this.drawWithContent {
        drawContent()
        val spec = Focus.ringFor(target, isTv)
        val (gap, ring) = ringGeometry(target.ring, size.width, size.height, corner.toPx(), spec.width.toPx(), spec.offset.toPx())
        fun stroke(r: RingStroke, color: Color) = drawRoundRect(
            color,
            topLeft = androidx.compose.ui.geometry.Offset(-r.outset, -r.outset),
            size = androidx.compose.ui.geometry.Size(size.width + 2 * r.outset, size.height + 2 * r.outset),
            cornerRadius = androidx.compose.ui.geometry.CornerRadius(r.corner),
            style = androidx.compose.ui.graphics.drawscope.Stroke(r.stroke),
        )
        gap?.let { stroke(it, Focus.Ring.gap) }
        stroke(ring, Focus.ringColor(target))
    }

/**
 * The focus lift and motion of one mode. Same values as the web tokens
 * (FocusSpecTest checks them against web/app/tokens.css), so a focused control
 * looks and moves the same on the web, the phone APK and the TV APK. The ring
 * is [Focus.Ring].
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
 * soft accent glow, plus the white pill ring (2026-12-21). PrimaryPlayTest
 * keeps these equal to tokens.css.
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
 * Fill, glow, ring and lift of a primary Play. The caller sets a transparent
 * container and [BtnPrimary.fg] content; this paints the gradient behind it.
 * `lift` off: the caller already lifts (TV pages use their own controlLift).
 */
@Composable
fun Modifier.primaryPlay(focused: Boolean, pressed: Boolean, shape: Shape, isTv: Boolean, glowElevation: Dp, lift: Boolean = true): Modifier {
    val spec = Focus.spec(isTv)
    val f by animateFloatAsState(if (focused && lift) 1f else 0f, tween(spec.controlMs, easing = ControlLiftEase), label = "primaryPlay")
    val lifted = if (f > 0f) this.graphicsLayer { val s = 1f + (BtnPrimary.scale(isTv) - 1f) * f; scaleX = s; scaleY = s } else this
    // The pill ring (web --btn-primary-ring-focus) sits outside the gradient, after the lift.
    val ringed = lifted.focusRing(focused, FocusTarget.Play, isTv)
    val glowing = if (focused) ringed.shadow(glowElevation, shape, clip = false, ambientColor = BtnPrimary.glow, spotColor = BtnPrimary.glow) else ringed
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

/** A hero title slot's logo: the path (null when none or not known yet), and whether the record that carries it is still on the way. */
data class HeroLogo(val path: String?, val pending: Boolean)

@Composable
fun HeroTitle(logo: HeroLogo, title: String, maxW: androidx.compose.ui.unit.Dp, maxH: androidx.compose.ui.unit.Dp, text: @Composable () -> Unit) =
    HeroTitle(logo.path, title, maxW, maxH, pending = logo.pending, text = text)

/**
 * Hero title: the TMDB logo when there is one, else [text]. The logo keeps its
 * aspect inside [maxW] x [maxH], anchored bottom-left where the text starts. It
 * fills that box (2026-12-19): at its own size a w500 png is 500 px / density,
 * 167 dp on a 360 dp phone and 250 dp on a tablet, so the box that scales with
 * the screen (PhoneSizing.heroLogo) never mattered.
 *
 * Which of logo, quiet box or text: [logoView] (web components/TitleLogo.jsx).
 * User 2026-12-25: the text showed first and swapped to the logo on every open.
 * A logo seen before takes its noted shape (LogoBook) at once and draws as soon
 * as Coil has it, with no text first. A never-seen title whose record is still
 * on the way ([pending]) holds the logo box quietly for LogoBook.HOLD_MS, the
 * name composed at alpha 0 for TalkBack. A failed image, no logo, or a slow
 * first open: the text.
 */
@Composable
fun HeroTitle(logo: String?, title: String, maxW: androidx.compose.ui.unit.Dp, maxH: androidx.compose.ui.unit.Dp, pending: Boolean = false, text: @Composable () -> Unit) {
    val url = Api.image(logo, Api.LOGO)
    val book = com.chitram.app.data.LogoBook.shared
    var loaded by androidx.compose.runtime.remember(url) { androidx.compose.runtime.mutableStateOf(false) }
    var failed by androidx.compose.runtime.remember(url) { androidx.compose.runtime.mutableStateOf(false) }
    var ratio by androidx.compose.runtime.remember(url) { androidx.compose.runtime.mutableStateOf(book?.ratioOf(logo)) }
    var holdOver by androidx.compose.runtime.remember(title) { androidx.compose.runtime.mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(title) { kotlinx.coroutines.delay(com.chitram.app.data.LogoBook.HOLD_MS); holdOver = true }
    val view = com.chitram.app.data.logoView(url, pending, failed, loaded, holdOver)
    if (url == null || failed) {
        if (view == com.chitram.app.data.LogoView.QUIET) {
            Box(Modifier.heightIn(min = maxH), contentAlignment = androidx.compose.ui.Alignment.BottomStart) {
                Box(Modifier.graphicsLayer { alpha = 0f }) { text() }
            }
        } else text()
        return
    }
    Box {
        if (view == com.chitram.app.data.LogoView.TEXT) text()
        AsyncImage(
            // A w500 png is small: decode it whole, independent of the box size.
            model = ImageRequest.Builder(LocalContext.current).data(url).size(coil.size.Size.ORIGINAL).build(),
            contentDescription = title,
            contentScale = ContentScale.Fit,
            alignment = androidx.compose.ui.Alignment.BottomStart,
            modifier = Modifier.sizeIn(maxWidth = maxW, maxHeight = maxH)
                .then(ratio?.let { Modifier.aspectRatio(it) } ?: Modifier),
            onSuccess = { s ->
                val px = s.painter.intrinsicSize
                if (px.width > 0f && px.height > 0f && px.width.isFinite() && px.height.isFinite()) {
                    ratio = px.width / px.height
                    if (logo != null) book?.noteRatio(logo, px.width / px.height)
                }
                loaded = true
            },
            onError = { failed = true },
        )
    }
}

/**
 * Logo for a home-hero title. Row titles carry none: the device's note
 * (LogoBook) answers at once for a title seen before; else the full record,
 * the same /full url the detail screen opens next (OkHttp catalog cache, 1 h),
 * which notes it. Pending until that answer; null path when the title has none.
 */
@Composable
fun rememberHeroLogo(t: com.chitram.app.data.Title): HeroLogo {
    val book = com.chitram.app.data.LogoBook.shared
    val noted = androidx.compose.runtime.remember(t.key) { book?.get(t.mediaType, t.tmdbId) }
    // Keyed state, not produceState: its value outlives a key change, so the
    // next slide would draw one frame with the last slide's logo.
    val state = androidx.compose.runtime.remember(t.key) {
        androidx.compose.runtime.mutableStateOf(noted?.let { HeroLogo(it.p.ifEmpty { null }, pending = false) } ?: HeroLogo(null, pending = true))
    }
    androidx.compose.runtime.LaunchedEffect(t.key) {
        if (noted != null && !book!!.isStale(noted)) return@LaunchedEffect
        val logo = runCatching { com.chitram.app.App.instance.api.titleFull(t.mediaType, t.tmdbId).logo }
        // A failed refresh keeps the noted logo; a failed first look shows the text.
        if (logo.isSuccess || noted == null) state.value = HeroLogo(logo.getOrNull(), pending = false)
    }
    return state.value
}

/**
 * The next hero slide's logo, looked up and decoded ahead of the rotation (web
 * Hero.jsx useHeroLogo `next`): the noted path (LogoBook), else /full, which
 * notes it. The request matches HeroTitle's, so the slide finds it in Coil's
 * memory cache and draws the logo at once.
 */
@Composable
fun PreloadHeroLogo(next: com.chitram.app.data.Title?) {
    val ctx = LocalContext.current
    androidx.compose.runtime.LaunchedEffect(next?.key) {
        if (next == null) return@LaunchedEffect
        val book = com.chitram.app.data.LogoBook.shared
        val note = book?.get(next.mediaType, next.tmdbId)
        val path = if (note != null && !book.isStale(note)) note.p.ifEmpty { null }
            else runCatching { com.chitram.app.App.instance.api.titleFull(next.mediaType, next.tmdbId).logo }.getOrNull()
        val url = Api.image(path, Api.LOGO) ?: return@LaunchedEffect
        coil.Coil.imageLoader(ctx).enqueue(ImageRequest.Builder(ctx).data(url).size(coil.size.Size.ORIGINAL).build())
    }
}

sealed interface Screen {
    data object Home : Screen
    data object Search : Screen
    data object MyList : Screen
    /** The Settings tab (was the Languages tab, 2026-12-24). */
    data object Settings : Screen
    /** The languages picker: an inner screen of Settings. */
    data object Langs : Screen
    /**
     * `poster`: the TMDB path the opener already shows, reused so the header is a cache hit.
     * `title`/`backdrop`: the tapped card's, shown at once while the title loads.
     */
    data class Detail(val type: String, val id: Long, val poster: String? = null, val title: String? = null, val backdrop: String? = null) : Screen
    data class Person(val id: Long, val name: String = "") : Screen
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

/**
 * Top 10 rank badge: a small "#" beside a large numeral, bottom-left of the
 * poster, over a bottom-left radial scrim. Mirrors web tokens.css --rank-*
 * and cards.css .card-rank (RankSpecTest and web rankBadge.test.js keep them
 * equal). Sizes are fractions of the poster width, so phone and TV share one
 * rule and the badge stays in the bottom fifth, clear of the key art centre.
 */
object Rank {
    /** Only the home row of this kind gets badges (web Card.jsx RANK_KIND). */
    const val KIND = "top10"
    /** Ranks 1 to MAX (web RANK_MAX). */
    const val MAX = 10
    /** --rank-num-ratio: numeral font size / poster width. */
    const val NUM_RATIO = 0.3f
    /** --rank-hash-ratio: "#" font size / numeral font size. */
    const val HASH_RATIO = 0.42f
    /** --rank-inset-ratio: left and bottom inset / poster width. */
    const val INSET_RATIO = 0.06f
    /** --rank-num-weight var(--weight-bold) 700, --rank-hash-weight var(--weight-medium) 500. */
    const val NUM_WEIGHT = 700
    const val HASH_WEIGHT = 500
    /** --rank-tracking -.04em on the numeral. */
    const val TRACKING_EM = -0.04f
    /** --rank-hash-gap .06em of the numeral. */
    const val HASH_GAP_EM = 0.06f
    /** --rank-hash-alpha: the "#" is white at this alpha. */
    const val HASH_ALPHA = 0.72f
    /** --rank-shadow 0 1px 6px black .55. */
    const val SHADOW_Y = 1f
    const val SHADOW_BLUR = 6f
    const val SHADOW_ALPHA = 0.55f
    /** --rank-scrim: bg at .7 / .3 / 0, stops 0 / 45% / 80%, from the bottom-left corner. */
    val SCRIM_ALPHAS = listOf(0.7f, 0.3f, 0f)
    val SCRIM_STOPS = listOf(0f, 0.45f, 0.8f)
    /** --rank-scrim-h-ratio: scrim height / poster width. */
    const val SCRIM_H_RATIO = 0.5f

    /** The rank for position [index] (0-based) in row [kind], or null for no badge. */
    fun of(kind: String, index: Int): Int? = if (kind == KIND && index in 0 until MAX) index + 1 else null

    /** Screen-reader text, the same words as the web aria-label. */
    fun label(rank: Int) = "Rank $rank"
}

/** Draws inside the poster Box; [Rank] holds every size. No outline: it scales with the card. */
@Composable
fun androidx.compose.foundation.layout.BoxScope.RankBadge(rank: Int) {
    androidx.compose.foundation.layout.BoxWithConstraints(
        Modifier.matchParentSize().clearAndSetSemantics { contentDescription = Rank.label(rank) },
    ) {
        val w = maxWidth
        val density = androidx.compose.ui.platform.LocalDensity.current
        val numSp = with(density) { (w * Rank.NUM_RATIO).toSp() }
        val shadow = androidx.compose.ui.graphics.Shadow(
            color = Color.Black.copy(alpha = Rank.SHADOW_ALPHA),
            offset = androidx.compose.ui.geometry.Offset(0f, with(density) { Rank.SHADOW_Y.dp.toPx() }),
            blurRadius = with(density) { Rank.SHADOW_BLUR.dp.toPx() },
        )
        val scrimH = w * Rank.SCRIM_H_RATIO
        val scrimPx = with(density) { w.toPx() to scrimH.toPx() }
        // Radial from the bottom-left corner out to the far corner (CSS farthest-corner).
        val radius = kotlin.math.sqrt(scrimPx.first * scrimPx.first + scrimPx.second * scrimPx.second)
        val scrim = Brush.radialGradient(
            colorStops = Rank.SCRIM_STOPS.zip(Rank.SCRIM_ALPHAS) { s, a -> s to Tok.bg.copy(alpha = a) }.toTypedArray(),
            center = androidx.compose.ui.geometry.Offset(0f, scrimPx.second),
            radius = radius,
        )
        Box(Modifier.align(androidx.compose.ui.Alignment.BottomStart).fillMaxWidth().height(scrimH).background(scrim))
        androidx.compose.foundation.layout.Row(
            Modifier.align(androidx.compose.ui.Alignment.BottomStart).padding(start = w * Rank.INSET_RATIO, bottom = w * Rank.INSET_RATIO),
            verticalAlignment = androidx.compose.ui.Alignment.Bottom,
        ) {
            val base = androidx.compose.ui.text.TextStyle(
                color = Color.White, shadow = shadow,
                fontFeatureSettings = "tnum, lnum",
                platformStyle = androidx.compose.ui.text.PlatformTextStyle(includeFontPadding = false),
                lineHeightStyle = androidx.compose.ui.text.style.LineHeightStyle(
                    alignment = androidx.compose.ui.text.style.LineHeightStyle.Alignment.Bottom,
                    trim = androidx.compose.ui.text.style.LineHeightStyle.Trim.Both),
            )
            androidx.compose.foundation.text.BasicText("#", Modifier.alignByBaseline().padding(end = with(density) { (numSp * Rank.HASH_GAP_EM).toDp() }),
                style = base.copy(color = Color.White.copy(alpha = Rank.HASH_ALPHA), fontSize = numSp * Rank.HASH_RATIO,
                    fontWeight = androidx.compose.ui.text.font.FontWeight(Rank.HASH_WEIGHT)))
            androidx.compose.foundation.text.BasicText("$rank", Modifier.alignByBaseline(),
                style = base.copy(fontSize = numSp, lineHeight = numSp, fontWeight = androidx.compose.ui.text.font.FontWeight(Rank.NUM_WEIGHT),
                    letterSpacing = androidx.compose.ui.unit.TextUnit(Rank.TRACKING_EM, androidx.compose.ui.unit.TextUnitType.Em)))
        }
    }
}

/**
 * Search's recent chips on ONE line, never two (2026-12-25 spec). The last
 * child (Clear) always shows; the chips before it are placed while they fit
 * (SearchModel.chipsThatFit) and the rest are not placed, so they are neither
 * drawn nor reachable with the D-pad. Phone and TV share it.
 */
@Composable
fun OneLineChips(gap: Dp, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    androidx.compose.ui.layout.Layout(content, modifier) { measurables, c ->
        if (measurables.isEmpty()) return@Layout layout(0, 0) {}
        val loose = c.copy(minWidth = 0, minHeight = 0)
        val clear = measurables.last().measure(loose)
        val chipMs = measurables.dropLast(1)
        val gapPx = gap.roundToPx()
        // Widths from intrinsics, so each chip is measured once, with its final room.
        val n = SearchModel.chipsThatFit(chipMs.map { it.maxIntrinsicWidth(c.maxHeight) }, clear.width, gapPx, c.maxWidth)
        val room = SearchModel.firstChipRoom(clear.width, gapPx, c.maxWidth)
        val chips = chipMs.take(n).map { it.measure(if (n == 1) loose.copy(maxWidth = room) else loose) }
        val shown = chips + clear
        val h = shown.maxOf { it.height }
        val w = shown.sumOf { it.width } + gapPx * (shown.size - 1)
        layout(w.coerceAtMost(c.maxWidth), h) {
            var x = 0
            for (p in shown) { p.placeRelative(x, (h - p.height) / 2); x += p.width + gapPx }
        }
    }
}

/**
 * The search field's box, phone and TV (web globals.css .search-field and its
 * focus rule). Rest: a rounded rect of --radius-md, a 1px --color-border-hover
 * hairline, a transparent fill over the page ink. Focus: the hairline goes and
 * one white frame of --focus-ring-w is drawn inside the edge, with no gap.
 * SearchModelTest guards these against web tokens and CSS.
 */
object Field {
    /** --radius-md, css px. */
    const val RADIUS = 10f
    /** The hairline, css px. */
    const val BORDER = 1f
    /** --color-border-hover: white at .24. */
    const val BORDER_ALPHA = 0.24f
    val border = Color.White.copy(alpha = BORDER_ALPHA)
    val fill = Color.Transparent

    /** css px to dp: 1 on phone, TvWeb.CSS_PX_DP on TV. */
    fun dp(css: Float, isTv: Boolean) = (css * if (isTv) TvWeb.CSS_PX_DP else 1f).dp

    fun shape(isTv: Boolean) = RoundedCornerShape(dp(RADIUS, isTv))
}

/** The search field box (Field): hairline at rest, one white inset frame of --focus-ring-w on focus. */
fun Modifier.fieldFrame(focused: Boolean, isTv: Boolean): Modifier {
    val shape = Field.shape(isTv)
    return background(Field.fill, shape).border(
        if (focused) Focus.Ring.spec(isTv).width else Field.dp(Field.BORDER, isTv),
        if (focused) Focus.Ring.color else Field.border, shape,
    )
}
