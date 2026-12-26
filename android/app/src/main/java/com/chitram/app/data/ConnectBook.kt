package com.chitram.app.data

import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NoRouteToHostException
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import javax.net.SocketFactory

/**
 * Phone log 2026-12-26 21:54: bcdnt.hakunaymatata.com has 15 addresses and one does
 * not answer. OkHttp 4.12 tries a host's addresses one by one, each with the full
 * connect timeout, and every call got the same answer order, so 11 checks failed at
 * 5 s and the player twice at 8 s, all on the dead address (`connect -1ms`).
 *
 * Now, for a host with more than one address (HedgedDns registers every answer):
 * - a connect waits [shortMs] while the host has another address not known to fail,
 *   then OkHttp moves to the next address;
 * - an address that failed to connect is put last in later answers for [keepMs];
 * - after [maxShort] of the host's addresses failed, connects get the full timeout
 *   again, so a slow network loses at most maxShort x shortMs once per [keepMs].
 * A single-address host, a proxy and an unknown address always get the full timeout.
 * Only the TCP connect changes: TLS and certificate checks run as before.
 */
class ConnectBook(
    private val shortMs: Int = SHORT_MS,
    private val keepMs: Long = KEEP_MS,
    private val maxShort: Int = MAX_SHORT,
    private val downMs: Long = DOWN_MS,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val hostOf = ConcurrentHashMap<String, String>()
    private val addrsOf = ConcurrentHashMap<String, List<String>>()
    private val failedUntil = ConcurrentHashMap<String, Long>()
    private val lastLogged = ConcurrentHashMap<String, String>()
    private val failedAt = ConcurrentHashMap<String, Long>()
    private val okAt = ConcurrentHashMap<String, Long>()
    /** Last connect that finished in under [shortMs], per host: proof the network itself is fine. */
    private val fastOkAt = ConcurrentHashMap<String, Long>()
    /** When each failed connect began (its end minus its wait): the window the network must be proven in. */
    private val failedFrom = ConcurrentHashMap<String, Long>()
    /** Connects in flight per host: an address still trying means the host is not known down. */
    private val inFlight = ConcurrentHashMap<String, java.util.concurrent.atomic.AtomicInteger>()

    private fun isFailed(ip: String): Boolean {
        val until = failedUntil[ip] ?: return false
        if (now() < until) return true
        failedUntil.remove(ip, until)
        return false
    }

    /** Registers [host]'s answer and returns it with recently failed addresses last (stable order). */
    fun order(host: String, addrs: List<InetAddress>): List<InetAddress> {
        val ips = addrs.map { it.hostAddress ?: "" }
        addrsOf[host] = ips
        ips.forEach { hostOf[it] = host }
        if (addrs.size < 2) return addrs
        val (bad, good) = addrs.partition { isFailed(it.hostAddress ?: "") }
        if (bad.isEmpty() || good.isEmpty()) return addrs
        val sig = bad.joinToString(",") { tail(it.hostAddress ?: "") }
        if (lastLogged.put(host, sig) != sig) {
            android.util.Log.i("Chitram", "[connect] $host: ${bad.size} of ${addrs.size} address(es) put last after a failed connect (..$sig)")
        }
        return good + bad
    }

    /** The connect timeout for [ip]: [shortMs] when its host has another address to try, else [fullMs]. */
    fun connectMs(ip: String, fullMs: Int): Int {
        if (fullMs in 1..shortMs) return fullMs
        val host = hostOf[ip] ?: return fullMs
        val all = addrsOf[host] ?: return fullMs
        if (all.size < 2 || ip !in all) return fullMs
        val bad = all.count { isFailed(it) }
        val others = all.count { it != ip && !isFailed(it) }
        return if (bad < maxShort && others > 0) shortMs else fullMs
    }

    fun failed(ip: String, why: String, ms: Long) {
        val t = now()
        failedUntil[ip] = t + keepMs
        failedAt[ip] = t
        failedFrom[ip] = t - ms.coerceAtLeast(0)
        val host = hostOf[ip] ?: return
        done(host)
        val all = addrsOf[host].orEmpty()
        android.util.Log.i("Chitram", "[connect] $host: address ${all.indexOf(ip) + 1}/${all.size} (..${tail(ip)}) $why in ${ms}ms: next address, kept last ${keepMs / 60_000} min")
    }

    /** A connect to [ip] begins; [connected] or [failed] ends it. */
    fun connecting(ip: String) {
        val host = hostOf[ip] ?: return
        inFlight.getOrPut(host) { java.util.concurrent.atomic.AtomicInteger() }.incrementAndGet()
    }

    private fun done(host: String) { inFlight[host]?.updateAndGet { if (it > 0) it - 1 else 0 } }

    fun connected(ip: String, ms: Long = 0) {
        failedUntil.remove(ip)
        val host = hostOf[ip] ?: return
        done(host)
        val t = now()
        okAt[host] = t
        if (ms < shortMs) fastOkAt[host] = t
    }

    /**
     * Phone 2026-12-26 21:54: 17 checks and the player never connected to any of the
     * host's addresses. True when, within [downMs]: at least two of [host]'s addresses
     * failed to connect, none connected since, and another host connected fast (so the
     * network is fine). A slow network has no fast connect and never trips this; a
     * single-address host never does either.
     *
     * Review of 1.2.110 (2026-12-26): on a lossy link two short connects failed and the
     * third address, on the full timeout, connected at 5.6 s; hostDown was true from 3 s.
     * Now also: no connect to the host is in flight, and the fast connect elsewhere came
     * after the counted failures began (the network worked while this host failed, not
     * before). [clear] runs on every network change (Api.networkChanged).
     */
    fun hostDown(host: String): Boolean {
        val t = now()
        val all = addrsOf[host] ?: return false
        if (all.size < 2) return false
        if ((inFlight[host]?.get() ?: 0) > 0) return false
        val recent = all.filter { ip -> failedAt[ip]?.let { t - it < downMs } == true }
        if (recent.size < 2) return false
        if ((okAt[host] ?: Long.MIN_VALUE) >= recent.maxOf { failedAt[it]!! }) return false
        val from = recent.minOf { failedFrom[it] ?: failedAt[it]!! }
        return fastOkAt.any { (h, at) -> h != host && t - at < downMs && at >= from }
    }

    /** A new default network: failures belong to the old one. */
    fun clear() { failedUntil.clear(); lastLogged.clear(); failedAt.clear(); failedFrom.clear(); okAt.clear(); fastOkAt.clear(); inFlight.clear() }

    /**
     * One connect to [ip] ([connect] gets its timeout from [connectMs]): in flight from start to
     * end ([connecting]), then [connected] or [failed]. Cancelled or another error proves nothing.
     */
    internal fun watch(ip: String, timeout: Int, connect: (Int) -> Unit) {
        val ms = connectMs(ip, timeout)
        val t0 = System.nanoTime()
        connecting(ip)
        var ended = false
        try {
            connect(ms)
            ended = true; connected(ip, (System.nanoTime() - t0) / 1_000_000)
        } catch (e: SocketTimeoutException) {
            ended = true; failed(ip, "no answer", (System.nanoTime() - t0) / 1_000_000); throw e
        } catch (e: ConnectException) {
            ended = true; failed(ip, "refused", (System.nanoTime() - t0) / 1_000_000); throw e
        } catch (e: NoRouteToHostException) {
            ended = true; failed(ip, "no route", (System.nanoTime() - t0) / 1_000_000); throw e
        } finally {
            if (!ended) hostOf[ip]?.let { done(it) }
        }
    }

    /** Plain sockets whose connect follows [connectMs]. Give it to OkHttpClient.Builder.socketFactory. */
    val socketFactory: SocketFactory = object : SocketFactory() {
        override fun createSocket(): Socket = Watched()
        override fun createSocket(host: String, port: Int): Socket = Watched().apply { connect(InetSocketAddress(host, port)) }
        override fun createSocket(host: String, port: Int, local: InetAddress, localPort: Int): Socket =
            Watched().apply { bind(InetSocketAddress(local, localPort)); connect(InetSocketAddress(host, port)) }
        override fun createSocket(host: InetAddress, port: Int): Socket = Watched().apply { connect(InetSocketAddress(host, port)) }
        override fun createSocket(host: InetAddress, port: Int, local: InetAddress, localPort: Int): Socket =
            Watched().apply { bind(InetSocketAddress(local, localPort)); connect(InetSocketAddress(host, port)) }
    }

    private inner class Watched : Socket() {
        override fun connect(endpoint: SocketAddress, timeout: Int) {
            val ip = (endpoint as? InetSocketAddress)?.address?.hostAddress ?: return super.connect(endpoint, timeout)
            watch(ip, timeout) { ms -> super.connect(endpoint, ms) }
        }
    }

    companion object {
        /** Phone 2026-12-26: live addresses connected in 0.1-0.5 s, the dead one never. */
        const val SHORT_MS = 1_500
        const val KEEP_MS = 5 * 60_000L
        /** Short connects per host before the full timeout comes back (slow network). */
        const val MAX_SHORT = 2
        /** How long failed connects count toward [hostDown]. */
        const val DOWN_MS = 60_000L

        /** The last part of an address only: logs never carry a full address. */
        fun tail(ip: String): String = ip.substringAfterLast('.').substringAfterLast(':')
    }
}
