package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

private const val REQUEST_BYTES = 16 * 1024
private const val HISTORY = "history.test:18080"
private val SCHEMES = listOf("http", "https")

class ProxyFailuresTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val socket = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    private val proxy = "127.0.0.1:${socket.localPort}"

    @AfterEach
    fun stop() = socket.close()

    /** The proxy sends [answer] for each request, also for a request to open a tunnel. */
    private fun answerWith(answer: String) {
        thread {
            while (runCatching { socket.accept().use { reply(it, answer) } }.isSuccess) continue
        }
    }

    private fun reply(client: Socket, answer: String) {
        client.getInputStream().read(ByteArray(REQUEST_BYTES))
        client.getOutputStream().write(answer.toByteArray())
        client.shutdownOutput()
        client.getInputStream().readAllBytes()
    }

    private fun failure(method: String, params: Map<String, Any>, proxy: String = this.proxy): String {
        val (host, port) = proxy.split(':')
        val all = params + mapOf("proxy" to mapOf("mode" to "http", "host" to host, "port" to port.toInt()))
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to all)
        return mapper.valueToTree<JsonNode>(dispatcher.dispatch(mapper.writeValueAsString(request))).at("/error/message").asText()
    }

    private fun sparkFailures(proxy: String = this.proxy) =
        SCHEMES.map { failure("spark.version", mapOf("baseUrl" to "$it://$HISTORY"), proxy) }

    private fun azureFailure(scheme: String) = failure("azure.list",
        mapOf("endpoint" to "$scheme://acc.test", "container" to "c", "username" to "acc", "password" to "a2V5"))

    @Test
    fun `a proxy that needs a login is named as the cause`() {
        answerWith("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"p\"\r\nContent-Length: 0\r\n\r\n")
        val s3 = mapOf("endpoint" to "http://minio.test:9000", "region" to "us-east-1", "bucket" to "b", "username" to "a", "password" to "b")
        val failures = sparkFailures() + failure("s3.list", s3) + azureFailure("http")
        assertEquals(List(failures.size) { "The proxy $proxy needs a login, which this app does not support. (HTTP 407)" }, failures)
    }

    @Test
    fun `a proxy that refuses a tunnel is named as the cause`() {
        answerWith("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
        assertEquals("The proxy $proxy refused the connection to $HISTORY (HTTP 403).", sparkFailures().last())
        assertEquals("The proxy $proxy refused the connection to acc.test (HTTP 403).", azureFailure("https"))
        val change = failure("hdfs.delete", mapOf("baseUrl" to "https://nn1.test:9871", "path" to "/a"))
        assertEquals("The proxy $proxy refused the connection to nn1.test:9871 (HTTP 403).", change)
    }

    @Test
    fun `a proxy that does not run is named as the cause`() {
        socket.close()
        assertEquals(List(SCHEMES.size) { "Cannot connect to the proxy $proxy" }, sparkFailures())
    }

    @Test
    fun `a proxy with an unknown name is named as the cause`() {
        assertEquals(List(SCHEMES.size) { "Cannot find the host proxy.invalid. Check the name and the network, for example the VPN." },
            sparkFailures("proxy.invalid:3128"))
    }

    @Test
    fun `a proxy that does not run gives one message for a connection with two addresses`() {
        socket.close()
        val servers = mapOf("baseUrl" to "http://rm1.test:8088", "standbyUrl" to "http://rm2.test:8088")
        assertEquals("Cannot connect to the proxy $proxy.", failure("yarn.version", servers))
    }

    @Test
    fun `a server that is not a proxy is named as the cause`() {
        answerWith("SSH-2.0-OpenSSH_9.0\r\n")
        assertEquals("The proxy $proxy gave no HTTP answer. Check the address and the port of the proxy.",
            failure("spark.version", mapOf("baseUrl" to "http://$HISTORY")))
    }
}
