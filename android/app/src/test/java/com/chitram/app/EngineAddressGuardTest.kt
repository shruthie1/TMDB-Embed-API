package com.chitram.app

import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.resolve.HubcloudResolver
import org.junit.Assert.assertEquals
import org.junit.Test
import java.net.InetAddress

/**
 * Fix brief R4 (review engine2b R6): the Kotlin address guard for engine records refuses what
 * Node lib/net/addressGuard.js isPublicAddress refuses (spec 3.4). The same vectors as the
 * review probe q2/q4. HubCloud keeps its own predicate unchanged.
 */
class EngineAddressGuardTest {
    private fun public(ip: String) = JsonSourceEngine.publicAddress(InetAddress.getByName(ip))

    @Test fun refusesEveryAddressNodeRefuses() {
        val refused = listOf(
            "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0",
            "100.64.0.1", "100.127.255.254", "198.18.0.1", "198.19.255.254", "192.0.0.1", "240.0.0.1", "255.255.255.255",
            "192.0.2.1", "198.51.100.1", "203.0.113.1", "192.88.99.1", "224.0.0.1",
            "::1", "::", "fd00::1", "fe80::1", "fec0::1", "ff02::1",
            "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b::6440:1", "2002:7f00:1::", "2002:808:808::",
            "2001::1", "2001:db8::1", "3fff::1", "::ffff:127.0.0.1", "::ffff:100.64.0.1",
        )
        for (ip in refused) assertEquals(ip, false, public(ip))
    }

    @Test fun keepsPublicAddresses() {
        for (ip in listOf("8.8.8.8", "1.1.1.1", "104.16.0.1", "100.128.0.1", "198.20.0.1", "2606:4700::1111", "2a00:1450:4001::1", "64:ff9b::808:808", "::ffff:8.8.8.8"))
            assertEquals(ip, true, public(ip))
    }

    @Test fun hubcloudPredicateIsUnchanged() {
        // HubCloud's own guard (HubcloudResolver.kt:56) keeps its rules: a host it allowed before is still allowed.
        for (ip in listOf("100.64.0.1", "198.18.0.1", "192.0.0.1", "240.0.0.1", "8.8.8.8"))
            assertEquals(ip, false, HubcloudResolver.privateAddress(InetAddress.getByName(ip)))
    }
}
