package com.chitram.app.player

import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay

/**
 * The first source list of a start (cooperative-APK plan, sections 3-4).
 * The VM and the device resolvers run together from t=0. Device-first (owner
 * 2026-11-24): a playable device row in the viewer's language starts the film
 * at once, with no VM lead; the VM rows join late without interrupting. The VM
 * leads only while no device row can play (its rows are then the VM-required
 * providers), never past VM_LEAD_MS when any device row is in hand.
 */
class StartRace(
    private val leadMs: Long = VM_LEAD_MS,
    private val graceMs: Long = PlayerVm.DEVICE_GRACE_MS,
    private val waitMs: Long = PlayerVm.DEVICE_WAIT_MS,
    private val now: () -> Long = System::currentTimeMillis,
    /** Longest the start waits, from Play, for the remembered provider's row (LastPlayed). */
    private val pinWaitMs: Long = PIN_WAIT_MS,
) {
    data class First(
        /** VM rows, ranked by the caller; empty when the VM failed, was skipped or is still pending. */
        val backend: List<Source>,
        val backendError: Exception?,
        /** Device rows that finished in time for the first list. */
        val device: List<Source>,
        /** The VM call is still running: its rows join late. */
        val backendPending: Boolean,
    )

    /** `backend` null: the VM breaker is open, so no VM call went out. */
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun first(backend: Deferred<List<Source>>?, device: List<Deferred<Source?>>, preferred: String): First {
        return firstReady(backend, preferred,
            ready = { device.filter { it.isCompleted && !it.isCancelled }.mapNotNull { runCatching { it.getCompleted() }.getOrNull() } },
            allDone = { device.all { it.isCompleted } })
    }

    /**
     * `extras` (first-play fix A): starts the VM-down-only device providers and
     * returns their jobs. Called at most once, when the VM call fails or when the
     * VM lead ends with no playable row in the viewer's language, whichever is
     * first. Its jobs join the race like the others.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun firstMany(backend: Deferred<List<Source>>?, device: List<Deferred<List<Source>>>, preferred: String,
                          /**
                           * prewarm.md: jobs (also in [device]) continuing a details-page prewarm.
                           * A good row from one of them starts the film at once, without the VM lead;
                           * the VM call keeps running and its rows join late.
                           */
                          warm: List<Deferred<List<Source>>> = emptyList(),
                          /**
                           * 1.2.52: the job(s) of the provider that last played this title. When the
                           * race is ready before it, the start waits for it at most [pinWaitMs] from
                           * the race start (a kept row lands in milliseconds), never longer.
                           */
                          pinned: List<Deferred<List<Source>>> = emptyList(),
                          extras: ((why: String) -> List<Deferred<List<Source>>>)? = null): First {
        val jobs = device.toMutableList()
        var started = false
        fun startExtras(why: String) {
            if (started || extras == null) return
            started = true
            jobs += extras(why)
        }
        val t0 = now()
        val ready = { jobs.filter { it.isCompleted && !it.isCancelled }.flatMap { runCatching { it.getCompleted() }.getOrDefault(emptyList()) } }
        val first = firstReady(backend, preferred,
            ready = ready,
            allDone = { jobs.all { it.isCompleted } },
            warmReady = { warm.filter { it.isCompleted && !it.isCancelled }.flatMap { runCatching { it.getCompleted() }.getOrDefault(emptyList()) } },
            onLeadNoGood = { startExtras("VM lead over, no ${preferred} row") },
            onVmFailed = { startExtras("VM failed") })
        if (pinned.isEmpty() || pinned.all { it.isCompleted }) return first
        val left = pinWaitMs - (now() - t0)
        if (left <= 0) return first
        val landed = kotlinx.coroutines.withTimeoutOrNull(left) { pinned.forEach { it.join() } } != null
        android.util.Log.i("Chitram", "[race] remembered provider ${if (landed) "landed" else "not ready"} after ${now() - t0}ms")
        return first.copy(device = ready())
    }

    private suspend fun firstReady(backend: Deferred<List<Source>>?, preferred: String, ready: () -> List<Source>, allDone: () -> Boolean,
                                   warmReady: () -> List<Source> = { emptyList() },
                                   onLeadNoGood: () -> Unit = {}, onVmFailed: () -> Unit = {}): First {
        val t0 = now()
        fun good(s: Source) = !s.unsupported && Ranking.tier(s, preferred) <= 2

        // 1. Device-first: a good device row starts the film at once; the VM never holds it.
        // The VM leads only while no device row can play, never past VM_LEAD_MS.
        while (backend != null && !backend.isCompleted) {
            val r = ready()
            if (r.any(::good)) {
                val how = if (warmReady().any(::good)) "prewarmed" else "device"
                android.util.Log.i("Chitram", "[race] $how ${preferred} row ready after ${now() - t0}ms: starting before the VM with ${r.size} device row(s)")
                return First(emptyList(), null, r, backendPending = true)
            }
            val leadOver = now() - t0 >= leadMs
            if (leadOver && !r.any(::good)) onLeadNoGood()
            if (leadOver && (r.any(::good) || (allDone() && r.isNotEmpty()))) {
                android.util.Log.i("Chitram", "[race] VM still out after ${now() - t0}ms: starting with ${r.size} device row(s)")
                return First(emptyList(), null, r, backendPending = true)
            }
            delay(POLL_MS)
        }
        var error: Exception? = null
        val rows = if (backend == null) emptyList() else try { backend.await() } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException && !backend.isCancelled) throw e
            error = e
            emptyList()
        }
        if (error != null) onVmFailed()
        // 2. Device rows: none needed when the VM gave a good row; else wait for a good one (or all, or the budget).
        // A good device row ends the wait at once, even beside non-good VM rows: never hold for every job.
        val haveGood = rows.any(::good)
        val deadline = now() + when {
            haveGood -> 0L
            rows.isEmpty() -> waitMs
            else -> graceMs
        }
        while (now() < deadline && !allDone() && !ready().any(::good)) delay(POLL_MS)
        return First(rows, error, ready(), backendPending = false)
    }

    companion object {
        /** How long a healthy VM leads before a ready device row starts the film. */
        const val VM_LEAD_MS = 5_000L
        private const val POLL_MS = 100L
        /** Owner: the last provider starts first when its row is there; nothing waits for it (~300 ms at most). */
        const val PIN_WAIT_MS = 300L

        /**
         * Same provider from both sides: the VM row shows (demux languages, hybrid,
         * cast-ready URL) and the device row is kept as a hidden twin for a VM
         * failure. Keyed by lowercase provider.
         */
        /**
         * Device-first (owner 2026-11-24): VM rows that land after device rows. A VM row
         * of a provider the device already shows is dropped only when one device row is the
         * same for the viewer ([sameForViewer]), so the list has no duplicate. A VM row that
         * adds a service, quality, subtitle, language or header is kept: nothing is lost (R9).
         * NetMirror catalogs differ by catalog, so only the same url counts there.
         *
         * 1.2.65: a VM row that is the same file as a device row (FileTags.fileKey: host+path,
         * ShowsSt prism also the query's sha1) gives that device row its languages and
         * languageSource, then is dropped: one row, with the VM's file tags.
         */
        data class Dupes(val kept: List<Source>, val dropped: List<Source>, val shown: List<Source>, val merged: List<String> = emptyList(),
                         /** Device row id -> the dropped VM row of a twin server ([FailPolicy.hasDeviceTwin]): tried next when it fails (R11). */
                         val backups: Map<String, Source> = emptyMap())

        fun dropVmDupes(shown: List<Source>, vm: List<Source>, runtimeMin: Int? = null): Dupes {
            val out = shown.toMutableList()
            val merged = ArrayList<String>()
            val backups = LinkedHashMap<String, Source>()
            fun keyOf(s: Source) = s.provider.lowercase() to com.chitram.app.resolve.FileTags.fileKey(s.directUrl ?: s.url)
            val (sameFile, rest) = vm.partition { v ->
                if (v.onDevice != null || v.provider.lowercase() == "netmirror") return@partition false
                val k = keyOf(v)
                // Every device row of this file, as Ranking.mergeMoreLanguages does (1.2.99).
                val hits = out.indices.filter { out[it].onDevice != null && keyOf(out[it]) == k }
                if (hits.isEmpty()) return@partition false
                var langs = false
                for (i in hits) {
                    com.chitram.app.resolve.FileTags.mergeLanguages(out[i], v)?.let { out[i] = it; langs = true }
                    // The server's length facts for this file reach the device row too (1.2.99).
                    com.chitram.app.resolve.FileTags.mergeLength(out[i], v, runtimeMin)?.let { out[i] = it }
                }
                if (langs) merged += v.provider.lowercase()
                if (FailPolicy.hasDeviceTwin(v.provider)) backups.putIfAbsent(out[hits.first()].id, v)
                true
            }
            val device = out.filter { it.onDevice != null }
            val byProvider = device.groupBy { it.provider.lowercase() }
            val urls = device.map { it.url }.toSet()
            val (kept, dropped) = rest.partition { v ->
                val p = v.provider.lowercase()
                val same = byProvider[p] ?: return@partition true
                if (p == "netmirror") return@partition v.url !in urls
                val twin = same.firstOrNull { sameForViewer(it, v) } ?: return@partition true
                if (FailPolicy.hasDeviceTwin(v.provider)) backups.putIfAbsent(twin.id, v)
                false
            }
            return Dupes(kept, sameFile + dropped, out, merged, backups)
        }

        /**
         * R1/R3 (app-dedupe-2, 2026-12-29). Rows of both sides at one time.
         * Before: [splitTwins] showed every VM row and hid each device row of a server the VM also
         * answered, one per server, as a twin for a VM failure (1.2.3, c93c917: "the VM row shows
         * (demux languages, hybrid, cast-ready URL)"). Its other device rows were lost (R9).
         *
         * Now, for a server with a device twin ([FailPolicy.hasDeviceTwin], record `resolveOn: both`):
         * a device row and a VM row that are the same file, or the same for the viewer
         * ([sameForViewer]), are one row. [vmShown] false (first answer, refresh): the device row
         * shows, with the richer facts of the two ([richer]), and the VM row is its backup
         * ([Lead.backups]), tried next when it fails. [vmShown] true (device rows that land after the
         * VM rows are on screen, R3 fix3-own 2026-12-30): no shown row is removed or re-keyed. The
         * device row is that VM row's own stream ([Lead.own], VM row id -> device row): when the VM
         * row is opened, it plays the device stream ([ownView]) and the VM stream is its backup.
         * Each device row pairs with the VM row it truly matches ([pairs]: the same file first, else
         * the same for the viewer); a device row with no match shows. Every other row of either side shows.
         * Servers without a device twin (record `resolveOn: device`) keep [splitTwins] exactly.
         */
        data class Lead(val vm: List<Source>, val device: List<Source>, val twins: Map<String, Source>, val backups: Map<String, Source>,
                        val own: Map<String, Source> = emptyMap())

        fun deviceLeads(backend: List<Source>, device: List<Source>, vmShown: Boolean = false, runtimeMin: Int? = null): Lead {
            val (twinable, other) = device.partition { FailPolicy.hasDeviceTwin(it.provider) }
            val (otherShown, otherTwins) = splitTwins(backend, other)
            val match = pairs(backend, twinable)
            val shown = ArrayList<Source>()
            val twins = LinkedHashMap(otherTwins)
            val backups = LinkedHashMap<String, Source>()
            val own = LinkedHashMap<String, Source>()
            val taken = HashSet<Int>()
            twinable.forEachIndexed { k, d ->
                val i = match[k]
                if (i == null) { shown += d; return@forEachIndexed }
                val v = backend[i]
                taken += i
                if (vmShown) {
                    own[v.id] = d
                    twins.putIfAbsent(d.provider.lowercase(), d)
                } else {
                    shown += richer(d, v, runtimeMin)
                    backups[d.id] = v
                }
            }
            val vmLeft = if (vmShown) backend else backend.filterIndexed { i, _ -> i !in taken }
            return Lead(vmLeft, otherShown + shown, twins, backups, own)
        }

        /**
         * Device row index -> the VM row index it truly matches (A4). The same file
         * (FileTags.fileKey) pairs first; then a VM row still free that is the same for the viewer
         * ([sameForViewer]: label, languages, quality, subtitles, headers). One VM row per device row.
         */
        fun pairs(backend: List<Source>, device: List<Source>): Map<Int, Int> {
            fun fileOf(s: Source) = com.chitram.app.resolve.FileTags.fileKey(s.directUrl ?: s.url)
            fun ok(v: Source, d: Source) = v.onDevice == null && v.provider.equals(d.provider, ignoreCase = true)
            val out = HashMap<Int, Int>()
            val used = HashSet<Int>()
            device.forEachIndexed { k, d ->
                val i = backend.indices.firstOrNull { it !in used && ok(backend[it], d) && fileOf(backend[it]) == fileOf(d) } ?: return@forEachIndexed
                out[k] = i; used += i
            }
            device.forEachIndexed { k, d ->
                if (k in out) return@forEachIndexed
                val i = backend.indices.firstOrNull { it !in used && ok(backend[it], d) && sameForViewer(d, backend[it]) } ?: return@forEachIndexed
                out[k] = i; used += i
            }
            return out
        }

        /**
         * The server row behind [row] when [row] is an own view (id of a listed server row with an own
         * device stream, [own]), or [row] itself when it is that server row. Null: a plain row.
         */
        fun ownServer(row: Source, own: Map<String, Source>, list: List<Source>): Source? =
            if (row.id !in own) null else list.firstOrNull { it.id == row.id && it.onDevice == null } ?: row.takeIf { it.onDevice == null }

        /** The device resolver for a second tap on [row] after [dead] gave no answer: [row]'s, else (a server row and its own view) [dead]'s. */
        fun repickName(row: Source, dead: Source): String? =
            (row.onDevice ?: dead.onDevice)?.let { com.chitram.app.resolve.OnDeviceResolver.nameFor(it) }

        /**
         * A fresh device resolve for the own view of [server] (re-resolve, second tap). [pick]: the fresh
         * row that pairs with [server] ([pairs]), as an own view under its id, or null (none pairs: never
         * another file or quality). [add]: fresh rows with no listed server row (no duplicate of a paired
         * row), and fresh copies of listed device rows (the merge renews their link by id). [own]: the refreshed pairs.
         */
        data class Fresh(val pick: Source?, val add: List<Source>, val own: Map<String, Source>)

        fun freshOwn(server: Source, fresh: List<Source>, list: List<Source>, runtimeMin: Int? = null): Fresh {
            val lead = deviceLeads(list.filter { it.onDevice == null }, fresh, vmShown = true, runtimeMin = runtimeMin)
            val listed = list.mapTo(HashSet()) { it.id }
            val add = fresh.filter { f -> f.id in listed || lead.device.any { it.id == f.id } }
            return Fresh(lead.own[server.id]?.let { richer(it, server, runtimeMin).copy(id = server.id) }, add, lead.own)
        }

        /**
         * R3 at the moment a row is opened (PlayerVm.play, the hedge's probes): a VM row with an own
         * device stream ([own]) that has not failed ([tried]; [twinTried]: the device side of its
         * server already failed this title) plays the device stream, with the richer facts of the
         * two ([richer]) and the VM row's id, so the row on screen is the row playing. Null: play [row] as it is.
         */
        fun ownView(row: Source, own: Map<String, Source>, tried: Set<String>, twinTried: Set<String>, runtimeMin: Int? = null): Source? {
            if (row.onDevice != null) return null
            val d = own[row.id] ?: return null
            if (d.id in tried || row.provider.lowercase() in twinTried) return null
            return richer(d, row, runtimeMin).copy(id = row.id)
        }

        /**
         * The ?full=1 answer after the first list: a full row of a twin server that is not the same
         * file as a listed row (mergeMoreLanguages absorbs those) but is the same for the viewer as a
         * listed device row is that row's backup, not a second row. Returns the indexes to leave out
         * of the full answer and the new backups (device row id -> VM row).
         */
        fun fullTwins(list: List<Source>, full: List<Source?>): Pair<Set<Int>, Map<String, Source>> {
            fun keyOf(s: Source) = s.provider.lowercase() to com.chitram.app.resolve.FileTags.fileKey(s.directUrl ?: s.url)
            val listed = list.map(::keyOf).toHashSet()
            val dev = list.filter { it.onDevice != null && FailPolicy.hasDeviceTwin(it.provider) }
            if (dev.isEmpty()) return emptySet<Int>() to emptyMap()
            val skip = HashSet<Int>()
            val backups = LinkedHashMap<String, Source>()
            full.forEachIndexed { i, f ->
                if (f == null || f.onDevice != null || keyOf(f) in listed || !FailPolicy.hasDeviceTwin(f.provider)) return@forEachIndexed
                val t = dev.firstOrNull { it.provider.equals(f.provider, ignoreCase = true) && sameForViewer(it, f) } ?: return@forEachIndexed
                skip += i
                backups.putIfAbsent(t.id, f)
            }
            return skip to backups
        }

        /**
         * [d] with the richer facts of its VM twin [v]: the VM's file languages (FileTags.mergeLanguages),
         * length and lengthSuspect (FileTags.mergeLength), a higher quality, and every subtitle language
         * [d] lacks. The id, url and headers stay the device row's.
         */
        fun richer(d: Source, v: Source, runtimeMin: Int? = null): Source {
            var out = d
            com.chitram.app.resolve.FileTags.mergeLanguages(out, v)?.takeIf { langsOf(it).containsAll(langsOf(d)) }?.let { out = it }
            com.chitram.app.resolve.FileTags.mergeLength(out, v, runtimeMin)?.let { out = it }
            if (Ranking.height(v) > Ranking.height(out)) out = out.copy(quality = v.quality, levels = if (out.levels.isEmpty()) v.levels else out.levels)
            val have = subsOf(out)
            val more = v.subtitles.filter { (it.lang ?: it.label ?: "").trim().lowercase() !in have }
            if (more.isNotEmpty()) out = out.copy(subtitles = out.subtitles + more)
            return out
        }

        /**
         * R9 (app-dedupe 2026-12-29): a VM row of another file is dropped only when one held device
         * row gives the viewer the same thing: the same service label, the same languages, the same
         * quality, at least the same subtitles and the same headers. A row of another service of a
         * hand-over server ("GD mirror / Vidrift" beside "GD mirror / VidBolt"), another quality, a
         * subtitle or a language the held row lacks, or other headers, stays a row.
         */
        fun sameForViewer(held: Source, v: Source): Boolean =
            sameService(held, v) && langsOf(held) == langsOf(v) &&
                held.quality.trim().equals(v.quality.trim(), ignoreCase = true) &&
                subsOf(held).containsAll(subsOf(v)) && headersOf(held) == headersOf(v)

        /**
         * The service of two rows of one server. Both carry a serverLabel: those. Only one does (a
         * server row from an older path, or a device row before engine 3): the other row's service
         * is its record label, as the engine gives a row with no hand-over link (JsonSourceEngine,
         * jsonSource3 `row.serverLabel = s.label`). Neither does: the row labels, as before.
         */
        private fun sameService(a: Source, b: Source): Boolean {
            fun norm(x: String?) = x?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
            fun recordLabel(s: Source) = norm(com.chitram.app.data.ProviderRecords.get(s.provider)?.label) ?: norm(s.provider)
            val la = norm(a.serverLabel)
            val lb = norm(b.serverLabel)
            return when {
                la != null && lb != null -> la == lb
                la != null -> la == recordLabel(b)
                lb != null -> lb == recordLabel(a)
                else -> norm(a.label) == norm(b.label)
            }
        }
        /** Both lists: a server row with an empty audio list has `audioLanguages = []` and its languages only in [Source.languages]. */
        private fun langsOf(s: Source) = (s.languages + s.audioLanguages.orEmpty()).map { com.chitram.app.data.Ranking.canonLang(it) ?: it.trim().lowercase() }.toSet()
        private fun subsOf(s: Source) = s.subtitles.map { (it.lang ?: it.label ?: "").trim().lowercase() }.toSet()
        /**
         * The headers the row's upstream request carries: a device row's [Source.headers]; a VM row's
         * [Source.directHeaders] when it has a direct url, else those inside its proxy wrapper.
         */
        private fun headersOf(s: Source) = when {
            s.onDevice != null -> s.headers
            s.directUrl != null -> s.directHeaders
            else -> DirectRoute.unwrap(s.url)?.second ?: s.headers
        }.entries.associate { (k, v) -> k.lowercase() to v }

        /**
         * The VM backup of the failed device row [failed] ([Lead.backups]), or null. Not one already
         * tried, nor one outside the viewer's language trial ([fits]), nor
         * the same file ([sameFile]): that only repeats a failed direct play through our server
         * (R4, owner 2026-12-26). The device side asks the source for a fresh address instead.
         */
        fun backupFor(failed: Source, backups: Map<String, Source>, tried: Set<String>, fits: (Source) -> Boolean = { true }): Source? {
            if (failed.onDevice == null) return null
            val b = backups[failed.id] ?: return null
            if (b.id in tried || !fits(b)) return null
            if (sameFile(failed, b)) return null
            return b
        }

        /** The same media file (FileTags.fileKey of the inner url), whatever route each row plays by. */
        fun sameFile(a: Source, b: Source): Boolean {
            fun key(s: Source) = com.chitram.app.resolve.FileTags.fileKey(s.directUrl ?: s.url)
            return key(a) == key(b)
        }

        /**
         * Cast (c93c917: the VM row is cast-ready, no headers, no phone in the path): a device row
         * with a VM backup casts the backup, in the list and as the row on screen. Returns the
         * rows for CastWatch.Chain and the row to cast first.
         */
        fun castRows(sources: List<Source>, playing: Source, backups: Map<String, Source>): Pair<List<Source>, Source> {
            fun swap(s: Source) = if (s.onDevice != null) backups[s.id] ?: s else s
            val base = sources.ifEmpty { listOf(playing) }.let { if (it.any { x -> x.id == playing.id }) it else listOf(playing) + it }
            return base.map(::swap).distinctBy { it.id } to swap(playing)
        }

        /** `[lang] vm languages merged onto device row <provider>`, once per merge. */
        fun mergedLine(provider: String) = "[lang] vm languages merged onto device row $provider"

        /**
         * Greppable route lines for one play: `[route] <provider> device-first` per device
         * provider, then `[route] vm-required: VM asked` or `[route] vm unreachable, device only`.
         */
        fun routeLines(device: List<String>, vmAsked: Boolean): List<String> =
            device.map { "[route] $it device-first" } + if (vmAsked) "[route] vm-required: VM asked for providers the phone cannot resolve" else "[route] vm unreachable, device only"

        /** `[route] <provider> vm-required rows=N` for each VM provider the device cannot resolve. */
        fun vmRequiredLines(vm: List<Source>): List<String> =
            vm.filter { com.chitram.app.resolve.OnDeviceResolver.nameFor(it.provider) == null }.groupingBy { it.provider.lowercase() }.eachCount()
                .map { (p, n) -> "[route] $p vm-required rows=$n" }

        fun splitTwins(backend: List<Source>, device: List<Source>): Pair<List<Source>, Map<String, Source>> {
            val vmProviders = backend.map { it.provider.lowercase() }.toSet()
            // NetMirror catalogs carry different language/quality offerings; never hide them by provider name.
            val (twins, shown) = device.partition { it.provider.lowercase() != "netmirror" && it.provider.lowercase() in vmProviders }
            return shown to twins.associateBy { it.provider.lowercase() }
        }
    }
}
