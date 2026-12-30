package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Source
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecords
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.FileTags
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Atlantic and Silverline on the device from their records, without our server (GAPS.md section 7).
 * Step 1: file tags gated by the record. Step 2: records shipped in the APK. Step 3: both run on
 * the device, never on app 1.2.112 (engine 2). Step 4: every record the app is told to run passes
 * SourceSpec.check.
 */
class AppEngineDeviceTest {
    private fun repo(path: String) = listOf(File("../$path"), File("../../$path")).first { it.exists() }
    private val records: JsonObject = Json.parseToJsonElement(repo("lib/providers/records.json").readText()).jsonObject
    private val configVersion = records.getValue("configVersion").jsonPrimitive.content.toInt()
    /** The static served copy (web/public/resolve-config.json): what an app gets with the VM down. */
    private val webCopy: JsonObject = Json.parseToJsonElement(repo("web/public/resolve-config.json").readText()).jsonObject
    private val noCodecs = CodecSupport { _, _ -> null }
    private val plain = OkHttpClient.Builder().connectTimeout(1, TimeUnit.SECONDS).readTimeout(2, TimeUnit.SECONDS).build()
    private val files = HashMap<String, ByteArray>()
    private val requested = ArrayList<String>()

    // The store these tests serve also sets the provider records and ordering for the whole JVM: reset both,
    // or a server turned off here drops its rows from a later test (OrderedOnceTest saw 59 of 60 rows).
    @After fun clear() { EngineRecords.use(null); FileTags.clearCache(); servedStateReset() }

    private fun bytes(name: String) = javaClass.classLoader!!.getResource("fixtures/$name")!!.readBytes()
    private fun id(o: JsonObject) = o.getValue("id").jsonPrimitive.content
    private fun record(id: String, resolveOn: String? = null): JsonObject {
        val r = records.getValue("providers").jsonArray.map { it.jsonObject }.first { id(it) == id }
        return if (resolveOn == null) r else JsonObject(r + ("resolveOn" to JsonPrimitive(resolveOn)))
    }
    private fun servedList(doc: JsonObject = webCopy) = doc.getValue("providers").jsonArray.map { it.jsonObject }
    private fun deviceIds() = EngineRecords.device().map { it.id }

    /** Answers stream.hls.lol with [answer] and https://cdn.example/<path> from [files] (Range 206). */
    private fun fakeClient(answer: String) = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val u = req.url
        requested += u.toString()
        val ok = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
        when (u.host) {
            "stream.hls.lol" -> ok.code(200).body(answer.toResponseBody("application/json".toMediaType())).build()
            "cdn.example" -> {
                val body = files[u.encodedPath] ?: return@addInterceptor ok.code(404).body("".toResponseBody(null)).build()
                ok.code(206).header("Content-Range", "bytes 0-${body.size - 1}/${body.size}").body(body.toResponseBody("video/mp4".toMediaType())).build()
            }
            else -> throw IOException("unexpected request $u")
        }
    }.build()

    private fun resolver(engine: JsonSourceEngine?, client: OkHttpClient = plain): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val store = ResolveConfigStore(client, "https://vm.test" + ResolveConfigStore.PATH, kv)
        return OnDeviceResolver(null, store, MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null }, { _, _ -> null }, engine = engine)
    }

    private fun row(provider: String, url: String, langs: List<String> = emptyList(), progressive: Boolean = true) =
        Source(provider + url.hashCode(), provider, provider, url, progressive, "1080p", emptyList(), langs, false, false, emptyList(), null, null, false,
            onDevice = provider)

    private val atlanticAnswer = """{"expiresAt":0,"server":"x","subtitles":[],"tracks":[
        {"id":"0","url":"https://cdn.example/orig.mp4?t=1798250000","kind":"mp4","quality":"1080p","codec":"h264","lang":"Original","mode":"original"},
        {"id":"1","url":"https://cdn.example/und.mp4?t=1798250000","kind":"mp4","quality":"480p","codec":"h264","lang":"Original","mode":"original"},
        {"id":"8","url":"https://cdn.example/tel.mp4?t=1798250000","kind":"mp4","quality":"480p","codec":"h264","lang":"Telugu","mode":"dub"}]}"""

    // ---- Step 1: file tags from the record ---------------------------------------------------

    @Test fun step1AtlanticOriginalStaysUnknownUntilItsFileSaysTelugu() = runBlocking {
        EngineRecords.use(JsonArray(listOf(record("atlantic", resolveOn = "both"))))
        assertTrue("atlantic runs on the device in this test", "atlantic" in deviceIds())
        files["/orig.mp4"] = bytes("fmp4-init-tel.mp4")
        files["/und.mp4"] = bytes("mp4-moov-und.mp4")
        files["/tel.mp4"] = bytes("mp4-moov-tam-tel-faststart.mp4")
        val client = fakeClient(atlanticAnswer)
        val engine = JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { 1798250000000 }))
        val rows = resolver(engine, client).resolveAll("atlantic", "movie", 579974, 0, 0, noCodecs, fresh = true)
        val byPath = rows.associateBy { it.url.substringAfter("cdn.example").substringBefore('?') }
        val orig = byPath.getValue("/orig.mp4")
        val und = byPath.getValue("/und.mp4")
        val dub = byPath.getValue("/tel.mp4")
        assertEquals("the Original track is never guessed", emptyList<String>(), orig.languages)
        assertEquals(listOf("Telugu"), dub.languages)
        assertTrue("an Original row of a record with originalAudio reads its file", FileTags.wants(orig))
        assertTrue(FileTags.wants(und))
        assertFalse("a dub takes its language from the label (server: only originals are probed)", FileTags.wants(dub))

        val undTags = FileTags.read(client, und)!!
        assertEquals("a file tagged und stays unknown", emptyList<String>(), undTags.languages)
        val tags = FileTags.read(client, orig)!!
        assertEquals(listOf("Telugu"), tags.languages)
        val after = FileTags.withLanguages(orig, tags.languages, tags.source)
        assertEquals(listOf("Telugu"), after.languages)
        assertFalse("file tags are read once", FileTags.wants(after))
    }

    @Test fun step1OnlyRecordsThatAskReadFileTagsAndTheFourBuiltInsAreUnchanged() {
        EngineRecords.use(JsonArray(listOf(record("atlantic", resolveOn = "both"), record("silverline", resolveOn = "both"))))
        assertFalse("silverline has no originalAudio: its master tags are enough", FileTags.wants(row("silverline", "https://m/a.m3u8", progressive = false)))
        EngineRecords.use(JsonArray(emptyList()))
        assertFalse("no record served for the device: nothing read", FileTags.wants(row("atlantic", "https://cdn.example/orig.mp4")))
        for (p in listOf("showsst", "castletv", "mapple", "vaplayer")) assertTrue(p, FileTags.wants(row(p, "https://x/$p.m3u8")))
        for (p in listOf("onetouchtv", "vidrift", "vidout")) assertFalse(p, FileTags.wants(row(p, "https://x/$p.m3u8")))
    }

    // ---- Step 2: the records shipped in the APK -----------------------------------------------

    /** A store whose VM and static copy both fail, with nothing saved. */
    private fun downStore() = ResolveConfigStore(
        OkHttpClient.Builder().addInterceptor { throw IOException("down") }.build(),
        "https://vm.test" + ResolveConfigStore.PATH, MemoryKeyValue(), remoteUrl = "https://web.test/resolve-config.json",
    )

    /** A store whose VM answers [doc]. */
    private fun servingStore(doc: JsonObject) = ResolveConfigStore(
        OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("ok").code(200)
                .body(doc.toString().toResponseBody("application/json".toMediaType())).build()
        }.build(),
        "https://vm.test" + ResolveConfigStore.PATH, MemoryKeyValue(),
    )

    /** Ids the app runs from the static copy's own list (the shipped records come from the same records.json). */
    private fun runnable(list: List<JsonObject>) = list.filter { e ->
        e["source"] is JsonObject && (e["state"] as? JsonPrimitive)?.content == "on" && SourceSpec.check(e) is Checked.Ok
    }.map(::id)

    private fun doc(version: Int, providers: List<JsonElement>?) =
        JsonObject(webCopy + ("version" to JsonPrimitive(version)) + if (providers == null) mapOf("providers" to JsonPrimitive("broken")) else mapOf("providers" to JsonArray(providers)))

    private fun withSource(e: JsonObject, k: String, v: JsonElement) = JsonObject(e + ("source" to JsonObject(e.getValue("source").jsonObject + (k to v))))

    @Test fun step2EmptyStoreAndBothServersDownRunTheShippedRecords() = runBlocking {
        val want = runnable(servedList())
        assertTrue("vidrift and vidout ship today", want.containsAll(listOf("vidrift", "vidout")))
        EngineRecords.use(null)
        downStore().refresh()
        assertEquals(want, deviceIds())
    }

    @Test fun step2AServedNewerRecordWinsAnOlderOneDoesNot() = runBlocking {
        val vidrift = servedList().first { id(it) == "vidrift" }
        val moved = withSource(vidrift, "base", JsonPrimitive("https://embed.vidrift.example"))
        val rest = servedList().filter { id(it) != "vidrift" }
        servingStore(doc(configVersion + 1, rest + moved)).refresh()
        assertEquals("https://embed.vidrift.example", EngineRecords.device().first { it.id == "vidrift" }.source["base"]?.jsonPrimitive?.content)
        // An older served copy (saved before this APK, or a stale static copy) does not replace the shipped record.
        servingStore(doc(configVersion - 1, rest + moved)).refresh()
        assertEquals(vidrift.getValue("source").jsonObject["base"], EngineRecords.device().first { it.id == "vidrift" }.source["base"])
        // A newer served list that no longer sends a record: it is gone.
        servingStore(doc(configVersion + 1, rest)).refresh()
        assertFalse("vidrift" in deviceIds())
    }

    @Test fun step2AnInvalidOrMissingServedListFallsBackToTheShippedOne() = runBlocking {
        val want = runnable(servedList())
        servingStore(doc(configVersion + 1, null)).refresh()
        assertEquals("providers not a list", want, deviceIds())
        servingStore(JsonObject(doc(configVersion + 1, emptyList()) - "providers")).refresh()
        assertEquals("no providers list", want, deviceIds())
        // One served record this app cannot run: the shipped copy of that record runs.
        val bad = withSource(servedList().first { id(it) == "vidout" }, "notAKey", JsonPrimitive(true))
        servingStore(doc(configVersion + 1, servedList().filter { id(it) != "vidout" } + bad)).refresh()
        assertTrue("vidout" in deviceIds())
    }

    @Test fun step2AServerTurnedOffInTheServedConfigStaysOff() = runBlocking {
        val off = servedList().map { if (id(it) == "vidrift") JsonObject(it + ("state" to JsonPrimitive("off"))) else it }
        servingStore(doc(configVersion + 1, off)).refresh()
        assertFalse("newer served copy turns it off", "vidrift" in deviceIds())
        servingStore(doc(configVersion - 1, off)).refresh()
        assertFalse("an older served copy still turns it off", "vidrift" in deviceIds())
        val apkOff = servedList().map { if (id(it) == "vidrift") JsonObject(it + ("surfaces" to Json.parseToJsonElement("""{"web":true,"apk":false}"""))) else it }
        servingStore(doc(configVersion - 1, apkOff)).refresh()
        assertFalse("surfaces.apk false stays off", "vidrift" in deviceIds())
    }

    // ---- Step 3: Atlantic and Silverline on the device; app 1.2.112 sees no change ------------

    @Test fun step3EmptyStoreBothServersDownListsAtlanticAndSilverlineAsRunnable() = runBlocking {
        EngineRecords.use(null)
        downStore().refresh()
        println("device=${deviceIds()} skipped=${EngineRecords.skipped()}")
        assertTrue(deviceIds().containsAll(listOf("atlantic", "silverline")))
        val names = resolver(JsonSourceEngine(plain, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }))).names()
        assertTrue(names.containsAll(listOf("atlantic", "silverline")))
        assertEquals("atlantic", OnDeviceResolver.nameFor("atlantic"))
        assertEquals("silverline", OnDeviceResolver.nameFor("silverline"))
    }

    @Test fun step3TheStaticCopySendsBothSourcesAndApp1112SkipsThem() {
        for (p in listOf("atlantic", "silverline")) {
            val e = servedList().first { id(it) == p }
            assertEquals(p, "both", e.getValue("resolveOn").jsonPrimitive.content)
            assertTrue("$p source served", e["source"] is JsonObject)
            assertTrue("$p runs on this app", SourceSpec.check(e) is Checked.Ok)
            // App 1.2.112 (53ec1ae, ENGINE_VERSION = 2, SourceSpec.check line 118): an engine 3 source is Newer,
            // so its EngineRecords skips it and the title keeps VM rows, as today.
            val old = SourceSpec.check(e, appEngine = 2)
            assertTrue("$p on engine 2: $old", old is Checked.Newer && old.needs == 3)
        }
    }

    @Test fun step3AtlanticRunsThroughTheEngineFromItsServedRecord() = runBlocking {
        EngineRecords.use(JsonArray(servedList()))
        files["/tel.mp4"] = bytes("mp4-moov-tam-tel-faststart.mp4")
        val client = fakeClient(atlanticAnswer)
        val engine = JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { 1798250000000 }))
        val rows = resolver(engine, client).resolveAll("atlantic", "movie", 579974, 0, 0, noCodecs, fresh = true)
        assertEquals(3, rows.size)
        assertTrue(rows.all { it.onDevice == "atlantic" && it.progressive })
        assertTrue(requested.none { it.contains("vm.test") && it.contains("/api/streams") })
    }

    // ---- Moved servers: shipped record and shipped config section, our server and the static copy down ----
    /**
     * HubCloud (app-servers-a): replayed from the wave 1 rrr cassette; the seal secrets come from the APK's shipped
     * section. Real no-key path: no imdb id or runtime is given; the app's own lookups are refused.
     */
    @Test fun movedHubcloudFindsRowsFromTheShippedRecordWithBothServersDown() {
        val dir = Wave1Replay.fixturesDir()
        org.junit.Assume.assumeTrue("no wave 1 cassettes", dir != null && File(dir, "hubcloud-rrr").isDirectory)
        val c = Wave1Replay.Cassette(File(dir, "hubcloud-rrr/cassette.json.gz"))
        val rp = Wave1Replay.Replay(c)
        val rows = playWithOurHostsRefused("hubcloud", rp.client, c.title, c.startMs, screen = detailsPage(c))
        assertTrue("sections come from the APK", com.chitram.app.engine.ServedConfig.field("hubcloud", "sealSecrets") is JsonArray)
        assertTrue("engine rows", rows.isNotEmpty() && rows.all { it.onDevice == "hubcloud" })
        assertTrue("our server never asked", rp.requests.none { it.contains("/api/streams") || it.contains("sslip.io") || it.contains("chtrm") })
    }

    /**
     * OneTouchTV (app-servers-e), owner question 1: settings present (shipped record and section), our VM and the
     * Vercel web both refused, no TMDB key, the title on screen only: the engine finds rows from the wave 3 rrr cassette.
     */
    @Test fun movedOnetouchtvFindsRowsFromTheShippedRecordWithBothServersDown() {
        val f = File(System.getProperty("user.home"), ".chitram-fixtures/wave3-onetouch/cases-h/engine-20261226_onetouchtv-rrr/cassette.json.gz")
        org.junit.Assume.assumeTrue("no wave 3 cassettes", f.isFile)
        val c = Wave1Replay.Cassette(f)
        val rp = Wave1Replay.Replay(c)
        val rows = playWithOurHostsRefused("onetouchtv", rp.client, c.title, c.startMs, screenTitle = c.titleYear?.first)
        assertTrue("onetouchtv runs on the engine", OnDeviceResolver.engineFor("onetouchtv", EngineRecords.device()) != null)
        assertTrue("settings present: key and iv from the APK", com.chitram.app.engine.ServedConfig.field("onetouchtv", "key") != null && com.chitram.app.engine.ServedConfig.field("onetouchtv", "iv") != null)
        assertTrue("engine rows", rows.isNotEmpty() && rows.all { it.onDevice == "onetouchtv" })
        assertTrue("subtitles kept", rows.all { it.subtitles.isNotEmpty() })
        assertTrue("replayed requests stay off our hosts: ${rp.requests}", rp.requests.none { it.contains("/api/streams") || it.contains("sslip.io") || it.contains("chtrm") })
    }

    /** R1: with both servers down, the decode secrets reach the app from the APK (shipped sections, compiled defaults). */
    @Test fun decodeSecretsReachTheAppWithBothServersDown() = runBlocking {
        EngineRecords.use(null)
        com.chitram.app.engine.ServedConfig.use("{}")
        val store = downStore()
        store.refresh()
        // HubCloud (engine): the seal secrets come from the shipped section and pass the record's own check.
        val hc = EngineRecords.device().first { it.id == "hubcloud" }
        for (n in listOf("seal0")) assertTrue(n, com.chitram.app.engine.EngineSecrets.secretValue(hc, n) { id, f -> com.chitram.app.engine.ServedConfig.field(id, f) } != null)
        // OneTouchTV (engine on this app, compiled resolver kept): key and iv from the compiled defaults, and the shipped section has them too.
        assertEquals(32, (com.chitram.app.engine.ServedConfig.field("onetouchtv", "key") as kotlinx.serialization.json.JsonPrimitive).content.toByteArray().size)
        assertEquals(16, (com.chitram.app.engine.ServedConfig.field("onetouchtv", "iv") as kotlinx.serialization.json.JsonPrimitive).content.toByteArray().size)
        assertTrue(com.chitram.app.engine.ServedConfig.field("onetouchtv", "key") != null && com.chitram.app.engine.ServedConfig.field("onetouchtv", "iv") != null)
    }

    // ---- GAPS step 11: CastleTV on the engine, our server and the static copy both down -------

    /** Records Castle's answers for 1433117 (Telugu default + 4 dubs); the title facts come from its TMDB answer. */
    private fun castleCase() = StepPartsReplay.dir("wave4-castletv/cases/vm-20261225_run_castletv-1433117")
        ?.let { StepPartsReplay.Cassette(File(it, "cassette.json.gz")) }

    private val ourHosts = Regex("sslip\\.io|vercel\\.app|chtrm|vm\\.test|web\\.test")

    /** An app store whose VM and Vercel copy both refuse every request; [saved] true keeps a served config from an earlier start. */
    private suspend fun refusedStore(saved: Boolean, refused: MutableList<String>): ResolveConfigStore {
        val kv = MemoryKeyValue()
        if (saved) ResolveConfigStore(OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("ok").code(200)
                .body(webCopy.toString().toResponseBody("application/json".toMediaType())).build()
        }.build(), com.chitram.app.data.Api.VM + ResolveConfigStore.PATH, kv).refresh()
        val store = ResolveConfigStore(OkHttpClient.Builder().addInterceptor { chain -> refused += chain.request().url.toString(); throw IOException("refused") }.build(),
            com.chitram.app.data.Api.VM + ResolveConfigStore.PATH, kv, remoteUrl = com.chitram.app.data.Api.BASE + "/resolve-config.json")
        store.refresh()
        return store
    }

    /**
     * castletv through the device resolver's own engine (review rev-app 5): both our hosts refused, no TMDB key,
     * title facts only from the app's own lookups (refused) and the screen: [screenTitle], and [screen] when the
     * details page holds facts (its /full answer, from our host or its disk cache).
     */
    private suspend fun castlePlay(c: StepPartsReplay.Cassette, saved: Boolean, screenTitle: String?, screen: OnDeviceResolver.ScreenFacts? = null,
                                   refused: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())): Pair<List<Source>, CastletvEngineReplayTest.BodyReplay> {
        EngineRecords.use(null)
        com.chitram.app.engine.ServedConfig.use("{}")
        val store = refusedStore(saved, refused)
        assertFalse("no TMDB key: TMDB cannot give title facts", store.current().tmdb.present)
        assertTrue("castletv shipped and runnable: ${EngineRecords.skipped()}", "castletv" in deviceIds())
        assertTrue("the engine takes castletv", OnDeviceResolver.engineFor("castletv", EngineRecords.device()) != null)
        // The shipped record and the APK's config sections (store refreshed with both hosts refused) drive the engine.
        assertTrue("config section from the APK", com.chitram.app.engine.ServedConfig.field("castletv", "bases") != null)
        val rp = CastletvEngineReplayTest.BodyReplay(c)
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        val client = refusingOurHosts(rp.client, seen)
        val kv = MemoryKeyValue()
        val od = OnDeviceResolver(com.chitram.app.data.Api(client), store, MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null }, { _, _ -> null })
        if (screen != null) od.noteTitleFacts(c.title.type, c.title.tmdbId, screen)
        val rows = od.resolveAll("castletv", c.title.type, c.title.tmdbId, c.title.season, c.title.episode, noCodecs, fresh = true, title = screenTitle)
        assertTrue("only our lookups reached our hosts: $seen", seen.all { "/api/title/" in it || "/api/search" in it })
        assertEquals("requests from the engine to our hosts", emptyList<String>(), rp.requests.filter { ourHosts.containsMatchIn(it) })
        assertTrue("Castle only: ${rp.requests}", rp.requests.all { it.contains("api.hlowb.com") })
        return rows to rp
    }

    private fun screenOf(f: com.chitram.app.engine.TitleFacts) =
        OnDeviceResolver.ScreenFacts(f.year, f.alternates.firstOrNull(), f.want?.runtimeMin, f.want?.countries.orEmpty(), f.want?.originalLang)

    private suspend fun castleRowsWithOurHostsRefused(saved: Boolean) {
        val c = castleCase()
        org.junit.Assume.assumeTrue("no castletv cassettes", c != null)
        // The title on screen only: no year, no original title, no runtime (the honest worst case).
        val onScreen = CastletvEngineReplayTest().facts(c!!)!!.title
        val refused = java.util.Collections.synchronizedList(mutableListOf<String>())
        val (rows, rp) = castlePlay(c, saved, onScreen, refused = refused)
        assertTrue("rows: ${rows.size} misses=${rp.misses.take(3)}", rows.isNotEmpty())
        assertTrue("${rows.map { it.onDevice }}", rows.all { it.onDevice == "CastleTV" })
        // Telugu first (R10): the first row carries Telugu, as the compiled row.
        assertTrue("Telugu first: ${rows.first().audio}", rows.first().audio.firstOrNull()?.name.equals("Telugu", true))
        assertTrue("our hosts were asked and refused", refused.isNotEmpty() && refused.all { ourHosts.containsMatchIn(it) })
    }

    /** castletv from the record shipped in the APK, nothing saved, VM and Vercel refused: the engine finds rows. */
    @Test fun step11CastletvRunsFromTheShippedRecordWithBothServersDown() = runBlocking { castleRowsWithOurHostsRefused(saved = false) }

    /** Settings saved from an earlier start, VM and Vercel refused: rows found, zero engine requests to our hosts. */
    @Test fun step11CastletvWithSavedSettingsAndOurHostsRefused() = runBlocking { castleRowsWithOurHostsRefused(saved = true) }

    /**
     * Review rev-app 2: our hosts refused, no TMDB key. The year and same-title facts the screen holds reach the
     * catalogue search, so the app picks what the engine with full TMDB facts picks (K-tiebreak: two same-title rows,
     * K-year+3: the only row is three years off and is refused).
     */
    private fun screenFactsCase(mut: String) = runBlocking {
        val dir = StepPartsReplay.dir("wave4-castletv/net/$mut")
        org.junit.Assume.assumeTrue("no castletv net case $mut", dir != null)
        val c = StepPartsReplay.Cassette(File(dir, "cassette.json.gz"))
        val full = CastletvEngineReplayTest().facts(c)!!
        val rec = EngineRecords.device().first { it.id == "castletv" }
        val want = JsonSourceEngine(CastletvEngineReplayTest.BodyReplay(c).client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, titleFacts = { _, _ -> full }))
            .resolve(rec, com.chitram.app.engine.EngineTitle(c.title.type, c.title.tmdbId))
        val wantUrls = (want as? com.chitram.app.engine.EngineResult.Rows)?.rows.orEmpty().map { it.url }.toSet()
        val (got, _) = castlePlay(c, saved = false, screenTitle = full.title, screen = screenOf(full))
        val (bare, _) = castlePlay(c, saved = false, screenTitle = full.title)
        println("screen-facts $mut: full=${wantUrls.size} ${want.javaClass.simpleName} screenFacts=${got.size} titleOnly=${bare.size} titleOnlySame=${bare.map { it.url }.toSet() == wantUrls}")
        assertEquals("$mut: rows with screen facts = rows with full TMDB facts ($want)", wantUrls, got.map { it.url }.toSet())
        wantUrls to bare.map { it.url }.toSet()
    }

    @Test fun screenYearAndFactsTellASameTitleFilmApartWithOurHostsRefused() {
        val (urls, _) = screenFactsCase("K-tiebreak")
        assertTrue("the tie break found rows", urls.isNotEmpty())
    }

    @Test fun screenYearMatchesTheFullFactsWithOurHostsRefused() { screenFactsCase("K-year+3") }

    /**
     * Rev-app recheck 5: the screen year reaches the match. A film whose title alone finds rows: with the
     * screen year three years off it finds none, with the right year it finds the rows. Fails when the
     * screen year is not passed on (title only gives the rows for the wrong year too).
     */
    @Test fun screenYearGuardsTheMatchWithOurHostsRefused() = runBlocking {
        val c = castleCase()
        org.junit.Assume.assumeTrue("no castletv cassettes", c != null)
        assertEquals("a film: series ignore the year", "movie", c!!.title.type)
        val full = CastletvEngineReplayTest().facts(c)!!
        val year = full.year!!
        val (bare, _) = castlePlay(c, saved = false, screenTitle = full.title)
        assertTrue("the title alone finds rows", bare.isNotEmpty())
        val (right, _) = castlePlay(c, saved = false, screenTitle = full.title, screen = screenOf(full))
        assertTrue("the right screen year finds rows", right.isNotEmpty())
        val (off, _) = castlePlay(c, saved = false, screenTitle = full.title, screen = screenOf(full).copy(year = year + 3))
        assertEquals("a screen year three years off finds none", emptyList<String>(), off.map { it.url })
    }

    // ---- Step 4: guard --------------------------------------------------------------------------

    /**
     * Served records this app is told to run but refuses. Each runs its compiled resolver instead.
     * showsst passes since the step parts (StepParts, StepPartsRun; REPLAY-showsst.md 0 lost).
     * onetouchtv passes since the wave 3 search keys (SearchSteps; REPLAY-onetouchtv.md 0 lost).
     * multimovies (VidBolt) passes since the phased parts (PhasedParts, PhasedRun; REPLAY-multimovies.md 0 lost)
     * and runs on the engine on the device (MULTIMOVIES in OnDevice.ENGINE_MAY_TAKE).
     */
    private val knownRefused = emptySet<String>()

    @Test fun step4EveryRecordTheAppIsToldToRunPassesTheCheck() {
        val toRun = servedList().filter { e ->
            (e["type"] as? JsonPrimitive)?.content == "json-source" && (e["resolveOn"] as? JsonPrimitive)?.content in setOf("device", "both") && e["source"] is JsonObject
        }
        val refused = LinkedHashMap<String, Checked>()
        for (e in toRun) { val c = SourceSpec.check(e); if (c !is Checked.Ok) refused[id(e)] = c }
        for ((k, v) in refused) println("[guard] refused $k: ${(v as? Checked.Invalid)?.errors?.size ?: v} ${(v as? Checked.Invalid)?.errors?.take(3) ?: ""}")
        println("[guard] told to run: ${toRun.map(::id)}")
        assertEquals("records the app is told to run and refuses", knownRefused, refused.keys)
        EngineRecords.use(JsonArray(servedList()))
        assertEquals(knownRefused, EngineRecords.skipped().keys)
    }

    // ---- VidRock (keyed links): shipped record and shipped config section, our server and the static copy down ----

    @Test fun vidrockServedAsBothPassesHereAndOldAppsSkipIt() {
        val e = servedList().first { id(it) == "vidrock" }
        assertEquals("both", e.getValue("resolveOn").jsonPrimitive.content)
        assertTrue("vidrock source served", e["source"] is JsonObject)
        assertTrue("vidrock runs on this app: ${SourceSpec.check(e)}", SourceSpec.check(e) is Checked.Ok)
        val old = SourceSpec.check(e, appEngine = 2)
        assertTrue("vidrock on engine 2: $old", old is Checked.Newer && old.needs == 3)
        // The served copy never carries the server's start host (clientDoc.deviceSource).
        assertTrue((e.getValue("source").jsonObject["heal"] as? JsonObject)?.containsKey("startHost") != true)
    }

    @Test fun vidrockFindsRowsWithOurServerAndTheStaticCopyDown() = runBlocking {
        val cas = VidrockHookReplayTest().cassette("vidrock-kalki")
        org.junit.Assume.assumeTrue("wave 2 fixtures missing", cas != null)
        EngineRecords.use(null)
        downStore().refresh()
        com.chitram.app.engine.ServedConfig.use("{}")
        val rec = EngineRecords.device().firstOrNull { it.id == "vidrock" }
        assertTrue("vidrock ships and runs: skipped=${EngineRecords.skipped()}", rec != null)
        // No served section: the key comes from the section shipped in the APK.
        val ran = Wave1Replay.runEngine(cas!!, rec!!, cas.title)
        println("vidrock server down: ${ran.outcome} ${ran.message} rows=${ran.rows.size} requests=${ran.requests.size}")
        assertEquals("rows", ran.outcome)
        assertEquals(2, ran.rows.size)
        assertTrue(ran.rows.all { it.subtitles.isNotEmpty() && it.headers.keys.containsAll(listOf("User-Agent", "Referer", "Origin")) })
        assertTrue("no request to our server", ran.requests.none { it.contains("vm.test") || it.contains("/api/streams") })
    }

    // ---- GAPS step 10: ShowSST on the engine, our server and the static copy both down ----------

    @Test fun step10ShowsstRunsFromTheShippedRecordWithBothServersDown() = runBlocking {
        EngineRecords.use(null)
        downStore().refresh()
        assertTrue("showsst shipped and runnable: ${EngineRecords.skipped()}", "showsst" in deviceIds())
        val rec = OnDeviceResolver.engineFor("showsst", EngineRecords.device())
        assertTrue("the engine record takes showsst over its compiled resolver", rec != null)
        // An inline playlist answer: the row is served by the app itself (no VM /showsst/m/ route).
        val manifest = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://seg.example.net/a.ts\n#EXT-X-ENDLIST\n"
        val answer = """{"source":{"url":"https://v.example.net/api?d=x","label":"Bloodstone","h":1012,"qualities":[],"manifest":${Json.encodeToString(kotlinx.serialization.json.JsonElement.serializer(), JsonPrimitive(manifest))}},"subtitles":[{"label":"Telugu","file":"https://s.example.net/te.vtt"}]}"""
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            requested += req.url.toString()
            val ok = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
            if (req.url.host.endsWith("vidgold.vip") && req.url.encodedPath == "/movie")
                ok.code(200).body(answer.toResponseBody("application/json".toMediaType())).build()
            else throw IOException("unexpected request ${req.url}")
        }.build()
        val r = JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null })).resolve(rec!!, com.chitram.app.engine.EngineTitle("movie", 579974))
        assertTrue("rows: $r", r is com.chitram.app.engine.EngineResult.Rows)
        val row = (r as com.chitram.app.engine.EngineResult.Rows).rows.single()
        assertTrue(row.url, row.url.startsWith("https://" + com.chitram.app.engine.InlinePlaylists.HOST + "/"))
        assertEquals(1, row.subtitles.size)
        val served = com.chitram.app.data.Api.buildClient().newCall(okhttp3.Request.Builder().url(row.url).build()).execute().use { it.body!!.string() }
        assertEquals(manifest, served)
        assertTrue("only the site was asked: $requested", requested.isNotEmpty() && requested.all { java.net.URI(it).host.endsWith("vidgold.vip") })
    }

    // ---- Owner rule 2026-12-29 (app-servers-f item 4): settings present, both our hosts refused, ----
    // ---- rows found, zero requests to our hosts during the play. One test per moved server.    ----

    private val ourHostNames = setOf(java.net.URI(com.chitram.app.data.Api.VM).host, java.net.URI(com.chitram.app.data.Api.BASE).host)

    /** [inner] with our two hosts refused before any other interceptor answers; every attempt is kept in [seen]. */
    private fun refusingOurHosts(inner: OkHttpClient, seen: MutableList<String>) = inner.newBuilder().apply {
        interceptors().add(0, okhttp3.Interceptor { chain ->
            val u = chain.request().url
            if (u.host in ourHostNames) { seen += u.toString(); throw java.net.ConnectException("refused") }
            chain.proceed(chain.request())
        })
    }.build()

    /**
     * Settings come from the APK (both our hosts refuse the config fetch, nothing saved), then the
     * play runs [id] through the device resolver on [client]. Returns the rows; asserts the play sent
     * nothing to our hosts.
     */
    /**
     * The real no-key path (review rev-app 5): the resolver builds its own engine on an Api whose hosts refuse,
     * title facts come only from its own lookups (refused, no TMDB key) and the screen ([screenTitle], [screen]).
     */
    private fun playWithOurHostsRefused(id: String, inner: OkHttpClient, t: com.chitram.app.engine.EngineTitle, startMs: Long = 0L,
                                        screenTitle: String? = null, screen: OnDeviceResolver.ScreenFacts? = null): List<Source> = runBlocking {
        EngineRecords.use(null)
        com.chitram.app.engine.ServedConfig.use("{}")
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        val client = refusingOurHosts(inner, seen)
        val kv = MemoryKeyValue()
        val store = ResolveConfigStore(client, com.chitram.app.data.Api.VM + ResolveConfigStore.PATH, kv,
            remoteUrl = com.chitram.app.data.Api.BASE + ResolveConfigStore.REMOTE_PATH)
        store.refresh()
        assertEquals("both config fetches refused", 2, seen.size)
        assertEquals("settings are the shipped ones", ResolveConfigStore.FROM_BUILTIN, store.source())
        assertTrue("$id ships and runs: ${EngineRecords.skipped()}", id in deviceIds())
        assertFalse("no TMDB key: TMDB cannot give title facts", store.current().tmdb.present)
        seen.clear()
        val od = OnDeviceResolver(com.chitram.app.data.Api(client), store, MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null }, { _, _ -> null },
            now = if (startMs > 0) ({ startMs }) else System::currentTimeMillis)
        if (screen != null) od.noteTitleFacts(t.type, t.tmdbId, screen)
        val rows = od.resolveAll(id, t.type, t.tmdbId, t.season, t.episode, noCodecs, fresh = true, title = screenTitle)
        // Our title, imdb and search hosts may be asked and refused; nothing else reaches them.
        assertTrue("only our lookups reached our hosts: $seen", seen.all { "/api/title/" in it || "/api/search" in it || "/api/imdb" in it })
        assertTrue("$id: rows found on the device", rows.isNotEmpty() && rows.all { it.onDevice == id })
        rows
    }

    private fun wave1(name: String): Wave1Replay.Cassette? =
        Wave1Replay.fixturesDir()?.let { File(it, "$name/cassette.json.gz") }?.takeIf { it.isFile }?.let { Wave1Replay.Cassette(it) }

    private fun replayed(id: String, c: Wave1Replay.Cassette, screenTitle: String? = null): List<Source> {
        val rp = Wave1Replay.Replay(c)
        val rows = playWithOurHostsRefused(id, rp.client, c.title, c.startMs, screenTitle)
        assertTrue("the cassette never held our hosts", rp.requests.none { r -> ourHostNames.any { r.contains(it) } })
        return rows
    }

    @Test fun ownerRuleAtlanticFindsRowsWithBothOurHostsRefused() {
        val c = wave1("atlantic-rrr"); org.junit.Assume.assumeTrue("no wave 1 cassettes", c != null)
        replayed("atlantic", c!!)
    }

    @Test fun ownerRuleSilverlineFindsRowsWithBothOurHostsRefused() {
        val c = wave1("silverline-rrr"); org.junit.Assume.assumeTrue("no wave 1 cassettes", c != null)
        replayed("silverline", c!!)
    }

    /**
     * HubCloud with the facts the details page holds (imdb id, runtime from its /full answer): the record asks by imdb id.
     * With no imdb id the record falls back to tmdb-{id}; this cassette never recorded that path, so it is not proven here.
     */
    @Test fun ownerRuleHubcloudFindsRowsWithBothOurHostsRefused() {
        val c = wave1("hubcloud-rrr"); org.junit.Assume.assumeTrue("no wave 1 cassettes", c != null)
        val rp = Wave1Replay.Replay(c!!)
        playWithOurHostsRefused("hubcloud", rp.client, c.title, c.startMs, screen = detailsPage(c))
        assertTrue("the cassette never held our hosts", rp.requests.none { r -> ourHostNames.any { r.contains(it) } })
    }

    /** The facts a details page holds for [c]'s title (its /full answer): year, original title, runtime, imdb id. */
    private fun detailsPage(c: Wave1Replay.Cassette) =
        OnDeviceResolver.ScreenFacts(year = c.titleYear?.second?.toIntOrNull(), runtimeMin = c.runtime, imdbId = c.imdb)

    @Test fun ownerRuleVidrockFindsRowsWithBothOurHostsRefused() {
        val c = VidrockHookReplayTest().cassette("vidrock-kalki"); org.junit.Assume.assumeTrue("wave 2 fixtures missing", c != null)
        replayed("vidrock", c!!)
    }

    @Test fun ownerRuleShowsstFindsRowsWithBothOurHostsRefused() {
        val manifest = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://seg.example.net/a.ts\n#EXT-X-ENDLIST\n"
        val answer = """{"source":{"url":"https://v.example.net/api?d=x","label":"Bloodstone","h":1012,"qualities":[],"manifest":${Json.encodeToString(JsonElement.serializer(), JsonPrimitive(manifest))}},"subtitles":[{"label":"Telugu","file":"https://s.example.net/te.vtt"}]}"""
        val site = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            requested += req.url.toString()
            val ok = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
            if (req.url.host.endsWith("vidgold.vip") && req.url.encodedPath == "/movie")
                ok.code(200).body(answer.toResponseBody("application/json".toMediaType())).build()
            else throw IOException("unexpected request ${req.url}")
        }.build()
        val rows = playWithOurHostsRefused("showsst", site, com.chitram.app.engine.EngineTitle("movie", 579974))
        assertTrue("the row is served by the app itself", rows.all { it.url.startsWith("https://" + com.chitram.app.engine.InlinePlaylists.HOST + "/") })
    }

    /**
     * Lead gate (b), OneTouchTV: /api/title and /api/search refused, no TMDB key, no title facts but the title on
     * screen. The engine built by the resolver itself (no test deps) still asks the site by the on-screen title,
     * as the compiled resolver does, and finds rows; nothing reaches our hosts during the play.
     */
    @Test fun ownerRuleOnetouchtvSearchesByTheOnScreenTitleWhenOurTitleHostRefuses() = runBlocking {
        val f = File(System.getProperty("user.home"), ".chitram-fixtures/wave3-onetouch/cases-h/engine-20261226_onetouchtv-rrr/cassette.json.gz")
        org.junit.Assume.assumeTrue("no wave 3 cassettes", f.isFile)
        val c = Wave1Replay.Cassette(f)
        val onScreen = c.titleYear?.first
        org.junit.Assume.assumeTrue("cassette has a title", !onScreen.isNullOrBlank())
        EngineRecords.use(null)
        com.chitram.app.engine.ServedConfig.use("{}")
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        val rp = Wave1Replay.Replay(c)
        val client = refusingOurHosts(rp.client, seen)
        val kv = MemoryKeyValue()
        val store = ResolveConfigStore(client, com.chitram.app.data.Api.VM + ResolveConfigStore.PATH, kv, remoteUrl = com.chitram.app.data.Api.BASE + ResolveConfigStore.REMOTE_PATH)
        store.refresh()
        assertFalse("no TMDB key: TMDB cannot give the title", store.current().tmdb.present)
        assertTrue("onetouchtv runs on the engine", OnDeviceResolver.engineFor("onetouchtv", EngineRecords.device()) != null)
        seen.clear()
        val api = com.chitram.app.data.Api(client)
        val od = OnDeviceResolver(api, store, MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null }, { _, _ -> null })
        val t = c.title
        val rows = od.resolveAll("onetouchtv", t.type, t.tmdbId, t.season, t.episode, noCodecs, fresh = true, title = onScreen)
        assertTrue("our title host was asked and refused: $seen", seen.any { "/api/title/" in it })
        assertTrue("the site was asked by the on-screen title: ${rp.requests.take(5)}", rp.requests.any { r -> java.net.URLDecoder.decode(r, "UTF-8").contains(onScreen!!, ignoreCase = true) })
        assertTrue("rows found: ${rows.size} misses=${rp.misses.take(3)}", rows.isNotEmpty() && rows.all { it.onDevice == "onetouchtv" })
        assertTrue("only refused attempts reached our hosts", rp.requests.none { r -> ourHostNames.any { r.contains(it) } })
    }

    // ---- VidBolt (multimovies): phased parts, shipped record, our server and the static copy refused ----

    /**
     * Owner rule R1: nothing saved, both config fetches refused, so the record is the one shipped in the APK; no TMDB
     * key and no title facts are given to the engine. The engine runs the shipped record against the recorded RRR case
     * (~/.chitram-fixtures/w4-multimovies/cases/base-rrr, read at test time) and finds rows; nothing reaches our hosts.
     */
    @Test fun ownerRuleMultimoviesFindsRowsFromTheShippedRecordWithBothOurHostsRefused() = runBlocking {
        val c = PhasedCassette.case("w4-multimovies/cases/base-rrr")
        org.junit.Assume.assumeTrue("no multimovies cassette", c != null)
        com.chitram.app.engine.PhasedRun.clearState()
        EngineRecords.use(null)
        com.chitram.app.engine.ServedConfig.use("{}")
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        val client = refusingOurHosts(c!!.client, seen)
        val store = ResolveConfigStore(client, com.chitram.app.data.Api.VM + ResolveConfigStore.PATH, MemoryKeyValue(),
            remoteUrl = com.chitram.app.data.Api.BASE + ResolveConfigStore.REMOTE_PATH)
        store.refresh()
        assertEquals("both config fetches refused", 2, seen.size)
        assertEquals("settings are the shipped ones", ResolveConfigStore.FROM_BUILTIN, store.source())
        assertTrue("multimovies ships and runs: ${EngineRecords.skipped()}", "multimovies" in deviceIds())
        assertTrue("multimovies runs on the engine", OnDeviceResolver.engineFor("multimovies", EngineRecords.device()) != null)
        seen.clear()
        val rec = EngineRecords.device().first { it.id == "multimovies" }
        // The device path: OnDeviceResolver hands multimovies to the engine (no title given, no TMDB key).
        val od = OnDeviceResolver(com.chitram.app.data.Api(client), store, MemoryKeyValue().let { kv -> MappleResolver(client, HostBook(kv), kv) }, VaplayerResolver(client, HostBook(MemoryKeyValue())) { null }, { _, _ -> null })
        val deviceRows = od.resolveAll("multimovies", "movie", 579974, 0, 0, noCodecs, fresh = true)
        assertTrue("device rows from the engine: ${deviceRows.size}", deviceRows.isNotEmpty() && deviceRows.all { it.onDevice == "multimovies" })
        assertTrue("device: nothing reached our hosts: $seen", seen.isEmpty())
        com.chitram.app.engine.PhasedRun.clearState()
        // No title facts: no imdb id, no runtime, no title (first start, empty settings).
        val engine = JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }))
        val out = engine.resolve(rec, com.chitram.app.engine.EngineTitle("movie", 579974))
        assertTrue("rows: $out misses=${c.misses.take(5)}", out is com.chitram.app.engine.EngineResult.Rows && out.rows.isNotEmpty())
        val rows = (out as com.chitram.app.engine.EngineResult.Rows).rows
        println("[multimovies] ${rows.size} rows: " + rows.joinToString(" | ") { "${it.audio.mapNotNull { a -> a.language }}${if (it.progressive) " file" else ""}${if (it.segmentRefused) " refused" else ""}" })
        assertTrue("Telugu found", rows.any { r -> r.audio.any { it.language == "Telugu" } })
        assertTrue("nothing reached our hosts: $seen", seen.isEmpty())
        assertTrue("only the site and its file hosts were asked", c.requests.none { r -> ourHostNames.any { r.contains(it) } })
    }
}
