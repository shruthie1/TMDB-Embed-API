package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.DirectRoute
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.RouteTable
import com.chitram.app.resolve.StreamInterceptor
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Selfheal E (2026-12-19): an uncached OneTouchTV segment takes about 30 s on
 * first read, then plays. A 20 s cut-off called a working provider dead. The
 * server route table (lib/routing/providerRoutes.js) carries an optional
 * segmentTimeoutMs per provider: 35000 for onetouchtv. The APK reads it from
 * RouteTable and uses it for the player read timeout and the no-frame verdict.
 */
class SelfhealSegmentTimeoutTest {
    @After fun reset() { DirectRoute.table = { RouteTable.BAKED } }

    private fun row(provider: String) =
        Source("1", provider, provider, "https://x/$provider.m3u8", false, "1080p", emptyList(), listOf("Telugu"), false, false, emptyList(), null, null, false, onDevice = provider)

    @Test fun bakedTableCarriesOnetouchtv35s() {
        assertEquals(35_000L, RouteTable.BAKED.segmentTimeoutMs("onetouchtv"))
        assertNull(RouteTable.BAKED.segmentTimeoutMs("castletv"))
    }

    @Test fun fetchedRoutesOverrideAndClamp() {
        val fetched = Json.parseToJsonElement("""{"onetouchtv":{"segmentTimeoutMs":40000},"vidrock":{"segmentTimeoutMs":999999},"showsst":{"segmentTimeoutMs":"30000"}}""") as JsonObject
        val t = RouteTable.BAKED.merge(fetched)
        assertEquals(40_000L, t.segmentTimeoutMs("onetouchtv"))
        assertEquals(RouteTable.SEGMENT_MAX_MS, t.segmentTimeoutMs("vidrock"))
        assertNull("a string is not a number", t.segmentTimeoutMs("showsst"))
        // A fetched block that does not name it keeps the baked value.
        val kept = RouteTable.BAKED.merge(Json.parseToJsonElement("""{"onetouchtv":{"web":"proxy"}}""") as JsonObject)
        assertEquals(35_000L, kept.segmentTimeoutMs("onetouchtv"))
    }

    @Test fun noFrameVerdictWaitsForTheProviderTimeout() {
        val ott = row("onetouchtv")
        val castle = row("castletv")
        assertEquals(35_000L, PlayPolicy.hardMs(ott))
        assertEquals(PlayPolicy.SWITCH_HARD_MS, PlayPolicy.hardMs(castle))
        // 25 s alive, no frame yet: OneTouchTV still waits, the default calls it dead.
        assertEquals(PlayPolicy.Switch.WAIT, PlayPolicy.startVerdict(25_000, alive = true, frames = false, flowing = false, sinceByteMs = null, activeBps = null, remainingBytes = null, hardMs = PlayPolicy.hardMs(ott)))
        assertEquals(PlayPolicy.Switch.DEAD, PlayPolicy.startVerdict(25_000, alive = true, frames = false, flowing = false, sinceByteMs = null, activeBps = null, remainingBytes = null, hardMs = PlayPolicy.hardMs(castle)))
        assertEquals(PlayPolicy.Switch.DEAD, PlayPolicy.startVerdict(35_000, alive = true, frames = false, flowing = false, sinceByteMs = null, activeBps = null, remainingBytes = null, hardMs = PlayPolicy.hardMs(ott)))
        // No life at all is still dead at 8 s: a slow provider is not a silent one.
        assertEquals(PlayPolicy.Switch.DEAD, PlayPolicy.startVerdict(8_000, alive = false, frames = false, flowing = false, sinceByteMs = null, activeBps = null, remainingBytes = null, hardMs = PlayPolicy.hardMs(ott)))
    }

    @Test fun playerClientReadTimeoutFollowsTheProvider() {
        val base = OkHttpClient.Builder().readTimeout(30, java.util.concurrent.TimeUnit.SECONDS).build()
        val ott = row("onetouchtv")
        assertEquals(35_000, StreamInterceptor.playerClient(base, emptyMap(), null, null, readMs = PlayPolicy.segmentTimeoutMs(ott)).readTimeoutMillis)
        assertEquals(30_000, StreamInterceptor.playerClient(base, emptyMap(), null, null, readMs = PlayPolicy.segmentTimeoutMs(row("castletv"))).readTimeoutMillis)
        assertFalse(PlayPolicy.usesBaseClient(ott.copy(onDevice = null), tsSwap = false))
    }
}
