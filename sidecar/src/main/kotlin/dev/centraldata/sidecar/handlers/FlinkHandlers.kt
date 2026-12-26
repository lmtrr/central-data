package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.io.IOException
import java.net.HttpURLConnection
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.math.roundToInt

private val FLINK_ID = Regex("[0-9a-f]{32}")
private const val MAX_EXCEPTIONS = 20
// Flink usually needs less than 200 ms.
private const val METRICS_WAIT_MS = 300L
private const val BUSY_TIME = "busyTimeMsPerSecond"
private const val BACKPRESSURED_TIME = "backPressuredTimeMsPerSecond"
private const val MS_PER_SECOND_IN_ONE_PERCENT = 10
private const val METRIC_THREADS = 8
private val REFUSED_METHOD = setOf(HttpURLConnection.HTTP_BAD_METHOD, HttpURLConnection.HTTP_NOT_IMPLEMENTED)
// Flink before 1.11 looks for a file with this path, because it does not know the request.
private const val NO_LOG_LIST = "Unable to load requested file"
internal fun registerFlink(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, read: FlinkHandler.(JsonNode?) -> Any) =
        dispatcher.register(method, FlinkHandler(mapper, read))

    register("flink.overview") { params -> flinkOverview(get(params, "/overview")) }
    register("flink.jobs") { params -> get(params, "/jobs/overview").path("jobs").map(::flinkJob) }
    register("flink.job.vertices") { params -> vertices(params) }
    register("flink.job.exceptions") { params ->
        flinkExceptions(get(params, "${jobPath(params)}/exceptions?maxExceptions=$MAX_EXCEPTIONS"))
    }
    register("flink.job.checkpoints") { params -> checkpoints(params) }
    register("flink.job.cancel") { params -> cancel(params) }
    register("flink.job.savepoint") { params -> startSavepoint(params) }
    register("flink.job.savepoint.status") { params -> savepointStatus(get(params, savepointPath(params))) }
    register("flink.taskmanagers") { params -> get(params, "/taskmanagers").path("taskmanagers").map(::flinkTaskManager) }
    register("flink.log.files") { params -> logFiles(params) }
    register("flink.log") { params -> log(params) }
}

data class FlinkLogFile(val name: String, val size: Long, val modifiedAt: Long?)

/** Reads the REST API of a JobManager. */
internal class FlinkHandler(mapper: ObjectMapper, private val read: FlinkHandler.(JsonNode?) -> Any) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode = mapper.valueToTree(read(params))

    fun get(params: JsonNode?, path: String): JsonNode = get(params.requireText("baseUrl"), path, basicCredentials(params), params)

    fun jobPath(params: JsonNode?): String {
        val jobId = params.requireText("jobId")
        if (!FLINK_ID.matches(jobId)) throw InvalidParamsException("Invalid job ID: $jobId")
        return "/jobs/$jobId"
    }

    /** Flink collects metrics only after a request for them, so the first answer often has none. */
    fun vertices(params: JsonNode?): List<FlinkVertex> {
        fun read() = get(params, jobPath(params)).path("vertices")
        val first = read()
        if (first.none(::waitsForMetrics)) return withLoads(params, first)
        Thread.sleep(METRICS_WAIT_MS)
        return withLoads(params, optional(::read) ?: first)
    }

    private fun withLoads(params: JsonNode?, vertices: JsonNode): List<FlinkVertex> {
        val running = vertices.filter { it.text("status") == FLINK_RUNNING }.map { it.path("id").asText() }
        if (running.isEmpty()) return vertices.map { flinkVertex(it, null) }
        val loads = Executors.newFixedThreadPool(minOf(running.size, METRIC_THREADS)).use { pool ->
            pool.invokeAll(running.map { id -> Callable { id to load(params, id) } }).associate { it.get() }
        }
        return vertices.map { flinkVertex(it, loads[it.path("id").asText()]) }
    }

    private fun load(params: JsonNode?, vertexId: String): VertexLoad? {
        val path = "${jobPath(params)}/vertices/${encodeUrlPart(vertexId)}/subtasks/metrics?get=$BUSY_TIME,$BACKPRESSURED_TIME&agg=max"
        val metrics = optional { get(params, path) } ?: return null
        // Flink gives the text "NaN" for the busy time of a source.
        fun percent(name: String) = metrics.find { it.text("id") == name }?.path("max")?.takeIf { it.isNumber }
            ?.let { (it.asDouble() / MS_PER_SECOND_IN_ONE_PERCENT).roundToInt() }
        return VertexLoad(percent(BUSY_TIME), percent(BACKPRESSURED_TIME))
    }

    /** The other values of a vertex are useful without its metrics, so a failure of their request gives null. */
    private fun optional(read: () -> JsonNode): JsonNode? = try {
        read()
    } catch (_: RuntimeException) {
        null
    } catch (_: IOException) {
        null
    }

    fun cancel(params: JsonNode?): Any {
        val baseUrl = params.requireText("baseUrl")
        val jobPath = jobPath(params)
        try {
            send("PATCH", baseUrl, "$jobPath?mode=cancel", basicCredentials(params), params = params)
        } catch (e: HttpStatusException) {
            if (e.status !in REFUSED_METHOD) throw e
            // Flink has this GET request because the YARN proxy refuses PATCH.
            send("GET", baseUrl, "$jobPath/yarn-cancel", basicCredentials(params), params = params)
        }
        return emptyMap<String, String>()
    }

    fun startSavepoint(params: JsonNode?): FlinkSavepointRequest {
        val jobPath = jobPath(params)
        val stop = params?.path("stop")?.asBoolean() == true
        val body = mapper.createObjectNode().put(if (stop) "drain" else "cancel-job", false)
        params.optionalText("targetDirectory")?.let { body.put(if (stop) "targetDirectory" else "target-directory", it) }
        val answer = postSavepoint(params, "$jobPath/${if (stop) "stop" else "savepoints"}", body)
        val requestId = answer.text("request-id")
            ?: throw IllegalStateException("Flink gave no request ID for the savepoint")
        return FlinkSavepointRequest(requestId)
    }

    private fun postSavepoint(params: JsonNode?, path: String, body: JsonNode): JsonNode = try {
        sendJson("POST", params.requireText("baseUrl"), path, basicCredentials(params), body, params)
    } catch (e: HttpStatusException) {
        if (e.status !in REFUSED_METHOD) throw e
        throw RuntimeException("The proxy in front of Flink refuses savepoints, as the YARN proxy does. " +
            "Use the direct address of the JobManager. (HTTP ${e.status})", e)
    }

    // Flink gives the status of a stop with a savepoint at the same path.
    fun savepointPath(params: JsonNode?): String {
        val requestId = params.requireText("requestId")
        if (!FLINK_ID.matches(requestId)) throw InvalidParamsException("Invalid request ID: $requestId")
        return "${jobPath(params)}/savepoints/$requestId"
    }

    // Without a task manager, the logs are those of the JobManager.
    private fun logsPath(params: JsonNode?): String {
        val taskManagerId = params.optionalText("taskManagerId") ?: return "/jobmanager/logs"
        return "/taskmanagers/${encodeUrlPart(taskManagerId)}/logs"
    }

    fun logFiles(params: JsonNode?): List<FlinkLogFile> =
        logList(params).path("logs").map {
            FlinkLogFile(it.path("name").asText(), it.path("size").asLong(), it.knownNumber("mtime"))
        }

    private fun logList(params: JsonNode?): JsonNode = try {
        get(params, logsPath(params))
    } catch (e: HttpStatusException) {
        if (e.reason?.startsWith(NO_LOG_LIST) != true) throw e
        throw RuntimeException("This server has no list of its log files. This needs Flink 1.11 or later.", e)
    }

    fun log(params: JsonNode?): LogChunk {
        val file = params.requireText("file")
        val byteLength = params?.get("byteLength")?.asLong() ?: DEFAULT_LOG_BYTES
        val offset = params?.get("offset")?.asLong()
        // Flink always sends the complete file, so a file without new lines is not read again.
        val size = logFiles(params).find { it.name == file }?.size
        if (offset != null && size != null && offset >= size) return LogChunk(size, size, size, "")
        return readStream(params.requireText("baseUrl"), "${logsPath(params)}/${encodeUrlPart(file)}",
            basicCredentials(params), params) { body, headers ->
            val total = headers.firstValueAsLong("Content-Length").orElse(size ?: 0)
            val start = (offset ?: (total - byteLength)).coerceIn(0, total)
            body.skipNBytes(start)
            logChunk(start, body.readNBytes(byteLength.toInt()), total)
        }
    }

    fun checkpoints(params: JsonNode?): FlinkCheckpoints {
        val path = jobPath(params)
        val body = try {
            get(params, "$path/checkpoints")
        } catch (e: HttpStatusException) {
            // Flink also answers "not found" for a job without checkpoints, for example a batch job.
            if (e.status != HttpURLConnection.HTTP_NOT_FOUND) throw e
            get(params, path)
            return FlinkCheckpoints(false, 0, 0, emptyList())
        }
        val counts = body.path("counts")
        return FlinkCheckpoints(true, counts.path("completed").asInt(), counts.path("failed").asInt(),
            body.path("history").map(::flinkCheckpoint))
    }
}
