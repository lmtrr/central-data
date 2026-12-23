package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.RpcException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import java.io.IOException
import java.net.URI
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap

private const val BASE_URL = "baseUrl"
private const val STANDBY_URL = "standbyUrl"
// The shell sends this in place of the second address when the tunnel to it fails.
private const val STANDBY_ERROR = "standbyError"
internal const val RESOURCE_MANAGER = "ResourceManager"
internal const val NAME_NODE = "NameNode"

/** The server did not do the request, so the same request can go to a different server. */
sealed class ServerUnavailableException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

class StandbyServerException(message: String) : ServerUnavailableException(message)

class UnreachableServerException(val uri: URI, message: String, cause: Throwable? = null) :
    ServerUnavailableException(message, cause)

/** The error of the [server] at the base URL. It asks for a second address only when the connection has none. */
internal fun standbyServer(server: String, params: JsonNode?): StandbyServerException {
    val address = realAuthority(params, URI.create(params.requireText(BASE_URL)))
    val tunnelError = params.optionalText(STANDBY_ERROR)
    val advice = when {
        params.optionalText(STANDBY_URL) != null -> ""
        tunnelError != null -> " The app could not open the SSH tunnel to the second $server: $tunnelError"
        else -> " Set the address of the second $server in the connection."
    }
    return StandbyServerException("The $server at $address is in standby.$advice")
}

internal fun realAuthority(params: JsonNode?, uri: URI): String =
    HttpGetHandler.tunneledAuthority(params, uri) ?: uri.rawAuthority?.substringAfterLast('@') ?: "$uri"

// A DataNode or a NodeManager that is not reachable tells nothing about the server at the base URL.
private fun ServerUnavailableException.isFrom(url: String): Boolean =
    this !is UnreachableServerException || uri.rawAuthority == URI.create(url).rawAuthority

/** Gives the params of the other server, or null when the connection has one address. */
internal fun otherServer(params: JsonNode): JsonNode? {
    val other = params.optionalText(STANDBY_URL) ?: return null
    return withServers(params as ObjectNode, other, params.requireText(BASE_URL))
}

private fun withServers(params: ObjectNode, active: String, other: String): JsonNode =
    params.deepCopy().put(BASE_URL, active).put(STANDBY_URL, other)

/** The time that a cluster gets to make a server active. */
class FailoverWait(val interval: Duration = Duration.ofSeconds(2), val limit: Duration = Duration.ofSeconds(30))

/** No server did the request. During a failover this can be true for some seconds. */
internal fun isUnanswered(e: Throwable): Boolean =
    e is ServerUnavailableException || (e is IOException && e !is JsonProcessingException && isClosedConnection(e))

/** Runs one step of a request again on the other server when the first one cannot do it. */
internal fun <T> onActiveServer(params: JsonNode, step: (JsonNode) -> T): T =
    try {
        step(params)
    } catch (e: ServerUnavailableException) {
        if (!e.isFrom(params.requireText(BASE_URL))) throw e
        step(otherServer(params) ?: throw e)
    }

/** Sends the requests of a connection with two addresses to the server that is active. */
internal class StandbyFailover {
    private val activeIndexes = ConcurrentHashMap<List<String>, Int>()

    fun wrap(inner: RpcHandler) = RpcHandler { params ->
        val standbyUrl = params.optionalText(STANDBY_URL) ?: return@RpcHandler inner.handle(params)
        handle(inner, params as ObjectNode, listOf(params.requireText(BASE_URL), standbyUrl))
    }

    private fun handle(inner: RpcHandler, params: ObjectNode, urls: List<String>): JsonNode {
        // The local port of a tunnel can change, so the key has the real addresses.
        val servers = urls.map { realAuthority(params, URI.create(it)) }
        val first = activeIndexes[servers] ?: 0
        val second = 1 - first
        val failure = try {
            return inner.handle(withServers(params, urls[first], urls[second]))
        } catch (e: ServerUnavailableException) {
            if (!e.isFrom(urls[first])) throw e
            e
        }
        try {
            return inner.handle(withServers(params, urls[second], urls[first])).also { activeIndexes[servers] = second }
        } catch (e: ServerUnavailableException) {
            if (!e.isFrom(urls[second])) throw e
            throw RuntimeException(listOf(failure, e).joinToString(" ") { it.message.orEmpty().trimEnd('.') + "." })
        } catch (e: Exception) {
            if (isAnswer(e)) activeIndexes[servers] = second
            throw e
        }
    }

    /** A timeout, a lost connection or a stop does not show that the server is active. */
    private fun isAnswer(e: Exception): Boolean =
        e !is RpcException && causes(e).none { it is IOException || it is ServerUnavailableException }
}
