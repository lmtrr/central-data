package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.net.InetSocketAddress
import java.nio.file.Path
import java.security.KeyStore
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

private const val KEY_PASSWORD = "changeit"

class TunnelTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val defaultContext = SSLContext.getDefault()
    private var server: HttpServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
        SSLContext.setDefault(defaultContext)
    }

    private fun tlsContextFor(host: String, dir: Path): SSLContext {
        val file = dir.resolve("server.p12")
        val keytool = Path.of(System.getProperty("java.home"), "bin", "keytool").toString()
        val process = ProcessBuilder(keytool, "-genkeypair", "-alias", "server", "-keyalg", "EC", "-dname", "CN=test",
            "-ext", "san=dns:$host", "-storetype", "PKCS12", "-keystore", file.toString(), "-storepass", KEY_PASSWORD)
            .redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().readText()
        check(process.waitFor() == 0) { output }
        val store = KeyStore.getInstance(file.toFile(), KEY_PASSWORD.toCharArray())
        val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
            .apply { init(store, KEY_PASSWORD.toCharArray()) }
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        return SSLContext.getInstance("TLS").apply { init(keys.keyManagers, trust.trustManagers, null) }
    }

    /** Answers with the Host header as the user of the only application. */
    private fun start(newServer: HttpServer): Int {
        newServer.createContext("/ws/v1/cluster/apps") { exchange ->
            val host = exchange.requestHeaders.getFirst("Host")
            val body = """{"apps":{"app":[{"id":"a","user":"$host"}]}}""".toByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        newServer.start()
        server = newServer
        return newServer.address.port
    }

    private fun applications(scheme: String, port: Int, tunnelHost: String): JsonNode {
        val params = mapOf("baseUrl" to "$scheme://127.0.0.1:$port", "tunnelHosts" to mapOf("$port" to tunnelHost))
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to "yarn.applications", "params" to params)
        return mapper.valueToTree(dispatcher.dispatch(mapper.writeValueAsString(request)))
    }

    @Test
    fun `an https server behind a tunnel is checked against its own name`(@TempDir dir: Path) {
        val context = tlsContextFor("resourcemanager.test", dir)
        SSLContext.setDefault(context)
        val port = start(HttpsServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            .apply { httpsConfigurator = HttpsConfigurator(context) })

        // This call comes first, because a later one can resume the TLS session that Java already checked.
        val refused = applications("https", port, "other.test:8090")
        assertTrue(refused.has("error"), refused.toString())

        val reply = applications("https", port, "resourcemanager.test:8090")
        assertEquals("resourcemanager.test:8090", reply.at("/result/0/user").asText(), reply.toString())
    }

    @Test
    fun `an http server behind a tunnel gets its own name in the Host header`() {
        val port = start(HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0))
        assertEquals("rm_1.test", applications("http", port, "rm_1.test").at("/result/0/user").asText())
    }
}
