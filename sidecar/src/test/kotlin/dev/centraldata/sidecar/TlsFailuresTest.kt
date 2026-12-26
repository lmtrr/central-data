package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsServer
import dev.centraldata.sidecar.handlers.certificateMessage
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
            certificateMessage(failure, "rm1:8090"))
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
