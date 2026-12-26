package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalName
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import org.apache.http.HttpHost
import org.apache.http.NoHttpResponseException
import org.apache.http.conn.HttpHostConnectException
import org.apache.http.conn.routing.HttpRoute
import org.apache.http.conn.routing.HttpRoutePlanner
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials
import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider
import software.amazon.awssdk.auth.credentials.DefaultCredentialsProvider
import software.amazon.awssdk.auth.credentials.ProfileCredentialsProvider
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.core.SdkRequest
import software.amazon.awssdk.core.exception.ApiCallTimeoutException
import software.amazon.awssdk.core.exception.SdkClientException
import software.amazon.awssdk.core.exception.SdkException
import software.amazon.awssdk.core.interceptor.Context
import software.amazon.awssdk.core.interceptor.ExecutionAttributes
import software.amazon.awssdk.core.interceptor.ExecutionInterceptor
import software.amazon.awssdk.http.apache.ApacheHttpClient
import software.amazon.awssdk.http.apache.ProxyConfiguration
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.regions.ServiceMetadata
import software.amazon.awssdk.thirdparty.jackson.core.JsonProcessingException
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.SocketException
import java.net.URI
import java.net.UnknownHostException
import java.time.Duration
import java.util.Optional
import javax.xml.stream.XMLStreamException

private const val HTTPS = "https"
private val ENDPOINT_SCHEMES = setOf("http", HTTPS)
private const val DATA_START_BYTES = 1024
/** The start of a JSON object or of an S3 list. */
private val DATA_START = Regex("^[\\s\uFEFF]*\\{|<(\\w+:)?ListBucketResult\\b")
private const val NO_CREDENTIALS = "Unable to load credentials"
private const val WRONG_REGION = "AuthorizationHeaderMalformed"

/** [address] is the endpoint of the connection, or the default endpoint of the service. */
internal class AwsAccess(
    val region: Region, val endpoint: URI?, val address: URI, val credentials: AwsCredentialsProvider, val proxy: URI?, val tunnelPort: Int?,
) {
    /** Gives null without a tunnel and a proxy, and then the service client uses its default HTTP client. */
    fun httpClient(): ApacheHttpClient.Builder? {
        if (tunnelPort == null && proxy == null) return null
        // The setting of the connection is complete, so the JVM properties and the environment must not change it.
        val configuration = ProxyConfiguration.builder().endpoint(proxy)
            .useSystemPropertyValues(false).useEnvironmentVariableValues(false).build()
        val client = ApacheHttpClient.builder().proxyConfiguration(configuration)
        return if (tunnelPort == null) client else client.httpRoutePlanner(tunnelRoute(tunnelPort))
    }
}

/** The SDK reads some web pages as an answer without data, and gives a parser error for the others. */
internal class WebPageCheck(private val address: URI, private val expectsData: (SdkRequest) -> Boolean = { true }) : ExecutionInterceptor {
    override fun modifyHttpResponseContent(context: Context.ModifyHttpResponse, attributes: ExecutionAttributes): Optional<InputStream> {
        val body = context.responseBody()
        if (!context.httpResponse().isSuccessful || !expectsData(context.request())) return body
        val type = context.httpResponse().firstMatchingHeader("Content-Type").orElse("")
        if (!type.startsWith("text/html", ignoreCase = true)) return body
        // Some AWS-compatible servers send data with this content type.
        val bytes = body.map { it.readAllBytes() }.orElse(ByteArray(0))
        if (!DATA_START.containsMatchIn(String(bytes.copyOf(minOf(bytes.size, DATA_START_BYTES))))) {
            throw RuntimeException(webPageMessage(urlWithoutSecrets(null, address)))
        }
        return Optional.of(bytes.inputStream())
    }
}

/** Connects to the local port of an SSH tunnel. The target keeps its name for the check of the TLS certificate. */
private fun tunnelRoute(port: Int) = HttpRoutePlanner { target, _, _ ->
    val local = HttpHost(InetAddress.getLoopbackAddress(), target.hostName, port, target.schemeName)
    HttpRoute(local, null, target.schemeName == HTTPS)
}

/**
 * Reads the region, the endpoint and the login of a connection, and gives a short message for a failure of [service].
 * [hostPrefix] is the name of the service in its AWS host names.
 */
internal fun <T> withAws(
    params: JsonNode, service: String, limit: Duration?, hostPrefix: String = service.lowercase(), action: (AwsAccess) -> T,
): T {
    val region = Region.of(params.requireText("region"))
    val endpoint = endpoint(params)
    val address = endpoint ?: defaultEndpoint(hostPrefix, region)
    val tunnelPort = params.get("tunnelPort")?.takeIf { it.isInt }?.asInt()
    val proxy = if (tunnelPort == null) httpProxy(params, address) else null
    val tunnelTarget = if (tunnelPort == null) null else address
    val access = AwsAccess(region, endpoint, address, credentials(params), proxy, tunnelPort)
    try {
        return action(access)
    } catch (e: SdkException) {
        throw RuntimeException(failureMessage(e, service, limit, address, proxy, tunnelTarget), e)
    } finally {
        // An AWS client does not close a provider that it did not create.
        (access.credentials as? AutoCloseable)?.close()
    }
}

internal fun endpoint(params: JsonNode): URI? {
    val text = params.optionalName("endpoint") ?: return null
    val uri = runCatching { URI(text) }.getOrNull()?.takeIf { it.scheme in ENDPOINT_SCHEMES && it.rawAuthority != null }
        ?: throw InvalidParamsException("The endpoint must be an http or https URL")
    if (uri.host == null) throw InvalidParamsException(refusedNameMessage(uri))
    return uri
}

internal fun defaultEndpoint(hostPrefix: String, region: Region): URI =
    URI("https://${ServiceMetadata.of(hostPrefix).endpointFor(region)}")

/** The address of the HTTP proxy that the connection uses for [target]. */
internal fun httpProxy(params: JsonNode, target: URI): URI? {
    val selector = proxySelector(params) ?: return null
    val address = selector.select(target).firstOrNull { it.type() == Proxy.Type.HTTP }?.address() as? InetSocketAddress
        ?: return null
    return URI("http", null, address.hostString, address.port, null, null, null)
}

private fun credentials(params: JsonNode): AwsCredentialsProvider {
    val accessKey = params.optionalName("username")
    val secretKey = params.optionalText("password")
    if (accessKey == null && secretKey == null) {
        return params.optionalName("profile")?.let(::profileCredentials)
            ?: DefaultCredentialsProvider.builder().build()
    }
    if (accessKey == null) throw InvalidParamsException("The access key ID is missing. Enter the two keys or no key.")
    if (secretKey == null) throw InvalidParamsException("The secret access key is missing. Enter the two keys or no key.")
    return StaticCredentialsProvider.create(AwsBasicCredentials.create(accessKey, secretKey))
}

private fun profileCredentials(name: String): AwsCredentialsProvider {
    val provider = ProfileCredentialsProvider.create(name)
    try {
        provider.resolveCredentials()
        return provider
    } catch (e: RuntimeException) {
        provider.close()
        throw RuntimeException(
            "The AWS profile \"$name\" has no usable credentials. Check its name, or sign in to it.", e)
    }
}

internal fun throughProxy(proxy: URI?): String = proxy?.let { " through the proxy ${it.authority}" }.orEmpty()

private fun failureMessage(
    e: SdkException, service: String, limit: Duration?, address: URI, proxy: URI?, tunnelTarget: URI?,
): String = when (e) {
    is AwsServiceException -> serviceMessage(e, service, proxy)
    is ApiCallTimeoutException -> "$service did not answer in ${limit?.seconds} s" +
        throughProxy(proxy)
    is SdkClientException -> clientMessage(e, service, address, proxy, tunnelTarget)
    else -> e.message ?: e.javaClass.simpleName
}

// The answer to a HEAD request has no body, so it has no error code.
private fun serviceMessage(e: AwsServiceException, service: String, proxy: URI?): String {
    if (e.statusCode() == HttpURLConnection.HTTP_PROXY_AUTH) return proxyLoginMessage(proxy?.authority)
    val details = e.awsErrorDetails()
    val code = details?.errorCode()?.takeIf { it.isNotBlank() }
    val message = details?.errorMessage()?.takeIf { it.isNotBlank() }
    if (code == WRONG_REGION && message != null) return "$code: ${message.removeSuffix(".")}. Check the region of the connection."
    if (code != null && message != null) return "$code: $message"
    if (e.statusCode() == HttpURLConnection.HTTP_FORBIDDEN) return "AccessDenied: The credentials do not give access"
    return listOfNotNull(code, "$service answered with HTTP ${e.statusCode()}").joinToString(": ")
}

private fun clientMessage(e: SdkClientException, service: String, address: URI, proxy: URI?, tunnelTarget: URI?): String {
    val message = e.message ?: e.javaClass.simpleName
    if (message.startsWith(NO_CREDENTIALS)) {
        return "No usable AWS credentials were found. Add an access key to the connection, " +
            "enter the name of an AWS profile, or sign in to your default AWS profile."
    }
    val causes = generateSequence<Throwable>(e) { it.cause }
    connectionMessage(causes, proxy, tunnelTarget)?.let { return it }
    certificateMessage(e, address.authority)?.let { return it }
    if (isPlainTextAnswer(e)) return plainEndpointMessage(address)
    if (causes.any { it is JsonProcessingException }) return invalidJsonMessage(urlWithoutSecrets(null, address))
    if (causes.any { it is XMLStreamException }) return invalidXmlMessage(urlWithoutSecrets(null, address))
    if (causes.any { it is NoHttpResponseException || it is SocketException || it.message == TLS_CONNECTION_CLOSED }) return closedConnectionMessage(address, proxy, tunnelTarget)
    val cause = causes.firstOrNull { it is IOException } ?: return message
    return "The $service request failed: ${cause.message ?: cause.javaClass.simpleName}"
}

private fun closedConnectionMessage(address: URI, proxy: URI?, tunnelTarget: URI?): String {
    val route = tunnelTarget?.let { "$it through the SSH tunnel" } ?: "${address.authority}${throughProxy(proxy)}"
    return "Cannot reach $route. The connection closed without an answer."
}

private fun connectionMessage(causes: Sequence<Throwable>, proxy: URI?, tunnelTarget: URI?): String? {
    // The Java message can have a reason after the host name.
    val unknownHost = causes.filterIsInstance<UnknownHostException>().firstOrNull()?.message?.substringBefore(':')
    if (unknownHost != null) return unknownHostMessage(unknownHost)
    if (causes.none { it is ConnectException }) return null
    if (tunnelTarget != null) return "Cannot connect to $tunnelTarget through the SSH tunnel"
    if (proxy != null) return "Cannot connect to the proxy ${proxy.authority}"
    return causes.filterIsInstance<HttpHostConnectException>().firstOrNull()?.let { "Cannot connect to ${it.host.toURI()}" }
}
