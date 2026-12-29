package com.chitram.app

import com.chitram.app.engine.EngineRecords
import com.chitram.app.resolve.HostBook
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.engine.HandOverRun
import com.chitram.app.data.CodecSupport
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/**
 * Owner question 1 for GD mirror and Cineverse: first start, nothing saved, our VM and the Vercel web
 * both refuse, no title facts noted from a screen. The device resolver runs the shipped engine records
 * (HandOverRun); a listed service goes to the app's own resolver. Replays the wave 3 linked cassettes.
 */
class GdcineDeviceTest {
    @After fun clear() { EngineRecords.use(null); HandOverRun.forget(); com.chitram.app.resolve.MultiMoviesResolver.resetServerState() }

    private val cases = File(System.getProperty("user.home"), ".chitram-fixtures/wave3-linked/base")
    private val ourHostNames = setOf(java.net.URI(com.chitram.app.data.Api.VM).host, java.net.URI(com.chitram.app.data.Api.BASE).host)
    private val noCodecs = CodecSupport { _, _ -> null }
    private var lastError: String? = null
    private var lastSeen: List<String> = emptyList()

    /** Our two hosts refuse; the app's TMDB host is answered from the cassette's TMDB answers (recorded on api.tmdb.org). */
    private fun world(inner: OkHttpClient, seen: MutableList<String>, moved: Map<String, String> = emptyMap(), asked: MutableList<String> = ArrayList(),
                      edit: ((okhttp3.Request, okhttp3.Response?) -> okhttp3.Response?)? = null) = inner.newBuilder().apply {
        // [edit]: first asked with no response (a reply in place of the replay), then with the replay's response (a changed copy).
        if (edit != null) interceptors().add(0, okhttp3.Interceptor { chain ->
            edit(chain.request(), null) ?: chain.proceed(chain.request()).let { r -> edit(chain.request(), r) ?: r }
        })
        interceptors().add(0, okhttp3.Interceptor { chain ->
            val u = chain.request().url
            if (u.host in ourHostNames) { seen += u.toString(); throw java.net.ConnectException("refused") }
            // A site that moved: 301 to the same path on its new host, as m1.multimovies.bar did on 2026-12-23.
            moved[u.host]?.let { to ->
                synchronized(asked) { asked += u.toString() }
                return@Interceptor okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1).code(301).message("Moved")
                    .header("Location", u.newBuilder().host(to).build().toString()).body("".toResponseBody(null)).build()
            }
            if (u.host == "api.themoviedb.org") chain.proceed(chain.request().newBuilder().url(u.newBuilder().host("api.tmdb.org").build()).build())
            else chain.proceed(chain.request())
        })
    }.build()

    private val movedAsked = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** A plainly fake TMDB key (all zeros): the cassettes answer TMDB whatever key is sent. */
    private val FAKE_TMDB_KEY = "00000000000000000000000000000000"

    private fun play(id: String, case: String, buildKey: String, served: String = "{}", moved: Map<String, String> = emptyMap(),
                     records: String? = null, edit: ((okhttp3.Request, okhttp3.Response?) -> okhttp3.Response?)? = null): Pair<List<com.chitram.app.data.Source>, Wave1Replay.Replay> = runBlocking {
        val f = File(cases, "$case/cassette.json.gz")
        assumeTrue("no wave 3 linked cassettes", f.isFile)
        EngineRecords.use(null)
        com.chitram.app.engine.ServedConfig.use("{}")
        HandOverRun.forget(); com.chitram.app.resolve.MultiMoviesResolver.resetServerState()
        val c = Wave1Replay.Cassette(HandOverReplayTest.httpAndFetch(f))
        val rp = Wave1Replay.Replay(c)
        val seen = java.util.concurrent.CopyOnWriteArrayList<String>()
        movedAsked.clear()
        val client = world(rp.client, seen, moved, movedAsked, edit)
        val kv = MemoryKeyValue()
        val store = ResolveConfigStore(client, com.chitram.app.data.Api.VM + ResolveConfigStore.PATH, kv,
            remoteUrl = com.chitram.app.data.Api.BASE + ResolveConfigStore.REMOTE_PATH, builtTmdb = buildKey)
        store.refresh()
        assertEquals("both config fetches refused", 2, seen.size)
        assertEquals("settings are the shipped ones", ResolveConfigStore.FROM_BUILTIN, store.source())
        com.chitram.app.engine.ServedConfig.use(served)
        if (records != null) EngineRecords.use(kotlinx.serialization.json.Json.parseToJsonElement(records), com.chitram.app.data.ShippedEngineRecords.VERSION)
        assertTrue("$id ships and runs: ${EngineRecords.skipped()}", id in EngineRecords.device().map { it.id })
        assertTrue("$id runs on the engine", OnDeviceResolver.engineFor(id, EngineRecords.device()) != null)
        seen.clear()
        val api = com.chitram.app.data.Api(client)
        val od = OnDeviceResolver(api, store, MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null },
            // The IMDb lookup as App.kt builds it (device cache, our host, then TMDB direct with the config's key).
            // A `{ _, _ -> null }` stub here gave "no IMDb id in 0 ms" and hid the app's own TMDB lookup.
            imdbFor = com.chitram.app.resolve.ImdbLookup(
                server = { t, i -> api.titleFull(if (t == "tv") "tv" else "movie", i).imdbId },
                tmdb = com.chitram.app.resolve.TmdbClient(api.client),
                key = { store.current().tmdb.apiKey },
                cache = com.chitram.app.resolve.ImdbIdCache(kv),
            ).let { l -> { tp, i -> l.lookup(tp, i) } },
            // VidBolt as App.kt builds it: the app's own resolver, its hosts from the shipped settings.
            multimovies = com.chitram.app.resolve.MultiMoviesResolver(client, hosts = HostBook(kv), config = { store.current().multimovies }),
            now = { c.startMs })
        val t = c.title
        val rows = runCatching { od.resolveAll(id, t.type, t.tmdbId, t.season, t.episode, noCodecs, fresh = true) }.getOrElse { lastError = it.toString().take(300); emptyList() }
        lastSeen = seen.toList()
        assertTrue("only our lookups reached our hosts: $seen", seen.all { "/api/title/" in it || "/api/search" in it || "/api/imdb" in it })
        assertTrue("the replay never asked our hosts", rp.requests.none { r -> ourHostNames.any { r.contains(it) } })
        rows to rp
    }

    /** Cineverse: the direct TMDB link; no TMDB key at all (first start of a build without one). */
    @Test fun cineverseFindsRowsWithOurHostsRefusedAndNoTmdbKey() {
        val (rows, _) = play("cineverse", "cineverse-breakingbad-s1e1", buildKey = "")
        assertTrue("cineverse rows on the device", rows.isNotEmpty() && rows.all { it.onDevice == "cineverse" })
        println("e-dev-cineverse: rows=${rows.size} langs=${rows.flatMap { it.languages }.distinct()}")
    }

    /**
     * GD mirror: the catalogue page needs the title name and the GD directory needs the IMDb id; with our
     * hosts down both come from the app's own TMDB lookup with the APK build key (a fake key here).
     */
    @Test fun gdmirrorFindsTeluguRowsWithOurHostsRefusedUsingTheBuildKey() {
        val (rows, rp) = play("gdmirror", "gdmirror-rrr18", buildKey = FAKE_TMDB_KEY)
        assertTrue("TMDB asked by the app itself: ${rp.requests.map { it.substringBefore('?') }.take(12)}", rp.requests.any { it.contains("api.tmdb.org/3/movie/579974") })
        assertTrue("the IMDb id asked of TMDB by the app itself: ${rp.requests.map { it.substringBefore('?') }.take(12)}", rp.requests.any { it.contains("api.tmdb.org/3/movie/579974/external_ids") })
        assertTrue("gdmirror rows on the device: $lastError seen=$lastSeen rows=${rows.size} on=${rows.map { it.onDevice }.distinct()} req=${rp.requests.map { it.substringBefore(' ', "") + " " + it.substringAfter(' ').substringBefore(' ').replace(Regex("api_key=[^&]+"), "api_key=X").take(110) }}", rows.isNotEmpty() && rows.all { it.onDevice == "gdmirror" })
        assertTrue("a Telugu row: ${rows.map { it.languages }}", rows.any { "Telugu" in it.languages })
        assertTrue("VidBolt children handed over", rows.any { it.label.contains("VidBolt") })
        println("e-dev-gdmirror: rows=${rows.size} telugu=${rows.count { "Telugu" in it.languages }}")
    }

    /**
     * The catalogue site moved (Node page.js heal 1): the configured site answers 301 to a same-brand host on the
     * same path. The app tries that host once and keeps it when the title is proven there. Before the port the
     * catalogue was "unavailable" and GD mirror gave no rows.
     */
    @Test fun gdmirrorFollowsTheCatalogueSiteRedirectMove() {
        val (rows, _) = play("gdmirror", "gdmirror-rrr18", buildKey = FAKE_TMDB_KEY,
            served = """{"mmhub":{"site":"https://m1.multimovies.bar"}}""", moved = mapOf("m1.multimovies.bar" to "m1.multimovies.living"))
        assertEquals("the old site asked once: $movedAsked", 1, movedAsked.size)
        assertTrue("gdmirror rows after the move: $lastError rows=${rows.size}", rows.isNotEmpty() && rows.all { it.onDevice == "gdmirror" })
        assertTrue("a Telugu row: ${rows.map { it.languages }}", rows.any { "Telugu" in it.languages })
        println("e-dev-gdmirror-moved: rows=${rows.size}")
    }

    /**
     * Engine 3 SPEC 10 R21 (Node linkedResolver serviceFor): a served servers table that gives VidBolt's hosts to
     * another service cannot take them over; the shipped table's owner is matched first.
     */
    @Test fun builtInServerOwnersAreMatchedFirst() {
        val taken = """{"mmhub":{"servers":[{"name":"^vidbolt$","hosts":["vidbolt.xyz","vidbolt.pro"],"extractor":"vidout"},
            {"name":"^gd mirror$","hosts":["streams.iqsmartgames.com","streams.theneozen.com"],"extractor":"gdmirror"}]}}"""
        val (rows, _) = play("gdmirror", "gdmirror-rrr18", buildKey = FAKE_TMDB_KEY, served = taken)
        assertTrue("VidBolt children still handed to VidBolt: ${rows.map { it.label }}", rows.any { it.label.contains("VidBolt") })
        println("e-dev-gdmirror-builtin: rows=${rows.size} vidbolt=${rows.count { it.label.contains("VidBolt") }}")
    }

    /**
     * The GD directory's player address is a record field (delegate.directoryPlayer, R6 R7). The page here names no
     * player_base and its directory lists one file, so the helper step needs the record's address.
     */
    private val shippedRecords = "[" + com.chitram.app.data.ShippedEngineRecords.LIST.joinToString(",") + "]"
    private val helperAsked = java.util.concurrent.CopyOnWriteArrayList<String>()
    private fun noPlayerBase(req: okhttp3.Request, r: okhttp3.Response?): okhttp3.Response? {
        val u = req.url
        if (r == null) {
            if (u.encodedPath != "/embedhelper2.php") return null
            helperAsked += u.toString()
            return okhttp3.Response.Builder().request(req).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("OK")
                .body("""{"sources":{},"mresult":{}}""".toResponseBody(null)).build()
        }
        val text = when {
            u.encodedPath.startsWith("/embed/movie/") -> r.body!!.string().replace(Regex("player_base\\s*=\\s*\"[^\"]*\""), "player_base = \"\"")
            u.encodedPath == "/mymovieapi" -> """{"data":[{"fileslug":"f1"}]}""".also { r.close() }
            else -> return null
        }
        return r.newBuilder().code(200).body(text.toResponseBody(null)).build()
    }

    @Test fun aChangedRecordPlayerAddressIsUsed() {
        helperAsked.clear()
        val changed = shippedRecords.replace("https://pro.iqsmartgames.com", "https://player.changed.example")
        assertTrue("the shipped GD mirror record carries the address", changed != shippedRecords)
        val (rows, _) = play("gdmirror", "gdmirror-rrr18", buildKey = FAKE_TMDB_KEY, records = changed, edit = ::noPlayerBase)
        assertEquals("the helper asked at the record's address", listOf("https://player.changed.example/embedhelper2.php"), helperAsked.toList())
        assertTrue("gdmirror rows: $lastError rows=${rows.size}", rows.isNotEmpty())
    }

    @Test fun aRecordWithoutThePlayerAddressSkipsTheHelperStep() {
        helperAsked.clear()
        val without = shippedRecords.replace(",\"directoryPlayer\":\"https://pro.iqsmartgames.com\"", "")
        assertTrue("the address was removed", without != shippedRecords && "directoryPlayer" !in without)
        val (rows, _) = play("gdmirror", "gdmirror-rrr18", buildKey = FAKE_TMDB_KEY, records = without, edit = ::noPlayerBase)
        assertTrue("no helper request: $helperAsked", helperAsked.isEmpty())
        assertEquals("no crash", null, lastError)
        assertTrue("the page's own links still give rows: ${rows.size}", rows.isNotEmpty())
    }

    /** Same as Node: with no TMDB key and our hosts down there is no IMDb id, so GD mirror gives nothing. */
    @Test fun gdmirrorWithoutAnyTmdbKeyGivesNoRowsAsNodeDoes() {
        val (rows, _) = play("gdmirror", "gdmirror-rrr18", buildKey = "")
        assertFalse("no IMDb id, no rows", rows.isNotEmpty())
    }
}
