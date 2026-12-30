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
    @After fun stop(){server.shutdown()}

    @Test fun allPublishedNativeSectionsParseAndFingerprintTheirEndpointAndProtocolFields(){
        val doc="""{"vidrift":{"bases":["https://drift.example"],"moviePath":"/v/{id}","tvPath":"/s/{id}/{s}/{e}"},"onetouchtv":{"bases":["https://ott.example"],"front":"https://front.example","key":"12345678901234567890123456789012","iv":"1234567890123456"},"castletv":{"apiVersions":{"search":"v3.1.0","details":"v3.2.0","video":"v3.3.0"}}}"""
        val c=ResolveConfig.parse(doc)
        assertEquals("/v/{id}",c.vidrift.moviePath);assertEquals("https://ott.example",c.onetouchtv.bases.single())
        assertEquals("v3.3.0",c.castletv.apiVersions.video)
        // Warm-up follows what the app's engine record reads: onetouchtv's served front (heal.fields).
        // The served vidrift and onetouchtv bases are not read by the app records, so they are not warmed.
        assertTrue(c.hosts().contains("front.example"))
        for(name in listOf("vidrift","onetouchtv","castletv"))assertNotEquals(name,ResolveConfig().fingerprint(name),c.fingerprint(name))
        assertNotEquals(c.fingerprint("onetouchtv"),ResolveConfig.parse(doc.replace("\"iv\":\"1234567890123456\"","\"iv\":\"abcdefghijklmnop\"")).fingerprint("onetouchtv"))
        assertNotEquals(c.fingerprint("vidrift"),ResolveConfig.parse(doc.replace("/v/{id}","/next/{id}")).fingerprint("vidrift"))
        val bad=ResolveConfig.parse("""{"vidrift":{"moviePath":"//bad/{id}","tvPath":"/wrong/{id}"},"onetouchtv":{"front":"http://bad.example","key":"short","iv":"short"},"castletv":{"apiVersions":{"video":"../../bad"}}}""")
        assertEquals(VidriftConfig(),bad.vidrift);assertEquals(OneTouchConfig(),bad.onetouchtv);assertEquals(CastleApiVersions(),bad.castletv.apiVersions)
    }

    @Test fun malformedNewProviderBasesNeverReplaceSafeDefaults(){
        for(name in listOf("vidrift","onetouchtv")){
            for(bad in listOf("https://","https://user:pass@bad.example","https://bad.example/?query=1","https://bad.example/#fragment","https://bad.example/path")){
                val parsed=ResolveConfig.parse("""{"$name":{"bases":["$bad"]}}""")
                // A bad served base never becomes a warm-up host and never changes the record the app runs.
                assertTrue(name,parsed.hosts().none { it.contains("bad.example") })
                assertEquals(ResolveConfig().engineEntries[name],parsed.engineEntries[name])
            }
            val mixed=ResolveConfig.parse("""{"$name":{"bases":["https://","https://valid.example/","https://valid.example"]}}""")
            val bases=if(name=="vidrift")mixed.vidrift.bases else mixed.onetouchtv.bases
            assertEquals(listOf("https://valid.example"),bases)
        }
    }


    private fun encrypted(result:String,key:String,iv:String):String{
        val c=Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(Cipher.ENCRYPT_MODE,SecretKeySpec(key.toByteArray(),"AES"),IvParameterSpec(iv.toByteArray()))
        return Base64.getEncoder().encodeToString(c.doFinal("{\"result\":$result}".toByteArray()))
    }
}
