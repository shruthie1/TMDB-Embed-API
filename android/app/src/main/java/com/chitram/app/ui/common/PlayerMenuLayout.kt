package com.chitram.app.ui.common

/** Modal bounds in dp. Phone playback is landscape, so it needs its own visible design. */
internal data class PlayerMenuLayout(val width: Float, val height: Float, val inset: Float, val bottomSheet: Boolean)

internal fun playerMenuLayout(width: Float, height: Float, isTv: Boolean): PlayerMenuLayout {
    require(width > 0 && height > 0)
    if (isTv) return PlayerMenuLayout(minOf(420f, width), height, 0f, false)
    if (height > width) return PlayerMenuLayout(width, height * 0.7f, 0f, true)
    val inset = minOf(16f, height / 16f)
    return PlayerMenuLayout(minOf(340f, width * 0.45f, width - inset * 2), minOf(480f, height - inset * 2), inset, false)
}

/**
 * The sheet opens just above the control button that opened it, over a light
 * 0.2 scrim: phone landscape and TV (web .pmenu above its .pmenu-wrap button).
 * No known button (the loading screen) keeps the edge panel / centred sheet.
 */
internal fun menuAnchored(anchorKnown: Boolean, isTv: Boolean, width: Float, height: Float): Boolean =
    anchorKnown && (isTv || width > height)

/**
 * Bounds of the anchored TV sheet in dp. Web TV values at 1920x1080 CSS px,
 * 1 CSS px = 0.5dp on a 960x540dp Android TV screen:
 * .pmenu min-width clamp(380px,26vw,560px) = 499.2px -> 249.6dp;
 * .pmenu-pick max-height min(66vh,720px) = 712.8px -> 356.4dp;
 * overscan margin --tvbar-safe-x 5% of the width.
 */
internal data class TvAnchoredMenu(val minWidth: Float, val maxWidth: Float, val maxHeight: Float, val margin: Float)

internal fun tvAnchoredMenu(width: Float, height: Float): TvAnchoredMenu {
    require(width > 0 && height > 0)
    val margin = width * 0.05f
    val maxWidth = (width - margin * 2).coerceAtLeast(1f)
    val minWidth = minOf(249.6f, maxWidth)
    return TvAnchoredMenu(minWidth, maxOf(minWidth, minOf(width * 0.5f, maxWidth)), minOf(356.4f, height - margin * 2).coerceAtLeast(1f), margin)
}

internal enum class MenuTap { Drill, Check, Close, Choose, Fit, Refresh }

/** A tap on a sheet row. Re-tapping the selected row only closes the sheet (A2); dim rows stay tappable. */
internal fun menuTap(item: com.chitram.app.player.MenuItem?): MenuTap = when {
    item == null -> MenuTap.Choose
    item.key.startsWith("group:") -> MenuTap.Drill
    item.key.startsWith("check:") -> MenuTap.Check
    item.key == com.chitram.app.player.REFRESH_KEY -> MenuTap.Refresh
    item.selected -> MenuTap.Close
    item.key.startsWith(FIT_KEY) -> MenuTap.Fit
    else -> MenuTap.Choose
}

internal const val FIT_KEY = "fit:"

private val RUNGS = listOf(3840 to 2160, 2560 to 1440, 1920 to 1080, 1280 to 720, 854 to 480, 640 to 360)

/**
 * Name of a video rung ("1080p"). A wide film has a short picture: 1920x820 is a
 * 1080p file, and "820p" reads as a worse one. A standard height keeps its name,
 * then a standard width decides, then the real height. Web twin: qualityName.js.
 */
internal fun qualityName(width: Int, height: Int): String {
    if (height <= 0) return ""
    if (RUNGS.any { it.second == height }) return "${height}p"
    val rung = if (height < width) RUNGS.firstOrNull { kotlin.math.abs(it.first - width) <= 6 && it.second > height } else null
    return "${rung?.second ?: height}p"
}

/** TV Picture sheet: one row per fit, the current one checked. Auto names what it does now ([autoAs]: width or contain). */
/** Same rows, order and words as web Settings > Picture (PlayerControls FITS). */
internal val FIT_ORDER = listOf(
    com.chitram.app.data.VideoFit.Auto, com.chitram.app.data.VideoFit.FitWidth, com.chitram.app.data.VideoFit.Fit,
    com.chitram.app.data.VideoFit.Fill, com.chitram.app.data.VideoFit.Stretch,
)

internal fun fitItems(current: com.chitram.app.data.VideoFit, autoAs: String = ""): List<com.chitram.app.player.MenuItem> =
    FIT_ORDER.map { f -> com.chitram.app.player.MenuItem(FIT_KEY + f.name, fitName(f, autoAs), fitDetail(f), selected = f == current) }

/** Same words as web autoFit.js autoLabel: plain "Auto" before the frame size is known. */
internal fun autoLabel(autoAs: String) = when (autoAs) {
    "width" -> "Auto (full width)"
    "contain" -> "Auto (whole picture)"
    else -> "Auto"
}

/** Same words as web PlayerControls fitName. */
internal fun fitName(f: com.chitram.app.data.VideoFit, autoAs: String = ""): String = when (f) {
    com.chitram.app.data.VideoFit.Auto -> autoLabel(autoAs)
    com.chitram.app.data.VideoFit.FitWidth -> "Fit width"
    com.chitram.app.data.VideoFit.Fit -> "Fit whole"
    com.chitram.app.data.VideoFit.Fill -> "Fill screen"
    com.chitram.app.data.VideoFit.Stretch -> "Stretch"
}

private fun fitDetail(f: com.chitram.app.data.VideoFit) = when (f) {
    com.chitram.app.data.VideoFit.Auto -> "Full width unless it cuts over 10%"
    com.chitram.app.data.VideoFit.Fit -> "Whole picture"
    com.chitram.app.data.VideoFit.Fill -> "Fill screen, crop edges"
    com.chitram.app.data.VideoFit.FitWidth -> "Full width, sides never cut"
    com.chitram.app.data.VideoFit.Stretch -> "Fill screen, ignore shape"
}

/** First open exposes prioritized rows; subsequent TV picks keep focus on the selection. */
internal fun menuStartIndex(items: List<com.chitram.app.player.MenuItem>, prioritizeFirst: Boolean, picks: Int): Int =
    if (prioritizeFirst && picks == 0) 0 else items.indexOfFirst { it.selected }.coerceAtLeast(0)

/** A pending async pick must not trigger initial scrolling to the old selected row. */
internal fun menuNeedsInitialScroll(prioritizeFirst: Boolean, picks: Int, scrolled: Boolean): Boolean =
    !prioritizeFirst && picks == 0 && !scrolled
