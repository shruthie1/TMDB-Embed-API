package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.player.FailPolicy
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfig
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.TsAudioSwap
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/** data/ProviderRecords.kt: shipped values, the served `providers` list, off, bad data. */
class ProviderRecordsTest {
    private val codecs = CodecSupport { _, _ -> true }
    private fun row(provider: String, group: String? = null, label: String? = null, langs: List<String> = listOf("Telugu")) =
        Ranking.toSource(RawStream(url = "https://fixture/$provider.m3u8", provider = provider, languages = langs, providerGroup = group, serverLabel = label), 0, codecs)
    private fun served(entries: String) = ProviderRecords.parse(Json.parseToJsonElement("[$entries]"))
    private fun live(entries: String) = ProviderRecords.use(served(entries))

    @After fun reset() = ProviderRecords.use(ProviderRecords.SHIPPED)

    // ---- shipped values: the same answers as the hard-coded sets they replace ----

    @Test fun shippedRecordsAreTheDefault() {
        assertEquals(ShippedProviders.LIST.map { it.id }, ProviderRecords.all().map { it.id })
        assertEquals("VidBolt", ProviderRecords.label("MULTIMOVIES"))
        assertNull(ProviderRecords.label("nosuchprovider"))
        assertTrue(ProviderRecords.on("nosuchprovider"))
        assertEquals(ProviderRecords.SHIPPED, ResolveConfig().providers)
    }

    @Test fun groupsAndLabelsMatchTheOldMap() {
        val oldMm = mapOf("multimovies" to "VidBolt", "vidrift" to "Vidrift", "vidout" to "VIDOUT", "gdmirror" to "GD mirror", "cineverse" to "Cineverse")
        // Added 2026-12-26 with their own record group and label.
        val added = mapOf("atlantic" to "Atlantic", "silverline" to "Silverline")
        for (p in ShippedProviders.LIST.map { it.id } + "unknownone") {
            val s = row(p)!!
            val group = if (p == "hubcloud") "HubCloud" else added[p] ?: oldMm[p] ?: p
            val label = if (p == "hubcloud") "HubCloud" else added[p] ?: oldMm[p]
            assertEquals(p, group, ProviderFamilies.group(s))
            assertEquals(p, label, ProviderFamilies.label(s))
        }
        // Server fields win; an old saved hubcloud row still groups as HubCloud.
        assertEquals("X", ProviderFamilies.group(row("castletv", group = "X")!!))
        assertEquals("VidBolt / 2", ProviderFamilies.label(row("multimovies", label = "VidBolt / 2")!!))
        assertEquals("HubCloud", ProviderFamilies.group(row("hubcloud", group = "MultiMovies")!!))
    }

    @Test fun checkLabelsMatchTheOldNamesExceptVidBoltAndShowsSt() {
        val old = mapOf("mapple" to "Mapple", "vaplayer" to "VaPlayer", "castletv" to "CastleTV", "netmirror" to "NetMirror",
            "showsst" to "ShowsSt", "onetouchtv" to "OneTouchTV", "vidrift" to "Vidrift", "vidout" to "VIDOUT", "hubcloud" to "HubCloud")
        for ((id, name) in old) assertEquals(name, OnDeviceResolver.displayName(id))
        assertEquals("VidBolt", OnDeviceResolver.displayName("multimovies"))
        assertEquals("someone", OnDeviceResolver.displayName("someone"))
    }

    @Test fun deviceTwinsAndMuxedTsMatchTheOldSets() {
        com.chitram.app.engine.EngineRecords.use(null)
        // atlantic, silverline and vidrock: resolveOn both, run from the shipped engine records (AppEngineDeviceTest).
        // gdmirror, cineverse: resolveOn both, hand-over records run on the device (GdcineDeviceTest).
        val oldTwins = setOf("castletv", "multimovies", "showsst", "onetouchtv", "vidrift", "vidout", "hubcloud", "atlantic", "silverline", "vidrock", "gdmirror", "cineverse")
        for (p in ShippedProviders.LIST.map { it.id }) {
            assertEquals(p, p in oldTwins, FailPolicy.hasDeviceTwin(p))
            assertEquals(p, p in setOf("castletv", "vidrock"), TsAudioSwap.wanted(row(p, langs = listOf("Telugu", "Tamil"))!!))
        }
        assertTrue(FailPolicy.hasDeviceTwin("CastleTV"))
        assertTrue(TsAudioSwap.wanted(row("CastleTV", langs = listOf("Telugu", "Tamil"))!!))
        assertFalse(FailPolicy.hasDeviceTwin(null))
    }

    @Test fun servedSampleEqualsTheShippedCopy() {
        val f = listOf(File("../web/public/resolve-config.json"), File("../../web/public/resolve-config.json")).first { it.exists() }
        assertEquals(ProviderRecords.SHIPPED, ResolveConfig.parse(f.readText()).providers)
    }

    // ---- live override ----

    @Test fun liveListReplacesShippedValues() {
        live("""{"id":"multimovies","label":"VidBolt HD","group":"VidBolt","order":2,"resolveOn":"server","client":{"race":false,"muxedTs":true},"needsProxy":{"web":true,"apk":true}}""")
        val r = ProviderRecords.get("multimovies")!!
        assertEquals(ProviderRecord("multimovies", "VidBolt HD", "VidBolt", 2, true, "server", true, false, true), r)
        assertEquals("VidBolt", ProviderFamilies.group(row("multimovies")!!))
        assertEquals("VidBolt HD", ProviderFamilies.label(row("multimovies")!!))
        assertEquals("VidBolt HD", OnDeviceResolver.displayName("multimovies"))
        assertFalse(FailPolicy.hasDeviceTwin("multimovies"))
        assertTrue(TsAudioSwap.wanted(row("multimovies", langs = listOf("Telugu", "Tamil"))!!))
        // Not in the list: shipped record kept.
        assertEquals(ProviderRecords.SHIPPED["castletv"], ProviderRecords.get("castletv"))
    }

    @Test fun storeUsesTheLastGoodConfigAndFallsBackToShipped() {
        val kv = MemoryKeyValue()
        kv.put(ResolveConfigStore.KEY, """{"castletv":{},"providers":[{"id":"castletv","label":"Castle","state":"off","surfaces":{"apk":true}}]}""")
        kv.put(ResolveConfigStore.KEY_AT, System.currentTimeMillis().toString())
        val store = ResolveConfigStore(okhttp3.OkHttpClient(), "http://127.0.0.1:9/none", kv)
        assertFalse(store.current().enabled("castletv"))
        assertEquals("Castle", ProviderRecords.label("castletv"))
        assertFalse(ProviderRecords.on("castletv"))
        // A config without `providers`: the shipped records again.
        val kv2 = MemoryKeyValue().apply { put(ResolveConfigStore.KEY, """{"castletv":{}}""") }
        ResolveConfigStore(okhttp3.OkHttpClient(), "http://127.0.0.1:9/none", kv2).current()
        assertEquals(ProviderRecords.SHIPPED, ProviderRecords.all().associateBy { it.id })
    }

    // ---- off ----

    @Test fun offProviderDoesNotRunOnTheDeviceOrShowServerRows() {
        val text = """{"castletv":{},"providers":[{"id":"castletv","state":"off","surfaces":{"apk":true}},{"id":"vidrift","state":"on","surfaces":{"apk":false}},{"id":"mapple","state":"testing","surfaces":{"apk":true}}]}"""
        val cfg = ResolveConfig.parse(text)
        for (p in listOf("castletv", "vidrift", "mapple")) assertFalse(p, cfg.enabled(p))
        assertTrue(cfg.enabled("netmirror"))
        assertNotEquals(ResolveConfig().fingerprint("castletv"), cfg.fingerprint("castletv"))
        assertTrue(cfg.hosts().none { it in ResolveConfig().castletv.bases.map { b -> java.net.URI(b).host } })
        ProviderRecords.use(cfg.providers)
        assertNull(row("CastleTV"))
        assertNull(row("vidrift"))
        assertNotNull(row("netmirror"))
        assertNotNull(row("unknownone"))
    }

    // ---- bad data ----

    @Test fun badFieldsKeepShippedValues() {
        val shipped = ProviderRecords.SHIPPED["castletv"]!!
        val r = served("""{"id":"castletv","label":7,"group":["x"],"order":"3","state":"maybe","surfaces":{"apk":"false"},"resolveOn":"phone","needsProxy":true,"client":{"race":"no","muxedTs":null}}""")["castletv"]
        assertEquals(shipped, r)
        // One valid half can turn a provider off, never on.
        assertFalse(served("""{"id":"castletv","state":"off"}""")["castletv"]!!.on)
        assertFalse(served("""{"id":"castletv","surfaces":{"apk":false}}""")["castletv"]!!.on)
        val off = ProviderRecords.SHIPPED + ("castletv" to shipped.copy(on = false))
        assertFalse(ProviderRecords.parse(Json.parseToJsonElement("""[{"id":"castletv","state":"on"}]"""), off)["castletv"]!!.on)
        // Explicit null clears group and order.
        assertNull(served("""{"id":"multimovies","group":null}""")["multimovies"]!!.group)
    }

    @Test fun clientFlagsAreReadAndAnOldServedListKeepsTheShippedValues() {
        // An old served document has no retryFirst404, rankLast or audioHalf: the shipped values stay.
        val old = served("""{"id":"vidout","client":{"race":true}},{"id":"vaplayer","client":{"race":false}},{"id":"castletv","client":{"race":true,"muxedTs":true}},{"id":"netmirror"}""")
        assertTrue(old["vidout"]!!.retryFirst404)
        assertTrue(old["vaplayer"]!!.rankLast)
        assertTrue(old["castletv"]!!.audioHalf)
        assertTrue(old["netmirror"]!!.audioHalf)
        assertEquals(ProviderRecords.SHIPPED, old)
        // A served value wins over the shipped one.
        val now = served("""{"id":"vidout","client":{"retryFirst404":false}},{"id":"hubcloud","client":{"retryFirst404":true,"rankLast":true,"audioHalf":true}}""")
        assertFalse(now["vidout"]!!.retryFirst404)
        assertTrue(now["hubcloud"]!!.retryFirst404)
        assertTrue(now["hubcloud"]!!.rankLast)
        assertTrue(now["hubcloud"]!!.audioHalf)
        // A bad value keeps the shipped one.
        val bad = served("""{"id":"vaplayer","client":{"rankLast":"no","audioHalf":null,"retryFirst404":1}}""")["vaplayer"]
        assertEquals(ProviderRecords.SHIPPED["vaplayer"], bad)
    }

    @Test fun badEntriesAndListsAreSkipped() {
        assertEquals(ProviderRecords.SHIPPED, ProviderRecords.parse(null))
        assertEquals(ProviderRecords.SHIPPED, ProviderRecords.parse(Json.parseToJsonElement("""{"id":"castletv"}""")))
        assertEquals(ProviderRecords.SHIPPED, served("""1,"x",{},{"id":"Castle TV","label":"Y"},{"id":"newone"},{"id":"newtwo","label":""}"""))
        // Duplicate id: the first entry wins.
        assertEquals("A", served("""{"id":"castletv","label":"A"},{"id":"castletv","label":"B"}""")["castletv"]!!.label)
        // A provider the app does not ship needs a valid label, and starts off unless served on.
        val added = served("""{"id":"newone","label":"New One","state":"on","surfaces":{"apk":true}}""")["newone"]!!
        assertEquals(ProviderRecord("newone", "New One", null, null, true, "server", false, true, false), added)
        assertFalse(served("""{"id":"newone","label":"New One"}""")["newone"]!!.on)
        // A bad list never breaks the rest of the config.
        val cfg = ResolveConfig.parse("""{"version":8,"castletv":{"keySuffix":"k"},"providers":"oops"}""")
        assertEquals("k", cfg.castletv.keySuffix)
        assertEquals(ProviderRecords.SHIPPED, cfg.providers)
    }

    @Test fun providersListDoesNotChangeTheOtherSections() {
        val base = """"version":8,"castletv":{"keySuffix":"k"},"vidout":{"enabled":false}"""
        val without = ResolveConfig.parse("{$base}")
        val with = ResolveConfig.parse("""{$base,"providers":[]}""")
        assertEquals(without, with)
        assertFalse(ResolveConfig.hasConfigShape("""{"providers":[{"id":"castletv"}]}"""))
    }
}
