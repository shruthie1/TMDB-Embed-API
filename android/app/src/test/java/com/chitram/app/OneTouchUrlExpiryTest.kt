package com.chitram.app

import com.chitram.app.resolve.UrlExpiry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Twin of test/urlExpiryAkamai.test.js. OneTouchTV masters (akm-cdn-play.hitv.ltd)
 * carry hdnts=exp=<s>_acl=..._hmac=..; exp was 2843 s after a fresh resolve
 * (2026-12-23). UrlExpiry.at returned null, so a server row cached on the device
 * kept the full TTL past the token's death.
 */
class OneTouchUrlExpiryTest {
    private val now = 1_798_000_000_000L
    private val exp = now / 1000 + 2843
    private val ot = "https://akm-cdn-play.hitv.ltd/abc/def-sd.m3u8?hdnts=exp=${exp}_acl=/abc/*_hmac=0123456789abcdef&sign=xyz%252B&cp=ff"

    @Test fun oneTouchUnderscoreTokenIsRead() = assertEquals(exp * 1000, UrlExpiry.at(ot, now))

    @Test fun tildeAndEncodedFormsAreRead() {
        assertEquals(exp * 1000, UrlExpiry.at("https://a.akamaized.net/x.m3u8?hdnts=st=${now / 1000}~exp=$exp~acl=/*~hmac=ab", now))
        assertEquals(exp * 1000, UrlExpiry.at("https://a.akamaized.net/x.m3u8?hdnts=st%3D${now / 1000}%7Eexp%3D$exp%7Eacl%3D%2F*%7Ehmac%3Dab", now))
    }

    @Test fun proxiedOneTouchUrlFindsTheExpiry() =
        assertEquals(exp * 1000, UrlExpiry.at("https://api.example/m3u8-proxy?url=" + java.net.URLEncoder.encode(ot, "UTF-8"), now))

    @Test fun unrelatedExpTextIsNotRead() = assertNull(UrlExpiry.at("https://cdn.x/a.m3u8?name=myexp=$exp", now))
}
