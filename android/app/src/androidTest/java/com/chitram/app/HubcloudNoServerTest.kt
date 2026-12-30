package com.chitram.app

import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.chitram.app.data.Api
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Source
import com.chitram.app.player.MediaCodecSupport
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayerVm
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamInterceptor
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.Collections
import java.util.concurrent.TimeUnit

/**
 * HubCloud with our server unreachable: every request to chtrm2.vercel.app (Api.BASE,
 * resolve-config, /api/title) and the VM (Api.VM, *.sslip.io) fails as a dead host
 * would (IOException before any byte leaves the device). The resolver stack is built
 * the way App.onCreate builds it. Hanuman Ansh (TMDB 1709391, tt39390582).
 *
 * A (2026-12-19): the app's default imdbFor (ImdbLookup) with a saved config that
 *    carries tmdb.apiKey: /api/title fails, api.themoviedb.org gives the IMDb id,
 *    one live HubCloud resolve, then the row plays through PlayerVm's client stack.
 *    The key comes from the instrumentation argument `tmdbKey`; it is never logged.
 * B: imdbFor answered as the device cache would; resolve only.
 * Results go to logcat tag HubcloudNoServer.
 */
@RunWith(AndroidJUnit4::class)
class HubcloudNoServerTest {
    private fun log(s: String) { Log.i(TAG, s) }
    private fun fmt(f: Format?): String = if (f == null) "null" else
        "id=${f.id} mime=${f.sampleMimeType} codecs=${f.codecs} ${f.width}x${f.height} lang=${f.language} label=${f.label}"

    private fun ours(host: String): Boolean {
        val h = host.lowercase()
        return h == "chtrm2.vercel.app" || h.endsWith(".sslip.io") || h.contains("chtrm") ||
            h == java.net.URI(Api.BASE).host || h == java.net.URI(Api.VM).host
    }

    private class Hit(val at: Long, val host: String, val path: String, val blocked: Boolean)

    private val hits = Collections.synchronizedList(ArrayList<Hit>())
    /** Requests that reached the network (past the block). */
    private val wire = Collections.synchronizedList(ArrayList<String>())
    private val t0 = System.currentTimeMillis()

    private fun client(): OkHttpClient = Api.buildClient().newBuilder()
        .addInterceptor { chain ->
            val u = chain.request().url
            val blocked = ours(u.host)
            hits += Hit(System.currentTimeMillis() - t0, u.host, u.encodedPath.take(60), blocked)
            if (blocked) throw IOException("test: our server unreachable (${u.host})")
            chain.proceed(chain.request())
        }
        .addNetworkInterceptor { chain -> wire += chain.request().url.host; chain.proceed(chain.request()) }
        .build()

    /** As App.onCreate: Api, ResolveConfigStore(BASE + PATH, remote BASE + REMOTE_PATH), OnDeviceResolver. */
    private fun stack(imdbFor: (suspend (String, Long) -> String?)?, savedConfig: String? = null): Triple<OnDeviceResolver, ResolveConfigStore, Api> {
        val kv = MemoryKeyValue()
        // A saved VM copy, fresh: what the phone holds after its last good config fetch.
        savedConfig?.let {
            kv.put(ResolveConfigStore.KEY, it)
            kv.put(ResolveConfigStore.KEY_AT, System.currentTimeMillis().toString())
            kv.put(ResolveConfigStore.KEY_FROM, ResolveConfigStore.FROM_VM)
        }
        val api = Api(client())
        val cfg = ResolveConfigStore(api.client, Api.BASE + ResolveConfigStore.PATH, kv,
            remoteUrl = Api.BASE + ResolveConfigStore.REMOTE_PATH, vmUp = { api.vmUp })
        val hosts = HostBook(kv)
        val mapple = MappleResolver(api.client, hosts, kv)
        val va = VaplayerResolver(api.client, hosts) { null }
        val od = if (imdbFor == null) OnDeviceResolver(api, cfg, mapple, va)
            else OnDeviceResolver(api, cfg, mapple, va, imdbFor = imdbFor)
        return Triple(od, cfg, api)
    }

    private fun dumpHits(phase: String) {
        val all = ArrayList(hits)
        log("$phase hosts=${all.map { it.host }.distinct()} requests=${all.size} blockedOurs=${all.count { it.blocked }} wireOurs=${wire.count(::ours)}")
        for (h in all) log("$phase req +${h.at}ms ${if (h.blocked) "BLOCKED" else "sent"} ${h.host}${h.path}")
    }

    @Test
    fun hubcloudResolvesAndPlaysWithoutOurServer() = runBlocking {
        val codecs = MediaCodecSupport()

        // A. The app as shipped: imdb from /api/title (blocked), then TMDB direct with the saved key.
        val tmdbKey = InstrumentationRegistry.getArguments().getString("tmdbKey").orEmpty().trim()
        assertTrue("instrumentation argument tmdbKey missing or invalid", com.chitram.app.resolve.ResolveConfig.validTmdbKey(tmdbKey))
        val saved = "{\"version\":7,\"ttlSec\":300,\"tmdb\":{\"apiKey\":\"$tmdbKey\"}}"
        val (odA, cfgA, _) = stack(null, saved)
        assertTrue("saved config lost the TMDB key", cfgA.current().tmdb.present)
        val outA = OnDeviceResolver.Outcome()
        val a0 = System.currentTimeMillis()
        val rowsA = withContext(outA) { odA.resolveAll("hubcloud", "movie", TMDB, 0, 0, codecs, "Telugu") }
        log("A default-imdbFor rows=${rowsA.size} in ${System.currentTimeMillis() - a0}ms configSource=${cfgA.source()} tmdbKey=${cfgA.current().tmdb} failed=${outA.failed} skipped=${outA.skipped} note=${outA.note}")
        log("A hubcloud cfg enabled=${cfgA.current().enabled("hubcloud")} base=${com.chitram.app.engine.ServedConfig.field("hubcloud", "base")} budget=${com.chitram.app.engine.ServedConfig.field("hubcloud", "budgetMs")} secrets=${(com.chitram.app.engine.ServedConfig.field("hubcloud", "sealSecrets") as? kotlinx.serialization.json.JsonArray)?.size}")
        for (r in rowsA) log("A row ${r.label} langs=${r.languages} audio=${r.audioLanguages} levels=${r.levels.map { it.height }} host=${java.net.URI(r.url).host} incomplete=${r.incomplete}")
        dumpHits("A")
        val tmdbAt = hits.firstOrNull { it.host == "api.themoviedb.org" }
        log("A tmdb request ${if (tmdbAt == null) "none" else "+${tmdbAt.at}ms ${tmdbAt.path}"}")
        assertEquals("a request reached our server", 0, wire.count(::ours))
        assertTrue("TMDB not asked", tmdbAt != null)
        assertEquals("HubCloud rows without our server: ${outA.note}", 1, rowsA.size)
        play(com.chitram.app.data.Ranking.rank(rowsA, "Telugu").first())
        dumpHits("A+play")
        assertEquals("a request reached our server", 0, wire.count(::ours))
        assertEquals("resolve or playback addressed our server beyond config and /api/title", emptyList<String>(),
            hits.filter { it.blocked && !it.path.contains("resolve-config") && !it.path.startsWith("/api/title/") }.map { it.host + it.path })
        val nA = hits.size

        // B. imdb known on the device (http-cache hit, no server request).
        val (odB, cfgB, _) = stack({ _, _ -> IMDB })
        val outB = OnDeviceResolver.Outcome()
        val b0 = System.currentTimeMillis()
        val rowsB = withContext(outB) { odB.resolveAll("hubcloud", "movie", TMDB, 0, 0, codecs, "Telugu") }
        val resolveMs = System.currentTimeMillis() - b0
        log("B cached-imdb rows=${rowsB.size} in ${resolveMs}ms configSource=${cfgB.source()} failed=${outB.failed} note=${outB.note}")
        for (r in rowsB) log("B row ${r.label} langs=${r.languages} audio=${r.audioLanguages} levels=${r.levels.map { it.height }} host=${java.net.URI(r.url).host} incomplete=${r.incomplete}")
        synchronized(hits) { val b = hits.drop(nA); hits.clear(); hits.addAll(b) }
        dumpHits("B")
        assertEquals("a request reached our server", 0, wire.count(::ours))
        assertTrue("no HubCloud row without our server: ${outB.note}", rowsB.isNotEmpty())
        // Only the config fetch (which falls back to built-in) may be addressed to our server.
        assertEquals("resolve addressed our server", emptyList<String>(),
            hits.filter { it.blocked && !it.path.contains("resolve-config") }.map { it.host + it.path })
    }

    private fun play(s: Source) {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val base = client()
        val want = PlayerVm.isoFor("Telugu")
        val mime = PlayPolicy.mimeFor(s)
        val streamClient = StreamInterceptor.playerClient(base, s.headers, s.segmentToken, PlayPolicy.connectTimeoutMs(s),
            signedFrom = StreamInterceptor.signedFrom(s), audioLang = StreamInterceptor.audioLangOf(s))
            .let { c -> PlaylistInterceptor.attach(c, PlaylistCache()) { want.toList() } }
        val http = OkHttpDataSource.Factory(okhttp3.Call.Factory { streamClient.newCall(it) })
        val item = MediaItem.Builder().setUri(s.url).apply { mime?.let { setMimeType(it) } }.build()
        val errors = Collections.synchronizedList(ArrayList<String>())
        lateinit var player: ExoPlayer
        val main = InstrumentationRegistry.getInstrumentation()
        val p0t = System.currentTimeMillis()
        main.runOnMainSync {
            player = ExoPlayer.Builder(ctx, DefaultRenderersFactory(ctx).setEnableDecoderFallback(true))
                .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(15_000, 40_000, 1_500, 3_000).build()).build()
            player.addListener(object : Player.Listener {
                override fun onPlayerError(error: PlaybackException) { errors += "${error.errorCodeName}: ${error.message} cause=${error.cause}" }
            })
            player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
                .setPreferredAudioLanguages(*want).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            player.setMediaSource(DefaultMediaSourceFactory(http).createMediaSource(item))
            player.prepare(); player.playWhenReady = true
        }
        fun <T> onMain(f: () -> T): T { var v: Any? = null; main.runOnMainSync { v = f() }; @Suppress("UNCHECKED_CAST") return v as T }
        fun waitFor(ms: Long, cond: () -> Boolean): Long {
            val t = System.currentTimeMillis()
            while (System.currentTimeMillis() - t < ms) { if (onMain(cond) || errors.isNotEmpty()) break; Thread.sleep(200) }
            return System.currentTimeMillis() - t
        }
        try {
            waitFor(60_000) { player.playbackState == Player.STATE_READY }
            log("play ready after ${System.currentTimeMillis() - p0t}ms state=${onMain { player.playbackState }} mime=$mime url=${java.net.URI(s.url).host}")
            assertEquals("not READY: $errors", Player.STATE_READY, onMain { player.playbackState })
            val p0 = onMain { player.currentPosition }
            val advMs = waitFor(60_000) { player.currentPosition >= p0 + 5_000 }
            val p1 = onMain { player.currentPosition }
            val audio = onMain { player.audioFormat }
            log("play position $p0 -> $p1 in ${advMs}ms video ${fmt(onMain { player.videoFormat })} audio ${fmt(audio)} errors=$errors")
            assertTrue("no advance: $p0 -> $p1 errors=$errors", p1 - p0 >= 5_000)
            assertTrue("audio not Telugu: ${fmt(audio)}", audio?.language?.startsWith("te") == true)
        } finally {
            main.runOnMainSync { player.release() }
        }
        assertNull("playback error", errors.firstOrNull())
    }

    companion object {
        const val TAG = "HubcloudNoServer"
        const val TMDB = 1709391L
        const val IMDB = "tt39390582"
    }
}
