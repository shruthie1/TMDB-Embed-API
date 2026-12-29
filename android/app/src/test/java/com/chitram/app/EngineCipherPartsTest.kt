package com.chitram.app

import com.chitram.app.engine.hooks.AesCbc
import com.chitram.app.engine.hooks.AesCbcSessionKey
import com.chitram.app.engine.hooks.SealedPage
import com.chitram.app.resolve.ResolveConfig
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The cipher and URL parts the engine hooks own (moved out of the removed compiled resolvers):
 * sealedPage's proof of work, keystream, `pa!~` unsealing and public URL rule; aesCbc's and
 * aesCbcSessionKey's decrypt and the big-id parse; the config defaults that fed them.
 * Ported from HubcloudResolverTest, OtherNamesTest and FilmIdentityTest.
 */
class EngineCipherPartsTest {
    private val key = "page-key_1"
    private fun sealed(url: String) = "pa!~" + Base64.getUrlEncoder().withoutPadding()
        .encodeToString(ByteArray(url.length) { i -> (url[i].code xor key[i % key.length].code).toByte() })

    @Test fun privateAndExecutableMediaUrlsAreRefused() {
        for (url in listOf("https://127.0.0.1/master.m3u8", "https://localhost/m.m3u8", "http://public.example/m.m3u8", "https://public.example@127.0.0.1/m.m3u8",
                "https://box.local/m.m3u8", "https://media.example/m.m3u8#frag"))
            assertFalse(url, SealedPage.safeUrl(url))
        assertTrue(SealedPage.safeUrl("https://media.example/master.m3u8"))
        assertNull(SealedPage.decodeUrl("javascript:alert(1)", key))
        assertNull(SealedPage.decodeUrl("pa!~malformed!", key))
        assertNull(SealedPage.decodeUrl(sealed("https://media.example/master.m3u8"), null))
        assertEquals("https://media.example/master.m3u8", SealedPage.decodeUrl(sealed("https://media.example/master.m3u8"), key))
        assertEquals("https://media.example/plain.m3u8", SealedPage.decodeUrl("https://media.example/plain.m3u8", null))
        // A test fixture origin only when a test names it; never by default.
        assertFalse(SealedPage.safeUrl("http://127.0.0.1:9000/m.m3u8"))
        assertTrue(SealedPage.safeUrl("http://127.0.0.1:9000/m.m3u8", testBase = "http://127.0.0.1:8000"))
    }

    @Test fun proofOfWorkFindsTheCounterHonoursTheLimitAndCancels() = runBlocking {
        val target = MessageDigest.getInstance("SHA-256").digest("salt4321".toByteArray()).joinToString("") { "%02x".format(it) }
        assertEquals(4321L, SealedPage.proofOfWork("salt", target, 5000))
        assertNull(SealedPage.proofOfWork("salt", target, 4320))
        val t0 = System.nanoTime()
        val cancelled = runCatching { withTimeout(100) { SealedPage.proofOfWork("salt", "00".repeat(32), Long.MAX_VALUE) } }.exceptionOrNull()
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue("$cancelled", cancelled is TimeoutCancellationException)
        assertTrue("cancel took $ms ms", ms < 1_000)
    }

    @Test fun keystreamXorIsItsOwnInverseAndChangesPerBlock() {
        val k = ByteArray(32) { it.toByte() }
        val plain = ByteArray(100) { 7 }
        val sealedBytes = SealedPage.keystreamXor(k, plain)
        assertFalse(sealedBytes.copyOfRange(0, 32).contentEquals(sealedBytes.copyOfRange(32, 64)))
        assertArrayEquals(plain, SealedPage.keystreamXor(k, sealedBytes))
    }

    @Test fun aesCbcDecryptReadsTheUpstreamAlphabet() {
        val k = "0123456789abcdef0123456789abcdef"; val iv = "abcdef0123456789"
        val c = Cipher.getInstance("AES/CBC/PKCS5Padding").apply { init(Cipher.ENCRYPT_MODE, SecretKeySpec(k.toByteArray(), "AES"), IvParameterSpec(iv.toByteArray())) }
        val plain = """{"ok":true,"list":["a/b+c"]}""".repeat(3)
        val b64 = Base64.getEncoder().encodeToString(c.doFinal(plain.toByteArray())).trimEnd('=')
        val upstream = b64.replace("/", "-_.").replace("+", "@").chunked(20).joinToString("\n")
        assertEquals(plain, AesCbc.decrypt(upstream, k, iv))
    }

    @Test fun aesCbcSessionKeyDecryptAndBigIds() {
        val session = Base64.getEncoder().encodeToString("sess-bytes".toByteArray())
        val part = "T!BgJB"
        val keyBytes = (Base64.getDecoder().decode(session) + part.toByteArray()).copyOf(16)
        val c = Cipher.getInstance("AES/CBC/PKCS5Padding").apply { init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"), IvParameterSpec(keyBytes)) }
        val plain = """{"code":200,"data":{"id":12345678901234567890,"n":5}}"""
        val cipher = Base64.getEncoder().encodeToString(c.doFinal(plain.toByteArray()))
        assertEquals(plain, AesCbcSessionKey.decrypt(cipher, session, part))
        val o = AesCbcSessionKey.parseBigIds(plain)
        val data = o["data"] as kotlinx.serialization.json.JsonObject
        assertEquals(JsonPrimitive("12345678901234567890"), data["id"])
        assertEquals("5", (data["n"] as JsonPrimitive).content)
        assertEquals(0, AesCbcSessionKey.parseBigIds("[1,2]").size)
    }

    @Test fun configDefaultsKeepTheValuesTheResolversHad() {
        val d = ResolveConfig()
        assertEquals("https://hdplay4u.net", d.hubcloud.base)
        assertEquals("T!BgJB", d.castletv.keySuffix)
        assertEquals(32, d.onetouchtv.key.length); assertEquals(16, d.onetouchtv.iv.length)
        assertEquals(1, d.hubcloud.sealSecrets.size)
        assertTrue(d.hubcloud.sealSecrets.single().matches(Regex("^[a-f0-9]{64}$")))
        val a = "a".repeat(64); val b = "b".repeat(64)
        assertEquals(listOf(a, b), ResolveConfig.parse("""{"hubcloud":{"sealSecrets":["$a","not-hex","${b.uppercase()}"]}}""").hubcloud.sealSecrets)
        assertEquals(d.hubcloud.sealSecrets, ResolveConfig.parse("""{"hubcloud":{"sealSecrets":[]}}""").hubcloud.sealSecrets)
        assertEquals(d.hubcloud.sealSecrets, ResolveConfig.parse("""{"hubcloud":{"sealSecrets":"$a"}}""").hubcloud.sealSecrets)
    }
}
