package dev.centraldata.sidecar.handlers

import org.apache.kafka.common.utils.Utils
import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket

private const val CONNECT_CHECK_MS = 1000

/** The Kafka client tries a refused connection again until its time limit. This check gives the error immediately. */
internal fun requireOpenPort(bootstrapServers: String) {
    // The Kafka client also ignores empty items.
    val servers = bootstrapServers.split(',').map { it.trim() }.filter { it.isNotEmpty() }
    // One server that does not refuse is enough, so the check stops there.
    if (servers.isEmpty() || !servers.all { refusesConnection(it) }) return
    throw RuntimeException("Cannot connect to Kafka at $bootstrapServers (Connection refused)")
}

/** Gives false for each other problem, because the Kafka client has a better error for it. */
private fun refusesConnection(server: String): Boolean {
    val host = Utils.getHost(server) ?: return false
    return try {
        val port = Utils.getPort(server)
        InetAddress.getAllByName(host).all { refusesConnection(InetSocketAddress(it, port)) }
    } catch (_: IOException) {
        false
    } catch (_: IllegalArgumentException) {
        // The port is too large.
        false
    }
}

private fun refusesConnection(address: InetSocketAddress): Boolean = try {
    Socket().use { it.connect(address, CONNECT_CHECK_MS) }
    false
} catch (_: ConnectException) {
    true
}
