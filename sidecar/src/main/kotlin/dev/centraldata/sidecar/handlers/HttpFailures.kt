package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.optionalText
import java.net.HttpURLConnection
import java.net.URI

open class HttpStatusException(val status: Int, val uri: String, val reason: String? = null) : RuntimeException(when {
    status == 401 -> "HTTP 401 from $uri: authentication failed"
    reason != null -> "$reason (HTTP $status)"
    else -> "HTTP $status from $uri"
})

/** Kerberos is the only login that the server accepts. This is usual for a secure Hadoop cluster. */
class KerberosLoginException(uri: String) : HttpStatusException(HttpURLConnection.HTTP_UNAUTHORIZED, uri) {
    override val message = "The server needs a Kerberos login, which this app does not support. (HTTP $status)"
}

/** The cluster has no login, but it does not accept a request without a user name. */
class MissingUserException(uri: String, field: String) : HttpStatusException(HttpURLConnection.HTTP_UNAUTHORIZED, uri) {
    override val message = "The server needs a user name. Enter the $field in the connection settings. (HTTP $status)"
}

class InvalidJsonException(message: String, cause: Throwable) : RuntimeException(message, cause)

/** The answer does not have the data that the server of this type gives. */
class UnreadableAnswerException(cause: Throwable? = null) : RuntimeException(
    "The server sent an answer that this app cannot read. Check the address and the type of the connection. " +
        "This version of the server is possibly not supported.", cause)

private val PLAIN_TEXT_ANSWERS = setOf("Unrecognized SSL message, plaintext connection?", "Unsupported or unrecognized SSL message")
private const val NOT_HTTP_ANSWER = "Invalid status line"
private val CONNECTION_URL_PARAMS =
    listOf("baseUrl", "url", REGISTRY_URL, "masterUrl", "nodeManagerUrl", "jobHistoryUrl", LogSource.HISTORY.urlParam, "dataNodeUrl")
private val PROXY_TUNNEL_FAILURE = Regex("Tunnel failed, got: (\\d+)")
internal const val TLS_CONNECTION_CLOSED = "Remote host terminated the handshake"
internal val GATEWAY_FAILURES = 502..504

internal fun openChangeFailure(e: java.io.IOException, uri: URI, params: JsonNode?, hasAnswer: Boolean): java.io.IOException {
    if (!isClosedConnection(e)) return e
    return java.io.IOException("The connection to ${realRoute(params, uri)} closed ${answerEnd(hasAnswer)}. " +
        "The server possibly did the change. Refresh before you try again.", e)
}

internal fun wrongProtocolFailure(e: java.io.IOException, uri: URI, params: JsonNode?): RuntimeException? {
    val authority = realAuthority(params, uri)
    if (isPlainTextAnswer(e)) {
        val advice = if (isConnectionAddress(params, uri)) " Use http:// in the address of the connection." else ""
        return RuntimeException("$authority does not use HTTPS.$advice", e)
    }
    // With a proxy, the answer can come from the proxy.
    if (usesProxy(params, uri)) return null
    if (!isNotHttpAnswer(e)) return null
    // A server with TLS can answer plain HTTP with a TLS alert.
    val advice = if (uri.scheme == "http") ", or use https:// in the address" else ""
    return RuntimeException("$authority did not answer with HTTP. Check the port of the connection$advice.", e)
}

private fun isNotHttpAnswer(e: Throwable): Boolean =
    causes(e).any { it is java.net.ProtocolException && it.message.orEmpty().startsWith(NOT_HTTP_ANSWER) }

internal fun isPlainTextAnswer(e: Throwable): Boolean =
    causes(e).any { it is javax.net.ssl.SSLException && it.message in PLAIN_TEXT_ANSWERS }

internal fun plainEndpointMessage(endpoint: URI): String = "${endpoint.authority} does not use HTTPS. Use http:// in the endpoint."

/** A server can also name the address of a different server, for example of a DataNode. */
private fun isConnectionAddress(params: JsonNode?, uri: URI): Boolean =
    CONNECTION_URL_PARAMS.mapNotNull { params.optionalText(it) }
        .any { runCatching { URI(it).rawAuthority }.getOrNull() == uri.rawAuthority }

// The ssh program accepts the local connection, and closes it when it cannot reach the server.
internal fun closedConnectionFailure(e: java.io.IOException, uri: URI, params: JsonNode?, hasAnswer: Boolean): UnreachableServerException? {
    if (!isClosedConnection(e) || proxyTunnelStatus(e) != null) return null
    return UnreachableServerException(uri, closedConnectionMessage(uri, params, hasAnswer), e)
}

/** The server did not get the request, so the request can also be a change. */
internal fun proxyFailure(e: java.io.IOException, uri: URI, params: JsonNode?): RuntimeException? {
    val proxy = proxyAddress(params, uri) ?: return null
    val message = proxyMessage(e, uri.authority, nameOf(proxy)) ?: return null
    return if (proxyTunnelStatus(e) in GATEWAY_FAILURES) UnreachableServerException(uri, message, e) else RuntimeException(message, e)
}

/** Explains a failure that comes from the [proxy] and not from the [server], or gives null for a different failure. */
internal fun proxyMessage(e: Throwable, server: String, proxy: String): String? {
    if (isNotHttpAnswer(e)) return "The proxy $proxy gave no HTTP answer. Check the address and the port of the proxy."
    val status = proxyTunnelStatus(e) ?: return null
    if (status in GATEWAY_FAILURES) return "Cannot reach $server through the proxy (HTTP $status)."
    return "The proxy $proxy refused the connection to $server (HTTP $status)."
}

private fun nameOf(proxy: java.net.InetSocketAddress): String = "${proxy.hostString}:${proxy.port}"

internal fun proxyLoginFailure(uri: URI, params: JsonNode?) =
    RuntimeException(proxyLoginMessage(proxyAddress(params, uri)?.let(::nameOf)))

internal fun proxyLoginMessage(proxy: String?): String =
    listOfNotNull("The proxy", proxy, "needs a login, which this app does not support. (HTTP 407)").joinToString(" ")

/** The status of a proxy that did not open a connection to an HTTPS server. */
private fun proxyTunnelStatus(e: Throwable): Int? =
    causes(e).firstNotNullOfOrNull { PROXY_TUNNEL_FAILURE.find(it.message.orEmpty()) }?.groupValues?.get(1)?.toInt()

internal fun webPageMessage(url: String): String =
    "$url sent a web page, not data. Check the address of the connection. A proxy can also need a login."

internal fun invalidJsonMessage(url: String): String =
    "$url sent an answer that is not valid JSON. Check the address of the connection."

internal fun invalidXmlMessage(url: String): String =
    "$url sent an answer that is not valid XML. Check the address of the connection."

/** The real address, without the login and the query. */
internal fun urlWithoutSecrets(params: JsonNode?, uri: URI): String =
    "${uri.scheme}://${realAuthority(params, uri)}${uri.rawPath}"

internal fun causes(e: Throwable): Sequence<Throwable> = generateSequence(e) { it.cause }

// A certificate that is not valid or an answer that is not HTTP comes from a server that runs.
internal fun isClosedConnection(e: java.io.IOException): Boolean {
    if (causes(e).any { it is java.net.ProtocolException }) return false
    if (causes(e).none { it is javax.net.ssl.SSLException }) return true
    return causes(e).any { it is java.io.EOFException || it is java.net.SocketException || it.message == TLS_CONNECTION_CLOSED }
}

internal fun requestFailure(e: java.io.IOException, uri: URI, timeoutSec: Long, params: JsonNode? = null,
                            isRead: Boolean = false): RuntimeException {
    val url = realUrl(params, uri)
    return when (e) {
        is java.net.http.HttpConnectTimeoutException -> UnreachableServerException(uri, connectTimeoutMessage(uri, params, timeoutSec), e)
        is java.net.http.HttpTimeoutException -> {
            val message = if (e is StalledAnswerException) "${e.message} in the middle of the answer to $url"
                else "Request to $url timed out after $timeoutSec s"
            // After a change, the server possibly did the request. A read can go to a different server.
            if (isRead) UnreachableServerException(uri, message, e) else RuntimeException(message, e)
        }
        else -> UnreachableServerException(uri, connectFailureMessage(e, uri, params), e)
    }
}

private fun closedConnectionMessage(uri: URI, params: JsonNode?, hasAnswer: Boolean): String =
    "Cannot reach ${realRoute(params, uri)}. The connection closed ${answerEnd(hasAnswer)}."

private fun realRoute(params: JsonNode?, uri: URI): String {
    val tunnel = if (tunneledAuthority(params, uri) == null) "" else " through the SSH tunnel"
    return realAuthority(params, uri) + tunnel
}

private fun answerEnd(hasAnswer: Boolean): String = if (hasAnswer) "before the end of the answer" else "without an answer"

internal fun unknownHostMessage(host: String): String =
    "Cannot find the host $host. Check the name and the network, for example the VPN."

/** Java does not read the host of such an address. Docker networks use names with an underscore. */
internal fun refusedNameMessage(uri: URI): String =
    "The app cannot connect to the name ${uri.rawAuthority?.substringAfterLast('@')}, because of its underscore or its form. " +
        "Use the IP address of the server."

private fun connectFailureMessage(e: java.io.IOException, uri: URI, params: JsonNode?): String {
    val isTunneled = tunneledAuthority(params, uri) != null
    if (isTunneled && isResetDuringConnect(e)) return closedConnectionMessage(uri, params, hasAnswer = false)
    // With a proxy, the app connects only to the proxy.
    val proxy = proxyAddress(params, uri)
    val isUnknownHost = causes(e).any { it is java.nio.channels.UnresolvedAddressException }
    if (isUnknownHost) return unknownHostMessage(proxy?.hostString ?: uri.host)
    if (proxy != null) return "Cannot connect to the proxy ${nameOf(proxy)}"
    // The JDK ConnectException has no message.
    return "Cannot connect to ${realUrl(params, uri)}"
}

// Linux can report the reset before the connection is open. A refused connection has only a ConnectException.
private fun isResetDuringConnect(e: java.io.IOException): Boolean =
    causes(e).any { it is java.net.SocketException && it !is java.net.ConnectException }

// A connect timeout means that no host answered. A firewall is the usual cause.
private fun connectTimeoutMessage(uri: URI, params: JsonNode?, timeoutSec: Long): String {
    val limit = "${minOf(CONNECT_TIMEOUT_SECONDS, timeoutSec)} s"
    val tunneled = tunneledAuthority(params, uri)
    if (tunneled != null) return "Cannot reach $tunneled through the SSH tunnel. The server did not answer in $limit."
    val proxy = proxyAddress(params, uri)
    if (proxy != null) return "Cannot reach ${uri.authority} through the proxy ${nameOf(proxy)}. The connection did not open in $limit."
    return "Cannot reach ${uri.authority}. The host did not answer in $limit. " +
        "If a firewall blocks this port, enable tunneling or use the proxy address of the service."
}
