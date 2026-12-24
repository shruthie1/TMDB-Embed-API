package com.chitram.app.update

/**
 * The update bar at the top of the app (phone and TV): one line of text, an
 * optional second line, the actions and a Dismiss button. Pure, JVM-tested in
 * UpdateBarTest; PhoneApp and TvApp only draw it.
 */
data class BarModel(
    val title: String,
    val detail: String?,
    val actions: List<PromptAction>,
    val dismissible: Boolean,
    /** 0..1 while downloading, else null. */
    val progress: Float?,
) {
    /** D-pad stops on TV: the actions, then Dismiss. */
    val stops: Int get() = actions.size + if (dismissible) 1 else 0
}

object UpdateBar {
    const val TV_PERMISSION_PATH = "Settings > My Fire TV > Developer options > Apps from Unknown Sources. Then press Try again."
    const val PHONE_PERMISSION = "Turn on Allow from this source, then come back."

    /** null: no bar (no release offered, or a check without one). */
    fun model(st: UpdateState, isTv: Boolean): BarModel? {
        val r = st.release ?: return null
        val v = r.versionName
        val optional = !st.mandatory
        val acts = PromptAction.of(st)
        return when (st) {
            is UpdateState.Available ->
                if (st.mandatory) BarModel("Update to $v to keep watching", "This version is no longer supported.", acts, false, null)
                else BarModel("Chitram $v is available", null, acts, true, null)
            is UpdateState.Downloading -> {
                val pct = UpdateText.pct(st.done, st.total)
                BarModel("Downloading $v", "$pct%", acts, optional, pct / 100f)
            }
            is UpdateState.Ready -> BarModel("Chitram $v is ready to install", null, acts, optional, null)
            is UpdateState.Installing -> BarModel("Opening the installer", null, acts, false, null)
            is UpdateState.NeedsPermission -> BarModel("Allow Chitram to install updates", if (isTv) TV_PERMISSION_PATH else PHONE_PERMISSION, acts, optional, null)
            is UpdateState.Failed -> BarModel("Update did not finish", st.message, acts, optional, null)
            else -> null
        }
    }
}

/**
 * TV D-pad rules for the bar. It never takes focus by itself: Up from the
 * page's top row (focus did not move) enters it; Left/Right walk its buttons
 * and stop at the ends; Up stays; Down and Back return to where the viewer was.
 */
object UpdateBarFocus {
    enum class Key { LEFT, RIGHT, UP, DOWN, BACK, OTHER }

    sealed interface Move {
        data class To(val index: Int) : Move
        /** Back to the page, to the item focused before Up. */
        data object Page : Move
        /** Consumed, focus stays. */
        data object Stay : Move
        /** Not the bar's key. */
        data object Pass : Move
    }

    /** Appearing or changing never requests focus. */
    const val FOCUS_ON_SHOW = false

    fun onKey(k: Key, index: Int, stops: Int): Move = when (k) {
        Key.LEFT, Key.RIGHT -> if (stops <= 0) Move.Page else Move.To(PromptAction.step(index, stops, right = k == Key.RIGHT))
        Key.UP -> Move.Stay
        Key.DOWN, Key.BACK -> Move.Page
        Key.OTHER -> Move.Pass
    }

    /** Up on the page goes to the bar only when it shows and the page did not move focus (the top row). */
    fun upToBar(barShown: Boolean, pageHasFocus: Boolean, focusMoved: Boolean): Boolean = barShown && pageHasFocus && !focusMoved

    /**
     * The bar's buttons changed (Update pressed, download done). If the viewer
     * is in the bar, focus stays there on the same slot, clamped; with no
     * button left it goes back to the page. Otherwise nothing moves.
     */
    fun afterChange(holding: Boolean, index: Int, stops: Int): Move = when {
        !holding -> Move.Stay
        stops <= 0 -> Move.Page
        else -> Move.To(index.coerceIn(0, stops - 1))
    }
}
