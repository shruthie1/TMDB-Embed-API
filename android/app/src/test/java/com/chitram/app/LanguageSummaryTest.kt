package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.player.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Servers row language line: three names, no visible "+N" (2026-12-24). Runs the same
 * cases as web/test/components/languageSummary.test.jsx, from one file, so the
 * web and APK rules cannot drift.
 */
class LanguageSummaryTest {
    private fun web(path: String) = listOf(File("../web/test/fixtures/$path"), File("../../web/test/fixtures/$path")).first { it.exists() }.readText()
    private val spec = Api.json.parseToJsonElement(web("language-summary-cases.json")).jsonObject
    private fun JsonElement.strings() = jsonArray.map { it.jsonPrimitive.content }
    private fun JsonObject.str(k: String) = get(k)?.jsonPrimitive?.contentOrNull

    private val leoRow: Source by lazy {
        val leo = spec.getValue("leoRow").jsonObject
        val rows = Api.json.parseToJsonElement(web(leo.str("fixture")!!)).jsonObject.getValue("rows").jsonArray
        val raw = Api.json.decodeFromJsonElement(RawStream.serializer(), rows[leo.getValue("row").jsonPrimitive.int])
        Ranking.toSource(raw, 0, CodecSupport { _, _ -> true })!!.copy(id = "leo")
    }

    @Test fun maxMatchesWeb() = assertEquals(spec.getValue("max").jsonPrimitive.int, LanguageSummary.MAX)

    /** Hindi, then English, right after the picked and the preferred language (2026-12-24). */
    @Test fun fixedMatchesWeb() = assertEquals(spec.getValue("fixed").strings(), LanguageSummary.FIXED)

    @Test fun sharedCases() {
        val cases = spec.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 9)
        for (c in cases) {
            val name = c.str("name")
            val s = LanguageSummary.of(c.getValue("languages").strings(), c.str("lead"), c.str("preferred"), c.getValue("order").strings())
            assertEquals(name, c.str("text"), s.text)
            assertEquals(name, c.getValue("more").jsonPrimitive.int, s.more)
            // No visible "+N" (user, 2026-12-24: "keep it compact slim"); TalkBack keeps the list.
            assertEquals(name, s.text, s.displayText)
            assertFalse(name, Regex("\\+\\d").containsMatchIn(s.displayText))
            assertEquals(name, c.getValue("count").jsonPrimitive.int, s.all.size)
            assertEquals(name, if (s.more > 0) "${s.all.size} audio languages: ${s.all.joinToString(", ")}" else "", s.label)
        }
    }

    @Test fun leoRowFullNamesTeluguFirstPlus24() {
        val leo = spec.getValue("leoRow").jsonObject
        val names = MenuPresentation.languages(listOf(leoRow))
        assertEquals(leo.getValue("count").jsonPrimitive.int, names.size)
        // Full names, never a bare code such as "Cs".
        assertEquals(emptyList<String>(), names.filter { Regex("^[A-Za-z]{2,3}$").matches(it) })
        val s = LanguageSummary.of(names, leo.str("lead"), leo.str("preferred"), leo.getValue("order").strings())
        assertEquals(leo.str("text"), s.text)
    }

    // ---- PlayerVm.serverItems (guard tests on the source) --------------------

    private fun main(path: String) = listOf(File("src/main/java/com/chitram/app/$path"), File("app/src/main/java/com/chitram/app/$path")).first { it.exists() }.readText()
    private val vm by lazy { main("player/PlayerVm.kt") }
    private val serverItems by lazy { vm.substring(vm.indexOf("fun serverItems("), vm.indexOf("/** On-device provider name whose Check is running")) }

    @Test fun serverItemsSummariseLanguagesThemselves() {
        assertTrue(serverItems.contains("LanguageSummary.of("))
        assertTrue(serverItems.contains("a11y = langs.label"))
        // Rule 1: the summary is display only; the source still carries every language.
        assertEquals(27, MenuPresentation.languages(listOf(leoRow)).size)
        val s = LanguageSummary.of(MenuPresentation.languages(listOf(leoRow)), "Telugu", "Telugu", AudioChoice.order(null, emptyList()))
        assertEquals("Telugu, Hindi, English", s.displayText)
        assertTrue(s.label.startsWith("27 audio languages: Telugu, Hindi, English, "))
    }

    @Test fun moreStreamsPendingIsSaidOnceNotOnEveryRow() {
        assertFalse(serverItems.contains("if (source.incomplete) \"More streams pending\" else null"))
        assertEquals(1, Regex("More streams pending").findAll(serverItems).count())
        assertTrue(serverItems.contains("group = pending"))
    }

    @Test fun theScreenNoLongerRewritesServerRows() {
        val screen = main("ui/common/PlayerScreen.kt")
        assertFalse(screen.contains("compactServerItems"))
        assertFalse(main("player/MenuPresentation.kt").contains("compactServerItems"))
        assertTrue(screen.contains("Menu.Server -> vm.serverItems(serverProvider, refreshTick)"))
        // TalkBack still hears every language.
        assertTrue(screen.contains("item.a11y.takeIf { it.isNotEmpty() }?.let { contentDescription = \"\${item.label}. \${item.detail}. \$it\" }"))
    }

    // ---- One line on a server card (2026-12-24) ------------------------------
    // User: "only a single line and everything should overflow should be hidden".
    // Only the names give way (ellipsis); count, quality and notes stay whole.

    @Test fun lineSplitsDrilledRow() {
        assertEquals(LanguageSummary.Line("1080p · ", "Telugu, Hindi, English", " · VidBolt"),
            LanguageSummary.line("1080p · Telugu, Hindi, English · VidBolt"))
        assertEquals(LanguageSummary.Line("Netflix · 720p · ", "Telugu, English", ""),
            LanguageSummary.line("Netflix · 720p · Telugu, English"))
    }

    @Test fun lineSplitsProviderRow() {
        assertEquals(LanguageSummary.Line("1 stream · ", "Telugu, Hindi, English", ""),
            LanguageSummary.line("1 stream · Telugu, Hindi, English"))
    }

    @Test fun lineWithoutLanguagesKeepsTheWholeText() {
        for (d in listOf("1080p · Unknown audio · Not supported here", "Check streams on demand", ""))
            assertEquals(d, LanguageSummary.line(d).let { it.before + it.names + it.after })
        assertEquals("", LanguageSummary.line("1080p · Unknown audio").names)
    }

    @Test fun lineRoundTripsEveryServerItemDetail() {
        val s = LanguageSummary.of(MenuPresentation.languages(listOf(leoRow)), null, "Telugu", AudioChoice.order(null, emptyList()))
        val detail = listOf("1080p", s.displayText, "VidBolt").joinToString(" · ")
        val l = LanguageSummary.line(detail)
        assertEquals(detail, l.before + l.names + l.after)
        assertEquals("Telugu, Hindi, English", l.names)
    }

    @Test fun serverRowsDrawOneLineOtherMenusWrap() {
        val screen = main("ui/common/PlayerScreen.kt")
        val panel = screen.substring(screen.indexOf("private fun MenuPanel(")).let { it.substring(0, minOf(it.length, 20000)) }
        // Server rows: one Row, names shrink with an ellipsis, the rest never shrinks.
        assertTrue(panel.contains("val oneLine = menu == Menu.Server && (item.key.startsWith(\"src:\") || item.key.startsWith(\"group:\"))"))
        assertTrue(panel.contains("LanguageSummary.line(item.detail)"))
        assertTrue(panel.contains("Modifier.weight(1f, fill = false)"))
        assertTrue(Regex("""BasicText\(line\.names, style = detailStyle, maxLines = 1, overflow = TextOverflow\.Ellipsis""").containsMatchIn(panel))
        assertFalse(panel.contains("line.more"))
        assertTrue(Regex("""BasicText\(line\.before, style = detailStyle, maxLines = 1, softWrap = false""").containsMatchIn(panel))
        assertTrue(Regex("""BasicText\(line\.after, style = detailStyle, maxLines = 1, softWrap = false""").containsMatchIn(panel))
        // Audio, Quality, Subtitles keep the wrapping line (rule 1).
        assertTrue(panel.contains("else if (item.detail.isNotEmpty()) BasicText(item.detail, style = detailStyle)  // Rule 1: wraps, never cut"))
    }
}
