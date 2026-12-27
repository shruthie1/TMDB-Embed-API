package com.chitram.app.resolve

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.ByteString.Companion.encodeUtf8
import okio.buffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * HLS playlist bodies (master, video and audio media playlists) kept in memory
 * next to the kept rows (StreamCache), so a second Play of a kept row starts
 * with no playlist request. RRR second Play, phone 1.2.48: master 775 ms, then
 * video 449 ms, then audio 678 ms, one after another, before the first segment.
 *
 * Memory only. An entry lives [StreamCache.TTL_MS], less when its url or its
 * master's url states an earlier expiry ([UrlExpiry]). Only a master and a VOD
 * media playlist (#EXT-X-ENDLIST) are kept: a live playlist changes. At most
 * [MAX_BYTES] in all; the least recently used go first. Keys drop a `token`
 * query parameter (vaplayer's segment token is added per request).
 */
class PlaylistCache(private val now: () -> Long = System::currentTimeMillis, private val maxBytes: Long = MAX_BYTES) {
    /** First segments fetched by the start race, for the player to take once (SegmentStash). */
    val segments = SegmentStash(now)
    /** [final]: the url the body came from after redirects (F2: its uris resolve against it). */
    class Entry(val body: ByteArray, val type: String?, val until: Long, val root: String, val final: String? = null)

    private val map = LinkedHashMap<String, Entry>(16, 0.75f, true)
    private var bytes = 0L
    /** Playlists being fetched now (prefetch): a player request for one waits for it. */
    private val inflight = ConcurrentHashMap<String, CompletableFuture<Entry?>>()
    /** Child playlist key -> its master's key, so dropping a row drops its playlists too. */
    private val roots = ConcurrentHashMap<String, String>()
    /** Master key -> every audio language it lists, when the player got one language only (MasterPlaylist.oneAudioLanguage). */
    private val trimmed = ConcurrentHashMap<String, List<String>>()

    private val trimAlts = ConcurrentHashMap<String, List<String>>()
    private val trimKept = ConcurrentHashMap<String, Pair<String, String?>>()
    fun noteTrim(master: String, languages: List<String>, alternates: List<String> = emptyList(), kept: String? = null, keptCopy: String? = null) {
        trimmed[key(master)] = languages; trimAlts[key(master)] = alternates
        if (kept != null) trimKept[key(master)] = kept to keptCopy else trimKept.remove(key(master))
    }
    /** [master] reaches the player whole (no trim, or AudioWant.whole): no trim notes are kept for it. */
    fun clearTrim(master: String) { trimmed.remove(key(master)); trimAlts.remove(key(master)); trimKept.remove(key(master)) }
    /** The language the player got from a trimmed [master]; null when not trimmed. */
    fun trimmedKept(master: String): String? = trimKept[key(master)]?.first
    /** The copy of that language the player got (AudioTrim.keptCopy). */
    fun trimmedKeptCopy(master: String): String? = trimKept[key(master)]?.second
    /** Every audio language of [master] when the player got a one-language copy, else null. */
    fun trimmedLanguages(master: String): List<String>? = trimmed[key(master)]
    /** NAMEs of the other copies of the kept language (5.1 / 2.0), offered in the menu, not loaded. */
    fun trimmedAlternates(master: String): List<String> = trimAlts[key(master)] ?: emptyList()

    /** Last byte (or start) of each prefetch in flight: a moving one is joined, never asked again. */
    private val progress = ConcurrentHashMap<String, Long>()
    fun touch(url: String) { progress[key(url)] = System.currentTimeMillis() } // wall clock: the joiner compares with it
    fun lastProgress(url: String): Long = progress[key(url)] ?: 0L

    /** Bytes per second a host gave for a whole playlist body (>= [HOST_RATE_MIN_BYTES]); the start quality uses it. */
    private val hostRates = ConcurrentHashMap<String, Long>()
    private val hostRateAt = ConcurrentHashMap<String, Long>()
    fun noteRate(host: String, bytes: Long, ms: Long) {
        if (bytes < HOST_RATE_MIN_BYTES || ms <= 0) return
        hostRates[host.lowercase()] = bytes * 1000 / ms
        hostRateAt[host.lowercase()] = System.currentTimeMillis()
    }
    fun hostRate(host: String?): Long? = host?.let { hostRates[it.lowercase()] }

    /** The best rate another host gave in the last [freshMs] (PlayPolicy.fasterElsewhere); null when none. */
    fun fastestOther(host: String?, freshMs: Long = RATE_FRESH_MS): Long? {
        val now = System.currentTimeMillis()
        val me = host?.lowercase()
        return hostRates.entries.filter { (h, _) -> h != me && now - (hostRateAt[h] ?: 0L) < freshMs }.maxOfOrNull { it.value }
    }

    fun get(url: String): Entry? = synchronized(this) {
        val k = key(url)
        val e = map[k] ?: return null
        if (e.until <= now()) { remove(k); return null }
        e
    }

    fun has(url: String): Boolean = get(url) != null

    fun put(url: String, body: ByteArray, type: String?, final: String? = null) {
        val k = key(url)
        val root = roots[k] ?: k
        val at = now()
        val expiry = listOfNotNull(UrlExpiry.at(url, at), UrlExpiry.at(root, at)).minOrNull()
        val until = minOf(at + StreamCache.TTL_MS, (expiry ?: Long.MAX_VALUE) - StreamCache.EXPIRY_SKEW_MS)
        if (until <= at || body.size > MAX_BODY) return
        synchronized(this) {
            remove(k)
            map[k] = Entry(body, type, until, root, final?.takeIf { it != url })
            bytes += body.size
            val it = map.entries.iterator()
            while (bytes > maxBytes && it.hasNext()) { val e = it.next(); bytes -= e.value.body.size; it.remove() }
        }
    }

    /** Marks [child] as one of [master]'s playlists. */
    fun link(master: String, child: String) { roots[key(child)] = roots[key(master)] ?: key(master) }

    /** A row is dead (failed in playback, refreshed): its master and every playlist under it go. */
    fun evict(url: String) = synchronized(this) {
        val k = key(url)
        val drop = map.filter { (key, e) -> key == k || e.root == k }.keys
        drop.forEach { remove(it) }
        roots.entries.removeIf { it.value == k }
        drop.size
    }

    /** Registers a fetch of [url]: a future to complete, or null when it is kept or already being fetched. */
    fun begin(url: String): CompletableFuture<Entry?>? {
        if (has(url)) return null
        val f = CompletableFuture<Entry?>()
        return if (inflight.putIfAbsent(key(url), f) == null) f.also { touch(url) } else null
    }

    /**
     * 1.2.110 gap 5: the future completes before its progress mark goes, so a joiner that finds
     * no mark always finds the answer ([PlaylistInterceptor.joinPrefetch]); was the other way round.
     */
    fun finish(url: String, e: Entry?) {
        val k = key(url)
        calls.remove(k)
        inflight[k]?.let { f -> f.complete(e); inflight.remove(k, f) }
        if (!inflight.containsKey(k)) progress.remove(k)
    }

    fun pending(url: String): CompletableFuture<Entry?>? = inflight[key(url)]

    internal fun size(): Int = synchronized(this) { map.size }

    /** The prefetch calls in flight, so a hung one can be cancelled (gap 4.2). */
    private val calls = ConcurrentHashMap<String, okhttp3.Call>()

    fun track(url: String, call: okhttp3.Call) { calls[key(url)] = call }

    /** A prefetch the player gave up on: cancel it and forget it, so the player's own fetch is the only one. */
    fun cancelPending(url: String) {
        val k = key(url)
        calls.remove(k)?.cancel()
        inflight.remove(k)?.complete(null)
        progress.remove(k)
    }

    /**
     * Gap 3.7: Android asks for memory back (App.onTrimMemory). RUNNING_LOW (10),
     * RUNNING_CRITICAL (15) and BACKGROUND or worse (40+) drop every kept playlist;
     * RUNNING_MODERATE (5) and UI_HIDDEN (20) keep them (a second Play needs them).
     * Returns the playlists dropped.
     */
    fun trim(level: Int): Int {
        if (level != 10 && level != 15 && level < 40) return 0
        // F4: the race's kept first segments (up to 24 MB) go with the playlists.
        segments.clear()
        return synchronized(this) { val n = map.size; map.clear(); bytes = 0; n }
    }

    private fun remove(k: String) { map.remove(k)?.let { bytes -= it.body.size } }

    companion object {
        const val MAX_BYTES = 32L * 1024 * 1024
        /** A body this large measures the host's speed, not its first-byte wait. */
        const val HOST_RATE_MIN_BYTES = 64L * 1024
        /** A rate older than this says nothing about the link now (a network change, a lift). */
        const val RATE_FRESH_MS = 2 * 60_000L
        /** RRR's vidrift playlists are 1.6 MB each. */
        const val MAX_BODY = 4 * 1024 * 1024

        fun key(url: String): String {
            val u = url.toHttpUrlOrNull() ?: return url
            return if (u.queryParameter("token") == null) u.toString() else u.newBuilder().removeAllQueryParameters("token").build().toString()
        }
    }
}

/** One parsed EXT-X-STREAM-INF or EXT-X-MEDIA line of a master. */
object MasterPlaylist {
    data class Variant(val uri: String, val bandwidth: Long, val height: Int, val audio: String?)
    data class Media(val uri: String, val group: String?, val language: String?, val default: Boolean)

    private val ATTR = Regex("""([A-Z0-9-]+)=("[^"]*"|[^,]*)""")
    private fun attrs(line: String): Map<String, String> =
        ATTR.findAll(line.substringAfter(':')).associate { it.groupValues[1] to it.groupValues[2].trim('"') }

    fun isMaster(text: String): Boolean = text.contains("#EXT-X-STREAM-INF")

    fun variants(text: String): List<Variant> {
        val lines = text.lines().map { it.trim() }
        return lines.mapIndexedNotNull { i, l ->
            if (!l.startsWith("#EXT-X-STREAM-INF:")) return@mapIndexedNotNull null
            val uri = lines.drop(i + 1).firstOrNull { it.isNotEmpty() && !it.startsWith("#") } ?: return@mapIndexedNotNull null
            val a = attrs(l)
            Variant(uri, a["BANDWIDTH"]?.toLongOrNull() ?: 0, a["RESOLUTION"]?.substringAfter('x')?.toIntOrNull() ?: 0, a["AUDIO"])
        }
    }

    fun audio(text: String): List<Media> = text.lines().map { it.trim() }.filter { it.startsWith("#EXT-X-MEDIA:") }.mapNotNull { l ->
        val a = attrs(l)
        if (a["TYPE"] != "AUDIO") return@mapNotNull null
        Media(a["URI"] ?: return@mapNotNull null, a["GROUP-ID"], a["LANGUAGE"], a["DEFAULT"] == "YES")
    }

    /**
     * The playlists the player asks for first, fetched together: the first variant
     * (media3 loads it as the primary playlist), the variant the capped start picks
     * ([startVariant]), and that variant's audio rendition in the viewer's language
     * (else the DEFAULT one, else the first). Never segments.
     */
    fun firstLoads(text: String, iso: List<String>, capBps: Long): List<String> {
        val vs = variants(text)
        val start = startVariant(vs, capBps)
        val group = start?.audio
        val inGroup = audio(text).filter { group == null || it.group == group }
        val lang = iso.map { it.lowercase() }
        // [iso] is the viewer's order: its first language with a rendition wins (PlayerVm.audioIso).
        val a = lang.firstNotNullOfOrNull { w -> inGroup.firstOrNull { m -> m.language?.lowercase()?.let { l -> w == l || w.take(2) == l.take(2) && l.length >= 2 } == true } }
            ?: inGroup.firstOrNull { it.default } ?: inGroup.firstOrNull()
        return listOfNotNull(vs.firstOrNull()?.uri, start?.uri, a?.uri).distinct()
    }

    /**
     * [text] as the player gets it, and every audio language the master lists.
     * [kept] is null when nothing was trimmed.
     */
    data class AudioTrim(val text: String, val languages: List<String>, val kept: String?, val alternates: List<String> = emptyList(), val keptCopy: String? = null)

    /**
     * The viewer's audio wish for [oneAudioLanguage]: device channel limit and a copy picked by NAME in the menu.
     * [tagsOnly]: the row trusts only language tags (Source.audioTagsOnly, HubCloud), so a NAME alone never decides a trim.
     */
    data class AudioWant(val maxChannels: Int = 2, val pickName: String? = null, val whole: Boolean = false, val tagsOnly: Boolean = false)

    private val CH_51 = Regex("""(^|[^0-9])(5\.1|6ch)([^0-9]|$)""", RegexOption.IGNORE_CASE)
    private val CH_71 = Regex("""(^|[^0-9])(7\.1|8ch)([^0-9]|$)""", RegexOption.IGNORE_CASE)
    private val CH_20 = Regex("""(^|[^0-9])(2\.0|stereo|2ch)([^0-9]|$)""", RegexOption.IGNORE_CASE)

    /** Channels a rendition states: CHANNELS, else 7.1 / 5.1 / 2.0 in its NAME; null when nothing says. */
    fun channelsOf(channels: String?, name: String?): Int? =
        channels?.substringBefore('/')?.trim()?.toIntOrNull()
            ?: name?.let { n -> when { CH_71.containsMatchIn(n) -> 8; CH_51.containsMatchIn(n) -> 6; CH_20.containsMatchIn(n) -> 2; else -> null } }

    /**
     * Phone 1.2.108, HubCloud 656908 (2026-12-26): the master names no audio codec, so
     * media3 cannot prepare from the master (HlsMediaPeriod: chunkless only when the
     * variant CODECS name one audio codec). It then loads the playlist and first segment
     * of EVERY audio rendition before the first frame: 14 playlists of about 0.5 MB from a
     * 78 KB/s host, no frame in 45 s. Owner rule: the viewer hears one language, so the
     * player gets ONE rendition: the first language of [iso] the master carries, else
     * today's media3 choice (the DEFAULT rendition, else the first). Of that language's
     * copies: the one picked in the menu ([AudioWant.pickName]); else, when every copy
     * states its channels, the most the device plays (owner 2026-12-19: 5.1 when the
     * device plays 5.1, AudioChoice.best); else the DEFAULT copy, else the first.
     * [languages] keeps every language and [alternates] the other copies, for the menu,
     * the row's languages and the play report (never dropped). A rendition whose language
     * cannot be read, or a group without the chosen language, keeps its group untouched.
     */
    fun oneAudioLanguage(text: String, iso: List<String>, want: AudioWant = AudioWant()): AudioTrim {
        val lines = text.lines()
        data class R(val at: Int, val group: String?, val lang: String?, val default: Boolean, val name: String?, val ch: Int?, val byTag: Boolean)
        val rs = lines.mapIndexedNotNull { i, raw ->
            val l = raw.trim()
            if (!l.startsWith("#EXT-X-MEDIA:")) return@mapIndexedNotNull null
            val a = attrs(l)
            if (a["TYPE"] != "AUDIO" || a["URI"] == null) return@mapIndexedNotNull null
            R(i, a["GROUP-ID"], com.chitram.app.data.Ranking.trackLanguage(a["LANGUAGE"], a["NAME"]), a["DEFAULT"] == "YES", a["NAME"], channelsOf(a["CHANNELS"], a["NAME"]),
                byTag = com.chitram.app.data.Ranking.trackLanguage(a["LANGUAGE"], null) != null)
        }
        val all = rs.mapNotNull { it.lang }.distinctBy { com.chitram.app.data.Ranking.canonLang(it) ?: it.lowercase() }
        // Review 1.2.110: both copies undecodable: the whole master, as media3 had it at b2f8b37.
        if (want.whole) return AudioTrim(text, all, null)
        val same = { a: String?, b: String? -> com.chitram.app.data.Ranking.sameLanguage(a, b) }
        val chosen = iso.firstNotNullOfOrNull { w -> rs.firstOrNull { same(it.lang, w) }?.lang }
            ?: rs.firstOrNull { it.default }?.lang ?: rs.firstOrNull()?.lang ?: return AudioTrim(text, all, null)
        val drop = HashSet<Int>()
        val alternates = LinkedHashSet<String>()
        var keptCopy: String? = null
        for ((_, members) in rs.groupBy { it.group }) {
            if (members.any { it.lang == null }) continue
            val copies = members.filter { same(it.lang, chosen) }
            if (copies.isEmpty()) continue
            // A tag-only row (HubCloud) whose chosen language comes from a NAME alone
            // could keep that copy and drop the tagged one: every track loads, as before the trim.
            if (want.tagsOnly && copies.any { !it.byTag }) return AudioTrim(text, all, null)
            // Review 1.2.110: each copy has a name of its own, so two copies both NAMEd "Telugu" stay two menu entries.
            val names = copies.map { it.name ?: "${it.lang} ${it.ch ?: ""}".trim() }
            val ids = copies.mapIndexed { i, c -> when {
                names.count { it == names[i] } == 1 -> names[i]
                c.ch != null && copies.count { it.ch == c.ch && (it.name ?: "") == (c.name ?: "") } == 1 -> "${names[i]} (${c.ch}ch)"
                else -> "${names[i]} #${i + 1}"
            } }
            val idOf = { c: R -> ids[copies.indexOf(c)] }
            val keep = copies.firstOrNull { want.pickName != null && idOf(it) == want.pickName }
                ?: copies.firstOrNull { want.pickName != null && it.name == want.pickName }
                ?: if (copies.all { it.ch != null }) copies.filter { it.ch!! <= want.maxChannels }.maxByOrNull { it.ch!! } ?: copies.minByOrNull { it.ch!! }!!
                else copies.firstOrNull { it.default } ?: copies.first()
            members.filter { it !== keep }.forEach { drop += it.at }
            if (keptCopy == null) keptCopy = idOf(keep)
            copies.filter { it !== keep }.forEach { c -> idOf(c).let { n -> if (n != idOf(keep)) alternates += n } }
        }
        if (drop.isEmpty()) return AudioTrim(text, all, null)
        return AudioTrim(lines.filterIndexed { i, _ -> i !in drop }.joinToString("\n"), all, chosen, alternates.toList(), keptCopy)
    }

    /**
     * The variant media3's adaptive selection starts on under the start cap: the
     * highest BANDWIDTH within 0.7 of [capBps] (AdaptiveTrackSelection's default
     * bandwidth fraction), else the lowest.
     */
    fun startVariant(vs: List<Variant>, capBps: Long): Variant? {
        val fit = vs.filter { it.bandwidth > 0 && it.bandwidth <= capBps * 7 / 10 }
        return fit.maxByOrNull { it.bandwidth } ?: vs.minByOrNull { if (it.bandwidth > 0) it.bandwidth else Long.MAX_VALUE }
    }

    /**
     * 1.2.56: [text] with the [startVariant] block (its EXT-X-STREAM-INF line and uri)
     * moved to the first variant slot. media3 loads its first chunk from the first
     * listed variant; every MultiMovies master lists a 1080p 5 Mbps variant first,
     * so the start loaded 1080p, then the cap picked 720p and cancelled it (phone
     * 1.2.54: 1790 ms and 261660 B lost). Every line is kept; the same object comes
     * back when there is nothing to move.
     */
    fun startFirst(text: String, capBps: Long): String {
        val vs = variants(text)
        val start = startVariant(vs, capBps) ?: return text
        if (vs.size < 2 || vs.first() == start) return text
        val lines = text.lines()
        val trimmed = lines.map { it.trim() }
        // The start block: its EXT-X-STREAM-INF line through its uri line.
        val infos = trimmed.indices.filter { trimmed[it].startsWith("#EXT-X-STREAM-INF:") }
        val from = infos.firstOrNull { i ->
            trimmed.drop(i + 1).firstOrNull { it.isNotEmpty() && !it.startsWith("#") } == start.uri &&
                variants(trimmed[i] + "\n" + start.uri).firstOrNull() == start
        } ?: return text
        val to = (from + 1 until lines.size).first { trimmed[it].isNotEmpty() && !trimmed[it].startsWith("#") }
        val block = lines.subList(from, to + 1)
        val rest = lines.subList(0, from) + lines.subList(to + 1, lines.size)
        val at = rest.indexOfFirst { it.trim().startsWith("#EXT-X-STREAM-INF:") }
        return (rest.subList(0, at) + block + rest.subList(at, rest.size)).joinToString("\n")
    }
}

/**
 * The player's (and the prewarm's) playlist layer, as the innermost application
 * interceptor of a stream client:
 *  - a kept playlist is answered from memory (0 requests);
 *  - a playlist being prefetched is waited for, not fetched twice;
 *  - a fetched master or VOD playlist is kept;
 *  - a master starts its first video and audio playlists at once, in parallel
 *    (media3 asks for the audio playlist only after the video playlist).
 * [client] must be the client this interceptor sits in, set after build ([attach]).
 */
class PlaylistInterceptor(
    private val cache: PlaylistCache,
    private val iso: () -> List<String>,
    private val capBps: Long = StartCap.START_BPS,
    private val audio: () -> MasterPlaylist.AudioWant = { MasterPlaylist.AudioWant() },
) : Interceptor {
    @Volatile var client: OkHttpClient? = null

    /** Marks a prefetch request: it fills the cache and never waits on itself. */
    object Prefetch

    /**
     * Tag on a player load's request ([withFlow]): told each time bytes of the body that load
     * waits for arrive here before the player sees them (the read-ahead of a playlist, or the
     * early fetch it joined). The player's watchdog counts only bytes the player reads, so a
     * playlist read ahead on a 78 KB/s host looked silent for 11.6 s and was cut at 8 s.
     * Never told for an early fetch nobody waits for, nor for a silent host.
     */
    fun interface Flow { fun bytes() }

    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request()
        if (req.method != "GET" || req.header("Range") != null) return chain.proceed(req)
        val url = req.url.toString()
        // Start race (RowRace): keep the raw first segment; the player takes it once.
        if (req.tag(SegmentStash.Record::class.java) != null) {
            val res = chain.proceed(req)
            if (res.isSuccessful && res.header("Content-Encoding") == null && !namedPlaylist(req.url, res)) {
                // The race reads this body whole anyway: its own first bytes say whether it is a playlist (HubCloud /range/<token>.css).
                runCatching { res.peekBody(SegmentStash.MAX_ENTRY_BYTES + 1L).bytes() }.getOrNull()
                    ?.takeIf { it.size <= SegmentStash.MAX_ENTRY_BYTES && (res.body?.contentLength() ?: -1L).let { n -> n < 0 || n == it.size.toLong() } }
                    ?.takeIf { !startsHls(okio.Buffer().write(it)) }
                    ?.let { cache.segments.put(url, it, res.header("Content-Type"), req.tag(SegmentStash.Record::class.java)!!) }
            }
            return res
        }
        val prefetch = req.tag(Prefetch::class.java) != null
        val flow = if (prefetch) null else req.tag(Flow::class.java)
        if (!prefetch) cache.segments.take(url)?.let { e ->
            android.util.Log.i("Chitram", "[race] segment reuse ${req.url.host} ${e.body.size}B, 0 requests")
            return Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .apply { e.type?.let { header("Content-Type", it) } }.header(LOCAL_HEADER, "stash")
                .body(e.body.toResponseBody(e.type?.toMediaTypeOrNull())).build()
        }
        if (!prefetch) {
            cache.get(url)?.let { return oneLanguage(req, served(req, it, "memory")) }
            cache.pending(url)?.let { f ->
                val e = joinPrefetch(f, { cache.lastProgress(url) }, onMove = { flow?.bytes() })
                if (e != null) return oneLanguage(req, served(req, e, "prefetched"))
                // Gap 4.2: the prefetch failed, or no byte for WAIT_MS: cancel it, so this fetch is the only one.
                cache.cancelPending(url)
                android.util.Log.i("Chitram", "[playlist] prefetch of ${req.url.host}/${req.url.encodedPath.takeLast(40)} gave no byte in ${WAIT_MS}ms, fetched directly")
            }
        }
        val res = try { chain.proceed(req) } catch (e: Exception) { if (prefetch) cache.finish(url, null); throw e }
        // A row header that asks for gzip itself leaves the body compressed (OkHttp decodes only what it asked for).
        val gz = gzipped(res)
        if (!res.isSuccessful || (res.header("Content-Encoding") != null && !gz) || !looksLikePlaylist(req.url, res)) {
            if (prefetch) cache.finish(url, null)
            return res
        }
        val t0 = System.currentTimeMillis()
        val body = runCatching { readBody(res, url, prefetch, gz, flow) }.getOrNull()
        // A decoded size over the time says nothing true about the link: gzip bodies give no rate.
        if (body != null && !gz) cache.noteRate(req.url.host, body.size.toLong(), System.currentTimeMillis() - t0)
        val raw = body?.takeIf { it.size <= PlaylistCache.MAX_BODY }?.let { String(it, Charsets.UTF_8) }
        if (raw == null || !isPlaylistText(raw)) { if (prefetch) cache.finish(url, null); return res }
        val text = raw.removePrefix(BOM)
        val master = MasterPlaylist.isMaster(text)
        // 1.2.56: the start variant first, so media3's first chunk is the one the cap plays.
        // One start cap for the order and the prefetch: a host of known rate starts lower, and the prefetch fetches that rung.
        val cap = StartCap.capFor(capBps, cache.hostRate(req.url.host))
        val served = if (master) MasterPlaylist.startFirst(text, cap) else text
        val moved = served !== text
        if (moved) {
            val from = MasterPlaylist.variants(text).first()
            val to = MasterPlaylist.variants(served).first()
            android.util.Log.i("Chitram", "[playlist] start variant first ${req.url.host}: ${to.height}p ${to.bandwidth}bps before ${from.height}p ${from.bandwidth}bps")
        }
        val keptBody = if (moved) served.toByteArray(Charsets.UTF_8) else body
        // F2: after a redirect the playlist's uris are relative to the final url (media3 takes response.request.url).
        if (master || text.contains("#EXT-X-ENDLIST")) cache.put(url, keptBody, res.header("Content-Type"), res.request.url.toString())
        if (prefetch) cache.finish(url, cache.get(url))
        // The cache keeps every rendition; the player gets the viewer's language only (oneAudioLanguage).
        val out = if (master && !prefetch) trimFor(req, served) else served
        if (master) prefetchChildren(res.request, out, cap)
        if (out === text && !prefetch && !gz) return res
        val type = res.header("Content-Type")
        return res.newBuilder().removeHeader("Content-Length").removeHeader("Content-Encoding")
            .body(out.toByteArray(Charsets.UTF_8).toResponseBody((type ?: M3U8).toMediaTypeOrNull())).build().also { res.close() }
    }

    /** [text] with only the viewer's audio rendition when it is a master; the full language list is noted. */
    private fun trimFor(req: Request, text: String): String {
        if (!MasterPlaylist.isMaster(text)) return text
        val t = MasterPlaylist.oneAudioLanguage(text, iso(), audio())
        if (t.kept == null) { cache.clearTrim(req.url.toString()); return text }
        cache.noteTrim(req.url.toString(), t.languages, t.alternates, t.kept, t.keptCopy)
        android.util.Log.i("Chitram", "[playlist] audio ${t.kept} only ${req.url.host}: one rendition, ${t.languages.size} languages and ${t.alternates.size} other copies listed, not loaded")
        return t.text
    }

    /**
     * A playlist body, decoded when [gz]: a prefetch reads it ([readTracked]); the player's
     * request only peeks it, so the response can still go out as it came.
     */
    private fun readBody(res: Response, url: String, prefetch: Boolean, gz: Boolean, flow: Flow?): ByteArray? {
        val src = res.body?.source() ?: return null
        if (prefetch) return readTracked(if (gz) okio.GzipSource(src).buffer() else src, url)
        val p = if (gz) okio.GzipSource(src.peek()).buffer() else src.peek()
        val out = okio.Buffer()
        while (out.size <= PlaylistCache.MAX_BODY && p.read(out, 8192) != -1L) flow?.bytes()
        return out.readByteArray()
    }

    /** A prefetch body read here, so a player request joining it sees it move (cache.touch). */
    private fun readTracked(src: okio.BufferedSource, url: String): ByteArray? {
        val buf = okio.Buffer()
        while (buf.size <= PlaylistCache.MAX_BODY) {
            if (src.read(buf, 8192) == -1L) break
            cache.touch(url)
        }
        return buf.readByteArray()
    }

    /** A master answered from memory, in its one-language form. */
    private fun oneLanguage(req: Request, res: Response): Response {
        val body = res.body ?: return res
        val type = body.contentType()
        val text = body.string()
        val out = trimFor(req, text)
        return res.newBuilder().body(out.toByteArray(Charsets.UTF_8).toResponseBody(type)).build()
    }

    /** The master's first playlists, all at once, through this same client (its headers and token). */
    private fun prefetchChildren(master: Request, text: String, cap: Long) {
        val c = client ?: return
        val kids = MasterPlaylist.firstLoads(text, iso(), cap).mapNotNull { master.url.resolve(it) }
        var started = 0
        for (u in kids) {
            cache.link(master.url.toString(), u.toString())
            if (cache.begin(u.toString()) == null) continue
            started++
            val r = Request.Builder().url(u).tag(Prefetch::class.java, Prefetch).build()
            c.newCall(r).also { cache.track(u.toString(), it) }.enqueue(object : okhttp3.Callback {
                override fun onFailure(call: okhttp3.Call, e: java.io.IOException) = cache.finish(u.toString(), null)
                override fun onResponse(call: okhttp3.Call, response: Response) = response.use { cache.finish(u.toString(), cache.get(u.toString())) }
            })
        }
        if (started > 0) android.util.Log.i("Chitram", "[playlist] ${master.url.host}: $started playlist(s) fetched in parallel")
    }

    private fun served(req: Request, e: PlaylistCache.Entry, how: String): Response {
        android.util.Log.i("Chitram", "[playlist] $how hit ${req.url.host}/${req.url.encodedPath.takeLast(40)} ${e.body.size}B, 0 requests")
        // F2: a redirected playlist answers as from its final url, so its uris resolve as on the first fetch.
        val at = e.final?.toHttpUrlOrNull()?.let { req.newBuilder().url(it).build() } ?: req
        return Response.Builder().request(at).protocol(Protocol.HTTP_1_1).code(200).message("OK")
            .header("Content-Type", e.type ?: M3U8).header(LOCAL_HEADER, "memory")
            .body(e.body.toResponseBody((e.type ?: M3U8).toMediaTypeOrNull()))
            .build()
    }

    companion object {
        /** On an answer given from memory (stash, kept playlist): the bandwidth estimate skips it (StartCapMeter). */
        const val LOCAL_HEADER = "X-Chitram-Local"
        const val M3U8 = "application/vnd.apple.mpegurl"
        /**
         * A prefetch the player joins is waited for at most this long, then cancelled
         * and fetched anew (gap 4.2: a hung prefetch on slow 2G held the player 8 s).
         * A healthy prefetch started earlier answers well inside it (children 400-700 ms).
         */
        const val WAIT_MS = 1_500L
        const val JOIN_TICK_MS = 100L

        /**
         * A player request joins prefetch [f]: its answer, or null when it failed or gave no byte
         * for [WAIT_MS] ([lastProgress], wall clock). A prefetch still receiving bytes is joined
         * however long it takes: asking again on a 78 KB/s host only splits the link (phone
         * 1.2.108: 480 and audio asked twice). 1.2.110 gap 5: a prefetch that finishes while the
         * mark is read is taken, not fetched twice (PlaylistCache.finish drops the mark after).
         */
        internal fun joinPrefetch(f: CompletableFuture<PlaylistCache.Entry?>, lastProgress: () -> Long, now: () -> Long = System::currentTimeMillis, onMove: () -> Unit = {}): PlaylistCache.Entry? {
            var seen = lastProgress()
            while (true) {
                if (Thread.currentThread().isInterrupted) throw java.io.InterruptedIOException("player load cancelled")
                val e = try { f.get(JOIN_TICK_MS, TimeUnit.MILLISECONDS) } catch (_: java.util.concurrent.TimeoutException) { null }
                    catch (_: InterruptedException) { Thread.currentThread().interrupt(); throw java.io.InterruptedIOException("player load cancelled") }
                    catch (_: Exception) { return null }
                if (e != null || f.isDone) return e
                // The joined fetch received bytes since the last tick: the player's load is moving.
                val mark = lastProgress()
                if (mark > seen) { seen = mark; onMove() }
                if (now() - mark >= WAIT_MS) return if (f.isDone) runCatching { f.getNow(null) }.getOrNull() else null
            }
        }

        /** The path or the Content-Type names HLS. */
        fun namedPlaylist(url: HttpUrl, res: Response): Boolean {
            val path = url.encodedPath.lowercase()
            val type = res.header("Content-Type").orEmpty().lowercase()
            return path.endsWith(".m3u8") || path.endsWith(".m3u") || type.contains("mpegurl") || path.endsWith("/m3u8-proxy")
        }

        /**
         * Live 2026-12-27: HubCloud serves every playlist at /range/<token>.js|.html|.css|.jpg|.png
         * as application/javascript, text/html or text/css, so the name and the type said "not a
         * playlist" and the one-language trim, the memory and the early fetch never ran (68-77 s
         * at 78 KB/s, 12-14 audio playlists). A body is a playlist when the name or type says so,
         * else when its first bytes are #EXTM3U (after a UTF-8 BOM and blank space; gzip read
         * decoded). A media body is never waited for or copied: a video or audio type, or a body
         * longer than [PlaylistCache.MAX_BODY] (never kept as a playlist), is not read at all;
         * any other is read ahead only to its first byte that is not BOM or blank (a segment
         * stops at its first byte). The bytes read stay in the body for the player.
         */
        fun looksLikePlaylist(url: HttpUrl, res: Response): Boolean {
            if (namedPlaylist(url, res)) return true
            val body = res.body ?: return false
            val type = res.header("Content-Type").orEmpty().lowercase()
            if (type.startsWith("video/") || type.startsWith("audio/")) return false
            val len = body.contentLength()
            if (len == 0L || len > PlaylistCache.MAX_BODY) return false
            return runCatching {
                val src = body.source()
                startsHls(if (gzipped(res)) okio.GzipSource(src.peek()).buffer() else src.peek())
            }.getOrDefault(false)
        }

        /** Content-Encoding is gzip (OkHttp left it: the request asked for it itself). */
        fun gzipped(res: Response): Boolean = res.header("Content-Encoding").equals("gzip", ignoreCase = true)

        const val BOM = "\uFEFF"
        private val HEADER = "#EXTM3U".encodeUtf8()
        /** Blank space allowed before #EXTM3U. */
        const val PEEK_MAX = 1024L

        /** The text is an HLS playlist: #EXTM3U first, after a BOM and blank space. */
        fun isPlaylistText(text: String): Boolean = text.removePrefix(BOM).trimStart().startsWith("#EXTM3U")

        /** [src] starts with #EXTM3U after an optional BOM and up to [PEEK_MAX] blank bytes; reads no further than it must. */
        internal fun startsHls(src: okio.BufferedSource): Boolean {
            if (!src.request(1)) return false
            var at = 0L
            if (src.buffer[0] == 0xEF.toByte()) {
                if (!src.request(3) || src.buffer[1] != 0xBB.toByte() || src.buffer[2] != 0xBF.toByte()) return false
                at = 3
            }
            while (true) {
                if (at >= PEEK_MAX || !src.request(at + 1)) return false
                when (src.buffer[at]) {
                    ' '.code.toByte(), '\t'.code.toByte(), '\r'.code.toByte(), '\n'.code.toByte() -> at++
                    '#'.code.toByte() -> return src.request(at + HEADER.size) && src.buffer.rangeEquals(at, HEADER)
                    else -> return false
                }
            }
        }

        /**
         * [client] whose requests carry [flow] ([Flow]): one per player load source, bound to its
         * row, so another row's or an unjoined early fetch's bytes never reach that row's watchdog.
         * Prefetches go out through the interceptor's own client, untagged.
         */
        fun withFlow(client: OkHttpClient, flow: Flow): OkHttpClient = client.newBuilder().apply {
            interceptors().add(0, okhttp3.Interceptor { c -> c.proceed(c.request().newBuilder().tag(Flow::class.java, flow).build()) })
        }.build()

        /** [base] with this interceptor innermost, wired to its own client for prefetches. */
        fun attach(base: OkHttpClient, cache: PlaylistCache, audio: () -> MasterPlaylist.AudioWant = { MasterPlaylist.AudioWant() }, iso: () -> List<String>): OkHttpClient {
            val p = PlaylistInterceptor(cache, iso, audio = audio)
            return base.newBuilder().addInterceptor(p).build().also { p.client = it }
        }

        /**
         * Prewarm finished: fetch the top row's master and its first video and audio
         * playlists (no segments) into [cache], through a client carrying the row's
         * headers and token. Returns false when the master is already kept.
         */
        fun warm(base: OkHttpClient, cache: PlaylistCache, url: String, headers: Map<String, String>, token: String?, iso: List<String>): Boolean {
            if (cache.has(url)) return false
            val c = attach(StreamInterceptor.client(base, headers, token), cache) { iso }
            c.newCall(Request.Builder().url(url).tag(Prefetch::class.java, Prefetch).build()).execute().close()
            return true
        }
    }
}

/**
 * Start cap (fast first frame): until a play's first frame the adaptive video
 * selection sees at most [START_BPS] of bandwidth, so it starts on a low
 * rendition (about 480p) and climbs once playback runs (StartCapMeter lifts
 * the cap at the first frame). It only lowers the bitrate the adaptive
 * selection may pick inside a track group: the audio language and the track
 * groups chosen do not change.
 */
object StartCap {
    /**
     * 0.7 of it (adaptive bandwidth fraction) is 700 kbps: the 480p rendition,
     * or the lowest one when none fits. Was 3 Mbps (2.1 Mbps, 720p); the web
     * starts on the lowest rung, and a smaller first segment is a faster first
     * frame (owner request 2026-12-19).
     */
    const val START_BPS = 1_000_000L

    fun estimate(measured: Long, capped: Boolean, hostBps: Long? = null): Long = if (capped) minOf(measured, capFor(START_BPS, hostBps)) else measured

    /**
     * The start cap for a host whose speed is known (PlaylistCache.hostRate, bytes/s):
     * never above its measured bit rate, so a 78 KB/s host (624 kbps) starts on the
     * rung the adaptive selection fits under 0.7 of that (437 kbps), not 480p at 600 kbps.
     */
    fun capFor(capBps: Long, hostBytesPerS: Long?): Long = if (hostBytesPerS == null || hostBytesPerS <= 0) capBps else minOf(capBps, hostBytesPerS * 8)
}
