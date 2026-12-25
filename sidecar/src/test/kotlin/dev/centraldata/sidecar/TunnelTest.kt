package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsServer
import dev.centraldata.sidecar.handlers.HttpGetHandler
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.net.InetSocketAddress
import java.net.URI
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
        System.clearProperty("javax.net.ssl.trustStore")
        System.clearProperty("javax.net.ssl.trustStorePassword")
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

    private fun objects(port: Int, host: String): JsonNode {
        val params = mapOf("bucket" to "b", "region" to "us-east-1", "endpoint" to "https://$host:9000", "tunnelPort" to port,
            "username" to "key", "password" to "secret")
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to "s3.list", "params" to params)
        return mapper.valueToTree(dispatcher.dispatch(mapper.writeValueAsString(request)))
    }

    @Test
    fun `an https S3 server behind a tunnel is checked against its own name`(@TempDir dir: Path) {
        val context = tlsContextFor("minio.invalid", dir)
        // The HTTP client of AWS reads these properties and not the default context.
        System.setProperty("javax.net.ssl.trustStore", dir.resolve("server.p12").toString())
        System.setProperty("javax.net.ssl.trustStorePassword", KEY_PASSWORD)
        val port = start(HttpsServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            httpsConfigurator = HttpsConfigurator(context)
            createContext("/b") { exchange ->
                val body = "<ListBucketResult><Contents><Key>a.txt</Key><Size>3</Size></Contents></ListBucketResult>".toByteArray()
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }
        })

        val refused = objects(port, "other.invalid").at("/error/message").asText()
        assertTrue(refused.contains("other.invalid") && refused.contains("certificate", ignoreCase = true), refused)

        val reply = objects(port, "minio.invalid")
        assertEquals("a.txt", reply.at("/result/objects/0/name").asText(), reply.toString())
    }

    @Test
    fun `only a server that is not behind a tunnel uses the proxy`() {
        val port = start(HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0))
        val proxied = mutableListOf<String>()
        val proxy = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                proxied += "${exchange.requestURI.authority}"
                val body = """{"apps":{"app":[{"id":"a","user":"proxy"}]}}""".toByteArray()
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }
            start()
        }
        try {
            val params = mapOf("tunnelHosts" to mapOf("$port" to "rm1:8088"),
                "proxy" to mapOf("mode" to "http", "host" to "127.0.0.1", "port" to proxy.address.port))
            fun user(baseUrl: String) = mapper.valueToTree<JsonNode>(dispatcher.dispatch(mapper.writeValueAsString(
                mapOf("jsonrpc" to "2.0", "id" to 1, "method" to "yarn.applications", "params" to params + ("baseUrl" to baseUrl)))))
                .at("/result/0/user").asText()
            assertEquals("rm1:8088", user("http://127.0.0.1:$port"))
            // A different host can have the same port as the tunnel.
            assertEquals("proxy", user("http://node.invalid:$port"))
            assertEquals(listOf("node.invalid:$port"), proxied)
            val tree = mapper.valueToTree<JsonNode>(params)
            assertEquals(listOf(false, true), listOf("127.0.0.1", "node.invalid").map {
                HttpGetHandler.usesProxy(tree, URI("http://$it:$port"))
            })
        } finally {
            proxy.stop(0)
        }
    }

    @Test
    fun `an http server behind a tunnel gets its own name in the Host header`() {
        val port = start(HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0))
        assertEquals("rm_1.test", applications("http", port, "rm_1.test").at("/result/0/user").asText())
    }
}
