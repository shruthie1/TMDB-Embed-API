package com.chitram.app

import com.chitram.app.resolve.*
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

class ProviderHealingParityTest {
    private val server=MockWebServer()
    private val base=server.url("").toString().trimEnd('/')
    @After fun stop(){VidriftResolver.resetHeal();server.shutdown()}

    @Test fun allPublishedNativeSectionsParseAndFingerprintTheirEndpointAndProtocolFields(){
        val doc="""{"vidrift":{"bases":["https://drift.example"],"moviePath":"/v/{id}","tvPath":"/s/{id}/{s}/{e}"},"onetouchtv":{"bases":["https://ott.example"],"front":"https://front.example","key":"12345678901234567890123456789012","iv":"1234567890123456"},"castletv":{"apiVersions":{"search":"v3.1.0","details":"v3.2.0","video":"v3.3.0"}}}"""
        val c=ResolveConfig.parse(doc)
        assertEquals("/v/{id}",c.vidrift.moviePath);assertEquals("https://ott.example",c.onetouchtv.bases.single())
        assertEquals("v3.3.0",c.castletv.apiVersions.video)
        assertTrue(c.hosts().containsAll(listOf("drift.example","ott.example","front.example")))
        for(name in listOf("vidrift","onetouchtv","castletv"))assertNotEquals(name,ResolveConfig().fingerprint(name),c.fingerprint(name))
        assertNotEquals(c.fingerprint("onetouchtv"),c.copy(onetouchtv=c.onetouchtv.copy(iv="abcdefghijklmnop")).fingerprint("onetouchtv"))
        assertNotEquals(c.fingerprint("vidrift"),c.copy(vidrift=c.vidrift.copy(moviePath="/next/{id}")).fingerprint("vidrift"))
        val bad=ResolveConfig.parse("""{"vidrift":{"moviePath":"//bad/{id}","tvPath":"/wrong/{id}"},"onetouchtv":{"front":"http://bad.example","key":"short","iv":"short"},"castletv":{"apiVersions":{"video":"../../bad"}}}""")
        assertEquals(VidriftConfig(),bad.vidrift);assertEquals(OneTouchConfig(),bad.onetouchtv);assertEquals(CastleApiVersions(),bad.castletv.apiVersions)
    }

    @Test fun malformedNewProviderBasesNeverReplaceSafeDefaults(){
        for(name in listOf("vidrift","onetouchtv")){
            for(bad in listOf("https://","https://user:pass@bad.example","https://bad.example/?query=1","https://bad.example/#fragment","https://bad.example/path")){
                val parsed=ResolveConfig.parse("""{"$name":{"bases":["$bad"]}}""")
                assertEquals(ResolveConfig().fingerprint(name),parsed.fingerprint(name))
            }
            val mixed=ResolveConfig.parse("""{"$name":{"bases":["https://","https://valid.example/","https://valid.example"]}}""")
            val bases=if(name=="vidrift")mixed.vidrift.bases else mixed.onetouchtv.bases
            assertEquals(listOf("https://valid.example"),bases)
        }
    }

    @Test fun vidriftChangedSeedAndPathBypassOldPreferredHostThenUseNewTemplate()=runBlocking{
        val seen=CopyOnWriteArrayList<String>()
        server.dispatcher=object:Dispatcher(){override fun dispatch(r:RecordedRequest):MockResponse{
            seen+=r.path.orEmpty()
            return if(r.path!!.startsWith("/a/"))MockResponse().setResponseCode(503) else MockResponse().setBody("""<script>const embedMeta={"orionStreams":[]};</script>""")
        }}
        val resolver=VidriftResolver(OkHttpClient())
        val old=VidriftConfig(listOf("$base/a","$base/b"))
        assertTrue(resolver.resolveAll("movie",7,0,0,cfg=old).isEmpty())
        assertEquals("$base/b",VidriftResolver.healed())
        val new=VidriftConfig(listOf(base),"/fresh/{id}","/fresh/{id}/{s}/{e}")
        assertTrue(resolver.resolveAll("tv",7,2,3,cfg=new).isEmpty())
        assertEquals(listOf("/a/embed/movie/7","/b/embed/movie/7","/fresh/7/2/3"),seen.toList())
        assertNull(VidriftResolver.healed())
    }

    private fun encrypted(result:String,key:String,iv:String):String{
        val c=Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(Cipher.ENCRYPT_MODE,SecretKeySpec(key.toByteArray(),"AES"),IvParameterSpec(iv.toByteArray()))
        return Base64.getEncoder().encodeToString(c.doFinal("{\"result\":$result}".toByteArray()))
    }
    @Test fun oneTouchUsesConfiguredMirrorsFrontAndCipherAndIsolatesLastGoodAfterConfigChange()=runBlocking{
        val key="12345678901234567890123456789012";val iv="1234567890123456"
        val seen=CopyOnWriteArrayList<RecordedRequest>();var episodeOk=true
        server.dispatcher=object:Dispatcher(){override fun dispatch(r:RecordedRequest):MockResponse{
            seen+=r
            if(r.path!!.startsWith("/gone/"))return MockResponse().setResponseCode(404)
            val result=when{
                r.path!!.contains("/search?")->"""[{"id":7,"title":"Test Film","year":"2024","type":"movie"}]"""
                r.path!!.endsWith("/detail")->"""{"episodes":[{"episode":"1","playId":"p1"}]}"""
                episodeOk->"""{"sources":[{"url":"https://media.example/a.m3u8","quality":"1080p","type":"hls"}]}"""
                else->return MockResponse().setResponseCode(404)
            }
            return MockResponse().setBody(encrypted(result,key,iv))
        }}
        val r=OneTouchTvResolver(OkHttpClient(),notFoundRetryMs=0,retryDelayMs=0)
        val cfg=OneTouchConfig(listOf("$base/gone",base),"https://configured-front.example",key,iv)
        val rows=r.resolveAll("movie",1,"Test Film",2024,null,0,0,cfg)
        assertEquals(1,rows.size);assertTrue(seen.all{it.getHeader("Referer")=="https://configured-front.example/"})
        episodeOk=false;val before=seen.size
        // A repeated episode 404 is thrown, as on the server (OneTouchTvResolver.resolveAll): the old
        // configuration's last-good row must not be served in its place.
        val gone=runCatching{r.resolveAll("movie",1,"Test Film",2024,null,0,0,cfg.copy(front="https://changed-front.example"))}
        assertEquals("old configuration last-good must not hide a new 404",404,(gone.exceptionOrNull() as? StepException)?.code)
        assertTrue(seen.drop(before).all{it.getHeader("Referer")=="https://changed-front.example/"})
        assertEquals(rows.first().resolved.url,r.resolveAll("movie",1,"Test Film",2024,null,0,0,cfg).first().resolved.url)
    }
}
