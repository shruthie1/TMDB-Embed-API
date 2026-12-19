package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.DirectRoute
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLEncoder

/**
 * Owner rule 2026-12-19: "avoid proxy wherever it's possible. Proxy is just for
 * some providers who just don't support directly." The APK plays every row
 * direct first with its headers; the VM proxy is the fallback on a network, TLS
 * or 403 failure before the first frame, or for a provider on
 * the route table (lib/routing/providerRoutes.js, measured). Trigger: Fire TV HubCloud through the VM
 * ts-proxy at 0.18-0.4 Mbit/s, first frame 38 s (docs/diagnostics/2026-12-19-direct-first.md).
 */
class DirectFirstTest {
    private val codecs = CodecSupport { _, _ -> true }
    private val vm = "https://tmdb-187-127-137-163.sslip.io"
    private val hub = "https://neopulse.vip/range/abc/master.m3u8"
    private val hdrs = """{"User-Agent":"UA","Referer":"https://player.example/","Origin":"https://player.example"}"""
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun wrapped(up: String, extra: String = "", path: String = "m3u8-proxy") = "$vm/$path?url=${enc(up)}&headers=${enc(hdrs)}$extra"

    private fun parse(row: String) = Api.json.decodeFromString(StreamsResponse.serializer(),
        """{"success":true,"count":1,"streams":[$row]}""").streams.single()
    private fun src(row: String) = Ranking.toSource(parse(row), 0, codecs)!!

    // What the VM sends today (2026-12-19, request adcaa960): no directUrl, route apk proxy.
    private val oldHub = """{"url":"${wrapped(hub)}","provider":"hubcloud","container":"hls",
        "languages":["Hindi","Tamil","Telugu","Kannada","Malayalam"],
        "audio":[{"language":"te","uri":"a/te.m3u8"},{"language":"hi","uri":"a/hi.m3u8"}],
        "route":{"web":"proxy","apk":"proxy"}}"""

    @Test fun oldServerHubcloudRowPlaysDirectFromTheProxyWrapper() {
        val s = src(oldHub)
        assertEquals(hub, s.directUrl)
        assertEquals(mapOf("User-Agent" to "UA", "Referer" to "https://player.example/", "Origin" to "https://player.example"), s.directHeaders)
        val p = DirectRoute.forPlay(s, emptySet())
        assertTrue(DirectRoute.isDirect(p))
        assertEquals(hub, p.url)
        assertEquals(s.url, p.proxyUrl)
        // Languages and audio renditions are untouched by the route choice.
        assertEquals(s.languages, p.languages)
        assertTrue("Telugu" in p.languages)
        assertEquals(s.audioLanguages, p.audioLanguages)
        assertEquals(s.audio, p.audio)
        assertEquals(2, p.audio.size)
    }

    @Test fun tsProxyMp4RowAlsoUnwraps() {
        val mp4 = "https://a.surrealviews.com/v.mp4"
        val s = src("""{"url":"${wrapped(mp4, path = "ts-proxy")}","provider":"showsst","container":"mp4","route":{"web":"proxy","apk":"proxy"}}""")
        assertEquals(mp4, s.directUrl)
    }

    @Test fun newServerDirectUrlIsUsedEvenWhenRouteIsNotApkDirect() {
        val s = src("""{"url":"${wrapped(hub)}","provider":"hubcloud","directUrl":"$hub","directHeaders":$hdrs,"route":{"web":"proxy","apk":"proxy"}}""")
        assertEquals(hub, s.directUrl)
        assertEquals("UA", s.directHeaders["User-Agent"])
    }

    @Test fun serverProxyOnlyIsHonoured() {
        val s = src("""{"url":"${wrapped(hub)}","provider":"vidrock","route":{"web":"proxy","apk":"proxy","proxyOnly":true}}""")
        assertNull(s.directUrl)
        assertTrue(DirectRoute.forPlay(s, emptySet()).url.startsWith(vm))
    }

    @Test fun apkProxyOnlyListKeepsVidrockVercettiOnTheProxy() {
        val v = "https://s1.vercetti.org/movie/a/index.m3u8"
        assertTrue(DirectRoute.proxyOnly("vidrock", v))
        assertTrue(DirectRoute.proxyOnly("VidRock", "https://vercetti.org/a.m3u8"))
        assertFalse(DirectRoute.proxyOnly("vidrock", "https://img1.hscow.com/a.m3u8"))
        assertFalse(DirectRoute.proxyOnly("vidrock", "https://evilvercetti.org/a.m3u8"))
        assertFalse(DirectRoute.proxyOnly("hubcloud", hub))
        assertNull(src("""{"url":"${wrapped(v)}","provider":"vidrock","route":{"web":"proxy","apk":"proxy"}}""").directUrl)
        // Even when a server sends directUrl for it.
        assertNull(src("""{"url":"${wrapped(v)}","provider":"vidrock","directUrl":"$v","route":{"web":"proxy","apk":"direct"}}""").directUrl)
    }

    @Test fun wrapperWithHybridRebaseOrUnknownParamsIsNotUnwrapped() {
        assertNull(src("""{"url":"${wrapped(hub, "&rebase=1&pts=1.5")}","provider":"hubcloud"}""").directUrl)
        assertNull(src("""{"url":"${wrapped(hub, "&progressiveOpen=1")}","provider":"hubcloud"}""").directUrl)
        assertNull(src("""{"url":"$vm/hybrid/abc/master.m3u8","provider":"CastleTV"}""").directUrl)
        assertNull(src("""{"url":"$vm/m3u8-proxy?url=${enc("ftp://x/a")}","provider":"hubcloud"}""").directUrl)
        // codecs= is a CODECS hint the APK adds itself (MasterCodecs): still direct.
        assertEquals(hub, src("""{"url":"${wrapped(hub, "&codecs=hvc1.1.6.L93.B0")}","provider":"hubcloud"}""").directUrl)
    }

    @Test fun plainUpstreamRowNeedsNoDirectUrl() {
        val s = src("""{"url":"https://img1.hscow.com/a.m3u8","provider":"CastleTV"}""")
        assertNull(s.directUrl)
        assertEquals("https://img1.hscow.com/a.m3u8", DirectRoute.forPlay(s, emptySet()).url)
    }

    @Test fun badHeadersJsonUnwrapsWithNoHeaders() {
        val s = src("""{"url":"$vm/m3u8-proxy?url=${enc(hub)}&headers=${enc("{not json")}","provider":"hubcloud"}""")
        assertEquals(hub, s.directUrl)
        assertEquals(emptyMap<String, String>(), s.directHeaders)
    }

    @Test fun direct403SegmentBeforeFrameRetriesOnceViaProxy() {
        val p = DirectRoute.forPlay(src(oldHub), emptySet())
        assertTrue(DirectRoute.refusedFallsBack(p, framed = false, vmUp = true, code = 403))
        assertFalse(DirectRoute.refusedFallsBack(p, framed = true, vmUp = true, code = 403))
        assertFalse(DirectRoute.refusedFallsBack(p, framed = false, vmUp = false, code = 403))
        // 404/410: the origin says gone; the proxy asks the same origin.
        assertFalse(DirectRoute.refusedFallsBack(p, framed = false, vmUp = true, code = 404))
        assertFalse(DirectRoute.refusedFallsBack(p, framed = false, vmUp = true, code = 410))
        // Already on the proxy: no second proxy try.
        assertFalse(DirectRoute.refusedFallsBack(DirectRoute.proxyOf(p), framed = false, vmUp = true, code = 403))
        // The VM itself saw the 403 (server byteCheck): the proxy cannot help.
        assertFalse(DirectRoute.refusedFallsBack(p.copy(bytesRefused = true), framed = false, vmUp = true, code = 403))
    }
}
