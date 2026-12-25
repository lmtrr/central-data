package dev.centraldata.sidecar.handlers

import org.apache.kafka.common.utils.Utils
import java.io.DataInputStream
import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

private const val CHECK_TIMEOUT_MS = 1000
// The length, the number of the ApiVersions request, its version 0, a correlation ID, and no client ID.
private val API_VERSIONS_REQUEST = byteArrayOf(0, 0, 0, 10, 0, 18, 0, 0, 0, 0, 0, 1, -1, -1)
// The real answer has some hundred bytes.
private const val MAX_ANSWER_BYTES = 1024 * 1024
private const val HTTP_START = 0x48545450
// The first bytes of a TLS record are its type and the version 3.
private const val TLS_ALERT_START = 0x1503
private val NO_TLS_ANSWERS = setOf(TLS_CONNECTION_CLOSED, "Unsupported or unrecognized SSL message")

private val knownServers: MutableSet<Pair<String, Boolean>> = ConcurrentHashMap.newKeySet()

/**
 * Gives the error of a wrong address immediately. The Kafka client tries a refused connection again until its time limit.
 * It also reads the answer of a different server as a length, and then it reserves up to 1.2 GB of memory.
 */
internal fun requireKafkaServer(bootstrapServers: String, tls: Boolean) {
    // The Kafka client also ignores empty items.
    val servers = bootstrapServers.split(',').map { it.trim() }.filter { it.isNotEmpty() }
    // One server that does not refuse is enough, so the check stops there.
    if (servers.isEmpty() || !servers.all { refusesConnection(it, tls) }) return
    throw RuntimeException("Cannot connect to Kafka at $bootstrapServers (Connection refused)")
}

/** Gives false for each other problem, because the Kafka client has a better error for it. */
private fun refusesConnection(server: String, tls: Boolean): Boolean {
    val host = Utils.getHost(server) ?: return false
    return try {
        val port = Utils.getPort(server)
        InetAddress.getAllByName(host).all { refusesConnection(InetSocketAddress(it, port), server, tls) }
    } catch (_: IOException) {
        false
    } catch (_: IllegalArgumentException) {
        // The port is too large.
        false
    }
}

private fun refusesConnection(address: InetSocketAddress, server: String, tls: Boolean): Boolean = Socket().use { socket ->
    try {
        socket.connect(address, CHECK_TIMEOUT_MS)
    } catch (_: ConnectException) {
        return true
    }
    if (server to tls in knownServers) return false
    socket.soTimeout = CHECK_TIMEOUT_MS
    val firstBytes = firstAnswerBytes(if (tls) withTls(socket, server) else socket)
    notKafkaReason(firstBytes)?.let { throw RuntimeException("$server $it") }
    knownServers.add(server to tls)
    return false
}

private fun withTls(socket: Socket, server: String): Socket {
    val factory = SSLContext.getDefault().socketFactory as SSLSocketFactory
    val secure = factory.createSocket(socket, Utils.getHost(server), socket.port, true) as SSLSocket
    try {
        secure.startHandshake()
    } catch (e: SSLException) {
        if (e.message !in NO_TLS_ANSWERS) throw e
        throw RuntimeException("$server does not accept a TLS connection. Check the port, or disable TLS in the connection.", e)
    }
    return secure
}

/** Kafka sends the length of its answer first. */
private fun firstAnswerBytes(socket: Socket): Int {
    socket.getOutputStream().write(API_VERSIONS_REQUEST)
    socket.getOutputStream().flush()
    return DataInputStream(socket.getInputStream()).readInt()
}

private fun notKafkaReason(firstBytes: Int): String? = when {
    firstBytes in 1..MAX_ANSWER_BYTES -> null
    firstBytes == HTTP_START -> "is a web server, not Kafka. Check the port of the connection."
    firstBytes ushr Short.SIZE_BITS == TLS_ALERT_START -> "uses TLS. Enable TLS in the connection."
    else -> "is not Kafka. Check the port of the connection."
}
