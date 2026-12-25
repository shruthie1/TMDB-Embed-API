package com.chitram.app

import androidx.compose.ui.input.key.Key
import com.chitram.app.ui.common.DetailFocus
import com.chitram.app.ui.common.PlayFocusLedger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Owner 2026-11-24: "focus on play and resume buttons on loading". On TV the
 * details page held no focus during the skeleton: Play was composed only once
 * the title landed, so the root fallback put focus on Back after 500 ms and
 * then Play took it when the record arrived (a visible jump).
 *
 * User 2026-12-25: while the page loads, the action row is a skeleton (Play,
 * My List and the round refresh as shapes), not a live Play. Nothing to press
 * or focus; Play takes focus when the title lands, wherever a D-pad key put it.
 * Web twin: web/test/components/playFocus.test.jsx.
 */
class PlayFocusTest {
    private fun src(rel: String) =
        listOf(File("src/main/java/com/chitram/app/$rel"), File("app/src/main/java/com/chitram/app/$rel")).first { it.exists() }.readText()

    private fun tvDetail(): String {
        val s = src("ui/tv/TvApp.kt")
        val start = s.indexOf("private fun TvDetail(")
        return s.substring(start, s.indexOf("\n}\n", start))
    }

    @Test fun playPressDependsOnTheLoadState() {
        assertEquals(DetailFocus.Press.PLAY, DetailFocus.press(loaded = true, failed = false))
        // A failed load shows one focusable "Try again" in Play's place.
        assertEquals(DetailFocus.Press.RETRY, DetailFocus.press(loaded = false, failed = true))
        // No queued play: loading has no button to press.
        assertEquals(listOf("PLAY", "RETRY"), DetailFocus.Press.values().map { it.name })
    }

    @Test fun actionRowIsASkeletonOnlyWhileLoading() {
        assertTrue(DetailFocus.skeleton(loaded = false, failed = false))
        assertFalse(DetailFocus.skeleton(loaded = true, failed = false))
        assertFalse("an error never leaves the row a skeleton", DetailFocus.skeleton(loaded = false, failed = true))
    }

    @Test fun labelDuringLoadingAndError() {
        assertEquals("Play", DetailFocus.label(loaded = false, failed = false, playLabel = "Play"))
        assertEquals("Try again", DetailFocus.label(loaded = false, failed = true, playLabel = "Play"))
        assertEquals("Resume S1 E3", DetailFocus.label(loaded = true, failed = false, playLabel = "Resume S1 E3"))
    }

    @Test fun focusOnLoadOnlyWhenPlayNeverHadIt() {
        // Play held focus already: do not re-request.
        assertFalse(DetailFocus.focusOnLoad(playFocusedBefore = 1, viewerOnContent = false, focusElsewhere = false))
        assertTrue(DetailFocus.focusOnLoad(playFocusedBefore = 0, viewerOnContent = false, focusElsewhere = false))
        // The viewer already moved to content below (web rule, review 2026-12-25): leave it.
        assertFalse(DetailFocus.focusOnLoad(playFocusedBefore = 0, viewerOnContent = true, focusElsewhere = false))
        // The viewer is in the rail or the update bar: leave it there too.
        assertFalse(DetailFocus.focusOnLoad(playFocusedBefore = 0, viewerOnContent = false, focusElsewhere = true))
    }

    // Review 2026-12-25: the count lived in a plain remember, so it carried from
    // title A to title B ("More like this") and from a failed load to Try again;
    // B then landed with nothing focused. The ledger is keyed per title and attempt.
    @Test fun ledgerAtoBUncached() {
        val l = PlayFocusLedger()
        l.reset("movie:1:0"); assertEquals(1, l.focused())
        l.reset("movie:2:0")
        assertTrue("B lands: Play takes focus", l.focusOnLoad(viewerOnContent = false, focusElsewhere = false))
    }

    @Test fun ledgerBBackToACached() {
        val l = PlayFocusLedger()
        l.reset("movie:1:0"); l.focused()
        l.reset("movie:2:0"); l.focused()
        l.reset("movie:1:0")
        assertTrue("A again (cached record): Play takes focus", l.focusOnLoad(viewerOnContent = false, focusElsewhere = false))
        // A cached record composes Play at once and entry focus lands: no second request.
        assertEquals(1, l.focused())
        assertFalse(l.focusOnLoad(viewerOnContent = false, focusElsewhere = false))
    }

    @Test fun ledgerTryAgainThenSuccess() {
        val l = PlayFocusLedger()
        l.reset("movie:1:0"); l.focused()           // "Try again" took focus on the failed load
        l.reset("movie:1:1")                        // pressed: a new attempt
        assertTrue(l.focusOnLoad(viewerOnContent = false, focusElsewhere = false))
        l.reset("movie:1:1")                        // recomposition with the same key keeps the count
        l.focused(); l.reset("movie:1:1")
        assertFalse(l.focusOnLoad(viewerOnContent = false, focusElsewhere = false))
    }

    @Test fun tvDetailKeysTheLedgerPerTitleAndAttempt() {
        val d = tvDetail()
        assertFalse("no plain remembered count", d.contains("playFocusCount"))
        assertTrue(d.contains("focusLedger.reset(\"\$type:\$id:\$attempt\")"))
        assertTrue("Try again starts a new attempt", Regex("""DetailFocus\.Press\.RETRY -> \{ attempt\+\+; vm\.retry\(\) \}""").containsMatchIn(d))
        assertTrue("content focus is tracked", d.contains("contentHasFocus = it.hasFocus"))
    }

    // Review 2026-12-25: LaunchedEffect(type, id) focused Play on its own when the
    // title loaded within ~0.5 s, even after the viewer moved. One rule for every path.
    @Test fun everyPlayFocusGoesThroughTheOneRule() {
        val d = tvDetail()
        assertEquals("one focus request for Play", 1, Regex("""playFocus\.focusWhenAttached\(""").findAll(d).count())
        val claim = d.substringAfter("suspend fun claimPlay()").substringBefore("\n        }")
        assertTrue(claim.contains("focusLedger.focusOnLoad(contentHasFocus && viewerMoved, focusElsewhere.value)"))
        // It stops as soon as Play holds focus or the viewer moves.
        assertTrue(claim.contains("landed = { !focusLedger.focusOnLoad(contentHasFocus && viewerMoved, focusElsewhere.value) }"))
        assertTrue(Regex("""LaunchedEffect\(type, id\) \{ claimPlay\(\)""").containsMatchIn(d))
        assertTrue(Regex("""LaunchedEffect\(t\.tmdbId\) \{\s*claimPlay\(\)""").containsMatchIn(d))
        assertTrue(Regex("""LaunchedEffect\(vm\.error\) \{ claimPlay\(\) \}""").containsMatchIn(d))
    }

    // User 2026-12-25 (1.2.104): the page opened on the first actor. The shell fallback focused
    // "the first control" (a cast card, left of Play), and the page took that for the viewer's choice.
    @Test fun onlyAnArrowKeyCountsAsTheViewersChoice() {
        val d = tvDetail()
        assertTrue(d.contains("var viewerMoved by remember(type, id, attempt) { mutableStateOf(false) }"))
        assertTrue(d.contains("if (t != null && e.type == KeyEventType.KeyDown && DetailFocus.isMove(e.key)) viewerMoved = true"))
        val shell = src("ui/tv/TvApp.kt").substringAfter("delay(if (s == Screen.Home) 4000 else 500)").substringBefore("railArmed = true")
        assertTrue("no fallback focus on a details page", Regex("""if \(s is Screen\.Detail\) .*\n\s*else if \(.*content\.focusWhenAttached""").containsMatchIn(shell))
        assertTrue("an arrow on the skeleton must not reach the rail", shell.contains("if (!contentHas) delay(DetailFocus.RAIL_WAIT_MS)"))
        assertTrue("page focus opens the rail at once", src("ui/tv/TvApp.kt").contains("contentHas = it.hasFocus; if (it.hasFocus) railArmed = true"))
        for (k in listOf(Key.DirectionUp, Key.DirectionDown, Key.DirectionLeft, Key.DirectionRight)) assertTrue(DetailFocus.isMove(k))
        for (k in listOf(Key.DirectionCenter, Key.Enter, Key.Back)) assertFalse(DetailFocus.isMove(k))
    }

    // Review 2026-12-25: both titles list the same card; going Back kept focus on it, off screen.
    @Test fun eachTitleGetsItsOwnDetailsPage() {
        val s = src("ui/tv/TvApp.kt")
        assertTrue(s.contains("is Screen.Detail -> key(s.type, s.id) { TvDetail(nav, s.type, s.id) }"))
        assertEquals("no other way in", 1, Regex("""(?<!fun )TvDetail\(""").findAll(s).count())
    }

    @Test fun shellTellsThePageWhenTheRailOrBarHoldsFocus() {
        val s = src("ui/tv/TvApp.kt")
        assertTrue(s.contains("LocalFocusElsewhere provides"))
        assertTrue(s.contains("railHas || barHolding.value"))
        assertTrue(s.contains("TvRail(nav, s, railArmed) { railHas = it }"))
    }

    @Test fun tvActionRowIsSkeletonShapesWhileLoading() {
        val d = tvDetail()
        val row = d.substringAfter("item(key = \"actions\")").substringBefore("if (t == null) return@LazyColumn")
        val gate = row.indexOf("DetailFocus.skeleton(")
        assertTrue("skeleton gate in the actions row", gate > 0)
        assertTrue("skeleton before the real Play", gate < row.indexOf("TvButton(DetailFocus.label("))
        val shapes = row.substring(gate, row.indexOf("TvButton(DetailFocus.label("))
        assertTrue("shapes are hidden from TalkBack", shapes.contains("clearAndSetSemantics"))
        assertFalse("shapes are not buttons", shapes.contains("TvButton("))
        assertFalse("no queued play", d.contains("playQueued"))
    }

    @Test fun tvPlayTakesFocusWhenTheTitleLandsOrFails() {
        val d = tvDetail()
        assertTrue(Regex("""if \(t != null\) LaunchedEffect\(t\.tmdbId\) \{\s*claimPlay\(\)""").containsMatchIn(d))
        assertTrue("Try again takes focus on a failed load", Regex("""LaunchedEffect\(vm\.error\) \{ claimPlay\(\) \}""").containsMatchIn(d))
    }

    @Test fun primaryActionRoutesLeftToRailWithoutChangingItsPressAction() {
        val d = tvDetail()
        val primary = d.substringAfter("modifier = Modifier.focusRequester(playFocus)").substringBefore("if (t == null) return@Row")
        assertTrue(primary.contains("e.key == Key.DirectionLeft"))
        assertTrue(primary.contains("railEntry.value?.let { it.requestFocus(); true } ?: false"))
        // Right/Up and missing-rail cases continue normal traversal; Centre plays or retries.
        assertTrue(primary.contains("else false"))
        assertTrue(primary.contains("DetailFocus.Press.PLAY"))
        assertTrue(primary.contains("DetailFocus.Press.RETRY"))
        assertFalse(primary.contains("DetailFocus.Press.QUEUE"))
    }

}
