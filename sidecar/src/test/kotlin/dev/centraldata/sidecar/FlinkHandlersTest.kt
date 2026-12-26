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
private const val REQUEST = "fedcba9876543210fedcba9876543210"

class FlinkHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val requests = CopyOnWriteArrayList<String>()
    private val bodies = CopyOnWriteArrayList<String>()
    private var answers = mapOf<String, String>()
    private var nextAnswers: Map<String, String>? = null
    private var refusedMethods = mapOf<String, Int>()
    // Without a text, the server closes the connection.
    private var failure: String? = """{"errors":["Checkpointing is not enabled for this job ($JOB)."]}"""
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            requests += "${exchange.requestMethod} ${exchange.requestURI}"
            bodies += exchange.requestBody.readBytes().decodeToString()
            refusedMethods[exchange.requestMethod]?.let { status ->
                exchange.sendResponseHeaders(status, -1)
                return@createContext exchange.close()
            }
            val answer = answers[exchange.requestURI.path]
            nextAnswers?.let { answers = it }
            val text = (answer ?: failure)?.toByteArray() ?: return@createContext exchange.close()
            exchange.sendResponseHeaders(if (answer == null) 404 else 200, text.size.toLong())
            exchange.use { it.responseBody.write(text) }
        }
        start()
    }

    @AfterEach
    fun stop() = server.stop(0)

    private fun call(method: String, jobId: String = JOB, extra: Map<String, Any> = emptyMap()): JsonNode {
        val params = mapOf("baseUrl" to "http://127.0.0.1:${server.address.port}", "jobId" to jobId) + extra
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
    fun `the first metrics of a running job come from a second request, because the first one starts their collection`() {
        fun vertices(status: String, complete: Boolean) = """{"vertices":[{"id":"v","status":"$status",
            "metrics":{"read-records":${if (complete) 7 else 0},"read-records-complete":$complete}}]}"""
        fun recordsIn(status: String): JsonNode {
            answers = mapOf("/jobs/$JOB" to vertices(status, complete = false))
            nextAnswers = mapOf("/jobs/$JOB" to vertices(status, complete = true))
            return call("flink.job.vertices")["result"][0]["recordsIn"]
        }
        assertEquals(7, recordsIn("RUNNING").asInt())
        assertTrue(recordsIn("FINISHED").isNull)
    }

    @Test
    fun `the first vertices stay when the second request for their metrics fails`() {
        for ((secondAnswers, secondFailure) in listOf(emptyMap<String, String>() to "{}", emptyMap<String, String>() to null,
            mapOf("/jobs/$JOB" to "<html>") to "{}")) {
            nextAnswers = secondAnswers
            failure = secondFailure
            answers = mapOf("/jobs/$JOB" to """{"vertices":[{"id":"v","status":"RUNNING","metrics":{"read-records-complete":false}}]}""")
            val answer = call("flink.job.vertices")
            assertEquals("v", answer.at("/result/0/id").asText(), answer.toString())
        }
    }

    @Test
    fun `a running vertex has the load of its busiest subtask, and a source has no busy time`() {
        fun metrics(busy: String) =
            """[{"id":"busyTimeMsPerSecond","max":$busy},{"id":"backPressuredTimeMsPerSecond","max":291.4}]"""
        answers = mapOf(
            "/jobs/$JOB" to """{"vertices":[{"id":"source","status":"RUNNING"},{"id":"sink","status":"RUNNING"},
                {"id":"new","status":"RUNNING"},{"id":"gone","status":"RUNNING"},{"id":"done","status":"FINISHED"}]}""",
            "/jobs/$JOB/vertices/source/subtasks/metrics" to metrics("\"NaN\""),
            "/jobs/$JOB/vertices/sink/subtasks/metrics" to metrics("996.0"),
            "/jobs/$JOB/vertices/new/subtasks/metrics" to "[]",
        )
        val vertices = call("flink.job.vertices")["result"]
        assertEquals(listOf("null", "100", "null", "null", "null"), vertices.map { it["busyPercent"].toString() })
        assertEquals(listOf("29", "29", "null", "null", "null"), vertices.map { it["backpressurePercent"].toString() })
        assertFalse(requests.any { "/done/" in it })
    }

    @Test
    fun `the vertices stay when the answer for their load is not readable`() {
        for (load in listOf("<html>", "null")) {
            answers = mapOf("/jobs/$JOB" to """{"vertices":[{"id":"v","status":"RUNNING"}]}""",
                "/jobs/$JOB/vertices/v/subtasks/metrics" to load)
            val answer = call("flink.job.vertices")
            assertEquals("v", answer.at("/result/0/id").asText(), answer.toString())
        }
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

    @Test
    fun `a cancel through the proxy of YARN, which refuses PATCH, uses GET`() {
        refusedMethods = mapOf("PATCH" to 501)
        answers = mapOf("/jobs/$JOB/yarn-cancel" to "{}")
        assertTrue(call("flink.job.cancel").has("result"))
        assertEquals("GET /jobs/$JOB/yarn-cancel", requests.last())
    }

    @Test
    fun `a savepoint through the proxy of YARN, which refuses POST, tells which address to use`() {
        refusedMethods = mapOf("POST" to 405)
        val message = call("flink.job.savepoint")["error"]["message"].asText()
        assertEquals("The proxy in front of Flink refuses savepoints, as the YARN proxy does. " +
            "Use the direct address of the JobManager. (HTTP 405)", message)
    }

    @Test
    fun `a savepoint and a stop with a savepoint use their own path and field names`() {
        val answer = """{"request-id":"$REQUEST"}"""
        answers = mapOf("/jobs/$JOB/savepoints" to answer, "/jobs/$JOB/stop" to answer)
        val folder = "targetDirectory" to "s3://b/sp"
        val savepoint = call("flink.job.savepoint", extra = mapOf("stop" to false, folder))
        assertEquals(REQUEST, savepoint["result"]["requestId"].asText())
        call("flink.job.savepoint", extra = mapOf("stop" to true, folder))
        assertEquals(listOf("POST /jobs/$JOB/savepoints", "POST /jobs/$JOB/stop"), requests)
        assertEquals(listOf("""{"cancel-job":false,"target-directory":"s3://b/sp"}""",
            """{"drain":false,"targetDirectory":"s3://b/sp"}"""), bodies)
    }

    @Test
    fun `a savepoint without a folder sends no target directory`() {
        answers = mapOf("/jobs/$JOB/stop" to """{"request-id":"$REQUEST"}""")
        call("flink.job.savepoint", extra = mapOf("stop" to true))
        assertEquals("""{"drain":false}""", bodies.last())
    }

    @Test
    fun `an answer without a request ID is an error`() {
        answers = mapOf("/jobs/$JOB/savepoints" to "{}")
        assertEquals("Flink gave no request ID for the savepoint", call("flink.job.savepoint")["error"]["message"].asText())
    }

    @Test
    fun `the savepoint methods refuse an ID that changes the path`() {
        assertTrue(call("flink.job.savepoint", "../jars").has("error"))
        assertTrue(call("flink.job.savepoint.status", extra = mapOf("requestId" to "../x")).has("error"))
        assertEquals(0, requests.size)
    }

    private fun savepointStatus(answer: String): String {
        answers = mapOf("/jobs/$JOB/savepoints/$REQUEST" to answer)
        return call("flink.job.savepoint.status", extra = mapOf("requestId" to REQUEST))["result"].toString()
    }

    @Test
    fun `the status shows if the savepoint is complete, and its location`() {
        assertEquals("""{"completed":false,"location":null,"failure":null}""",
            savepointStatus("""{"status":{"id":"IN_PROGRESS"},"operation":null}"""))
        assertEquals("""{"completed":true,"location":"s3://b/sp-1","failure":null}""",
            savepointStatus("""{"status":{"id":"COMPLETED"},"operation":{"location":"s3://b/sp-1"}}"""))
    }

    @Test
    fun `the failure is the last cause, or the first line, or the class`() {
        fun failure(cause: String) = mapper.readTree(
            savepointStatus("""{"status":{"id":"COMPLETED"},"operation":{"failure-cause":$cause}}"""))["failure"].asText()
        assertEquals("a.Root: disk full", failure(
            """{"class":"a.B","stack-trace":"a.B: x\n\tat C\nCaused by: a.Mid: y\n\tat D\nCaused by: a.Root: disk full\n\tat E"}"""))
        assertEquals("a.B: x", failure("""{"class":"a.B","stack-trace":"a.B: x\n\tat C"}"""))
        assertEquals("a.B", failure("""{"class":"a.B"}"""))
    }

    @Test
    fun `a log gives its last bytes, an earlier part, and the new lines, and never a part of a character`() {
        val log = "first é\nsecond\n"
        answers = mapOf("/taskmanagers/host:1-a/logs" to """{"logs":[{"name":"tm 1.log","size":${log.toByteArray().size}}]}""",
            "/taskmanagers/host:1-a/logs/tm 1.log" to log)
        fun read(vararg range: Pair<String, Any>) =
            call("flink.log", extra = mapOf("taskManagerId" to "host:1-a", "file" to "tm 1.log", *range))["result"]
        assertEquals("""{"start":8,"end":16,"total":16,"text":"\nsecond\n"}""", read("byteLength" to 9).toString())
        assertEquals("""{"start":0,"end":6,"total":16,"text":"first "}""", read("byteLength" to 7, "offset" to 0).toString())
        val before = requests.size
        assertEquals("""{"start":16,"end":16,"total":16,"text":""}""", read("byteLength" to 9, "offset" to 16).toString())
        assertEquals(1, requests.size - before)
    }

    @Test
    fun `the log files of the job manager need no task manager`() {
        answers = mapOf("/jobmanager/logs" to """{"logs":[{"name":"jm.log","size":5,"mtime":1},{"name":"old.log","size":6}]}""")
        assertEquals("""[{"name":"jm.log","size":5,"modifiedAt":1},{"name":"old.log","size":6,"modifiedAt":null}]""", call("flink.log.files")["result"].toString())
    }

    @Test
    fun `an old Flink without a list of log files says which version has it`() {
        failure = """{"errors":["Unable to load requested file /jobmanager/logs."]}"""
        val message = call("flink.log.files")["error"]["message"].asText()
        assertEquals("This server has no list of its log files. This needs Flink 1.11 or later.", message)
    }

    @Test
    fun `an internal error of Flink shows the cause from the server`() {
        answers = mapOf("/jobmanager/logs" to """{"logs":[]}""")
        failure = """{"errors":["Internal server error.","<Exception on server side:\na.B: failed\n\tat C\nCaused by: d.E: no file\n\tat F\n\nEnd of exception on server side>"]}"""
        val message = call("flink.log", extra = mapOf("file" to "x.log"))["error"]["message"].asText()
        assertTrue(message.startsWith("d.E: no file"), message)
    }

    @Test
    fun `an error of Flink has no name of a Flink class`() {
        failure = """{"errors":["org.apache.flink.runtime.rest.handler.RestHandlerException: Job could not be found."]}"""
        val message = call("flink.job.cancel")["error"]["message"].asText()
        assertTrue(message.startsWith("Job could not be found."), message)
        val cause = """{"class":"x","stack-trace":"org.apache.flink.runtime.checkpoint.CheckpointException: The job stopped.\n\tat C"}"""
        val status = savepointStatus("""{"status":{"id":"COMPLETED"},"operation":{"failure-cause":$cause}}""")
        assertEquals("The job stopped.", mapper.readTree(status)["failure"].asText())
    }

    @Test
    fun `an error of Flink with more than one Flink class shows only the text`() {
        failure = """{"errors":["org.apache.flink.util.SerializedThrowable: org.apache.flink.runtime.checkpoint.CheckpointException: msg"]}"""
        val message = call("flink.job.cancel")["error"]["message"].asText()
        assertTrue(message.startsWith("msg"), message)
    }

    @Test
    fun `a savepoint without a folder tells that the cluster has no default folder`() {
        // A stop has the first name, and a savepoint has the second name.
        for (property in listOf("targetDirectory", "target-directory")) {
            failure = """{"errors":["org.apache.flink.runtime.rest.handler.RestHandlerException: Config key [execution.checkpointing.savepoint-dir] is not set. Property [$property] must be provided."]}"""
            val message = call("flink.job.savepoint", extra = mapOf("jobId" to JOB))["error"]["message"].asText()
            assertTrue(message.startsWith("The cluster has no default folder for savepoints. Enter a folder."), message)
        }
    }

    @Test
    fun `a checkpoint that Flink keeps only for itself has no path`() {
        answers = mapOf("/jobs/$JOB/checkpoints" to """{"counts":{},"history":[
            {"id":1,"external_path":"<checkpoint-not-externally-addressable>"},{"id":2,"external_path":"s3://b/chk-2"}]}""")
        val history = call("flink.job.checkpoints", extra = mapOf("jobId" to JOB))["result"]["history"]
        assertEquals(listOf(null, "s3://b/chk-2"), history.map { it["path"].textValue() })
    }
}
