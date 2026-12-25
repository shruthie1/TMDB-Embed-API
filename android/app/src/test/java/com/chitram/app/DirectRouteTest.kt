package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.DirectRoute
import com.chitram.app.player.FailPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Owner rule 2026-11-21 (routing-matrix.md): proxy only when required. The API
 * keeps the proxied `url` and adds `directUrl` + `directHeaders` + `route` when
 * the server's provider config allows direct. The APK plays direct with the
 * row's headers; a failure before the first frame retries the SAME row once
 * via the proxied url before failover.
 */
class DirectRouteTest {
    private val proxy = "https://vm.example/m3u8-proxy?url=https%3A%2F%2Fimg1.hscow.com%2Fa.m3u8"
    private val direct = "https://img1.hscow.com/a.m3u8"
    private val codecs = CodecSupport { _, _ -> true }

    private fun parse(row: String) = Api.json.decodeFromString(StreamsResponse.serializer(),
        """{"success":true,"count":1,"streams":[$row]}""").streams.single()

    private val castle = """{"url":"$proxy","provider":"CastleTV","container":"hls","languages":["Telugu","Hindi"],
        "directUrl":"$direct","directHeaders":{"User-Agent":"UA","Referer":"https://r.example/","X-N":5},
        "route":{"web":"direct","apk":"direct"}}"""

    @Test fun parsesDirectFieldsAndKeepsProxiedUrlAndLanguages() {
        val s = Ranking.toSource(parse(castle), 0, codecs)!!
        assertEquals(proxy, s.url)
        assertEquals(direct, s.directUrl)
        assertEquals(mapOf("User-Agent" to "UA", "Referer" to "https://r.example/", "X-N" to "5"), s.directHeaders)
        assertEquals(listOf("Telugu", "Hindi"), s.languages)
        assertFalse(s.progressive)
    }

    // Direct-first (2026-12-19, DirectFirstTest): route.apk "proxy" alone no longer
    // blocks direct; only route.proxyOnly or the route table (RouteTable) does.
    @Test fun apkProxyRouteWithoutProxyOnlyStillGivesDirectUrl() {
        val raw = parse("""{"url":"$proxy","provider":"vidrock","directUrl":"$direct","route":{"web":"proxy","apk":"proxy"}}""")
        assertEquals(direct, Ranking.toSource(raw, 0, codecs)!!.directUrl)
        val only = parse("""{"url":"$proxy","provider":"vidrock","route":{"web":"proxy","apk":"proxy","proxyOnly":true}}""")
        assertNull(Ranking.toSource(only, 0, codecs)!!.directUrl)
    }

    @Test fun oldServerWithoutRouteUnwrapsTheProxiedUrl() {
        assertEquals(direct, Ranking.toSource(parse("""{"url":"$proxy","provider":"CastleTV"}"""), 0, codecs)!!.directUrl)
    }

    @Test fun forPlayPicksDirectWithHeaders() {
        val s = Ranking.toSource(parse(castle), 0, codecs)!!
        val p = DirectRoute.forPlay(s)
        assertEquals(direct, p.url)
        assertEquals("https://r.example/", p.directHeaders["Referer"])
        assertEquals(s.directHeaders, p.headers)
        assertEquals(proxy, p.proxyUrl)
        assertEquals(s.id, p.id)
        assertTrue(DirectRoute.isDirect(p))
    }

    /** Owner decision 2026-12-26: no session memory of direct failures; the row plays direct again. */
    @Test fun forPlayHasNoDirectFailureMemory() {
        val s = Ranking.toSource(parse(castle), 0, codecs)!!
        assertTrue(DirectRoute.isDirect(DirectRoute.forPlay(s)))
        val vm = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertFalse("PlayerVm keeps no directFailed set", vm.contains("directFailed"))
    }

    @Test fun forPlayLeavesRowsWithoutDirectAndOnDeviceRowsAlone() {
        val s = Ranking.toSource(parse("""{"url":"$direct","provider":"CastleTV"}"""), 0, codecs)!!
        assertSame(s, DirectRoute.forPlay(s))
        val dev = Ranking.toSource(parse(castle), 0, codecs)!!.copy(onDevice = "castle")
        assertSame(dev, DirectRoute.forPlay(dev))
    }

    @Test fun proxyOfRestoresTheProxiedRowWithoutHeaders() {
        val s = Ranking.toSource(parse(castle), 0, codecs)!!
        val back = DirectRoute.proxyOf(DirectRoute.forPlay(s))
        assertEquals(proxy, back.url)
        assertEquals(emptyMap<String, String>(), back.headers)
        assertNull(back.proxyUrl)
        assertFalse(DirectRoute.isDirect(back))
        assertEquals(DirectRoute.key(s), DirectRoute.key(back))
    }

    /**
     * Owner decision 2026-12-26: a direct play that fails is never retried through
     * the proxy, a certificate failure included (this device's clock).
     */
    /**
     * A direct failure before the frame is one viewer's network, not host
     * evidence: the server's dead-host rule (lib/media/deadHosts.js
     * CLIENT_REFUSED) must not match it. Proxied and mid-film reasons keep it.
     */
    @Test fun aDirectFailureBeforeTheFrameIsNotHostEvidence() {
        val server = Regex("""\bhttp (403|404|410)\b""")
        val pre = DirectRoute.reportReason("Vidrift: segment http 403", direct = true, framed = false)
        assertEquals("Vidrift: segment direct 403", pre)
        assertFalse(server.containsMatchIn(pre!!))
        assertEquals("Vidrift: segment http 403", DirectRoute.reportReason("Vidrift: segment http 403", direct = false, framed = false))
        assertEquals("Vidrift: segment http 404", DirectRoute.reportReason("Vidrift: segment http 404", direct = true, framed = true))
        assertEquals("certificate check failed", DirectRoute.reportReason("certificate check failed", direct = true, framed = false))
        assertNull(DirectRoute.reportReason(null, direct = true, framed = false))
        val vm = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        val report = vm.substringAfter("private fun report(s: Source").substringBefore("\n    private fun ")
        assertTrue(report.contains("reason = DirectRoute.reportReason(reason, DirectRoute.isDirect(s), framed = current?.id != s.id || framedThisPlay)?.take(60)"))
    }

    /** A certificate failure leaves no memory: the next play of that host's rows is direct, as configured. */
    @Test fun aCertificateFailureDoesNotMoveRowsToTheProxy() {
        val dr = DirectRoute::class.java.declaredMethods.map { it.name }
        assertFalse(dr.any { it.startsWith("noteCertFailed") || it.startsWith("certBlocked") })
        assertFalse(com.chitram.app.player.FailPolicy::class.java.declaredMethods.any { it.name == "onCertError" })
        val vm = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        val cert = vm.substringAfter("private fun onCertError(").substringBefore("\n    private fun ").substringBefore("\n    /**")
        assertTrue(cert.contains("failover(\"${'$'}{s.provider}: certificate check failed\""))
        assertTrue(cert.indexOf("hedgeHeld(") in 1 until cert.indexOf("next()"))
        assertFalse(cert.contains("proxy", ignoreCase = true))
    }

    @Test fun noProxyRetryOfADirectRow() {
        val vm = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertFalse("no same-row proxy play", vm.contains("play(DirectRoute.proxyOf("))
        assertFalse("no certificate proxy retry", vm.contains("certFallBack") || vm.contains("CertStep") || vm.contains("certBlocked"))
        assertFalse(vm.contains("shouldFallBack") || vm.contains("refusedFallsBack"))
        // The stall timer only logs; the watchdogs move on.
        val play = vm.substringAfter("fun play(row: Source").substringBefore("\n    private fun ")
        assertTrue(play.contains("\"direct-stalled\""))
        assertFalse(play.contains("FallBack("))
        assertEquals(10_000L, DirectRoute.FIRST_FRAME_MS)
    }

    /** Gap 6.3: slow 2G, the first segment is still arriving at 6 s: not a stall. */
    @Test fun bytesStillArrivingAt6sIsNotAStall() {
        // Bytes came 300 ms ago: keep waiting.
        assertNull(DirectRoute.stallReason(6_000, framed = false, segmentLoaded = false, idleMs = 300))
        assertNull(DirectRoute.stallReason(8_000, framed = false, segmentLoaded = false, idleMs = 5_999))
        // No byte for 6 s: the direct host is dead or stuck.
        assertEquals("no-first-segment-6s", DirectRoute.stallReason(8_000, framed = false, segmentLoaded = false, idleMs = 6_000))
        // The 10 s no-frame rule stays, bytes or not.
        assertEquals("no-first-frame-10s", DirectRoute.stallReason(10_000, framed = false, segmentLoaded = false, idleMs = 100))
        val vm = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue("every stream data source reports bytes", Regex("""addTransferListener|setTransferListener""").findAll(vm).count() >= 1)
        assertTrue("the timer passes the idle time", vm.contains("idleMs ="))
    }

    @Test fun netmirrorUnchangedRetryComparesTheProxiedIdentity() {
        val nm = Ranking.toSource(parse("""{"url":"https://vm.example/ts-proxy?url=a","provider":"NetMirror","container":"mp4",
            "directUrl":"https://bcdn.example/a.mp4","directHeaders":{"Referer":"https://r/"},"route":{"web":"proxy","apk":"direct"}}"""), 0, codecs)!!
        val playing = DirectRoute.forPlay(nm)
        assertTrue(FailPolicy.unchangedNetmirrorRetry(playing, nm))
    }

    @Test fun logLineIsGreppable() {
        val d = DirectRoute.forPlay(Ranking.toSource(parse(castle), 0, codecs)!!)
        assertEquals("[route] apk direct provider=CastleTV host=img1.hscow.com reason=config-direct",
            DirectRoute.logLine("direct", d, "reason=config-direct"))
    }

    // Re-review m-B: on-device merge, the DONOR's request failed before the
    // first frame. That is the donor's fault: pairFailed (next donor) runs, and
    // the picture keeps its direct route.
    @Test fun aDonorRequestFailureIsBlamedOnTheDonorNotThePictureRoute() {
        val picture = DirectRoute.forPlay(Ranking.toSource(parse(castle), 0, codecs)!!)
        val donor = Ranking.toSource(parse("""{"url":"https://vm.example/m3u8-proxy?url=https%3A%2F%2Fother.cdn%2Fte.m3u8","provider":"NetMirror","container":"hls","languages":["Telugu"]}"""), 1, codecs)!!
        assertTrue(DirectRoute.isDirect(picture))
        assertTrue(DirectRoute.donorAtFault("https://vm.example/ts-proxy?url=x&seg=1", picture, donor))
        assertFalse("the picture's own CDN failed", DirectRoute.donorAtFault("https://img1.hscow.com/a/1.ts", picture, donor))
        assertFalse("unknown request: keep the old order", DirectRoute.donorAtFault(null, picture, donor))
        assertFalse("no donor", DirectRoute.donorAtFault("https://vm.example/x", picture, null))
    }

    @Test fun sameHostForPictureAndDonorIsNotBlamedOnTheDonor() {
        val picture = Ranking.toSource(parse(castle), 0, codecs)!! // proxied form, vm.example
        val donor = Ranking.toSource(parse("""{"url":"https://vm.example/m3u8-proxy?url=b","provider":"NetMirror","container":"hls"}"""), 1, codecs)!!
        assertFalse(DirectRoute.donorAtFault("https://vm.example/ts-proxy?url=b", picture, donor))
    }

    // m-C: the donor plays from its pairAudio url, never its directUrl, so a
    // failure on the donor's direct host is not the donor's request.
    @Test fun aDonorsDirectHostIsNotTheDonorsRequest() {
        val picture = DirectRoute.forPlay(Ranking.toSource(parse(castle), 0, codecs)!!)
        val donor = Ranking.toSource(parse("""{"url":"https://vm.example/m3u8-proxy?url=d","provider":"NetMirror","container":"hls",
            "directUrl":"https://donor.cdn/te.m3u8","route":{"web":"proxy","apk":"direct"}}"""), 1, codecs)!!
        assertEquals("https://donor.cdn/te.m3u8", donor.directUrl)
        assertFalse(DirectRoute.donorAtFault("https://donor.cdn/te/1.ts", picture, donor))
        assertTrue(DirectRoute.donorAtFault("https://vm.example/ts-proxy?url=d", picture, donor))
    }
}
