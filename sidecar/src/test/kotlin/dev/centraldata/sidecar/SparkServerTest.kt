package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import java.net.InetSocketAddress
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

private const val STAGE_PAGE = """<div id="dag-viz-metadata"><div class="stage-metadata" stage-id="7" skipped="false">
    <div class="dot-file">digraph G { }</div></div></div>"""

class SparkServerTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val pages = mutableMapOf<String, String>()
    private var statusOfOthers = 404
    /** The history server redirects the first request for an application to the same address, and then it has loaded the data. */
    private var isLoaded = true
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            val page = pages[exchange.requestURI.path].takeIf { isLoaded }
            isLoaded = true
            if (page == null) exchange.responseHeaders.add("Location", "/jobs/")
            exchange.sendResponseHeaders(if (page == null) statusOfOthers else 200, 0)
            exchange.use { it.responseBody.write(page.orEmpty().toByteArray()) }
        }
        start()
    }

    @AfterEach
    fun stop() = server.stop(0)

    private fun call(method: String): JsonNode {
        val params = mapOf("baseUrl" to "http://127.0.0.1:${server.address.port}", "appId" to "app-1",
            "jobId" to "3", "stageId" to "7", "stageAttemptId" to "0")
        val line = mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params))
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(line)))
    }

    // The UI of a running application redirects each unknown path to its list of jobs.
    @Test
    fun `the graph comes from the history server and from the UI of a running application`() {
        statusOfOthers = 302
        for (application in listOf("/history/app-1", "")) {
            pages.clear()
            pages["$application/jobs/job/"] = STAGE_PAGE
            pages["$application/stages/stage/"] = STAGE_PAGE
            for (method in listOf("spark.dag.job", "spark.dag.stage")) {
                val answer = call(method)
                assertEquals("digraph G { }", answer.at("/result/stages/0/dot").asText(), "$answer")
            }
        }
    }

    @Test
    fun `the graph of an application behind the YARN proxy, which follows the redirect to the list of jobs`() {
        for (page in listOf("jobs/job/", "stages/stage/")) {
            pages["/history/app-1/$page"] = "<title>Spark Jobs</title>"
            pages["/$page"] = STAGE_PAGE
        }
        for (method in listOf("spark.dag.job", "spark.dag.stage")) {
            val answer = call(method)
            assertEquals("digraph G { }", answer.at("/result/stages/0/dot").asText(), "$answer")
        }
    }

    @Test
    fun `the graph also comes from a history server that must load the application first`() {
        statusOfOthers = 302
        pages["/history/app-1/jobs/job/"] = STAGE_PAGE
        isLoaded = false
        val answer = call("spark.dag.job")
        assertEquals("digraph G { }", answer.at("/result/stages/0/dot").asText(), "$answer")
    }

    @Test
    fun `a page of the history server without a graph gives a clear message`() {
        pages["/history/app-1/jobs/job/"] = "<title>Details for Job 3</title>"
        val message = call("spark.dag.job").at("/error/message").asText()
        assertTrue(message.startsWith("The page of the Spark server has no graph."), message)
    }

    @Test
    fun `a job keeps the description that tells its query`() {
        pages["/api/v1/applications/app-1/jobs"] =
            """[{"jobId":1,"name":"start at A.java:1","description":"orders\nbatch = 4"},{"jobId":0,"name":"count"}]"""
        assertEquals(listOf("orders\nbatch = 4", ""), call("spark.jobs")["result"].map { it["description"].asText() })
    }

    @Test
    fun `a stage without a completed task has no summary`() {
        val answer = call("spark.stage.summary")
        assertTrue(answer.path("result").isNull, "$answer")
        statusOfOthers = 500
        assertTrue(call("spark.stage.summary").hasNonNull("error"))
    }
}
