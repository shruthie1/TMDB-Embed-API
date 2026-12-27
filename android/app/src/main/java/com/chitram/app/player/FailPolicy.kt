package com.chitram.app.player

import com.chitram.app.data.Source

/**
 * What a fatal playback error does (web/lib/player/fatalPolicy.js, plus on-device rows).
 * A backend row's 403/410 is a stale link: refresh from the backend once. An
 * on-device row is re-resolved on the device once (new mapple session, new
 * vaplayer token for the phone's CURRENT IP, which fixes a Wi-Fi to mobile
 * switch); if that also fails, move to the next source.
 *
 * With no network (U8, web Player.jsx offline banner) nothing is the source's
 * fault: wait for the connection instead of failing through every source.
 *
 * A VM row of a provider the device can also resolve (CastleTV, MultiMovies,
 * showsst, OneTouchTV, Vidrift, VIDOUT, HubCloud)
 * is re-resolved on the device once, at the same position (DEVICE), before a
 * VM refresh: the VM may be the thing that failed (cooperative-APK plan).
 */
object FailPolicy {
    enum class Action { REFRESH, RERESOLVE, FAILOVER, WAIT_ONLINE, DEVICE }

    /**
     * A VM row of a provider whose record says `resolveOn: both` and that the device can
     * resolve has a device twin. NetMirror is `both` but never a twin: its VM row is not
     * re-resolved on the device (unchangedNetmirrorRetry, StartRace).
     */
    private fun deviceTwin(provider: String): Boolean = provider != "netmirror" &&
        com.chitram.app.data.ProviderRecords.get(provider)?.resolveOn == "both" &&
        com.chitram.app.resolve.OnDeviceResolver.nameFor(provider) != null

    /** A CDN timeout cannot be repaired by attaching the identical NetMirror URL again. */
    fun unchangedNetmirrorRetry(previous: Source, fresh: Source): Boolean {
        // A row playing direct is compared in its proxied form (DirectRoute).
        val prev = DirectRoute.proxyOf(previous)
        return prev.provider.equals("netmirror", true) && fresh.provider.equals("netmirror", true) &&
            prev.url == fresh.url && prev.headers == fresh.headers && prev.segmentToken == fresh.segmentToken
    }

    /**
     * multimovies-slow-rca.md fix 3: a mapple re-resolve that returned the very
     * row whose proxy host just failed (same url, headers, token) is not played
     * again; the next server is tried instead.
     */
    fun unchangedProxiedRetry(previous: Source, fresh: Source): Boolean =
        previous.provider.equals("mapple", true) && fresh.provider.equals("mapple", true) &&
            previous.url == fresh.url && previous.headers == fresh.headers && previous.segmentToken == fresh.segmentToken

    /**
     * Any server: a re-resolve that returned the very target that never answered (same
     * url, headers, token; a direct row compared in its proxied form) is not played
     * again (pvh s03d: HubCloud tried twice, 25.9 s). A new signed URL still gets its try.
     */
    fun unchangedTarget(previous: Source, fresh: Source): Boolean {
        val prev = DirectRoute.proxyOf(previous)
        val next = DirectRoute.proxyOf(fresh)
        return prev.url == next.url && prev.headers == next.headers && prev.segmentToken == next.segmentToken
    }

    /**
     * "No <lang> server left" (pvh s05b) is true only when [picked] is tagged with another
     * language and no row left to try ([left]) is tagged [lang] or untagged: an untagged row
     * may be Telugu.
     */
    fun languageGone(picked: Source, lang: String?, left: List<Source>): Boolean =
        !lang.isNullOrBlank() && PlayPolicy.langRank(picked, lang) == 2 && left.none { it.id != picked.id && PlayPolicy.langRank(it, lang) <= 1 }

    fun hasDeviceTwin(provider: String?): Boolean = provider?.lowercase()?.let(::deviceTwin) == true

    /**
     * The player error as it goes into the failure reason: the error code name,
     * plus " http NNN" when the origin answered. The VM reads "http 403/404/410"
     * as a refused host (lib/media/deadHosts.js); a bare
     * ERROR_CODE_IO_BAD_HTTP_STATUS said nothing about which status it was.
     */
    fun errorName(codeName: String, httpCode: Int?): String =
        if (httpCode != null && httpCode in 100..599) "$codeName http $httpCode" else codeName

    /**
     * `serverReplied`: the error carries an HTTP response (ERROR_CODE_IO_BAD_HTTP_STATUS,
     * InvalidResponseCodeException). A reply proves the network works, so it is
     * the source's failure, never WAIT_ONLINE, whatever the offline reading says.
     */
    /**
     * `rowDelivered`: this play got playlists or segments through the VM. For
     * MultiMovies the VM was then not the failure, and the device path fetches
     * the same origin directly, which the phone may not reach at all
     * (multimovies-slow-rca.md fix 2: 11 s lost on 1423253). Skip DEVICE.
     */
    fun onError(source: Source?, httpCode: Int?, refreshedOnce: Boolean, deviceRetried: Boolean = false, offline: Boolean = false, twinTried: Boolean = false, languageSelection: Boolean = false, serverReplied: Boolean = httpCode != null, rowDelivered: Boolean = false): Action = when {
        offline && !serverReplied -> Action.WAIT_ONLINE
        // Its bytes were refused at resolve time (mm-om-device.md): a refresh, device twin
        // or re-resolve returns the same dead master, so move on now.
        source?.bytesRefused == true -> Action.FAILOVER
        source?.onDevice != null -> if (deviceRetried) Action.FAILOVER else Action.RERESOLVE
        hasDeviceTwin(source?.provider) && !twinTried && !(rowDelivered && source?.provider.equals("multimovies", true)) -> Action.DEVICE
        languageSelection -> Action.FAILOVER
        (httpCode == 403 || httpCode == 410) && !refreshedOnce -> Action.REFRESH
        else -> Action.FAILOVER
    }

    /**
     * The row's first media segment answered 403/404/410 before a frame
     * (PlayPolicy.segmentRefused): next row now. No REFRESH (same master back), no
     * DEVICE twin and no proxy retry (same origin, same refusal). One case keeps
     * its single re-resolve: an on-device row with a segment token (VaPlayer). That
     * token is bound to the phone's IP, so a Wi-Fi/mobile switch gives 403 and a
     * re-resolve mints a token for the new IP; nothing else can fix it.
     */
    fun onSegmentRefused(source: Source?, deviceRetried: Boolean): Action = when {
        source?.onDevice != null && source.segmentToken != null && !source.bytesRefused && !deviceRetried -> Action.RERESOLVE
        else -> Action.FAILOVER
    }

    /**
     * RACE-SPEC "No repeats on the same dead row": bytes arrived but no frame
     * (alive, no frame). Next row at once: no re-resolve, no device twin, no proxy
     * retry of the same row (1402181 on a Fire TV: one Vidrift row got the 20 s
     * limit twice). The last playable row keeps today's path. Re-resolves stay for
     * refused or expired links ([onError] with an HTTP code, [onSegmentRefused]).
     */
    fun aliveNoFrameNext(alive: Boolean, lastPlayable: Boolean): Boolean = alive && !lastPlayable

    /**
     * The row sent something this play: buffered media, a READY/duration sign, or a byte
     * after [playStartedAt]. Phone 1.2.108, HubCloud 656908: bytes for 45 s and no frame,
     * then a re-resolve of the same row waited again. Such a row goes to the next row.
     */
    fun bytesCame(alive: Boolean, delivered: Boolean, lastBytesAt: Long, playStartedAt: Long): Boolean =
        alive || delivered || (lastBytesAt > 0 && lastBytesAt >= playStartedAt)

    /** Wait before the one vidout segment retry ([segmentRetryOnce]). */
    const val SEGMENT_RETRY_MS = 2_000L

    /**
     * vidout only (2026-12-20 review, 1654581): a cold first segment answered 404
     * twice, then 200 about a minute later (one measurement). Its first 404 before a
     * frame replays the same row once after [SEGMENT_RETRY_MS]; a second 404 goes to
     * [onSegmentRefused]. Every other provider, and vidout 403/410, fail over at once.
     */
    fun segmentRetryOnce(provider: String?, httpCode: Int?, retried: Boolean): Boolean =
        provider.equals("vidout", ignoreCase = true) && httpCode == 404 && !retried

    /**
     * 1.2.83: a row picked by hand that fails before it really played (StallSwitch.PLAY_RESET_MS)
     * goes back to the row that was playing, at its position. No REFRESH of every
     * provider, no device twin, no walk down the list.
     * Kept: the wait while offline. A re-resolve is not tried for a pick either: with
     * bytes it only repeats the wait (phone 1.2.108, HubCloud 656908), and without bytes
     * it played the same dead URL again before going back (pvh s03b: 17.1 s against 8.2 s
     * for the server-row twin). The viewer gets the row that was playing at once.
     */
    fun backToPrevious(action: Action, pickedByHand: Boolean, hasPrevious: Boolean): Boolean =
        pickedByHand && hasPrevious && action != Action.WAIT_ONLINE

    /**
     * The longest a failover waits for the ?full=1 rows before it leaves the wanted
     * language: the VM's per-provider deadline (PROVIDER_DEADLINE_MS, 20 s) bounds
     * the full answer. Same number on the web (web/lib/player/fullWait.js).
     */
    const val FULL_WAIT_MS = 20_000L

    data class Step(val wait: Boolean, val next: Source?, val lang: String)

    /**
     * Web failoverBudget.realPlay: the automatic refresh (refreshedOnce) comes back
     * only after [LastProviderStore.PLAYED_MS] of play confirmed good by the runtime
     * check, so a link that expires an hour into a film refreshes again. A row
     * rejected before that (the 1793054 loop on the web) never earns it back.
     */
    fun realPlay(playedMs: Long, confirmed: Boolean): Boolean =
        confirmed && playedMs >= com.chitram.app.data.LastProviderStore.PLAYED_MS

    fun carries(s: Source?, lang: String?): Boolean =
        s != null && !lang.isNullOrBlank() && s.languages.any { com.chitram.app.data.Ranking.sameLanguage(it, lang) }

    /**
     * The language a failover must not leave (web fullWait.wantedLanguage): the
     * viewer's own pick, then [preferred] when the failed row carries it (a
     * multi-audio CastleTV row lists Hindi first, 1384528), else the playing one.
     */
    fun wantedLanguage(picked: String?, from: Source?, lang: String?, preferred: String): String =
        picked?.takeIf { it.isNotBlank() } ?: if (carries(from, preferred)) preferred else lang?.takeIf { it.isNotBlank() } ?: preferred

    /**
     * One failover decision (784572, 2026-12-21; web fullWait.failoverStep). No alive
     * row carries [want] (see [wantedLanguage]), more rows are still pending and
     * [FULL_WAIT_MS] has not passed: wait. Otherwise the best alive row in [want],
     * or with none [PlayPolicy.nextAlive]'s pick by the existing order ([lang]).
     * Rows are never dropped or rewritten.
     */
    fun failoverStep(pool: List<Source>, tried: Set<String>, lang: String?, height: Int?, want: String, morePending: Boolean, waitedMs: Long = 0): Step {
        val inLang = PlayPolicy.nextAlive(pool, tried, want, height)
        if (carries(inLang, want)) return Step(false, inLang, want)
        val alt = PlayPolicy.nextAlive(pool, tried, lang, height)
        if (alt != null && morePending && waitedMs < FULL_WAIT_MS) return Step(true, null, want)
        return Step(false, alt, want)
    }

    /**
     * Keep waiting for the pending full list? [failoverStep]'s wait (an alive row, none
     * in [want]), and also when NO alive row is left: the end card must not come
     * before the full rows land. Capped at [FULL_WAIT_MS], so
     * the wait always ends.
     */
    fun keepWaiting(pool: List<Source>, tried: Set<String>, lang: String?, height: Int?, want: String, morePending: Boolean, waitedMs: Long = 0): Boolean =
        failoverStep(pool, tried, lang, height, want, morePending, waitedMs).wait ||
            (morePending && waitedMs < FULL_WAIT_MS && PlayPolicy.nextAlive(pool, tried, lang, height) == null)

    enum class ResolveMiss { GO_OFFLINE, FAIL_OVER }

    /** A device re-resolve that found nothing: offline, wait for the network instead of burning the list. */
    fun onResolveMiss(offline: Boolean): ResolveMiss = if (offline) ResolveMiss.GO_OFFLINE else ResolveMiss.FAIL_OVER

    /**
     * Does the network coming back restart playback? `phase`: "playing", "failed" or other.
     * Playing resumes (prepare + play); "Every source failed" reached while
     * offline re-resolves from the saved position. A failure reached online stays.
     */
    fun backOnlineRetries(phase: String, failedWhileOffline: Boolean): Boolean = when (phase) {
        "playing" -> true
        "failed" -> failedWhileOffline
        else -> false
    }
}
