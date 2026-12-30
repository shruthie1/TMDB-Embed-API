package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.player.FailPolicy
import com.chitram.app.resolve.*
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

class HubSourceParityTest {
    private val codecs = CodecSupport { _, _ -> null }
    private val master = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu (5.1)",CHANNELS="6",URI="te-6.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",CHANNELS="2",URI="te-2.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x804,AUDIO="a"
1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x536,AUDIO="a"
720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=720x302,AUDIO="a"
low.m3u8
"""

    @Test fun nativeRenditionsAndDimensionsSurviveSourceSerializationAndRanking() {
        val resolved = TaggedHls.row(master, "https://media.example/master.m3u8", "hubcloud", "HubCloud", emptyMap())!!
        val source = OnDeviceResolver.toSource(resolved, codecs)
        assertEquals(listOf(1920,1280,720), source.levels.map { it.width })
        assertEquals(listOf("1080p","720p","360p"), source.levels.map { it.quality })
        assertEquals("1080p", source.quality)
        assertEquals(listOf(6.0,2.0), source.audio.map { it.channels })
        assertEquals(listOf("Telugu (5.1)","Telugu"), source.audio.map { it.name })
        assertEquals(listOf("Telugu"), source.languages)
        assertEquals(listOf("Telugu"), source.uriLanguages)
        val restored = Json.decodeFromString(Source.serializer(), Json.encodeToString(Source.serializer(), source))
        assertEquals(source, restored)
        assertEquals(source.audio, Ranking.rank(listOf(restored), "Telugu").single().audio)
        assertEquals("HubCloud", ProviderFamilies.group(source))
        assertEquals("HubCloud", ProviderFamilies.group(source.copy(providerGroup = "MultiMovies")))
        assertEquals("HubCloud", ProviderFamilies.label(source))
    }

    @Test fun backendMetadataKeepsTheSameMeasuredRenditions() {
        val response = Json.decodeFromString(StreamsResponse.serializer(), """{"success":true,"streams":[{"url":"https://media.example/master.m3u8","provider":"hubcloud","providerGroup":"HubCloud","serverLabel":"HubCloud","quality":"1080p","container":"hls","levels":[{"width":1920,"height":804,"quality":"1080p"}],"selectableAudio":true,"audioTagsOnly":true,"audio":[{"languageCode":"te","name":"Telugu (5.1)","channels":6,"uri":"https://media.example/te-6.m3u8"},{"languageCode":"te","name":"Telugu","channels":2,"uri":"https://media.example/te-2.m3u8"}]}]}""")
        val row = Ranking.fromResponse(response, "Telugu", codecs).single()
        assertEquals(1920, row.levels.single().width)
        assertEquals(listOf(6.0,2.0), row.audio.map { it.channels })
        assertEquals(listOf("Telugu"), row.languages)
        assertTrue(FailPolicy.hasDeviceTwin("hubcloud"))
        assertEquals("hubcloud", OnDeviceResolver.nameFor("HubCloud"))
    }

    @Test fun hubcloudConfigUsesNormalEnableFingerprintAndDnsBoundaries() {
        val config = ResolveConfig.parse("""{"version":6,"hubcloud":{"base":"https://approved.example","budgetMs":6000,"prewarm":true}}""")
        assertEquals("https://approved.example", config.hubcloud.base)
        // The app's hubcloud record reads its own base (no served seed field), so that host is warmed.
        assertTrue("hdplay4u.net" in config.hosts())
        assertTrue("hubcloud" in config.prewarm)
        assertNotEquals(ResolveConfig().fingerprint("hubcloud"), config.fingerprint("hubcloud"))
        val disabled = ResolveConfig.parse("""{"hubcloud":{"enabled":false}}""")
        assertFalse(disabled.enabled("hubcloud"))
        assertFalse("https://hdplay4u.net".substringAfter("://") in disabled.hosts())
        assertEquals("https://hdplay4u.net", ResolveConfig.parse("""{"hubcloud":{"base":"https://user:password@unsafe.example"}}""").hubcloud.base)
    }
}
