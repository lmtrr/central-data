package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.optionalText
import java.net.URI
import java.net.http.HttpClient
import java.time.Duration
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLParameters

internal const val CONNECT_TIMEOUT_SECONDS = 10L
internal const val DEFAULT_TIMEOUT_SECONDS = 15L
internal const val UPLOAD_TIMEOUT_SECONDS = 3600L
private const val TUNNEL_HOST = "127.0.0.1"

private val clients = ClientCache<HttpClient>().also {
    // The JDK client refuses a Host header without this property. It reads the property one time.
    System.setProperty("jdk.httpclient.allowRestrictedHeaders", "host")
}

/** The real host and port of a server that the shell reaches through an SSH tunnel on a local port. */
internal fun tunneledAuthority(params: JsonNode?, uri: URI): String? =
    params?.get("tunnelHosts")?.takeIf { uri.host == TUNNEL_HOST }?.get(uri.port.toString())?.asText()

/** The [uri] with the real address of a server that is behind an SSH tunnel. */
internal fun realUrl(params: JsonNode?, uri: URI): String {
    val authority = tunneledAuthority(params, uri) ?: return "$uri"
    return "${uri.scheme}://$authority" + "$uri".substringAfter(uri.rawAuthority)
}

/** The host and the port of the proxy for a request to [uri], or null without a proxy. */
internal fun proxyAddress(params: JsonNode?, uri: URI): java.net.InetSocketAddress? =
    proxyFor(params, uri)?.select(uri).orEmpty().firstNotNullOfOrNull { it.address() as? java.net.InetSocketAddress }

internal fun usesProxy(params: JsonNode?, uri: URI): Boolean = proxyAddress(params, uri) != null

// The proxy cannot reach the local port of a tunnel.
private fun proxyFor(params: JsonNode?, uri: URI): java.net.ProxySelector? =
    if (tunneledAuthority(params, uri) == null) proxySelector(params) else null

internal fun timeoutSec(params: JsonNode?): Long =
    params?.get("timeoutSec")?.takeIf { it.isNumber }?.asLong()?.takeIf { it > 0 }
        ?: DEFAULT_TIMEOUT_SECONDS

internal fun proxySelector(params: JsonNode?): java.net.ProxySelector? {
    val proxy = params?.get("proxy") ?: return null
    return when (proxy.get("mode")?.takeIf { it.isTextual }?.asText()) {
        "system" -> java.net.ProxySelector.getDefault()
        "http" -> {
            val host = proxy.optionalText("host")
                ?: return null
            val port = proxy.get("port")?.takeIf { it.isNumber }?.asInt() ?: 8080
            java.net.ProxySelector.of(java.net.InetSocketAddress(host, port))
        }
        else -> null
    }
}

internal fun httpClientFor(params: JsonNode?, uri: URI, cookieKey: String? = null): HttpClient {
    val authority = tunneledAuthority(params, uri)
    val proxyKey = params?.get("proxy")?.toString() ?: "none"
    val key = "$proxyKey|${timeoutSec(params)}|${cookieKey.orEmpty()}|${authority.orEmpty()}"
    return clients.get(key) { old ->
        val builder = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(CONNECT_TIMEOUT_SECONDS))
        // Without an explicit selector the client uses the system proxy.
        builder.proxy(proxyFor(params, uri) ?: HttpClient.Builder.NO_PROXY)
        // HTTP/2 puts all requests on one connection. They fail together when it is lost, or when the server limits their number.
        // It also takes the host from the URL and not from the Host header, which a tunnel needs.
        // Over plain HTTP, a proxy can take the upgrade to HTTP/2 for a WebSocket and close the connection.
        builder.version(HttpClient.Version.HTTP_1_1)
        if (authority != null) builder.sslParameters(tlsParametersFor(authority))
        if (cookieKey != null) {
            builder.cookieHandler(old?.cookieHandler()?.orElse(null) ?: java.net.CookieManager())
        }
        builder.build()
    }
}

/** After a timeout, the connections of [client] are possibly lost. */
internal fun replaceClient(client: HttpClient) = clients.replace(client)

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
