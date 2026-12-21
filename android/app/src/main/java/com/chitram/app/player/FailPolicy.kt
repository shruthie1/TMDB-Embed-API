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
 * showsst, OneTouchTV, Vidrift, Insertunit, VIDOUT)
 * is re-resolved on the device once, at the same position (DEVICE), before a
 * VM refresh: the VM may be the thing that failed (cooperative-APK plan).
 */
object FailPolicy {
    enum class Action { REFRESH, RERESOLVE, FAILOVER, WAIT_ONLINE, DEVICE }

    /** Providers with an on-device resolver for VM rows (OnDeviceResolver.CASTLE, MULTIMOVIES, SHOWSST, ONETOUCH, VIDRIFT, INSERTUNIT, VIDOUT). */
    private val DEVICE_TWINS = setOf("castletv", "multimovies", "showsst", "onetouchtv", "vidrift", "insertunit", "vidout", "hubcloud")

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

    fun hasDeviceTwin(provider: String?): Boolean = provider?.lowercase() in DEVICE_TWINS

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
     * 1.2.83: a row picked by hand that fails before its first frame goes back to
     * the row that was playing, at its position. No REFRESH of every provider, no
     * device twin, no walk down the list. Kept: the one re-resolve of an on-device
     * row (VaPlayer token bound to the phone's IP) and the wait while offline.
     */
    fun backToPrevious(action: Action, pickedByHand: Boolean, hasPrevious: Boolean): Boolean =
        pickedByHand && hasPrevious && action != Action.RERESOLVE && action != Action.WAIT_ONLINE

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
