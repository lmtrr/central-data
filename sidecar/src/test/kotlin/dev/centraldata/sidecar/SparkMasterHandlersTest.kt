package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList

private const val APP = "app-20261223050113-0000"
private const val DRIVER = "driver-20261223050113-0000"
private const val IDLE = """{"status":"ALIVE","workers":[],"activeapps":[],"activedrivers":[]}"""
private const val BUSY = """{"status":"ALIVE","workers":[],"activeapps":[{"id":"$APP"}],"activedrivers":[{"id":"$DRIVER"}]}"""

class SparkMasterHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val requests = CopyOnWriteArrayList<String>()
    private var page = BUSY
    private var pageStatus = 200
    private var pageAfterStop = IDLE
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            requests += "${exchange.requestMethod} ${exchange.requestURI}"
            if (exchange.requestMethod == "POST") {
                page = pageAfterStop
                // Nothing listens on this port, so a client that follows the redirect gets an error.
                exchange.responseHeaders.add("Location", "http://127.0.0.1:1/")
                exchange.sendResponseHeaders(302, -1)
                exchange.close()
                return@createContext
            }
            val text = page.toByteArray()
            exchange.sendResponseHeaders(pageStatus, text.size.toLong())
            exchange.use { it.responseBody.write(text) }
        }
        start()
    }

    @AfterEach
    fun stop() = server.stop(0)

    private fun call(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val params = mapOf("baseUrl" to "http://127.0.0.1:${server.address.port}", *extra)
        val line = mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params))
        return mapper.valueToTree(dispatcher.dispatch(line))
    }

    private fun error(answer: JsonNode): String = answer["error"]["message"].asText()

    @Test
    fun `the state has the active and the completed applications and drivers`() {
        page = """{"url":"spark://m:7077","status":"ALIVE","aliveworkers":1,"cores":2,"coresused":1,"memory":1024,"memoryused":512,
            "workers":[{"id":"w","host":"h","port":7,"webuiaddress":"http://h:8081","cores":2,"coresused":1,"memory":1024,
                "memoryused":512,"state":"ALIVE","lastheartbeat":9}],
            "activeapps":[{"id":"a1","starttime":5,"name":"Pi","cores":1,"user":"u","memoryperexecutor":512,"state":"RUNNING","duration":3}],
            "completedapps":[{"id":"a2","state":"KILLED"}],
            "activedrivers":[{"id":"d1","starttime":"1798002073004","state":"SUBMITTED","cores":1,"memory":512,"worker":"None","mainclass":"x.Pi"}],
            "completeddrivers":[{"id":"d2","starttime":"6","worker":"w"}]}"""
        val state = call("sparkMaster.state")["result"]
        assertEquals("""{"id":"w","host":"h","port":7,"webUiAddress":"http://h:8081","state":"ALIVE","cores":2,"coresUsed":1,""" +
            """"memoryMB":1024,"memoryUsedMB":512,"lastHeartbeat":9}""", state["workers"][0].toString())
        assertEquals("""{"id":"a1","active":true,"name":"Pi","user":"u","state":"RUNNING","cores":1,"memoryPerExecutorMB":512,""" +
            """"startTime":5,"duration":3}""", state["applications"][0].toString())
        assertEquals("""{"id":"d1","active":true,"mainClass":"x.Pi","state":"SUBMITTED","cores":1,"memoryMB":512,"worker":null,""" +
            """"startTime":1798002073004}""", state["drivers"][0].toString())
        assertEquals(listOf("a2", "d2"), listOf("applications", "drivers").map { state[it][1]["id"].asText() })
        assertEquals(listOf(false, false), listOf("applications", "drivers").map { state[it][1]["active"].asBoolean() })
        assertEquals("w", state["drivers"][1]["worker"].asText())
        assertEquals(listOf("spark://m:7077", "ALIVE", "1", "2", "1", "1024", "512"),
            listOf("url", "status", "aliveWorkers", "cores", "coresUsed", "memoryMB", "memoryUsedMB").map { state[it].asText() })
    }

    @Test
    fun `missing fields have no value`() {
        page = """{"workers":[{}],"activeapps":[{}],"activedrivers":[{}]}"""
        val state = call("sparkMaster.state")["result"]
        assertTrue(state["memoryMB"].isNull)
        assertTrue(state["applications"][0]["startTime"].isNull)
        assertTrue(state["drivers"][0]["startTime"].isNull)
    }

    @Test
    fun `the page of another server gives a clear message`() {
        val message = "This URL does not give the data of a Spark master. Use the URL of the master web UI, for example http://master:8080."
        page = "<html></html>"
        assertEquals(message, error(call("sparkMaster.state")))
        page = "{}"
        assertEquals(message, error(call("sparkMaster.state")))
        pageStatus = 302
        assertEquals(message, error(call("sparkMaster.state")))
    }

    @Test
    fun `the URL of a worker gives the URL of its master`() {
        page = """{"id":"worker-1","masterwebuiurl":"http://m:8080"}"""
        assertEquals("This URL is the web UI of a Spark worker. Use the URL of its master: http://m:8080", error(call("sparkMaster.state")))
    }

    @Test
    fun `a stop sends a POST, does not follow the redirect, and reads the state again`() {
        assertTrue(call("sparkMaster.application.kill", "appId" to APP).has("result"))
        assertTrue(call("sparkMaster.driver.kill", "driverId" to DRIVER).has("result"))
        assertEquals(listOf("POST /app/kill/?id=$APP&terminate=true", "GET /json/",
            "POST /driver/kill/?id=$DRIVER&terminate=true", "GET /json/"), requests)
    }

    @Test
    fun `an application that stays active after a stop is an error`() {
        pageAfterStop = BUSY
        val message = error(call("sparkMaster.application.kill", "appId" to APP))
        assertTrue(message.startsWith("$APP is still active.") && "spark.ui.killEnabled" in message, message)
    }

    @Test
    fun `the empty lists of a standby master do not show that a driver stopped`() {
        pageAfterStop = """{"status":"STANDBY","workers":[],"activedrivers":[]}"""
        assertEquals("The master cannot stop this now, because its status is STANDBY.",
            error(call("sparkMaster.driver.kill", "driverId" to DRIVER)))
    }

    @Test
    fun `a stop refuses an ID that changes the request`() {
        assertEquals("Invalid appId: app-1&x=2", error(call("sparkMaster.application.kill", "appId" to "app-1&x=2")))
        assertEquals("Invalid driverId: $APP", error(call("sparkMaster.driver.kill", "driverId" to APP)))
        assertEquals(0, requests.size)
    }
}
