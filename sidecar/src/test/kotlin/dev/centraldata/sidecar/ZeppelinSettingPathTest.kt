package dev.centraldata.sidecar

import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress

class ZeppelinSettingPathTest {
    private val mapper = sidecarMapper()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val requests = mutableListOf<String>()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/api") { exchange ->
            requests.add("${exchange.requestMethod} ${exchange.requestURI.rawPath}")
            exchange.sendResponseHeaders(200, 0)
            exchange.responseBody.use { it.write("""{"status":"OK","body":{}}""".toByteArray()) }
        }
        start()
    }

    @AfterEach
    fun stop() = server.stop(0)

    @Test
    fun `an ID can have the characters that a user can give to a name`() {
        send("zeppelin.interpreter.restart", mapOf("settingId" to "my sh/é"))
        send("zeppelin.interpreter.setting.update", mapOf("settingId" to "my sh/é", "setting" to emptyMap<String, Any>()))
        send("zeppelin.interpreter.setting.delete", mapOf("settingId" to "my sh/é"))
        send("zeppelin.repository.delete", mapOf("repositoryId" to "my repo?"))
        assertEquals(
            listOf(
                "PUT /api/interpreter/setting/restart/my%20sh%2F%C3%A9",
                "PUT /api/interpreter/setting/my%20sh%2F%C3%A9",
                "DELETE /api/interpreter/setting/my%20sh%2F%C3%A9",
                "DELETE /api/interpreter/repository/my%20repo%3F",
            ),
            requests,
        )
    }

    private fun send(method: String, params: Map<String, Any>) {
        val address = mapOf("url" to "http://127.0.0.1:${server.address.port}")
        val request = mapOf("id" to 1, "method" to method, "params" to address + params)
        assertEquals(null, dispatcher.dispatch(mapper.writeValueAsString(request)).error)
    }
}
