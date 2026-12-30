package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.DirectRoute
import com.chitram.app.player.RouteTable
import com.chitram.app.resolve.ResolveConfig
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLEncoder

/**
 * Centralised routes (2026-12-19, docs/diagnostics/2026-12-19-direct-first.md):
 * lib/routing/providerRoutes.js is the only place a route is written. The APK
 * decides from the row's `route.proxyOnly`, else the fetched config's `routes`
 * table, else the copy baked from lib/routing/provider-routes.generated.json
 * (BuildConfig.PROVIDER_ROUTES). No hand-written host list in the APK.
 */
class RouteTableTest {
    private val codecs = CodecSupport { _, _ -> true }
    private val vm = "https://tmdb-187-127-137-163.sslip.io"
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun wrapped(up: String) = "$vm/m3u8-proxy?url=${enc(up)}&headers=${enc("""{"Referer":"https://r.example/"}""")}"
    private fun src(row: String) = Ranking.toSource(Api.json.decodeFromString(StreamsResponse.serializer(),
        """{"success":true,"count":1,"streams":[$row]}""").streams.single(), 0, codecs)!!

    @After fun reset() { DirectRoute.table = { RouteTable.BAKED } }

    /** BEFORE: the hand-written PROXY_ONLY decision (vidrock on vercetti.org only), per provider and host. */
    private val before = listOf(
        "atlantic" to "bcdnt.hakunaymatata.com", "atlantic" to "stream.hls.lol",
        "castletv" to "img1.hscow.com", "cineverse" to "s36.velvetbloomart.shop", "cineverse" to "hazel9.grey58.top",
        "gdmirror" to "globalexportgoods.shop", "hubcloud" to "neopulse.vip",
        "mapple" to "proxy2.jordanblackwell.bid", "multimovies" to "proxy.vidbolt.xyz",
        "multimovies" to "dash-hls-bridge.johndoesdmc.workers.dev", "multimovies" to "dash-hls-bridge.other.workers.dev",
        "multimovies" to "gzip.rousav.tech", "multimovies" to "img.rousav.tech", "netmirror" to "bcdnxw.hakunaymatata.com",
        "onetouchtv" to "devcorp.me", "onetouchtv" to "te.elechnologlovin.store",
        "showsst" to "x.surrealviews.com", "silverline" to "media.silverlinehub.org", "vaplayer" to "example.com", "vidout" to "globalexportgoods.shop",
        "vidrift" to "embed.vidrift.net", "vidrift" to "hazel9.grey58.top", "vidrock" to "img1.hscow.com",
        "vidrock" to "vercetti.org", "vidrock" to "cdn.vercetti.org", "vidrock" to "evilvercetti.org",
        "unknownprov" to "example.com",
    )
    private val proxyOnlyBefore = setOf("vidrock" to "vercetti.org", "vidrock" to "cdn.vercetti.org")

    @Test fun beforeAfterAllProvidersAndHostsDecideTheSame() {
        for ((p, h) in before) {
            val url = "https://$h/a.m3u8"
            val want = (p to h) in proxyOnlyBefore
            assertEquals("$p $h proxyOnly", want, DirectRoute.proxyOnly(p, url))
            assertEquals("$p $h proxyOnly (upper case)", want, DirectRoute.proxyOnly(p.uppercase(), url))
            val s = src("""{"url":"${wrapped(url)}","provider":"$p","route":{"web":"proxy","apk":"direct"}}""")
            if (want) assertNull("$p $h no direct form", s.directUrl) else assertEquals("$p $h direct", url, s.directUrl)
        }
    }

    @Test fun bakedTableIsGeneratedFromTheServerTable() {
        val t = RouteTable.BAKED
        assertEquals(setOf("atlantic", "castletv", "cineverse", "gdmirror", "hubcloud", "mapple", "multimovies", "netmirror",
            "onetouchtv", "showsst", "silverline", "vaplayer", "vidout", "vidrift", "vidrock"), t.providers.keys)
        assertEquals("device", t.providers.getValue("mapple").apk)
        assertEquals("proxy", t.apk("vidrock", "s1.vercetti.org"))
        assertEquals("direct", t.apk("multimovies", "dash-hls-bridge.john1mc.workers.dev"))
        assertNotNull(t.providers.getValue("vidrock").checkedAt)
    }

    @Test fun rowProxyOnlyWinsOverTheTable() {
        assertNull(src("""{"url":"${wrapped("https://neopulse.vip/a.m3u8")}","provider":"hubcloud","route":{"web":"proxy","apk":"proxy","proxyOnly":true}}""").directUrl)
    }

    @Test fun fetchedRoutesOverrideOneProviderAndKeepTheBakedRest() {
        val cfg = ResolveConfig.parse("""{"version":7,"routes":{"hubcloud":{"web":"proxy","apk":"proxy"},"castletv":{"apk":"device"}}}""")
        DirectRoute.table = { cfg.routeTable }
        assertTrue(DirectRoute.proxyOnly("hubcloud", "https://neopulse.vip/a.m3u8"))
        assertTrue("baked vidrock row kept", DirectRoute.proxyOnly("vidrock", "https://vercetti.org/a.m3u8"))
        assertFalse("a surface word is not a route", DirectRoute.proxyOnly("castletv", "https://img1.hscow.com/a.m3u8"))
        // The old reader still gets its words: nothing is switched off.
        assertEquals("proxy", cfg.routeTable.providers["hubcloud"]?.apk)
        assertTrue(cfg.enabled("castletv"))
    }

    @Test fun fetchedHostsReplaceTheBakedHostsAsTheServerDoes() {
        val cfg = ResolveConfig.parse("""{"version":7,"routes":{"vidrock":{"web":"proxy","apk":"direct","hosts":{"x.example":{"web":"proxy","apk":"proxy"}},
            "proxyReason":"r","checkedAt":"2026-12-19"}}}""")
        assertFalse(cfg.routeTable.apk("vidrock", "vercetti.org") == "proxy")
        assertEquals("proxy", cfg.routeTable.apk("vidrock", "a.x.example"))
    }

    @Test fun noRoutesSectionMeansTheBakedTable() {
        assertEquals(RouteTable.BAKED, ResolveConfig.parse("""{"version":7,"mapple":{"enabled":true}}""").routeTable)
        assertEquals(RouteTable.BAKED, ResolveConfig().routeTable)
    }

    @Test fun badPatternIsSkippedNotACrash() {
        val cfg = ResolveConfig.parse("""{"version":7,"routes":{"multimovies":{"hostPatterns":[{"re":"(","web":"direct","apk":"proxy"},{"re":"^x\\.example$","apk":"proxy"}]}}}""")
        assertEquals("proxy", cfg.routeTable.apk("multimovies", "x.example"))
        assertEquals("direct", cfg.routeTable.apk("multimovies", "y.example"))
    }
}
