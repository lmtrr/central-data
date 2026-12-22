package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList

private const val JOB = "0123456789abcdef0123456789abcdef"

class FlinkHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val requests = CopyOnWriteArrayList<String>()
    private var answers = mapOf<String, String>()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            requests += "${exchange.requestMethod} ${exchange.requestURI}"
            val answer = answers[exchange.requestURI.path]
            val text = (answer ?: """{"errors":["Checkpointing is not enabled for this job ($JOB)."]}""").toByteArray()
            exchange.sendResponseHeaders(if (answer == null) 404 else 200, text.size.toLong())
            exchange.use { it.responseBody.write(text) }
        }
        start()
    }

    @AfterEach
    fun stop() = server.stop(0)

    private fun call(method: String, jobId: String = JOB): JsonNode {
        val params = mapOf("baseUrl" to "http://127.0.0.1:${server.address.port}", "jobId" to jobId)
        val line = mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params))
        return mapper.valueToTree(dispatcher.dispatch(line))
    }

    @Test
    fun `a running job has no end time`() {
        answers = mapOf("/jobs/overview" to """{"jobs":[{"jid":"$JOB","name":"Orders","state":"RUNNING",
            "start-time":10,"end-time":-1,"duration":5,"tasks":{"running":2,"total":3}}]}""")
        val job = call("flink.jobs")["result"][0]
        assertTrue(job["endTime"].isNull)
        assertEquals(listOf(10, 2, 3), listOf("startTime", "runningTasks", "totalTasks").map { job[it].asInt() })
    }

    @Test
    fun `a metric that is not complete has no value`() {
        answers = mapOf("/jobs/$JOB" to """{"vertices":[{"id":"v","metrics":{"read-records":0,"read-records-complete":false,
            "write-records":0,"write-records-complete":true}}]}""")
        val vertex = call("flink.job.vertices")["result"][0]
        assertTrue(vertex["recordsIn"].isNull)
        assertEquals(0, vertex["recordsOut"].asInt())
    }

    @Test
    fun `the exceptions come from the history, or from the root exception of an old server`() {
        val path = "/jobs/$JOB/exceptions"
        answers = mapOf(path to """{"root-exception":"old","exceptionHistory":{"entries":[
            {"exceptionName":"a.B","stacktrace":"a.B: x","timestamp":7,"taskName":"Sink"}]}}""")
        assertEquals("""[{"name":"a.B","time":7,"task":"Sink","stackTrace":"a.B: x"}]""", call("flink.job.exceptions")["result"].toString())
        answers = mapOf(path to """{"root-exception":"a.B: y\n\tat C","timestamp":8}""")
        assertEquals("a.B", call("flink.job.exceptions")["result"][0]["name"].asText())
        answers = mapOf(path to """{"root-exception":null,"exceptionHistory":{"entries":[]}}""")
        assertEquals(0, call("flink.job.exceptions")["result"].size())
    }

    @Test
    fun `a job without checkpoints is not an error, but a job that does not exist is`() {
        answers = mapOf("/jobs/$JOB" to "{}")
        assertFalse(call("flink.job.checkpoints")["result"]["enabled"].asBoolean())
        answers = emptyMap()
        assertTrue(call("flink.job.checkpoints")["error"]["message"].asText().contains("404"))
    }

    @Test
    fun `a cancel uses PATCH and refuses a job ID that changes the path`() {
        answers = mapOf("/jobs/$JOB" to "{}")
        assertTrue(call("flink.job.cancel").has("result"))
        assertEquals("PATCH /jobs/$JOB?mode=cancel", requests.last())
        assertTrue(call("flink.job.cancel", "../jars").has("error"))
        assertEquals(1, requests.size)
    }
}
