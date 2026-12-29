package com.chitram.app

import android.app.Application
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.disk.DiskCache
import coil.memory.MemoryCache
import com.chitram.app.data.Api
import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.LastProviderStore
import com.chitram.app.data.MyListStore
import com.chitram.app.data.PlayerPrefs
import com.chitram.app.data.PrefsKeyValue
import com.chitram.app.resolve.StreamCache
import com.chitram.app.data.ProgressStore
import com.chitram.app.data.RecentSearchStore
import com.chitram.app.player.Device
import com.chitram.app.player.MediaCodecSupport
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** One small object graph for the whole app. No DI framework: it is lite. */
class App : Application(), ImageLoaderFactory {
    lateinit var api: Api
    lateinit var prefs: LanguagePrefs
    lateinit var progress: ProgressStore
    lateinit var myList: MyListStore
    lateinit var lastProvider: LastProviderStore
    lateinit var recent: RecentSearchStore
    lateinit var playerPrefs: PlayerPrefs
    lateinit var resolveConfig: ResolveConfigStore
    lateinit var onDevice: OnDeviceResolver
    /** Local path repairs and the background search that finds them (client self-heal spec 2). */
    lateinit var repairs: com.chitram.app.resolve.RepairBook
    lateinit var repairRunner: com.chitram.app.resolve.RepairRunner
    /** HLS playlist bodies kept in memory with the kept rows (PlaylistCache). */
    val playlists = com.chitram.app.resolve.PlaylistCache()
    /** "Refresh sources": one per title per 30 s, shared by the details page and the player. */
    lateinit var refresh: com.chitram.app.resolve.SourceRefresh
    /** In-app updates (update/Updater.kt): manifest from the VM, file from its `url`. */
    lateinit var updater: com.chitram.app.update.Updater
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    val codecs = MediaCodecSupport()
    var isTv = false
        private set

    /** Resolvers of every network with internet other than the default one (HedgedDns alternates). */
    private fun otherNetworkDns(cm: android.net.ConnectivityManager?): List<okhttp3.Dns> = try {
        val active = cm?.activeNetwork
        @Suppress("DEPRECATION")
        cm?.allNetworks.orEmpty().filter { n ->
            n != active && cm?.getNetworkCapabilities(n)?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        }.map { n -> object : okhttp3.Dns { override fun lookup(hostname: String) = n.getAllByName(hostname).toList() } }
    } catch (_: Exception) { emptyList() }

    override fun onCreate() {
        super.onCreate()
        // Debug builds: disk and network on Main are logged (logcat tag StrictMode).
        // onCreate's own SharedPreferences reads show up too; that is expected.
        if (BuildConfig.DEBUG) android.os.StrictMode.setThreadPolicy(android.os.StrictMode.ThreadPolicy.Builder()
            .detectDiskReads().detectDiskWrites().detectNetwork().penaltyLog().build())
        // Every build: main-thread freezes of 700 ms or more go into the play event (FreezeMeter).
        com.chitram.app.player.FreezeWatch.start()
        instance = this
        val kv = PrefsKeyValue(this)
        // Resolved rows (VM and on-device) kept 30 min, so a reopen or a second Play fetches nothing.
        // Gap X10: in their own prefs file. At the 50-title cap the blob is large, and
        // every put rewrites its whole file: the shared `chitram` file stays small.
        val streamCache = StreamCache(PrefsKeyValue(this, StreamCache.PREFS_FILE))
        // The copy builds up to 1.2.49 kept in the shared file.
        kv.put(StreamCache.KV_KEY, null)
        val cm = runCatching { getSystemService(android.net.ConnectivityManager::class.java) }.getOrNull()
        // 1.2.52: a slow DNS lookup is asked again on the phone's other network (Wi-Fi + LTE).
        // 1.2.63: and of public resolvers over UDP; no lookup waits more than 10 s.
        val dns = com.chitram.app.data.HedgedDns(okhttp3.Dns.SYSTEM, { otherNetworkDns(cm) }, direct = com.chitram.app.data.UdpDns())
        api = Api(Api.buildClient(dns), httpCache = Api.httpCache(cacheDir), vm = com.chitram.app.data.VmHealth(kv), streamCache = streamCache,
            // Settings come from here, not App.instance: the events queue file, the config revision, the device kind.
            eventsKv = PrefsKeyValue(this, com.chitram.app.data.EventQueue.PREFS_FILE),
            configRevision = { kv.get(ResolveConfigStore.KEY)?.let(Api::revisionOf) },
            onConfigBehind = { if (::resolveConfig.isInitialized) { val store = resolveConfig; kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch { store.refresh() } } },
            deviceKind = if (Device.isTv(this)) "tv" else "mobile")
        // 1.2.52: a default-network change drops the pooled connections (a dead one hung /api/title 30 s).
        val watch = com.chitram.app.data.NetworkWatch { why ->
            api.networkChanged(why)
            // 1.2.65: kept DNS answers belong to the old network; look the provider hosts up again.
            dns.clear()
            if (::resolveConfig.isInitialized) dns.warm(resolveConfig.current().hosts())
        }
        runCatching {
            cm?.registerDefaultNetworkCallback(object : android.net.ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: android.net.Network) = watch.available(network.toString())
                override fun onLost(network: android.net.Network) = watch.lost(network.toString())
            })
        }
        prefs = LanguagePrefs(kv)
        progress = ProgressStore(kv)
        myList = MyListStore(kv)
        lastProvider = LastProviderStore(kv)
        recent = RecentSearchStore(kv)
        // Title logos seen before (data/LogoBook.kt), in their own small prefs file,
        // read once off the main thread so the first hero does not wait on disk.
        com.chitram.app.data.LogoBook.shared = com.chitram.app.data.LogoBook(PrefsKeyValue(this, com.chitram.app.data.LogoBook.PREFS_FILE))
            .also { book -> CoroutineScope(Dispatchers.IO).launch { book.size() } }
        playerPrefs = PlayerPrefs(kv)
        isTv = Device.isTv(this)
        // mapple and vaplayer resolve from this device; their hosts, paths and
        // fronts can be overridden by the backend (fetched now, cached with a TTL).
        // VM merged view first; the static web copy when the VM fails or is paused.
        resolveConfig = ResolveConfigStore(
            api.client, Api.BASE + ResolveConfigStore.PATH, kv,
            remoteUrl = Api.BASE + ResolveConfigStore.REMOTE_PATH, vmUp = { api.vmUp },
            builtTmdb = BuildConfig.TMDB_BUILD_KEY,
        )
        // Centralised routes: proxy-only hosts come from the served `routes`, else the baked table.
        com.chitram.app.player.DirectRoute.table = { resolveConfig.current().routeTable }
        val hosts = HostBook(kv)
        // The engine's good hosts outlive an app start, as HostBook's do (heal hint and host order).
        com.chitram.app.engine.GoodHosts.use(kv)
        repairs = com.chitram.app.resolve.RepairBook(kv)
        val mapple = MappleResolver(api.client, hosts, kv)
        onDevice = OnDeviceResolver(
            api, resolveConfig,
            mapple,
            VaplayerResolver(api.client, hosts) { runCatching { assets.open("va.wasm").use { it.readBytes() } }.getOrNull() },
            // 2026-12-19: IMDb ids kept 30 days on the device; TMDB direct when the server is down.
            imdbFor = com.chitram.app.resolve.ImdbLookup(
                server = { t, i -> api.titleFull(if (t == "tv") "tv" else "movie", i).imdbId },
                tmdb = com.chitram.app.resolve.TmdbClient(api.client),
                key = { resolveConfig.current().tmdb.apiKey },
                cache = com.chitram.app.resolve.ImdbIdCache(kv),
            ).let { l -> { t, i -> l.lookup(t, i) } },
            castle = com.chitram.app.resolve.CastleResolver(api.client, hosts = hosts, config = { resolveConfig.current().castletv }),
            multimovies = com.chitram.app.resolve.MultiMoviesResolver(api.client, hosts = hosts, config = { resolveConfig.current().multimovies }),
            netmirror = com.chitram.app.resolve.NetmirrorResolver(api.client, otp = { kv.get("netmirror.otp") ?: "111111" }, kv = kv),
            cache = streamCache,
            playlists = playlists,
            warmPlaylists = { row, preferred -> warmPlaylists(row, preferred) },
            offline = { com.chitram.app.player.NetState.offline(cm) },
            metered = { com.chitram.app.player.NetState.metered(cm) },
            repairs = repairs,
        )
        repairRunner = com.chitram.app.resolve.RepairRunner.wire(
            appScope, repairs, api.client, kv, resolveConfig, onDevice, mapple,
            offline = { com.chitram.app.player.NetState.offline(cm) },
            metered = { com.chitram.app.player.NetState.metered(cm) },
        )
        updater = com.chitram.app.update.Updater(
            this, api.client, kv, Api.VM + com.chitram.app.update.Updater.PATH,
            currentCode = BuildConfig.VERSION_CODE, currentName = BuildConfig.VERSION_NAME,
            enabled = BuildConfig.APPLICATION_ID == com.chitram.app.update.UpdatePolicy.PACKAGE,
        )
        refresh = com.chitram.app.resolve.SourceRefresh(onDevice, vm = { t, i, s, e -> api.streams(t, i, s, e, refresh = true) }, vmUp = { api.vmUp })
        // 1.2.65: provider hosts looked up in the background once the config is in (no VM call of its own).
        appScope.launch { dns.warm(resolveConfig.get().hosts()) }
    }

    /** Gap 3.7: Android asks for memory back (Fire TV Stick, 1 GB): the kept playlists go (PlaylistCache.trim). */
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        val n = playlists.trim(level)
        if (n > 0) android.util.Log.i("Chitram", "[playlist] trim level=$level: $n kept playlist(s) dropped")
    }

    /** Prewarm's top row: its master and first playlists into memory, no segments. Never a VM url. */
    private suspend fun warmPlaylists(top: com.chitram.app.data.Source, preferred: String) {
        // Direct-first (2026-12-19): warm the form the player will play.
        val row = com.chitram.app.player.DirectRoute.forPlay(top)
        val host = com.chitram.app.player.DirectRoute.host(row.url)
        if (host == com.chitram.app.player.DirectRoute.host(com.chitram.app.data.Api.VM) || row.progressive || row.dash) return
        val t0 = System.currentTimeMillis()
        val done = kotlinx.coroutines.withContext(Dispatchers.IO) {
            com.chitram.app.resolve.PlaylistInterceptor.warm(api.client, playlists, row.url, row.headers, row.segmentToken,
                com.chitram.app.player.PlayerVm.isoFor(preferred).toList())
        }
        if (done) android.util.Log.i("Chitram", "[playlist] warmed ${row.provider} $host master in ${System.currentTimeMillis() - t0}ms")
    }

    /**
     * Coil shares the API's OkHttp pool (no HTTP cache; Coil has its own).
     * TMDB images are immutable per URL, so cache headers are ignored and the
     * disk cache keeps them across launches. Small memory cache for the 1 GB stick.
     */
    override fun newImageLoader(): ImageLoader = ImageLoader.Builder(this)
        .okHttpClient { api.client }
        .memoryCache { MemoryCache.Builder(this).maxSizePercent(if (isTv) 0.15 else 0.2).build() }
        .diskCache { DiskCache.Builder().directory(cacheDir.resolve("img")).maxSizeBytes(if (isTv) 128L * 1024 * 1024 else 256L * 1024 * 1024).build() }
        .crossfade(false)
        .respectCacheHeaders(false)
        .build()

    companion object {
        lateinit var instance: App
            private set
    }
}
