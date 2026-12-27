package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsServer
import dev.centraldata.sidecar.handlers.tlsMessage
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Path
import java.security.cert.CertificateExpiredException
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLHandshakeException
import kotlin.concurrent.thread

private const val CLIENT_HELLO_BYTES = 16 * 1024

/** A TLS record with an alert: its type, the version, the length, and the level "fatal". The code of the alert comes next. */
private const val FATAL_ALERT = "\u0015\u0003\u0003\u0000\u0002\u0002"
private const val HANDSHAKE_FAILURE = '\u0028'
private const val PROTOCOL_VERSION = '\u0046'
private const val CERTIFICATE_REQUIRED = '\u0074'

class TlsFailuresTest {
    @TempDir lateinit var dir: Path

    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val defaultContext = SSLContext.getDefault()
    private var server: HttpsServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
        SSLContext.setDefault(defaultContext)
    }

    private fun start(context: SSLContext): Int {
        val started = HttpsServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        started.httpsConfigurator = HttpsConfigurator(context)
        started.start()
        server = started
        return started.address.port
    }

    private fun failure(method: String, params: Map<String, Any>): String {
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)
        return mapper.valueToTree<JsonNode>(dispatcher.dispatch(mapper.writeValueAsString(request))).at("/error/message").asText()
    }

    private fun s3(address: String) =
        mapOf("endpoint" to "https://$address", "region" to "us-east-1", "bucket" to "b", "username" to "a", "password" to "b")

    private fun azure(address: String) =
        mapOf("endpoint" to "https://$address/acc", "username" to "acc", "password" to "a2V5", "container" to "c")

    /** Accepts connections and sends [answer] to each one. */
    private fun withServer(answer: String, check: (String) -> Unit) = ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { socket ->
        thread {
            while (runCatching { socket.accept().use { reply(it, answer) } }.isSuccess) continue
        }
        check("127.0.0.1:${socket.localPort}")
    }

    private fun reply(client: Socket, answer: String) {
        // Unread data makes the system reset the connection, and then the client does not get the answer.
        client.getInputStream().read(ByteArray(CLIENT_HELLO_BYTES))
        client.getOutputStream().write(answer.toByteArray())
        client.shutdownOutput()
        client.getInputStream().readAllBytes()
    }

    @Test
    fun `an https endpoint of a server without TLS names the mistake`() = withServer("HTTP/1.1 400 Bad Request\r\n\r\n") { address ->
        val expected = "$address does not use HTTPS. Use http:// in the endpoint."
        assertEquals(listOf(expected, expected), listOf(failure("s3.list", s3(address)), failure("azure.list", azure(address))))
    }

    @Test
    fun `a server that closes the TLS connection is not reachable`() = withServer("") { address ->
        val expected = "Cannot reach $address. The connection closed without an answer."
        assertEquals(listOf(expected, expected), listOf(failure("s3.list", s3(address)), failure("azure.list", azure(address))))
    }

    @Test
    fun `the alert of a TLS server gives a clear reason`() {
        val reasons = mapOf(
            CERTIFICATE_REQUIRED to "needs a client certificate, which this app does not support.",
            PROTOCOL_VERSION to "accepts only an old version of TLS. This app needs TLS 1.2 or later.",
            HANDSHAKE_FAILURE to "refused the TLS settings of this app. The server is possibly old, or it needs a client certificate.",
        )
        for ((alert, reason) in reasons) withServer(FATAL_ALERT + alert) { address ->
            assertEquals("$address $reason", failure("spark.version", mapOf("baseUrl" to "https://$address")))
            assertEquals("$address $reason", failure("s3.list", s3(address)))
            assertEquals("$address $reason", failure("azure.list", azure(address)))
        }
    }

    @Test
    fun `each client tells how to trust an unknown certificate`() {
        val address = "127.0.0.1:${start(serverTls(dir, "ip:127.0.0.1"))}"
        val failures = listOf(
            failure("spark.version", mapOf("baseUrl" to "https://$address")),
            failure("s3.list", s3(address)), failure("azure.list", azure(address)),
            failure("kafka.topics", mapOf("bootstrapServers" to address, "tls" to true)),
        )
        assertEquals(List(failures.size) {
            "This Mac does not trust the certificate of $address. If you know this server, add its certificate to Keychain Access, " +
                "set it to Always Trust for SSL, and start the app again."
        }, failures)
    }

    @Test
    fun `an expired certificate is named as the cause`() {
        val failure = SSLHandshakeException("PKIX path validation failed").apply { initCause(CertificateExpiredException("NotAfter")) }
        assertEquals("The certificate of rm1:8090 is expired or not valid yet. Renew it, or check the clock of this Mac.",
            tlsMessage(failure, "rm1:8090"))
    }

    @Test
    fun `a certificate for a different name is named as the cause`() {
        val context = serverTls(dir, "dns:other.test")
        SSLContext.setDefault(context)
        val port = start(context)
        // The tunnel gives this test its own HTTP client, which then takes the default context of the test.
        val params = mapOf("baseUrl" to "https://127.0.0.1:$port", "tunnelHosts" to mapOf("$port" to "history.test:8090"))
        assertEquals("The certificate of history.test:8090 is for a different host name. Use the name that the certificate has.",
            failure("spark.version", params))
    }
}
