package dev.centraldata.sidecar.handlers

import com.azure.core.http.HttpClient
import com.azure.core.http.HttpHeaderName
import com.azure.core.http.HttpMethod
import com.azure.core.http.HttpPipelineCallContext
import com.azure.core.http.HttpProtocolVersion
import com.azure.core.http.HttpResponse
import com.azure.core.http.jdk.httpclient.JdkHttpClientBuilder
import com.azure.core.http.policy.HttpPipelineSyncPolicy
import com.azure.core.util.Configuration
import com.azure.storage.blob.BlobClient
import com.azure.storage.blob.BlobContainerClient
import com.azure.storage.blob.BlobContainerClientBuilder
import com.azure.storage.blob.BlobServiceVersion
import com.azure.storage.blob.implementation.models.BlobStorageError
import com.azure.storage.blob.models.BlobErrorCode
import com.azure.storage.blob.models.BlobStorageException
import com.azure.storage.common.StorageSharedKeyCredential
import com.azure.storage.common.policy.RequestRetryOptions
import com.azure.storage.common.policy.RetryPolicyType
import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcException
import dev.centraldata.sidecar.optionalName
import java.io.IOException
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.URI
import java.net.URLDecoder
import java.net.http.HttpTimeoutException
import java.nio.channels.UnresolvedAddressException
import java.time.Duration
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

private const val SAS_SIGNATURE = "sig="
private const val HIDDEN = "***"
// The Base64 text of an account key can also contain "sig=".
private val SAS_PARAMETER = Regex("(^|[?&])$SAS_SIGNATURE")
private val SAS_SIGNATURE_VALUE = Regex("(?i)\\bsig=[^&\\s\"'<>]+")
private val BASE64_KEY = Regex("[A-Za-z0-9+/]+={0,2}")

// Azurite and the national clouds do not know the newest versions.
internal val AZURE_SERVICE_VERSION = BlobServiceVersion.V2021_12_02

// A person waits for the answer.
private val SHORT_RETRY = RequestRetryOptions(RetryPolicyType.EXPONENTIAL, 3, null, Duration.ofMillis(200), Duration.ofSeconds(2), null)

private const val LONG_TRIES = 5
private val MAX_LONG_RETRY_DELAY = Duration.ofSeconds(30)
internal val LONG_RETRY_DELAY: Duration = Duration.ofSeconds(1)

/** The total of the waits between the tries of [longRetry], which are 1, 3, 7 and 15 times the delay. */
internal val LONG_RETRY_WAITS: Duration = LONG_RETRY_DELAY.multipliedBy(26)

/** For a transfer or a folder delete, which must not stop when the server is busy for some seconds. */
internal fun longRetry(delay: Duration) =
    RequestRetryOptions(RetryPolicyType.EXPONENTIAL, LONG_TRIES, null, delay, MAX_LONG_RETRY_DELAY, null)

private val COPY_ID = HttpHeaderName.fromString("x-ms-copy-id")
private const val AZURE_HEADER_PREFIX = "x-ms-"
private const val NO_ANSWER = "HTTP/1.1 header parser received no bytes"
private val DEFAULT_ANSWER_TIME = Duration.ofSeconds(60)
private const val DEFAULT_HOST = "blob.core.windows.net"
private val DEFAULT_PORTS = mapOf("http" to 80, "https" to 443)

/** A failure of a request to Azure. The message has no secret. */
internal class AzureException(message: String, val code: BlobErrorCode?, val status: Int?, cause: Throwable) :
    RuntimeException(message, cause)

internal class AzureLogin(params: JsonNode) {
    val account: String = required(params, "username", "storage account")
    private val secret: String = required(params, "password", "account key or the SAS token")

    /** The query of a shared access signature, or null when the login has the account key. */
    val sas: String? = secret.takeIf { SAS_PARAMETER.containsMatchIn(it) }?.substringAfter('?', secret)

    val key: StorageSharedKeyCredential?
        get() {
            if (sas != null) return null
            // The SDK decodes the key only for the first request, and its message then has no reason.
            if (!isBase64(secret)) throw InvalidParamsException("The account key is not valid. Enter an account key or a SAS token.")
            return StorageSharedKeyCredential(account, secret)
        }

    fun hideSecret(text: String): String {
        val signature = sas?.split("&")?.firstOrNull { it.startsWith(SAS_SIGNATURE) }?.removePrefix(SAS_SIGNATURE)
        val decoded = signature?.let { runCatching { URLDecoder.decode(it, Charsets.UTF_8) }.getOrNull() }
        return listOfNotNull(sas, signature, decoded, secret).filter { it.isNotEmpty() }
            .fold(text) { shown, value -> shown.replace(value, HIDDEN) }
            .replace(SAS_SIGNATURE_VALUE, SAS_SIGNATURE + HIDDEN)
    }

    private fun isBase64(text: String): Boolean =
        BASE64_KEY.matches(text) && runCatching { Base64.getDecoder().decode(text) }.isSuccess
}

private fun required(params: JsonNode, name: String, label: String): String =
    params.optionalName(name) ?: throw InvalidParamsException("The $label is missing. Add it to the connection.")

/** The answer of a server that is not Azure, for example of a proxy. The SDK does not try again after this failure. */
private class ForeignAnswerException(status: Int) : RuntimeException("HTTP $status")

/**
 * Keeps facts that the SDK does not give: the ID of the last copy that the server started, the number of requests, and
 * the status of the last answer if it is not from Azure.
 */
internal class RequestLog : HttpPipelineSyncPolicy() {
    @Volatile var copyId: String? = null
        private set
    @Volatile var foreignStatus: Int? = null
        private set
    private val sent = AtomicInteger()
    val count: Int get() = sent.get()

    // The SDK calls this for each try.
    override fun beforeSendingRequest(context: HttpPipelineCallContext) {
        sent.incrementAndGet()
        foreignStatus = null
    }

    override fun afterReceivedResponse(context: HttpPipelineCallContext, response: HttpResponse): HttpResponse {
        if (context.httpRequest.httpMethod == HttpMethod.PUT && response.statusCode == HttpURLConnection.HTTP_ACCEPTED) {
            copyId = response.getHeaderValue(COPY_ID)
        }
        checkSender(response)
        return response
    }

    private fun checkSender(response: HttpResponse) {
        val status = response.statusCode
        val isFromAzure = response.headers.any { it.name.startsWith(AZURE_HEADER_PREFIX, ignoreCase = true) }
        foreignStatus = status.takeUnless { isFromAzure }
        // A gateway can have a failure for a short time. The SDK tries again after HTTP 500 and 503.
        if (isFromAzure || status >= HttpURLConnection.HTTP_INTERNAL_ERROR) return
        response.close()
        throw ForeignAnswerException(status)
    }
}

/** One connection to a container. [limit] is the time for one call with its retries, and null means no limit. */
internal class AzureAccess(
    private val container: BlobContainerClient,
    val login: AzureLogin,
    private val endpoint: URI,
    private val proxy: URI?,
    private val limit: Duration?,
    private val log: RequestLog,
) {
    /** The ID of the last copy that this connection started. */
    val startedCopyId: String? get() = log.copyId

    /** The number of requests of this connection. Each retry is one more request. */
    val requestCount: Int get() = log.count

    fun blob(key: String): BlobClient = container.getBlobClient(key)

    fun <T> call(limit: Duration? = this.limit, action: (BlobContainerClient) -> T): T {
        if (limit == null) return withShortMessage(action)
        return withDeadline(limit, "Azure did not answer in ${limit.seconds} s${throughProxy(proxy)}") { withShortMessage(action) }
    }

    private fun <T> withShortMessage(action: (BlobContainerClient) -> T): T = try {
        action(container)
    } catch (e: RpcException) {
        throw e
    } catch (e: Exception) {
        val causes = generateSequence<Throwable>(e) { it.cause }
        val refusal = causes.filterIsInstance<BlobStorageException>().firstOrNull()
        val message = log.foreignStatus?.let(::foreignAnswerMessage)
            ?: refusal?.let(::serviceMessage)
            ?: clientMessage(e, causes)
        throw AzureException(login.hideSecret(message), refusal?.errorCode, refusal?.statusCode, e)
    }

    private fun foreignAnswerMessage(status: Int): String {
        if (status == HttpURLConnection.HTTP_PROXY_AUTH) return proxyLoginMessage(proxy?.authority)
        return "${endpoint.authority} answered with HTTP $status, but it is not Azure Blob Storage. " +
            "Check the endpoint. A proxy or a login page can also give this answer."
    }

    private fun clientMessage(e: Exception, causes: Sequence<Throwable>): String {
        proxy?.let { proxyMessage(e, endpoint.authority, it.authority) }?.let { return it }
        certificateMessage(e, endpoint.authority)?.let { return it }
        if (isPlainTextAnswer(e)) return plainEndpointMessage(endpoint)
        val cause = causes.firstOrNull { it is IOException } ?: return "The Azure request failed: ${e.message ?: e.javaClass.simpleName}"
        return when {
            causes.any { it is HttpTimeoutException } -> "Azure did not answer in time${throughProxy(proxy)}"
            causes.any { it is UnresolvedAddressException } -> unknownHostMessage((proxy ?: endpoint).host)
            // The JDK ConnectException can have no message.
            causes.any { it is ConnectException } -> "Cannot connect to ${endpoint.authority}${throughProxy(proxy)}"
            causes.any { it.message == NO_ANSWER || it.message == TLS_CONNECTION_CLOSED || it is SocketException } ->
                "Cannot reach ${endpoint.authority}${throughProxy(proxy)}. The connection closed without an answer."
            else -> "The Azure request failed: ${cause.message ?: cause.javaClass.simpleName}"
        }
    }
}

private val CODE_MESSAGES = mapOf(
    BlobErrorCode.AUTHENTICATION_FAILED to "The server refused the login. Check the storage account and the account key, or make a new SAS token.",
    BlobErrorCode.SNAPSHOTS_PRESENT to "The object has snapshots, and the app does not delete them. Delete the snapshots first.",
)

// The answer to a HEAD request has only the code.
private val MISSING_MESSAGES = mapOf(
    BlobErrorCode.BLOB_NOT_FOUND to "The specified blob does not exist.",
    BlobErrorCode.CONTAINER_NOT_FOUND to "The specified container does not exist.",
)

private fun serviceMessage(e: BlobStorageException): String {
    val code = e.errorCode?.takeIf { it.toString().isNotBlank() }
    // The next lines of the message have only the request ID and the time.
    val message = CODE_MESSAGES[code]
        ?: (e.value as? BlobStorageError)?.message?.lineSequence()?.firstOrNull()?.takeIf { it.isNotBlank() }
        ?: MISSING_MESSAGES[code]
        ?: "The login does not give access".takeIf { e.statusCode == HttpURLConnection.HTTP_FORBIDDEN }
        ?: "Azure answered with HTTP ${e.statusCode}"
    return listOfNotNull(code, message).joinToString(": ")
}

/** Reads the container and the login of a connection. Each request must go through [AzureAccess.call]. */
internal fun <T> withAzure(params: JsonNode, limit: Duration?, retry: RequestRetryOptions = SHORT_RETRY, action: (AzureAccess) -> T): T {
    val container = required(params, "container", "container")
    val login = AzureLogin(params)
    val endpoint = azureEndpoint(params, login.account)
    val log = RequestLog()
    val builder = BlobContainerClientBuilder()
        .endpoint(endpoint.toString()).containerName(container)
        .serviceVersion(AZURE_SERVICE_VERSION)
        // The setting of the connection is complete, so the environment must not change it.
        .configuration(Configuration.NONE)
        .httpClient(httpClient(params))
        .retryOptions(retry)
        .addPolicy(log)
    login.key?.let { builder.credential(it) }
    login.sas?.let { builder.sasToken(it) }
    return action(AzureAccess(builder.buildClient(), login, endpoint, httpProxy(params, endpoint), limit, log))
}

private val httpClients = ConcurrentHashMap<String, HttpClient>()

private fun httpClient(params: JsonNode): HttpClient {
    val answerTime = maxOf(metadataLimit(params), DEFAULT_ANSWER_TIME)
    return httpClients.computeIfAbsent("${params.get("proxy")}|$answerTime") {
        // Without an explicit selector the client uses the system proxy.
        val proxy = proxySelector(params) ?: java.net.http.HttpClient.Builder.NO_PROXY
        JdkHttpClientBuilder(java.net.http.HttpClient.newBuilder().proxy(proxy))
            .configuration(Configuration.NONE)
            .maximumHttpVersion(HttpProtocolVersion.HTTP_1_1)
            .connectionTimeout(Duration.ofSeconds(CONNECT_TIMEOUT_SECONDS))
            .responseTimeout(answerTime)
            .build()
    }
}

/**
 * The SDK takes the account from the path only when the URL has a port. Without a port, it takes the first part of the
 * path as the container.
 */
private fun azureEndpoint(params: JsonNode, account: String): URI {
    val uri = endpoint(params) ?: return URI("https://$account.$DEFAULT_HOST")
    if (uri.rawQuery != null || uri.rawUserInfo != null) {
        throw InvalidParamsException("The endpoint must not contain a login. Enter the SAS token as the password.")
    }
    val path = uri.path.orEmpty().trim('/')
    val port = uri.port.takeIf { it != -1 && it != DEFAULT_PORTS[uri.scheme] }
    if (path.isEmpty() && port == null) return URI("${uri.scheme}://${uri.host}")
    if (path.isEmpty()) throw InvalidParamsException("An endpoint with a port must end with /$account")
    if (path != account || uri.host.startsWith("$account.")) {
        throw InvalidParamsException("The endpoint must not contain the container or a different path")
    }
    return URI("${uri.scheme}://${uri.host}:${port ?: DEFAULT_PORTS[uri.scheme]}/$account")
}
