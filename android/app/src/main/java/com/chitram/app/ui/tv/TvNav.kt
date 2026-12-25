package com.chitram.app.ui.tv

/**
 * Web TV layout values, resolved and converted for the APK TV path.
 *
 * Source: web/app/{tokens,globals,nav,cards,tv-compact}.css under
 * html[data-tv="true"]. clamp() and vw/vh values are resolved at the
 * 1920x1080 CSS px page the web comments measure against ("values in comments
 * are at 1920 wide"). An Android TV 1080p screen is 960x540 dp, so
 * 1 web CSS px = [CSS_PX_DP] dp. Change that one factor to re-base every size.
 */
internal object TvWeb {
    const val CSS_PX_DP = 0.5f

    // nav.css: left rail.
    /**
     * Overscan safe area, 5% of each edge (2026-12-19): x 96-1824, y 54-1026 at 1920x1080.
     * Was the web --tv-safe-x 15.36px: rail icons sat at x 30, the wordmark at y 18 and the
     * right edge of rows, grids and the detail wordmark at 1873-1889, clipped on TVs that
     * overscan. The rail starts here and pages end here on the right ([SAFE_X]); page tops
     * and the wordmark start at [SAFE_Y]. Backdrops still run to the screen edges.
     */
    const val SAFE_X = 96f
    const val SAFE_Y = 54f
    /** --rail-icon clamp(52px,3vw,60px) = 57.6px: item height and collapsed item width. */
    const val RAIL_ICON = 57.6f
    /**
     * Rail left inset: the web --tv-safe-x 15.36px, as on 1.2.77 (glyphs at x 30). 1.2.80 put
     * the rail at [SAFE_X] 96px (glyphs at x 125, content at x 189); the owner found that
     * padding too wide on the Fire TV (2026-12-19). Pages keep [SAFE_X] on the right.
     */
    const val RAIL_X = 15.36f
    /** --rail-w = rail inset + rail-icon + --space-1 (4px) = 76.96px. */
    const val RAIL_W = RAIL_X + RAIL_ICON + 4f
    /** --rail-open-w = rail-w + clamp(150px,11vw,210px) = 76.96 + 210 = 286.96px. */
    const val RAIL_OPEN_W = RAIL_W + 210f
    /** .app-nav-item svg 28px; padding (rail-icon - 28) / 2 = 14.8px. */
    const val RAIL_GLYPH = 28f
    const val RAIL_ITEM_PAD = (RAIL_ICON - RAIL_GLYPH) / 2f
    /** .app-nav-item gap --space-5 = 20px; label clamp(18px,1.15vw,22px) = 22px; items gap --space-1 = 4px. */
    const val RAIL_LABEL_GAP = 20f
    const val RAIL_LABEL = 22f
    const val RAIL_ITEM_GAP = 4f
    /** --tv-gap clamp(16px,1.6vw,32px) = 30.72px: rail-to-content gap and page side margin. */
    const val GUTTER = 30.72f

    // tv-compact.css + cards.css: cards and rows.
    /** --tv-card-w clamp(150px,11.4vw,230px) = 218.88px; .poster aspect-ratio 2/3. */
    const val CARD_W = 218.88f
    const val POSTER_H = CARD_W * 1.5f
    /** .rail gap / .grid-titles gap: --gap = --space-4 = 16px. */
    const val CARD_GAP = 16f
    /** .card-title 23px / line-height 1.25, margin-top --space-2-5 10px; .card-meta 19px, margin-top 2px. */
    const val CARD_TITLE = 23f
    const val CARD_TITLE_TOP = 10f
    const val CARD_META = 19f
    /** .prog height 2px (TV .rule 3px), margin-top --space-2 8px. */
    const val CARD_PROG = 3f
    const val CARD_PROG_TOP = 8f
    /** --radius-md 10px. */
    const val RADIUS = 10f
    /** .row-label 22px weight 500 (2026-12-20: desktop scaled for distance, not bigger), margin-bottom --space-4 16px; .row-sec margin-bottom --space-7 28px. */
    const val ROW_LABEL = 22f
    const val ROW_LABEL_BOTTOM = 16f
    const val ROW_GAP = 28f
    /** TV --focus-ring-w 3px white, --focus-ring-offset 3px (Focus.Ring.Tv reads these). */
    const val RING = 3f
    const val RING_OFFSET = 3f
    const val RING_ROOM = RING + RING_OFFSET
    /** TV --card-focus-ring-w 2px silver, --card-focus-ring-offset 2px (Focus.CardRing.Tv; 2026-12-25).
     *  Rows keep RING_ROOM, the larger control ring, as their padding. */
    const val CARD_RING = 2f
    const val CARD_RING_OFFSET = 2f
    /**
     * --rail-focus-pad: --space-6 24px plus the ring (offset 3px + width 3px) = 30px above/below a
     * row for the 1.08 lift and the focus ring. FOCUS_PAD_X: .rail padding-inline --space-4 16px plus
     * the ring = 22px, the side room in grids and chip rows (2026-12-21, focus ring).
     */
    const val FOCUS_PAD = 24f + RING_ROOM
    const val FOCUS_PAD_X = 16f + RING_ROOM
    /** A chip row's room above/below: the 1.08 lift of a 56px chip (~2px) plus the ring, rounded up. */
    const val CHIP_ROW_PAD_Y = 10f
    /** .see-all 20px, min-height 56px, padding-inline --space-3 12px. */
    const val SEE_ALL = 20f

    // Focus (tokens.css TV, cards.css card lift, globals.css .focusable).
    /** --focus-glow 0 12px 32px black .55 (elevation ~ the 12px drop). */
    const val GLOW = 12f
    /** --lift-shadow 0 18px 36px -10px black .75. */
    const val LIFT_SHADOW = 18f
    /** tokens.css TV --card-scale-focus 1.08 (plus the ring, 2026-12-21), --lift-ms 200ms, --lift-ease cubic-bezier(.2,.8,.2,1). */
    const val CARD_SCALE = 1.08f
    const val CARD_MS = 200
    /** tokens.css TV --btn-scale-focus 1.08; .focusable transition --duration-base 180ms --ease-out cubic-bezier(.16,1,.3,1); translateY(-2px). */
    const val CONTROL_SCALE = 1.08f
    const val CONTROL_MS = 180
    const val CONTROL_RISE = 2f
    /** nav.css rail open/close: width --duration-base 180ms --ease-out. */
    const val RAIL_MS = 180

    // Controls (tv-compact.css).
    /** .btn min-height --btn-h 52px (about 1.15x desktop 44px), font 20px, padding-inline --space-7 28px; .actions gap --space-4 16px. */
    const val BTN_H = 52f
    const val BTN_FONT = 20f
    const val BTN_PAD_X = 28f
    const val ACTION_GAP = 16f
    /** .chip min-height 56px, 20px, padding 10px 18px. */
    const val CHIP_H = 56f
    const val CHIP_FONT = 20f
    /** .brand 28px. */
    const val BRAND = 28f

    // Home hero (tokens.css TV --hero-height 70vh; globals.css .home-hero-in).
    /** 70vh of 1080 = 756px. */
    const val HERO_H = 756f
    /** .home-hero-in padding --space-14 56px top; bottom --hero-pad-bottom = bars 24px + 3px + 16px = 43px; max-width 620px. */
    const val HERO_PAD_TOP = 56f
    const val HERO_PAD_BOTTOM = 43f
    const val HERO_MAX_W = 620f
    /** .home-hero-title clamp(36px,2.8vw,52px) = 52px; meta 20px; overview 20px / 1.45, 2 lines. */
    const val HERO_TITLE = 52f
    const val HERO_META = 20f
    const val HERO_OVERVIEW = 20f
    /** .actions margin-top --space-6 24px: gap between the hero copy and its buttons. */
    const val HERO_ACTIONS_TOP = 24f
    /** .home-hero margin-bottom --space-9 36px. */
    const val HERO_BOTTOM = 36f
    /** Hero.jsx ROTATE_MS; six titles. */
    const val HERO_ROTATE_MS = 8000L
    const val HERO_COUNT = 6

    // Detail page (nav.css, globals.css .hero / .hero-inner, tv-compact.css).
    /** .detail padding-top --space-4 + 3vh = 16 + 32.4 = 48.4px, raised to the safe area [SAFE_Y] 54px. */
    const val DETAIL_TOP = SAFE_Y
    /** .detail-back 20px, min 56px. */
    const val BACK_FONT = 20f
    /** .hero-inner padding --space-11 44px top, --space-7 28px bottom; poster 168px 2/3; gap 30px. */
    const val DETAIL_PAD_TOP = 44f
    const val DETAIL_PAD_BOTTOM = 28f
    const val DETAIL_POSTER_W = 168f
    const val DETAIL_POSTER_GAP = 30f
    /** --hero-title-size clamp(36px,3vw,52px) = 52px; .tagline 14.5px; .detail-overview 24px / 1.5, 3 lines; meta 20px. */
    const val DETAIL_TITLE = 52f
    /** Detail hero rhythm (tokens.css): tagline 10px, meta 14px, synopsis --hero-overview-gap 18px,
     *  buttons --hero-actions-gap 20px (one step up). No reserved blank synopsis line (2026-12-20). */
    const val HERO_TAGLINE_TOP = 10f
    const val HERO_META_TOP = 14f
    const val HERO_OVERVIEW_TOP = 18f
    const val HERO_ACTIONS_GAP = 20f
    const val TAGLINE = 14.5f
    const val DETAIL_OVERVIEW = 20f
    /**
     * .detail-overview max-width 60ch at 24px; Roboto "0" advance 0.5615em, so 60 * 0.5615 * 24 = 808.6px.
     * 800px (59.4ch) since the safe-area rail moved the copy 81px right: it still ends at
     * 1186 of 1920, before the left scrim turns transparent at 0.62 (1190).
     */
    const val DETAIL_OVERVIEW_MAX_W = 800f
    const val DETAIL_META = 20f
    /** .ep-still 220px 16/9; .ep-body b 24px; .ep-meta 19px. */
    const val EP_W = 220f
    const val EP_TITLE = 24f
    const val EP_META = 19f
    /** .person 104px; b 19px; span 17px. */
    const val PERSON = 104f
    const val PERSON_NAME = 19f
    const val PERSON_ROLE = 17f
    /** .facts margin-top --space-10 40px, padding-top --space-6 24px, gap 22px 32px. Native TV reads
     *  larger than web (.k 10.5px, .v 14px): label 20px, value 26px, readable from the couch. */
    const val FACT_K = 20f
    const val FACT_V = 26f

    // Person / search / list pages.
    /** .page-title 44px; .search-input clamp(22px,1.5vw,30px) = 28.8px; .result-count 20px; .empty 22px. */
    const val PAGE_TITLE = 44f
    const val SEARCH_INPUT = 28.8f
    const val SUMMARY = 20f
    /** Search people line photo: web .search-person-photo, --control-h (TV 44px) - --space-2 (8px). */
    const val SEARCH_PERSON = 36f
}

/**
 * Web dpad.js cardBelow(): in the next row, the card with the most horizontal
 * overlap with the focused one wins, then the nearest centre. Returns null when
 * the row has no candidate on screen.
 */
internal fun <K> pickBelow(fromLeft: Float, fromRight: Float, candidates: List<Pair<K, Pair<Float, Float>>>): K? {
    val cx = (fromLeft + fromRight) / 2f
    var best: K? = null
    var bestOverlap = -1f
    var bestDx = Float.MAX_VALUE
    for ((k, span) in candidates) {
        val (l, r) = span
        val overlap = maxOf(0f, minOf(fromRight, r) - maxOf(fromLeft, l))
        val dx = kotlin.math.abs((l + r) / 2f - cx)
        if (overlap > bestOverlap || (overlap == bestOverlap && dx < bestDx)) {
            best = k; bestOverlap = overlap; bestDx = dx
        }
    }
    return best
}

/**
 * The next row to move to from slot [from] in direction [dir] (+1 down, -1 up),
 * skipping rows with nothing focusable (still loading). null at the top or
 * bottom of the page: web dpad.js never sends a vertical move from the page
 * into the side rail, so the caller consumes the key and focus stays put.
 */
internal fun nextSlot(from: Int, dir: Int, focusable: List<Boolean>): Int? {
    var j = from + dir
    while (j in focusable.indices) {
        if (focusable[j]) return j
        j += dir
    }
    return null
}

/** Web rail: Up/Down stay inside it with no wrap; Left from the rail goes nowhere. */
internal fun railStep(at: Int, dir: Int, size: Int): Int = (at + dir).coerceIn(0, size - 1)

/** Non-tab screens return to their parent tab; standalone details default to Home. */
internal fun railEntryIndex(current: Int, ancestors: List<Int>): Int =
    if (current >= 0) current else ancestors.firstOrNull { it >= 0 } ?: 1

/** Where focus lands when the search screen opens: the first usable thing, never stale results. */
internal enum class SearchEntry { RESULT, RECENT, TRENDING, RETRY, FIELD }

/** What the remote lands on. OPENED: the card or person opened last, so Back returns to it. */
internal enum class SearchTarget { OPENED, FIRST_RESULT, FIRST_CARD, RECENT, RETRY, FIELD }

/** Back from a card restores that card whenever it is still shown, recent chips or not. */
internal fun searchTarget(entry: SearchEntry, opened: Boolean): SearchTarget = when (entry) {
    SearchEntry.RESULT -> if (opened) SearchTarget.OPENED else SearchTarget.FIRST_RESULT
    SearchEntry.RECENT -> if (opened) SearchTarget.OPENED else SearchTarget.RECENT
    SearchEntry.TRENDING -> if (opened) SearchTarget.OPENED else SearchTarget.FIRST_CARD
    SearchEntry.RETRY -> SearchTarget.RETRY
    SearchEntry.FIELD -> SearchTarget.FIELD
}
internal fun searchEntry(query: String, resultsFor: String, loading: Boolean, count: Int, failed: Boolean, recent: Int, trending: Int): SearchEntry {
    val q = query.trim()
    return when {
        query.isBlank() -> if (recent > 0) SearchEntry.RECENT else if (trending > 0) SearchEntry.TRENDING else SearchEntry.FIELD
        !loading && count > 0 && q == resultsFor -> SearchEntry.RESULT
        failed -> SearchEntry.RETRY
        // No results for this query: the trending grid under the message.
        !loading && q == resultsFor && q.length >= com.chitram.app.ui.common.SearchModel.MIN_QUERY -> if (trending > 0) SearchEntry.TRENDING else SearchEntry.FIELD
        else -> SearchEntry.FIELD
    }
}

/**
 * TV search field value (2026-12-19). BasicTextField(String) built
 * TextFieldValue(query), cursor 0, each time TvSearch came back (Back from
 * Detail) while SearchVm kept the query. The TV keyboard then showed no text
 * before the cursor and Backspace deleted nothing. [openSearchField] fixes that:
 * the keyboard only ever opens through it, with the cursor at the end.
 *
 * Text set from outside (recent chip, Back from Detail, Clear) gets the cursor
 * at 0, never at its end. Crash 2026-12-19: a recent chip set "RRR" with the
 * cursor at 3; the chip left composition and focus fell to the field in the same
 * frame, before the field had laid out the new text. Compose 1.7.6 then asked the
 * old layout (of "") for the box at offset 2 (CoreTextField focus ->
 * bringSelectionEndIntoView): IllegalArgumentException offset(2) out of bounds
 * [0, 0). Offset 0 never reads the layout. The field's own edits stay as they are.
 */
internal fun syncSearchField(prev: androidx.compose.ui.text.input.TextFieldValue?, query: String): androidx.compose.ui.text.input.TextFieldValue =
    if (prev != null && prev.text == query) prev
    else androidx.compose.ui.text.input.TextFieldValue(query, androidx.compose.ui.text.TextRange.Zero)

/** Opening the keyboard: the whole old query, cursor at the end, so Backspace clears it. */
internal fun openSearchField(v: androidx.compose.ui.text.input.TextFieldValue): androidx.compose.ui.text.input.TextFieldValue =
    androidx.compose.ui.text.input.TextFieldValue(v.text, androidx.compose.ui.text.TextRange(v.text.length))
