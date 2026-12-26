package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.module.kotlin.jacksonTypeRef
import com.jetbrains.hadoop.monitoring.rest.resourcemanager.dao.AppsInfo
import com.jetbrains.spark.monitoring.data.ApplicationInfo
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import org.apache.commons.io.input.ProxyInputStream
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.util.Base64
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLParameters

open class HttpStatusException(val status: Int, val uri: String, val reason: String? = null) : RuntimeException(when {
    status == 401 -> "HTTP 401 from $uri: authentication failed"
    reason != null -> "$reason (HTTP $status)"
    else -> "HTTP $status from $uri"
})

class InvalidJsonException(message: String, cause: Throwable) : RuntimeException(message, cause)

/** The answer does not have the data that the server of this type gives. */
class UnreadableAnswerException(cause: Throwable? = null) : RuntimeException(
    "The server sent an answer that this app cannot read. Check the address and the type of the connection. " +
        "This version of the server is possibly not supported.", cause)

private const val BYTE_ORDER_MARK = '\uFEFF'
private const val PLAIN_TEXT_ANSWER = "Unrecognized SSL message, plaintext connection?"
private const val NOT_HTTP_ANSWER = "Invalid status line"
private const val MAX_REASON_LENGTH = 1000
private const val STACK_TRACE_LINE = "\tat "
private const val READ_METHOD = "GET"
internal val REDIRECTS = 300..399
private val CONNECTION_URL_PARAMS =
    listOf("baseUrl", "url", REGISTRY_URL, "masterUrl", "nodeManagerUrl", "jobHistoryUrl", LogSource.HISTORY.urlParam, "dataNodeUrl")
private val GATEWAY_FAILURES = 502..504
private val PROXY_TUNNEL_FAILURE = Regex("Tunnel failed, got: (\\d+)")
internal const val TLS_CONNECTION_CLOSED = "Remote host terminated the handshake"

abstract class HttpGetHandler(protected val mapper: ObjectMapper) : RpcHandler {
    protected val modelMapper: ObjectMapper = mapper.copy()
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
        .configure(DeserializationFeature.READ_UNKNOWN_ENUM_VALUES_AS_NULL, true)
        .registerModule(SimpleModule().addDeserializer(java.util.Date::class.java, LenientDateDeserializer()))

    protected fun get(baseUrl: String, path: String, credentials: BasicCredentials? = null,
                      params: JsonNode? = null): JsonNode =
        sendJson("GET", baseUrl, path, credentials, params = params)

    /** Gives a missing node for an empty text, because some changes have an answer without a body. */
    protected fun parseJson(text: String, params: JsonNode?, uri: URI): JsonNode = try {
        mapper.readTree(text)
    } catch (e: JsonProcessingException) {
        val url = urlWithoutSecrets(params, uri)
        val isWebPage = text.trimStart { it.isWhitespace() || it == BYTE_ORDER_MARK }.startsWith('<')
        val message = if (isWebPage) webPageMessage(url) else invalidJsonMessage(url)
        throw InvalidJsonException(message, e)
    }

    protected inline fun <reified T : Any> readModel(body: JsonNode): T = readModel(body, jacksonTypeRef<T>())

    protected fun <T : Any> readModel(body: JsonNode, type: TypeReference<T>): T {
        if (body.isMissingNode || body.isNull) throw UnreadableAnswerException()
        return try {
            modelMapper.readValue(body.traverse(), type)
        } catch (e: JsonProcessingException) {
            throw UnreadableAnswerException(e)
        }
    }

    protected fun request(method: String, url: String, credentials: BasicCredentials?,
                          body: JsonNode?, params: JsonNode?, upload: HttpRequest.BodyPublisher? = null,
                          acceptGzip: Boolean = true): HttpRequest {
        // The timeout of the JDK client includes the time to send the body.
        val limitSec = if (upload == null) timeoutSec(params) else maxOf(timeoutSec(params), UPLOAD_TIMEOUT_SECONDS)
        val uri = URI.create(url)
        val requestBuilder = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(limitSec))
        tunneledAuthority(params, uri)?.let { requestBuilder.header("Host", it) }
        if (acceptGzip) requestBuilder.header("Accept-Encoding", "gzip")
        if (upload != null) {
            requestBuilder.header("Content-Type", "application/octet-stream")
            requestBuilder.method(method, upload)
        } else if (body == null) {
            requestBuilder.method(method, HttpRequest.BodyPublishers.noBody())
        } else {
            requestBuilder.header("Content-Type", "application/json")
            requestBuilder.method(method, HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
        }
        if (credentials != null) requestBuilder.header("Authorization", credentials.header())
        return requestBuilder.build()
    }

    protected fun <T> exchange(request: HttpRequest, params: JsonNode?, cookieKey: String?,
                               handler: HttpResponse.BodyHandler<T>): HttpResponse<T> {
        var hasAnswer = false
        val observed = HttpResponse.BodyHandler { info ->
            hasAnswer = true
            handler.apply(info)
        }
        return try {
            httpClient(params, request.uri(), cookieKey).send(request, observed.withStallLimit())
        } catch (e: java.net.http.HttpTimeoutException) {
            // The client gives a copy of the exception without its type.
            val timeout = if (hasAnswer) StalledAnswerException(STALL_LIMIT) else e
            throw requestFailure(timeout, request.uri(), limitSec(request, params), params, request.method() == READ_METHOD)
        } catch (e: java.net.ConnectException) {
            throw requestFailure(e, request.uri(), limitSec(request, params), params)
        } catch (e: java.io.IOException) {
            wrongProtocolFailure(e, request.uri(), params)?.let { throw it }
            // After a change, the server possibly did the request, so only a read counts as not done.
            if (request.method() != READ_METHOD) throw openChangeFailure(e, request.uri(), params, hasAnswer)
            throw proxyFailure(e, request.uri(), params) ?: closedConnectionFailure(e, request.uri(), params, hasAnswer) ?: e
        }
    }

    private fun openChangeFailure(e: java.io.IOException, uri: URI, params: JsonNode?, hasAnswer: Boolean): java.io.IOException {
        if (!isClosedConnection(e)) return e
        return java.io.IOException("The connection to ${realRoute(params, uri)} closed ${answerEnd(hasAnswer)}. " +
            "The server possibly did the change. Refresh before you try again.", e)
    }

    /** The client gives a stream before the data arrives, so its reader gets the errors of the connection. */
    protected fun <T> readBody(response: HttpResponse<java.io.InputStream>, params: JsonNode?, read: (java.io.InputStream) -> T): T {
        val request = response.request()
        val body = object : ProxyInputStream(response.body()) {
            override fun handleIOException(e: java.io.IOException) {
                throw stallFailure(e, request, params) ?: closedConnectionFailure(e, request.uri(), params, hasAnswer = true) ?: e
            }
        }
        return body.use(read)
    }

    private fun stallFailure(e: java.io.IOException, request: HttpRequest, params: JsonNode?): RuntimeException? {
        val stall = causes(e).firstNotNullOfOrNull { it as? StalledAnswerException } ?: return null
        return requestFailure(stall, request.uri(), limitSec(request, params), params, request.method() == READ_METHOD)
    }

    private fun wrongProtocolFailure(e: java.io.IOException, uri: URI, params: JsonNode?): RuntimeException? {
        val authority = realAuthority(params, uri)
        if (causes(e).any { it is javax.net.ssl.SSLException && it.message == PLAIN_TEXT_ANSWER }) {
            val advice = if (isConnectionAddress(params, uri)) " Use http:// in the address of the connection." else ""
            return RuntimeException("$authority does not use HTTPS.$advice", e)
        }
        // With a proxy, the answer can come from the proxy.
        if (usesProxy(params, uri)) return null
        if (causes(e).none { it is java.net.ProtocolException && it.message.orEmpty().startsWith(NOT_HTTP_ANSWER) }) return null
        // A server with TLS can answer plain HTTP with a TLS alert.
        val advice = if (uri.scheme == "http") ", or use https:// in the address" else ""
        return RuntimeException("$authority did not answer with HTTP. Check the port of the connection$advice.", e)
    }

    /** A server can also name the address of a different server, for example of a DataNode. */
    private fun isConnectionAddress(params: JsonNode?, uri: URI): Boolean =
        CONNECTION_URL_PARAMS.mapNotNull { params.optionalText(it) }
            .any { runCatching { URI(it).rawAuthority }.getOrNull() == uri.rawAuthority }

    // The ssh program accepts the local connection, and closes it when it cannot reach the server.
    private fun closedConnectionFailure(e: java.io.IOException, uri: URI, params: JsonNode?, hasAnswer: Boolean): UnreachableServerException? {
        if (!isClosedConnection(e) || proxyTunnelStatus(e) != null) return null
        return UnreachableServerException(uri, closedConnectionMessage(uri, params, hasAnswer), e)
    }

    private fun proxyFailure(e: java.io.IOException, uri: URI, params: JsonNode?): UnreachableServerException? {
        if (!usesProxy(params, uri)) return null
        val status = proxyTunnelStatus(e)
        if (status !in GATEWAY_FAILURES) return null
        return UnreachableServerException(uri, "Cannot reach ${uri.authority} through the proxy (HTTP $status).", e)
    }

    /** The status of a proxy that did not open a connection to an HTTPS server. */
    private fun proxyTunnelStatus(e: java.io.IOException): Int? =
        causes(e).firstNotNullOfOrNull { PROXY_TUNNEL_FAILURE.find(it.message.orEmpty()) }?.groupValues?.get(1)?.toInt()

    /** A proxy that cannot reach the server answers for it. */
    protected fun isProxyFailure(status: Int, method: String, uri: URI, params: JsonNode?): Boolean =
        method == READ_METHOD && status in GATEWAY_FAILURES && usesProxy(params, uri)

    private fun limitSec(request: HttpRequest, params: JsonNode?): Long =
        request.timeout().map { it.seconds }.orElse(timeoutSec(params))

    protected fun send(method: String, baseUrl: String, path: String,
                       credentials: BasicCredentials? = null, body: JsonNode? = null,
                       params: JsonNode? = null, cookieKey: String? = null): String {
        val response = sendForBytes(method, baseUrl, path, credentials, body, params, cookieKey)
        return decodeBody(response.body(), response.headers())
    }

    protected fun getBytes(baseUrl: String, path: String, credentials: BasicCredentials? = null,
                           params: JsonNode? = null): ByteArray {
        val response = sendForBytes("GET", baseUrl, path, credentials, null, params, null)
        return decompressBody(response.body(), response.headers())
    }

    private fun sendForBytes(method: String, baseUrl: String, path: String, credentials: BasicCredentials?,
                             body: JsonNode?, params: JsonNode?, cookieKey: String?): HttpResponse<ByteArray> {
        val request = request(method, baseUrl.trimEnd('/') + path, credentials, body, params)
        val response = exchange(request, params, cookieKey, HttpResponse.BodyHandlers.ofByteArray())
        if (response.statusCode() !in 200..299) {
            throw statusFailure(response, params, failureReason(response))
        }
        return response
    }

    /** Reads the body as a stream. The part that `read` does not use is not kept in memory. */
    protected fun <T> readStream(baseUrl: String, path: String, credentials: BasicCredentials?, params: JsonNode?,
                                 read: (java.io.InputStream, java.net.http.HttpHeaders) -> T): T {
        val request = request("GET", baseUrl.trimEnd('/') + path, credentials, null, params, acceptGzip = false)
        val response = exchange(request, params, null, HttpResponse.BodyHandlers.ofInputStream())
        return readBody(response, params) { body ->
            if (response.statusCode() !in 200..299) {
                throw statusFailure(response, params, failureReason(body.readBytes(), response.headers()))
            }
            read(body, response.headers())
        }
    }

    protected fun statusFailure(response: HttpResponse<*>, params: JsonNode?, reason: String? = null) =
        HttpStatusException(response.statusCode(), realUrl(params, response.uri()), reason ?: redirectReason(response, params))

    private fun redirectReason(response: HttpResponse<*>, params: JsonNode?): String? {
        if (response.statusCode() !in REDIRECTS) return null
        val location = response.headers().firstValue("Location").orElse(null) ?: return null
        // The query of a login page can have secrets.
        val target = runCatching { urlWithoutSecrets(params, response.uri().resolve(location)) }.getOrNull() ?: return null
        return "The server redirects this request to $target. Check the address of the connection. A proxy can also need a login."
    }

    // Zeppelin puts the reason of a failure in "message", Hadoop in a RemoteException object, and Flink in a list.
    protected fun failureReason(response: HttpResponse<ByteArray>): String? = failureReason(response.body(), response.headers())

    private fun failureReason(body: ByteArray, headers: java.net.http.HttpHeaders): String? {
        val reply = runCatching { mapper.readTree(decodeBody(body, headers)) }.getOrNull()
        return (reply?.at("/RemoteException/message")?.asText(null)?.ifBlank { null }
            ?: reply?.get("errors")?.let(::flinkErrorReason) ?: reply?.get("message")?.asText(null))
            ?.lineSequence()?.takeWhile { !it.startsWith(STACK_TRACE_LINE) }?.joinToString("\n")
            ?.take(MAX_REASON_LENGTH)?.ifBlank { null }
    }

    protected fun getText(baseUrl: String, path: String, credentials: BasicCredentials? = null,
                          params: JsonNode? = null): String =
        send("GET", baseUrl, path, credentials, params = params)

    protected fun sendJson(method: String, baseUrl: String, path: String,
                           credentials: BasicCredentials? = null, body: JsonNode? = null,
                           params: JsonNode? = null, cookieKey: String? = null): JsonNode =
        parseJson(send(method, baseUrl, path, credentials, body, params, cookieKey), params, URI.create(baseUrl.trimEnd('/') + path))

    protected fun basicCredentials(params: JsonNode?): BasicCredentials? {
        val username = params?.get("username")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
        val password = params?.get("password")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
        if (username == null && password == null) return null
        if (username == null || password == null) {
            throw InvalidParamsException("username and password must be given together")
        }
        return BasicCredentials(username, password)
    }

    companion object {
        const val CONNECT_TIMEOUT_SECONDS = 10L
        const val DEFAULT_TIMEOUT_SECONDS = 15L
        const val UPLOAD_TIMEOUT_SECONDS = 3600L
        private const val TUNNEL_HOST = "127.0.0.1"
        private val clients = java.util.concurrent.ConcurrentHashMap<String, HttpClient>()

        init {
            // The JDK client refuses a Host header without this property. It reads the property one time.
            System.setProperty("jdk.httpclient.allowRestrictedHeaders", "host")
        }

        /** The real host and port of a server that the shell reaches through an SSH tunnel on a local port. */
        fun tunneledAuthority(params: JsonNode?, uri: URI): String? =
            params?.get("tunnelHosts")?.takeIf { uri.host == TUNNEL_HOST }?.get(uri.port.toString())?.asText()

        /** The [uri] with the real address of a server that is behind an SSH tunnel. */
        fun realUrl(params: JsonNode?, uri: URI): String {
            val authority = tunneledAuthority(params, uri) ?: return "$uri"
            return "${uri.scheme}://$authority" + "$uri".substringAfter(uri.rawAuthority)
        }

        internal fun usesProxy(params: JsonNode?, uri: URI): Boolean =
            proxyFor(params, uri)?.select(uri).orEmpty().any { it.type() != java.net.Proxy.Type.DIRECT }

        // The proxy cannot reach the local port of a tunnel.
        private fun proxyFor(params: JsonNode?, uri: URI): java.net.ProxySelector? =
            if (tunneledAuthority(params, uri) == null) proxySelector(params) else null

        fun timeoutSec(params: JsonNode?): Long =
            params?.get("timeoutSec")?.takeIf { it.isNumber }?.asLong()?.takeIf { it > 0 }
                ?: DEFAULT_TIMEOUT_SECONDS

        fun proxySelector(params: JsonNode?): java.net.ProxySelector? {
            val proxy = params?.get("proxy") ?: return null
            return when (proxy.get("mode")?.takeIf { it.isTextual }?.asText()) {
                "system" -> java.net.ProxySelector.getDefault()
                "http" -> {
                    val host = proxy.get("host")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
                        ?: return null
                    val port = proxy.get("port")?.takeIf { it.isNumber }?.asInt() ?: 8080
                    java.net.ProxySelector.of(java.net.InetSocketAddress(host, port))
                }
                else -> null
            }
        }

        fun httpClient(params: JsonNode?, uri: URI, cookieKey: String? = null): HttpClient {
            val authority = tunneledAuthority(params, uri)
            val proxyKey = params?.get("proxy")?.toString() ?: "none"
            // Over plain HTTP, the client asks for HTTP/2 with an upgrade. A proxy can take this for a WebSocket and close it.
            // HTTP/2 also takes the host from the URL and not from the Host header, which a tunnel needs.
            val isHttp1 = authority != null || uri.scheme == "http"
            val key = "$proxyKey|${timeoutSec(params)}|${cookieKey.orEmpty()}|${authority.orEmpty()}|$isHttp1"
            return clients.computeIfAbsent(key) {
                val builder = HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(CONNECT_TIMEOUT_SECONDS))
                // Without an explicit selector the client uses the system proxy.
                builder.proxy(proxyFor(params, uri) ?: HttpClient.Builder.NO_PROXY)
                if (isHttp1) builder.version(HttpClient.Version.HTTP_1_1)
                if (authority != null) builder.sslParameters(tlsParametersFor(authority))
                if (cookieKey != null) {
                    builder.cookieHandler(java.net.CookieManager())
                }
                builder.build()
            }
        }

        // Java compares the certificate with this name before it tries the host of the URL, which is 127.0.0.1.
        private fun tlsParametersFor(authority: String): SSLParameters {
            val parameters = SSLContext.getDefault().defaultSSLParameters
            val host = URI.create("//$authority").host ?: return parameters
            try {
                parameters.serverNames = listOf(SNIHostName(host))
            } catch (_: IllegalArgumentException) {
                // An IPv6 address is not a valid server name.
            }
            return parameters
        }
    }
}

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
    val url = HttpGetHandler.realUrl(params, uri)
    val tunneled = HttpGetHandler.tunneledAuthority(params, uri)
    return when (e) {
        is java.net.http.HttpConnectTimeoutException -> UnreachableServerException(uri, connectTimeoutMessage(uri, tunneled), e)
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
    val tunnel = if (HttpGetHandler.tunneledAuthority(params, uri) == null) "" else " through the SSH tunnel"
    return realAuthority(params, uri) + tunnel
}

private fun answerEnd(hasAnswer: Boolean): String = if (hasAnswer) "before the end of the answer" else "without an answer"

internal fun unknownHostMessage(host: String): String =
    "Cannot find the host $host. Check the name and the network, for example the VPN."

private fun connectFailureMessage(e: java.io.IOException, uri: URI, params: JsonNode?): String {
    val isTunneled = HttpGetHandler.tunneledAuthority(params, uri) != null
    if (isTunneled && isResetDuringConnect(e)) return closedConnectionMessage(uri, params, hasAnswer = false)
    val isUnknownHost = causes(e).any { it is java.nio.channels.UnresolvedAddressException }
    // With a proxy, the unknown host is the proxy.
    if (isUnknownHost && !HttpGetHandler.usesProxy(params, uri)) {
        return unknownHostMessage(uri.host)
    }
    // The JDK ConnectException has no message.
    return "Cannot connect to ${HttpGetHandler.realUrl(params, uri)}"
}

// Linux can report the reset before the connection is open. A refused connection has only a ConnectException.
private fun isResetDuringConnect(e: java.io.IOException): Boolean =
    causes(e).any { it is java.net.SocketException && it !is java.net.ConnectException }

// A connect timeout means that no host answered. A firewall is the usual cause.
private fun connectTimeoutMessage(uri: URI, tunneled: String?): String {
    val limit = "${HttpGetHandler.CONNECT_TIMEOUT_SECONDS} s"
    if (tunneled != null) return "Cannot reach $tunneled through the SSH tunnel. The server did not answer in $limit."
    return "Cannot reach ${uri.authority}. The host did not answer in $limit. " +
        "If a firewall blocks this port, enable tunneling or use the proxy address of the service."
}

internal fun decompressBody(bytes: ByteArray, headers: java.net.http.HttpHeaders): ByteArray {
    val encoding = headers.firstValue("Content-Encoding").orElse("").trim()
    if (!encoding.equals("gzip", ignoreCase = true)) return bytes
    return java.util.zip.GZIPInputStream(java.io.ByteArrayInputStream(bytes)).use { it.readBytes() }
}

internal fun decodeBody(bytes: ByteArray, headers: java.net.http.HttpHeaders): String {
    val charset = headers.firstValue("Content-Type").orElse("")
        .substringAfter("charset=", "")
        .substringBefore(';').trim()
        .takeIf { it.isNotEmpty() }
        ?.let { runCatching { java.nio.charset.Charset.forName(it) }.getOrNull() }
        ?: Charsets.UTF_8
    return String(decompressBody(bytes, headers), charset)
}

data class BasicCredentials(val username: String, val password: String) {
    fun header(): String =
        "Basic " + Base64.getEncoder().encodeToString("$username:$password".toByteArray(Charsets.UTF_8))
}

private val SPARK_DATE_FORMAT = java.time.format.DateTimeFormatter
    .ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'GMT'")
    .withZone(java.time.ZoneOffset.UTC)

private fun sparkDate(params: JsonNode, key: String): String? =
    params.get(key)?.takeIf { it.isNumber || it.isTextual }?.asLong()
        ?.let { SPARK_DATE_FORMAT.format(java.time.Instant.ofEpochMilli(it)) }

class SparkApplicationsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val baseUrl = params.requireText("baseUrl")
        val body = get(baseUrl, "/api/v1/applications" + applicationsQuery(params), basicCredentials(params), params)
        return mapper.valueToTree(readModel<List<ApplicationInfo>>(body).map { it.withKnownTimes() })
    }

    private fun applicationsQuery(params: JsonNode): String {
        val query = mutableListOf<String>()
        listOf("minDate", "maxDate", "minEndDate", "maxEndDate").forEach { key ->
            sparkDate(params, key)?.let { query.add("$key=" + java.net.URLEncoder.encode(it, Charsets.UTF_8)) }
        }
        params.get("status")?.takeIf { it.isTextual }?.asText()
            ?.takeIf { it == "running" || it == "completed" }
            ?.let { query.add("status=$it") }
        params.get("limit")?.takeIf { it.isNumber || it.isTextual }?.asText()
            ?.let { query.add("limit=$it") }
        if (query.isEmpty()) return ""
        return "?" + query.joinToString("&")
    }
}

private val YARN_STATES = Regex("[A-Z_]+(,[A-Z_]+)*")

class YarnApplicationsHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val states = params?.get("states")?.takeIf { it.isTextual }?.asText()?.takeIf { YARN_STATES.matches(it) }
        // The app does not show the resource requests. On a busy cluster they are most of the answer.
        val query = "?deSelects=resourceRequests" + states?.let { "&states=$it" }.orEmpty()
        val body = cluster(params, "/apps$query")
        val apps = body.get("apps")
        if (apps == null || apps.isNull) return mapper.createArrayNode()
        val appsInfo = readModel<AppsInfo>(apps)
        return mapper.valueToTree(appsInfo.app)
    }
}
