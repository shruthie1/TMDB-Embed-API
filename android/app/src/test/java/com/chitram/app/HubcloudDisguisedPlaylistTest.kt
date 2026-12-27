package com.chitram.app

// Live 2026-12-27: HubCloud playlists are served at
// /range/<token>.js|.html|.css|.jpg with Content-Type application/javascript,
// text/html, text/css. PlaylistInterceptor.looksLikePlaylist reads only path and
// Content-Type, so the master was not trimmed, cached or prefetched (fixed: the body's first bytes decide).

import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Test

class HubcloudDisguisedPlaylistTest {
    private val master = """#EXTM3U
#EXT-X-VERSION:6
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Hindi (5.1)",LANGUAGE="hi",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="6",URI="/range/a1.jpg"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Telugu (5.1)",LANGUAGE="te",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="6",URI="/range/a2.css"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Tamil",LANGUAGE="ta",DEFAULT=NO,AUTOSELECT=YES,URI="/range/a3.png"
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,AUDIO="audio"
/range/v1.html
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x480,AUDIO="audio"
/range/v2.js
"""

    private fun served(path: String, type: String): Pair<Int, Int> {
        val s = MockWebServer()
        s.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = when (request.requestUrl!!.encodedPath) {
                path -> MockResponse().setHeader("Content-Type", type).setBody(master)
                else -> MockResponse().setHeader("Content-Type", type).setBody("#EXTM3U\n#EXTINF:2,\nseg.ts\n#EXT-X-ENDLIST\n")
            }
        }
        s.start()
        val cache = PlaylistCache()
        val c = PlaylistInterceptor.attach(OkHttpClient(), cache) { listOf("te", "Telugu") }
        val text = c.newCall(Request.Builder().url(s.url(path)).build()).execute().use { it.body!!.string() }
        Thread.sleep(300)
        val audio = MasterPlaylist.audio(text).size
        val requests = s.requestCount
        s.shutdown()
        println("REPRO path=$path type=$type audioServed=$audio requests=$requests kept=${cache.trimmedKept(s.url(path).toString())}")
        return audio to requests
    }

    @Test fun hubcloudShapedMasterIsTrimmedToTelugu() {
        // As served live: .js path, application/javascript. Was 3 renditions (every one reached media3).
        assertEquals(1, served("/range/m.js", "application/javascript; charset=utf-8").first)
    }

    @Test fun sameMasterAtM3u8PathIsTrimmedToTelugu() {
        // Control: the same bytes at a .m3u8 path keep one rendition and prefetch the first loads.
        assertEquals(1, served("/range/m.m3u8", "application/vnd.apple.mpegurl").first)
    }
}
