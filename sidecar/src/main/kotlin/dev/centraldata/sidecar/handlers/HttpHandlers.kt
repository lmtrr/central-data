package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.module.kotlin.jacksonTypeRef
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.optionalText
import org.apache.commons.io.input.ProxyInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.util.Base64

// For example, a file with exported connections has no passwords.
internal const val MISSING_PASSWORD =
    "This connection has a user name but no password. Edit the connection and enter the password."
private const val BYTE_ORDER_MARK = '\uFEFF'
private const val MAX_REASON_LENGTH = 1000
private const val MAX_PLAIN_REASON_LENGTH = 300
private const val STACK_TRACE_LINE = "\tat "
private val HADOOP_CLASS = Regex("""^(?:org\.apache\.hadoop\.[\w.$]+: )+""")
private const val READ_METHOD = "GET"
private val PROXIED_YARN_APPLICATION = Regex("/proxy/(application_\\d+_\\d+)")
internal val REDIRECTS = 300..399
private val CHARSET_PARAMETER = Regex(";\\s*charset=\"?([^\\s;\"]+)", RegexOption.IGNORE_CASE)

abstract class HttpGetHandler(protected val mapper: ObjectMapper) : RpcHandler {
    /** The name of the field for the user of a Hadoop cluster without a login. */
    protected open val userField: String? = null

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
        if (uri.host == null) throw InvalidParamsException(refusedNameMessage(uri))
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
        val client = httpClientFor(params, request.uri(), cookieKey)
        val response = try {
            client.send(request, observed.withStallLimit())
        } catch (e: java.net.http.HttpTimeoutException) {
            replaceClient(client)
            // The client gives a copy of the exception without its type.
            val timeout = if (hasAnswer) StalledAnswerException(STALL_LIMIT) else e
            throw requestFailure(timeout, request.uri(), limitSec(request, params), params, request.method() == READ_METHOD)
        } catch (e: java.net.ConnectException) {
            throw requestFailure(e, request.uri(), limitSec(request, params), params)
        } catch (e: java.io.IOException) {
            wrongProtocolFailure(e, request.uri(), params)?.let { throw it }
            certificateMessage(e, realAuthority(params, request.uri()))?.let { throw RuntimeException(it, e) }
            proxyFailure(e, request.uri(), params)?.let { throw it }
            // After a change, the server possibly did the request, so only a read counts as not done.
            if (request.method() != READ_METHOD) throw openChangeFailure(e, request.uri(), params, hasAnswer)
            throw closedConnectionFailure(e, request.uri(), params, hasAnswer) ?: e
        }
        if (response.statusCode() != HttpURLConnection.HTTP_PROXY_AUTH) return response
        (response.body() as? java.io.InputStream)?.close()
        throw proxyLoginFailure(request.uri(), params)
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

    protected fun statusFailure(response: HttpResponse<*>, params: JsonNode?, reason: String? = null): HttpStatusException {
        val url = realUrl(params, response.uri())
        if (acceptsOnly("Negotiate", response)) return KerberosLoginException(url)
        val field = userField
        if (field != null && acceptsOnly("PseudoAuth", response)) return MissingUserException(url, field)
        return HttpStatusException(response.statusCode(), url, reason ?: redirectReason(response, params))
    }

    private fun acceptsOnly(scheme: String, response: HttpResponse<*>): Boolean {
        val logins = response.headers().allValues("WWW-Authenticate")
        return logins.isNotEmpty() && logins.all { it.startsWith(scheme, ignoreCase = true) }
    }

    private fun redirectReason(response: HttpResponse<*>, params: JsonNode?): String? {
        if (response.statusCode() !in REDIRECTS) return null
        val location = response.headers().firstValue("Location").orElse(null) ?: return null
        val address = runCatching { response.uri().resolve(location) }.getOrNull() ?: return null
        endedApplication(response.uri(), address)?.let {
            return "The YARN application $it does not run now. Its proxy address has data only while it runs."
        }
        // The query of a login page can have secrets.
        val target = urlWithoutSecrets(params, address)
        return "The server redirects this request to $target. Check the address of the connection. A proxy can also need a login."
    }

    /** The YARN proxy sends the user to a page of the application when the application does not run. */
    private fun endedApplication(request: URI, target: URI): String? {
        val id = PROXIED_YARN_APPLICATION.find(request.path)?.groupValues?.get(1) ?: return null
        val path = target.path.orEmpty()
        return id.takeIf { it in path && "/proxy/$it" !in path }
    }

    // Zeppelin puts the reason of a failure in "message", Hadoop in a RemoteException object, and Flink in a list. Spark sends only the text.
    protected fun failureReason(response: HttpResponse<ByteArray>): String? = failureReason(response.body(), response.headers())

    protected fun failureReason(body: ByteArray, headers: java.net.http.HttpHeaders): String? {
        val text = runCatching { decodeBody(body, headers) }.getOrNull() ?: return null
        val reply = runCatching { mapper.readTree(text) }.getOrNull()?.takeIf { it.isObject } ?: return plainReason(text, headers)
        return (reply.at("/RemoteException/message")?.asText(null)?.replace(HADOOP_CLASS, "")?.ifBlank { null }
            ?: reply.get("errors")?.let(::flinkErrorReason) ?: reply.get("message")?.asText(null))
            ?.lineSequence()?.takeWhile { !it.startsWith(STACK_TRACE_LINE) }?.joinToString("\n")
            ?.take(MAX_REASON_LENGTH)?.ifBlank { null }
    }

    private fun plainReason(text: String, headers: java.net.http.HttpHeaders): String? {
        if (!headers.firstValue("Content-Type").orElse("").startsWith("text/plain")) return null
        return text.trim().takeIf { it.isNotEmpty() && it.length <= MAX_PLAIN_REASON_LENGTH && '\n' !in it }
    }

    protected fun getText(baseUrl: String, path: String, credentials: BasicCredentials? = null,
                          params: JsonNode? = null): String =
        send("GET", baseUrl, path, credentials, params = params)

    protected fun sendJson(method: String, baseUrl: String, path: String,
                           credentials: BasicCredentials? = null, body: JsonNode? = null,
                           params: JsonNode? = null, cookieKey: String? = null): JsonNode =
        parseJson(send(method, baseUrl, path, credentials, body, params, cookieKey), params, URI.create(baseUrl.trimEnd('/') + path))

    protected fun basicCredentials(params: JsonNode?): BasicCredentials? {
        val username = params.optionalText("username")
        val password = params.optionalText("password")
        if (username == null && password == null) return null
        if (username == null) throw InvalidParamsException("A password needs a user name")
        if (password == null) throw InvalidParamsException(MISSING_PASSWORD)
        return BasicCredentials(username, password)
    }
}

internal fun decompressBody(bytes: ByteArray, headers: java.net.http.HttpHeaders): ByteArray {
    val encoding = headers.firstValue("Content-Encoding").orElse("").trim()
    if (!encoding.equals("gzip", ignoreCase = true)) return bytes
    return java.util.zip.GZIPInputStream(java.io.ByteArrayInputStream(bytes)).use { it.readBytes() }
}

internal fun decodeBody(bytes: ByteArray, headers: java.net.http.HttpHeaders): String {
    val charset = CHARSET_PARAMETER.find(headers.firstValue("Content-Type").orElse(""))?.groupValues?.get(1)
        ?.let { runCatching { java.nio.charset.Charset.forName(it) }.getOrNull() }
        ?: Charsets.UTF_8
    return String(decompressBody(bytes, headers), charset)
}

data class BasicCredentials(val username: String, val password: String) {
    fun header(): String =
        "Basic " + Base64.getEncoder().encodeToString("$username:$password".toByteArray(Charsets.UTF_8))
}
