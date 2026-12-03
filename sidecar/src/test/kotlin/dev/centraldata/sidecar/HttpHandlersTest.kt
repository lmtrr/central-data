package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress

class HttpHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private var server: HttpServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
    }

    private fun stub(path: String, body: String): String {
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        s.createContext(path) { exchange ->
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        s.start()
        server = s
        return "http://127.0.0.1:${s.address.port}"
    }

    private fun call(method: String, baseUrl: String): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
            """{"jsonrpc":"2.0","id":1,"method":"$method","params":{"baseUrl":"$baseUrl"}}""")))

    @Test
    fun `spark applications returns typed list`() {
        val base = stub("/api/v1/applications",
            """[{"id":"app-1","name":"job","attempts":[{"startTime":"2024-01-01T00:00:00.000GMT","completed":true}]}]""")
        val result = call("spark.applications", base).get("result")
        assertEquals("app-1", result[0].get("id").asText())
        assertEquals("job", result[0].get("name").asText())
        assertEquals(1, result[0].get("attempts").size())
        assertEquals(true, result[0].get("attempts")[0].get("completed").asBoolean())
    }

    @Test
    fun `yarn applications returns typed app list`() {
        val base = stub("/ws/v1/cluster/apps",
            """{"apps":{"app":[{"id":"application_1_1","user":"me","state":"RUNNING"}]}}""")
        val result = call("yarn.applications", base).get("result")
        assertEquals(1, result.size())
        assertEquals("application_1_1", result[0].get("id").asText())
        assertEquals("me", result[0].get("user").asText())
        assertEquals("RUNNING", result[0].get("state").asText())
    }

    @Test
    fun `yarn applications with null apps returns empty list`() {
        val base = stub("/ws/v1/cluster/apps", """{"apps":null}""")
        val result = call("yarn.applications", base).get("result")
        assertEquals(0, result.size())
    }
}
