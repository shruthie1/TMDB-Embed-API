package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Favourites
import com.chitram.app.data.Lift
import com.chitram.app.data.ProviderRecords
import com.chitram.app.data.favourite
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawByteCheck
import com.chitram.app.data.RawStream
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.PlayPolicy
import com.chitram.app.resolve.ResolveConfig
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File

/**
 * Weighted order on the APK (docs/provider-architecture.md section 6, favourites spec):
 * the shared cases of test/fixtures/order-cases.json, and items 2 to 8 of the spec.
 * Web twin: web/lib/player/lift.js and its test.
 */
class WeightedOrderTest {
    private fun repo(path: String) = listOf(File("../$path"), File("../../$path")).first { it.exists() }.readText()

    @Before fun clean() { Favourites.set(emptySet()); Lift.use(emptyMap()); ProviderRecords.use(ProviderRecords.SHIPPED) }
    @After fun reset() = clean()

    // ---- Item 1: the shared cases --------------------------------------------

    private fun facts(o: JsonObject?): Lift.Facts =
        Lift.Facts(o?.get("bad")?.jsonPrimitive?.doubleOrNull, o?.get("learned")?.jsonPrimitive?.doubleOrNull, o?.get("step")?.jsonPrimitive?.doubleOrNull)

    @Test fun everySharedCasePasses() {
        val cases = Api.json.parseToJsonElement(repo("test/fixtures/order-cases.json")).jsonObject["cases"]!!.jsonArray
        assertTrue(cases.size >= 12)
        for (c in cases) {
            val o = c.jsonObject
            val rows = o["rows"]!!.jsonArray.map { it.jsonObject }
            val items = rows.map { Lift.Item(it["group"]!!.jsonPrimitive.content, it["lift"]!!.jsonPrimitive.doubleOrNull!!, facts(it["facts"] as? JsonObject)) }
            val got = Lift.order(items, Lift.weightsOf(o["weights"])).map { rows[it]["id"]!!.jsonPrimitive.content }
            assertEquals(o["name"]!!.jsonPrimitive.content, o["want"]!!.jsonArray.map { it.jsonPrimitive.content }, got)
        }
    }

    @Test fun defaultsAreTheServersFile() {
        val file = Api.json.parseToJsonElement(repo("lib/ordering/defaults.json")).jsonObject
        assertEquals(file.mapValues { it.value.jsonPrimitive.doubleOrNull }, Lift.DEFAULTS)
    }

    @Test fun weightsAreHeldAndABadValueIsTheDefault() {
        val w = Lift.weightsOf(JsonObject(mapOf("favourite" to JsonPrimitive(99), "direct" to JsonPrimitive(-1), "admin" to JsonPrimitive("x"), "quality" to JsonPrimitive(0.25))))
        assertEquals(10.0, w["favourite"]); assertEquals(0.0, w["direct"]); assertEquals(Lift.DEFAULTS["admin"], w["admin"]); assertEquals(0.25, w["quality"])
        assertEquals(Lift.DEFAULTS, Lift.weightsOf(null))
        assertEquals(Lift.DEFAULTS, Lift.weightsOf(JsonArray(emptyList())))
    }

    @Test fun qualityStepsMatchTheServer() {
        assertEquals(listOf(0, 0, 1, 2, 3, 4, 5, 5), listOf(0, 360, 480, 720, 1080, 1440, 2160, 4320).map(Lift::qualityStep))
    }

    // ---- Item 6: weights from the live config ----------------------------------

    @Test fun liveConfigOrderingReplacesTheDefaults() {
        val cfg = ResolveConfig.parse("""{"version":8,"ordering":{"favourite":4,"direct":"no","quality":20}}""")
        assertEquals(4.0, cfg.ordering["favourite"]); assertEquals(Lift.DEFAULTS["direct"], cfg.ordering["direct"]); assertEquals(10.0, cfg.ordering["quality"])
        assertEquals(Lift.DEFAULTS, ResolveConfig.parse("""{"version":8}""").ordering)
        Lift.use(cfg.ordering)
        assertEquals(4.0, Lift.weights["favourite"])
    }

    // ---- Rows ------------------------------------------------------------------

    private val all = CodecSupport { _, _ -> true }
    private var n = 0
    private fun row(p: String, q: String, langs: List<String> = listOf("Telugu"), direct: Boolean = false, container: String = "hls",
                    facts: String? = null, sel: Boolean = false, refused: Boolean = false, device: String? = null): Source {
        val raw = RawStream(url = "https://vm/m3u8-proxy?x=${n++}", provider = p, quality = q, languages = langs, container = container, selectableAudio = sel,
            directUrl = if (direct) "https://up/$p-$q-$n" else null, byteCheck = if (refused) RawByteCheck(false, "http 403") else null,
            rankFacts = facts?.let { Api.json.parseToJsonElement(it) })
        val s = Ranking.toSource(raw, n, all)!!
        return if (device != null) s.copy(onDevice = device, directUrl = null) else s
    }
    private fun ids(l: List<Source>) = l.map { "${it.provider}-${it.quality}" }
    private fun rank(vararg r: Source) = ids(Ranking.rank(r.toList(), "Telugu"))

    // ---- Item 5: facts ---------------------------------------------------------

    @Test fun serverFactsAreReadAndAMissingOneFallsBackToTheHeight() {
        val s = row("castletv", "1080p", facts = """{"bad":1.25,"learned":"x","step":3}""")
        assertEquals(Lift.Facts(1.25, null, 3.0), s.rankFacts)
        val d = row("mapple", "720p")
        assertNull(d.rankFacts)
        assertEquals(Lift.Facts(0.0, null, 2.0), Ranking.facts(d))
        assertEquals(Lift.BAD_FULL, Ranking.facts(row("vidrock", "720p", refused = true)).bad)
    }

    // ---- Item 7: today's order -------------------------------------------------

    private fun mixed(direct: Boolean) = listOf(
        row("vidrock", "720p", listOf("Hindi"), direct),
        row("castletv", "1080p", direct = direct, sel = true),
        row("multimovies", "2160p", direct = direct, container = "mp4"),
        row("netmirror", "480p", direct = direct, refused = true),
        row("hubcloud", "1080p", listOf("Tamil"), direct),
        row("vidrift", "720p", direct = direct),
    )

    @Test fun noFavouriteAndEveryRowDirectIsTodaysOrder() {
        for (d in listOf(true, false)) {
            val rows = mixed(d)
            val today = rows.sortedWith(compareBy<Source> { if (it.unsupported) 1 else 0 }.thenBy { Ranking.tier(it, "Telugu") }
                .thenBy { Ranking.langRankOrder(it) }.thenBy { if (it.bytesRefused) 1 else 0 }.thenBy { if (it.progressive) 1 else 0 })
            assertEquals(ids(today), ids(Ranking.rank(rows, "Telugu")))
            assertEquals(1, rows.map { Ranking.deviceLift(it) }.distinct().size)
            val menu = rows.sortedWith(compareBy<Source> { if (it.unsupported) 1 else 0 }
                .thenBy { if (Ranking.playableAudioLanguages(it).any { l -> Ranking.sameLanguage(l, "Telugu") }) 0 else 1 }
                .thenBy { if (it.bytesRefused) 1 else 0 }.thenByDescending { Ranking.height(it) }.thenBy { if (it.progressive) 1 else 0 })
            assertEquals(ids(menu), ids(Ranking.menuOrder(rows)))
        }
    }

    // ---- Items 3 and 4 ---------------------------------------------------------

    @Test fun favouriteOneStepLowerPlaysFirst() {
        Favourites.set(setOf("vidrift"))
        assertEquals(listOf("vidrift-720p", "castletv-1080p"),
            rank(row("castletv", "1080p", facts = """{"bad":0,"learned":1,"step":3}"""), row("vidrift", "720p", facts = """{"bad":0,"learned":1,"step":2}""")))
    }

    @Test fun directPassesAProxiedRowOneStepBetter() {
        assertEquals(listOf("vidrift-720p", "castletv-1080p"),
            rank(row("castletv", "1080p", facts = """{"bad":0,"learned":1,"step":3}"""), row("vidrift", "720p", direct = true, facts = """{"bad":0,"learned":1,"step":2}""")))
    }

    @Test fun aRecordThatNeedsTheProxyIsNotDirect() {
        val r = row("vidrift", "720p", direct = true)
        assertTrue(Ranking.directHere(r))
        ProviderRecords.use(ProviderRecords.SHIPPED.mapValues { (k, v) -> if (k == "vidrift") v.copy(needsProxy = true) else v })
        assertEquals(false, Ranking.directHere(r))
        assertEquals(0.0, Ranking.deviceLift(r), 0.0)
    }

    @Test fun onlyTeluguProxiedStillBeatsADirectHindiFavourite() {
        Favourites.set(setOf("vidrock"))
        assertEquals(listOf("castletv-480p", "vidrock-2160p"),
            rank(row("vidrock", "2160p", listOf("Hindi"), direct = true), row("castletv", "480p", facts = """{"bad":5,"learned":0,"step":1}""")))
    }

    @Test fun aFavouriteThatFailedStaysBelow() {
        Favourites.set(setOf("vidrift"))
        assertEquals(listOf("castletv-1080p", "vidrift-1080p"),
            rank(row("castletv", "1080p", facts = """{"bad":0,"learned":1,"step":3}"""), row("vidrift", "1080p", facts = """{"bad":5,"learned":1,"step":3}""")))
        // bytesRefused is facts.bad = 5, not a group: same result with no server facts.
        assertEquals(listOf("castletv-1080p", "vidrift-1080p"), rank(row("castletv", "1080p"), row("vidrift", "1080p", refused = true)))
    }

    @Test fun passingABetterTeluguTierCostsHalfAPointPerTier() {
        // Tier 1 (selectable Telugu) above tier 2 (Telugu only). Direct lift 1.5 > step 1 + tier 0.5? No: 1.5 is not more than 1.5.
        assertEquals(listOf("castletv-1080p", "vidrift-720p"),
            rank(row("castletv", "1080p", sel = true, facts = """{"bad":0,"learned":1,"step":3}"""), row("vidrift", "720p", direct = true, facts = """{"bad":0,"learned":1,"step":2}""")))
        // Same tier: it passes.
        assertEquals(listOf("vidrift-720p", "castletv-1080p"),
            rank(row("castletv", "1080p", facts = """{"bad":0,"learned":1,"step":3}"""), row("vidrift", "720p", direct = true, facts = """{"bad":0,"learned":1,"step":2}""")))
    }

    @Test fun passingAnHlsRowWithAProgressiveOneCostsHalfAPoint() {
        assertEquals(listOf("castletv-1080p", "multimovies-720p"),
            rank(row("castletv", "1080p", facts = """{"bad":0,"learned":1,"step":3}"""), row("multimovies", "720p", direct = true, container = "mp4", facts = """{"bad":0,"learned":1,"step":2}""")))
        assertEquals(listOf("multimovies-1080p", "castletv-1080p"),
            rank(row("castletv", "1080p", facts = """{"bad":0,"learned":1,"step":3}"""), row("multimovies", "1080p", direct = true, container = "mp4", facts = """{"bad":0,"learned":1,"step":3}""")))
    }

    @Test fun vaplayerStillGoesAfterTheOtherRows() {
        Favourites.set(setOf("vaplayer"))
        assertEquals(listOf("castletv-720p", "VaPlayer-1080p"), rank(row("castletv", "720p"), row("VaPlayer", "1080p", device = "VaPlayer")))
    }

    @Test fun rankLastComesFromTheRecord() {
        ProviderRecords.use(ProviderRecords.parse(Api.json.parseToJsonElement(
            """[{"id":"mapple","client":{"rankLast":true}},{"id":"vaplayer","client":{"rankLast":false}}]""")))
        // mapple now goes after the other rows; VaPlayer no longer does.
        assertEquals(listOf("castletv-1080p", "mapple-1080p"), rank(row("castletv", "1080p"), row("mapple", "1080p", device = "mapple")))
        assertEquals(listOf("VaPlayer-1080p", "castletv-1080p"), rank(row("VaPlayer", "1080p", device = "VaPlayer"), row("castletv", "1080p")))
    }

    @Test fun aDeviceRowCountsAsDirect() {
        assertEquals(listOf("mapple-1080p", "castletv-1080p"), rank(row("castletv", "1080p"), row("mapple", "1080p", device = "mapple")))
    }

    @Test fun aLengthSuspectOrUnsupportedRowIsNeverLifted() {
        Favourites.set(setOf("vidrift"))
        val suspect = row("vidrift", "1080p").copy(lengthSuspect = true)
        assertEquals(listOf("castletv-720p", "vidrift-1080p"), ids(Ranking.rank(listOf(row("castletv", "720p"), suspect), "Telugu")))
        val bad = row("vidrift", "1080p").copy(unsupported = true)
        assertEquals(listOf("castletv-720p", "vidrift-1080p"), ids(Ranking.rank(listOf(row("castletv", "720p"), bad), "Telugu")))
    }

    // ---- Item 2: the server menu agrees ----------------------------------------

    @Test fun theMenuLiftsTheFavouriteToo() {
        val rows = listOf(row("castletv", "1080p", facts = """{"bad":0,"learned":1,"step":3}"""), row("vidrift", "720p", facts = """{"bad":0,"learned":1,"step":2}"""))
        assertEquals(listOf("castletv-1080p", "vidrift-720p"), ids(Ranking.menuOrder(rows)))
        Favourites.set(setOf("vidrift"))
        assertEquals(listOf("vidrift-720p", "castletv-1080p"), ids(Ranking.menuOrder(rows)))
        // Never above playable Telugu.
        val hindi = row("vidrock", "2160p", listOf("Hindi"))
        Favourites.set(setOf("vidrock"))
        assertEquals("castletv-1080p", ids(Ranking.menuOrder(rows + hindi)).first())
    }

    // ---- Item 8: unchanged rules -----------------------------------------------

    @Test fun theLastPlayedServerStillOpensFirstInTheTeluguGroup() {
        Favourites.set(setOf("vidrift"))
        val out = Ranking.merge(listOf(row("castletv", "1080p"), row("vidrift", "1080p"), row("multimovies", "1080p")), emptyList(), "Telugu", pin = "multimovies", manual = true)
        assertEquals("multimovies-1080p", ids(out).first())
        assertEquals("vidrift-1080p", ids(out)[1])
    }

    // ---- Favourites: an admin setting in the live provider records (owner 2026-12-26) ----

    private fun live(entries: String) = ResolveConfig.parse("""{"version":8,"providers":[$entries]}""").also { ProviderRecords.use(it.providers, it.favourites) }

    @Test fun aFavouriteInTheLiveListLiftsItsRows() {
        val cfg = live("""{"id":"vidrift","favourite":true},{"id":"castletv","favourite":"yes"},{"id":"multimovies","favourite":1},{"id":"vidrift","favourite":false}""")
        assertEquals(setOf("vidrift"), cfg.favourites)
        assertTrue(ProviderRecords.get("vidrift")!!.favourite)
        assertTrue(!ProviderRecords.get("castletv")!!.favourite)
        val rows = listOf(row("castletv", "1080p"), row("vidrift", "1080p"))
        assertEquals("castletv-1080p", ids(Ranking.rank(rows, "Telugu")).first())
        Favourites.begin()
        assertEquals(setOf("vidrift"), Favourites.active)
        assertEquals("vidrift-1080p", ids(Ranking.rank(rows, "Telugu")).first())
    }

    @Test fun noFavouriteByDefault() {
        assertEquals(emptySet<String>(), ResolveConfig.parse("""{"version":8}""").favourites)
        assertTrue(ProviderRecords.SHIPPED.values.none { ProviderRecords.favourite(it.id) })
        Favourites.begin()
        assertEquals(emptySet<String>(), Favourites.active)
    }

    @Test fun anOffOrUnknownFavouriteDoesNothing() {
        live("""{"id":"vidrift","favourite":true,"state":"off"},{"id":"zzz","favourite":true}""")
        Favourites.begin()
        assertEquals(emptySet<String>(), Favourites.active)
    }

    @Test fun aLiveChangeWaitsForTheNextTitle() {
        live("""{"id":"vidrift","favourite":true}""")
        Favourites.begin()
        live("""{"id":"vidrift","favourite":false}""")
        val rows = listOf(row("castletv", "1080p"), row("vidrift", "1080p"))
        assertEquals("vidrift-1080p", ids(Ranking.rank(rows, "Telugu")).first())
        Favourites.begin()
        assertEquals("castletv-1080p", ids(Ranking.rank(rows, "Telugu")).first())
    }

    @Test fun viewersSeeNoFavouritesTextOrStar() {
        fun src(rel: String) = listOf(File("src/main/java/com/chitram/app/$rel"), File("app/src/main/java/com/chitram/app/$rel")).first { it.exists() }.readText()
        for (rel in listOf("ui/common/Settings.kt", "ui/phone/PhoneApp.kt", "ui/tv/TvApp.kt", "ui/common/PlayerScreen.kt", "ui/common/PlayerMenuLayout.kt")) {
            assertTrue(rel, !src(rel).contains("avourite"))
        }
        assertTrue(!src("ui/common/PlayerScreen.kt").contains("Icons.Filled.Star"))
        val menuItem = Regex("""data class MenuItem\([^)]*\)""").find(src("player/PlayerVm.kt"))!!.value
        assertTrue(menuItem, !menuItem.contains("avourite"))
        // Never stored on the device.
        assertTrue(!src("App.kt").contains("avourite"))
        assertTrue(!src("data/Favourites.kt").contains("KeyValue"))
    }

    @Test fun failoverWalksTheRankedListAndAFailedFavouriteFallsThrough() {
        Favourites.set(setOf("vidrift"))
        val ranked = Ranking.rank(listOf(row("castletv", "720p"), row("multimovies", "1080p"), row("vidrift", "720p")), "Telugu")
        assertEquals(listOf("vidrift-720p", "castletv-720p", "multimovies-1080p"), ids(ranked))
        // Playing 1080p used to pick the nearest height first; now the ranked order stands.
        assertEquals(listOf("vidrift-720p", "castletv-720p", "multimovies-1080p"), ids(PlayPolicy.ordered(ranked, emptySet(), "Telugu", 1080)))
        // The favourite failed: the next row of the ranked list.
        assertEquals("castletv-720p", PlayPolicy.nextAlive(ranked, setOf(ranked[0].id), "Telugu", 480)?.let { "${it.provider}-${it.quality}" })
    }

    @Test fun withEveryLiftEqualFailoverKeepsTheHeightMatch() {
        val rows = Ranking.rank(listOf(row("castletv", "720p"), row("multimovies", "1080p")), "Telugu")
        assertEquals("multimovies-1080p", ids(PlayPolicy.ordered(rows, emptySet(), "Telugu", 1080)).first())
    }

    // ---- Admin order reaches rows found on the device (review 2026-12-26) -----
    // The server lifts its own rows by admin order; a device row (Mapple, NetMirror)
    // never passed through it. The device adds the same admin lift: favourite +
    // direct + admin, as test/fixtures/order-cases.json says. Web twin:
    // web/test/favouriteOrder.test.js "admin order".

    @Test fun adminOrderLiftsADeviceRow() {
        live("""{"id":"mapple","order":1}""")
        Favourites.begin()
        assertEquals(1.0, Favourites.admin("mapple"), 1e-9)
        assertEquals(0.0, Favourites.admin("castletv"), 1e-9)
        // Same language, quality and direct play: the top admin order goes first.
        assertEquals(listOf("mapple-1080p", "castletv-1080p"), rank(row("castletv", "1080p", direct = true), row("mapple", "1080p", device = "mapple")))
        // Two quality steps lower: the better picture still plays first (section 6 table).
        assertEquals(listOf("castletv-1080p", "mapple-480p"), rank(row("castletv", "1080p", direct = true), row("mapple", "480p", device = "mapple")))
        // Never above playable Telugu.
        assertEquals("castletv-720p", rank(row("castletv", "720p", direct = true), row("mapple", "1080p", listOf("Hindi"), device = "mapple")).first())
    }

    @Test fun adminLiftIsTheServersShareFirstFullLastLeast() {
        live("""{"id":"castletv","order":2},{"id":"mapple","order":1},{"id":"vidrift","order":3}""")
        Favourites.begin()
        assertEquals(1.0, Favourites.admin("mapple"), 1e-9)
        assertEquals(2.0 / 3, Favourites.admin("castletv"), 1e-9)
        assertEquals(1.0 / 3, Favourites.admin("vidrift"), 1e-9)
        assertEquals(Lift.weights.getValue("direct") + Lift.weights.getValue("admin") * 2.0 / 3,
            Ranking.deviceLift(row("castletv", "1080p", direct = true)), 1e-9)
        // A lower admin order does not pass a higher one.
        assertEquals(listOf("mapple-1080p", "castletv-1080p"), rank(row("mapple", "1080p", device = "mapple"), row("castletv", "1080p", direct = true)))
    }

    // A title opened before the first config was read holds only shipped records: no
    // custom server and no admin order. Web twin: web/test/adminOrderRanking.test.js.
    @Test fun aTitleOpenedBeforeTheConfigGetsTheAdminOrderWhenItArrives() {
        ProviderRecords.resetToShipped()
        Favourites.begin()
        assertEquals(0.0, Favourites.admin("myjson"), 1e-9)
        live(CUSTOM)
        assertEquals(1.0, Favourites.admin("myjson"), 1e-9)
        assertEquals(listOf("myjson-1080p", "castletv-1080p"), rank(row("castletv", "1080p"), row("myjson", "1080p")))
    }

    @Test fun rowsRankedBeforeTheConfigKeepTheirOrderForTheTitle() {
        ProviderRecords.resetToShipped()
        Favourites.begin()
        assertEquals(listOf("castletv-1080p", "myjson-1080p"), rank(row("castletv", "1080p"), row("myjson", "1080p")))
        live(CUSTOM)
        assertEquals(listOf("castletv-1080p", "myjson-1080p"), rank(row("castletv", "1080p"), row("myjson", "1080p")))
        Favourites.begin()
        assertEquals(listOf("myjson-1080p", "castletv-1080p"), rank(row("castletv", "1080p"), row("myjson", "1080p")))
    }

    private val CUSTOM = """{"id":"myjson","label":"My Json","state":"on","order":1,"surfaces":{"web":true,"apk":true},"resolveOn":"server"}"""

    @Test fun adminOrderIsReadOncePerTitle() {
        live("""{"id":"mapple","order":1}""")
        Favourites.begin()
        live("""{"id":"castletv","order":1}""")
        assertEquals(listOf("mapple-1080p", "castletv-1080p"), rank(row("castletv", "1080p", direct = true), row("mapple", "1080p", device = "mapple")))
    }
}
