package com.chitram.app

import com.chitram.app.resolve.NetmirrorResolver
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Prime Video ids are letters and digits and often start with a digit
 * ("0QH32UG7NRSFRGZT78NFD6KED7", live run 2026-12-26). `files/(\d+)` read only
 * the leading "0", so the title's own master was called the shared clip and
 * rejected, and the 10 min cool-down stopped every later NetMirror title.
 * Server twin: test/netmirrorPlaceholder.test.js.
 */
class NetmirrorTitleGuardTest {
    private val pv = "0QH32UG7NRSFRGZT78NFD6KED7"
    private val own = """
        #EXTM3U
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",LANGUAGE="tel",NAME="[1] Telugu",URI="https://s14.freecdn2.top/files/$pv/a/0/0.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="aac",RESOLUTION=1920x800
        https://s14.freecdn2.top/files/$pv/1080p/1080p.m3u8?in=abc::ni
    """.trimIndent()
    private val clip = """
        #EXTM3U
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",LANGUAGE="tel",NAME="[1] Telugu",URI="https://s14.freecdn2.top/files/$pv/a/0/0.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="aac",RESOLUTION=1920x800
        https://s21.freecdn4.top/files/220884/1080p/1080p.m3u8?in=unknown::ni
    """.trimIndent()

    @Test fun primeVideoMasterWithItsOwnIdIsAccepted() = assertTrue(NetmirrorResolver.masterMatchesTitle(own, pv))

    @Test fun sharedClipIsStillRejected() = assertFalse(NetmirrorResolver.masterMatchesTitle(clip, pv))

    @Test fun numericNetflixIdStillMatches() {
        assertTrue(NetmirrorResolver.masterMatchesTitle("#EXTM3U\nhttps://s20.freecdn1.top/files/81252029/1080p/1080p.m3u8", "81252029"))
        assertFalse(NetmirrorResolver.masterMatchesTitle("#EXTM3U\nhttps://s20.freecdn1.top/files/220884/1080p/1080p.m3u8", "81252029"))
    }
}
