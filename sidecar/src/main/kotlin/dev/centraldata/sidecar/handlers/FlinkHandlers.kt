package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URLEncoder
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.math.roundToInt

private val FLINK_ID = Regex("[0-9a-f]{32}")
private const val MAX_EXCEPTIONS = 20
private const val COMPLETED = "COMPLETED"
private const val RUNNING = "RUNNING"
// Flink usually needs less than 200 ms.
private const val METRICS_WAIT_MS = 300L
private val METRICS = listOf("read-records", "read-bytes", "write-records", "write-bytes")
private const val BUSY_TIME = "busyTimeMsPerSecond"
private const val BACKPRESSURED_TIME = "backPressuredTimeMsPerSecond"
private const val MS_PER_SECOND_IN_ONE_PERCENT = 10
private const val METRIC_THREADS = 8
private const val CAUSE_PREFIX = "Caused by:"
private const val SERVER_EXCEPTION = "<Exception on server side:"
private const val NO_EXTERNAL_PATH = "<checkpoint-not-externally-addressable>"
// The name is different for a savepoint and for a stop with a savepoint.
private val NO_TARGET_DIRECTORY = Regex("""Property \[target(Directory|-directory)] must be provided""")
private val FLINK_CLASS = Regex("""^(?:org\.apache\.flink\.[\w.$]+: )+""")
private const val NO_DEFAULT_FOLDER = "The cluster has no default folder for savepoints. Enter a folder."

internal fun registerFlink(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, read: FlinkHandler.(JsonNode?) -> Any) =
        dispatcher.register(method, FlinkHandler(mapper, read))

    register("flink.overview") { params -> overview(get(params, "/overview")) }
    register("flink.jobs") { params -> get(params, "/jobs/overview").path("jobs").map(::job) }
    register("flink.job.vertices") { params -> vertices(params) }
    register("flink.job.exceptions") { params ->
        exceptions(get(params, "${jobPath(params)}/exceptions?maxExceptions=$MAX_EXCEPTIONS"))
    }
    register("flink.job.checkpoints") { params -> checkpoints(params) }
    register("flink.job.cancel") { params -> cancel(params) }
    register("flink.job.savepoint") { params -> startSavepoint(params) }
    register("flink.job.savepoint.status") { params -> savepointStatus(get(params, savepointPath(params))) }
    register("flink.taskmanagers") { params -> get(params, "/taskmanagers").path("taskmanagers").map(::taskManager) }
    register("flink.log.files") { params -> logFiles(params) }
    register("flink.log") { params -> log(params) }
}

data class FlinkOverview(val version: String, val taskManagers: Int, val slots: Int, val freeSlots: Int,
    val running: Int, val finished: Int, val cancelled: Int, val failed: Int)

data class FlinkJob(val id: String, val name: String?, val state: String?, val startTime: Long?, val endTime: Long?,
    val duration: Long?, val runningTasks: Int, val totalTasks: Int)

data class FlinkVertex(val id: String, val name: String?, val status: String?, val parallelism: Int?, val startTime: Long?,
    val duration: Long?, val recordsIn: Long?, val bytesIn: Long?, val recordsOut: Long?, val bytesOut: Long?,
    val busyPercent: Int?, val backpressurePercent: Int?)

/** The highest values of all subtasks. */
private class VertexLoad(val busyPercent: Int?, val backpressurePercent: Int?)

data class FlinkException(val name: String?, val time: Long?, val task: String?, val stackTrace: String?)

data class FlinkCheckpoint(val id: Long, val status: String?, val kind: String, val time: Long?, val duration: Long?,
    val stateSize: Long?, val path: String?, val failure: String?)

data class FlinkCheckpoints(val enabled: Boolean, val completed: Int, val failed: Int, val history: List<FlinkCheckpoint>)

data class FlinkSavepointRequest(val requestId: String)

data class FlinkSavepointStatus(val completed: Boolean, val location: String?, val failure: String?)

data class FlinkTaskManager(val id: String, val slots: Int?, val freeSlots: Int?, val cpuCores: Int?, val memory: Long?,
    val managedMemory: Long?, val lastHeartbeat: Long?)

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
        val running = vertices.filter { it.text("status") == RUNNING }.map { it.path("id").asText() }
        if (running.isEmpty()) return vertices.map { vertex(it, null) }
        val loads = Executors.newFixedThreadPool(minOf(running.size, METRIC_THREADS)).use { pool ->
            pool.invokeAll(running.map { id -> Callable { id to load(params, id) } }).associate { it.get() }
        }
        return vertices.map { vertex(it, loads[it.path("id").asText()]) }
    }

    private fun load(params: JsonNode?, vertexId: String): VertexLoad? {
        val path = "${jobPath(params)}/vertices/${encodeSegment(vertexId)}/subtasks/metrics?get=$BUSY_TIME,$BACKPRESSURED_TIME&agg=max"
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
        send("PATCH", params.requireText("baseUrl"), "${jobPath(params)}?mode=cancel", basicCredentials(params), params = params)
        return emptyMap<String, String>()
    }

    fun startSavepoint(params: JsonNode?): FlinkSavepointRequest {
        val jobPath = jobPath(params)
        val stop = params?.path("stop")?.asBoolean() == true
        val body = mapper.createObjectNode().put(if (stop) "drain" else "cancel-job", false)
        params.optionalText("targetDirectory")?.let { body.put(if (stop) "targetDirectory" else "target-directory", it) }
        val answer = sendJson("POST", params.requireText("baseUrl"), "$jobPath/${if (stop) "stop" else "savepoints"}",
            basicCredentials(params), body, params)
        val requestId = answer.text("request-id")
            ?: throw IllegalStateException("Flink gave no request ID for the savepoint")
        return FlinkSavepointRequest(requestId)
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
        return "/taskmanagers/${encodeSegment(taskManagerId)}/logs"
    }

    fun logFiles(params: JsonNode?): List<FlinkLogFile> =
        get(params, logsPath(params)).path("logs").map {
            FlinkLogFile(it.path("name").asText(), it.path("size").asLong(), it.long("mtime"))
        }

    fun log(params: JsonNode?): LogChunk {
        val file = params.requireText("file")
        val byteLength = params?.get("byteLength")?.asLong() ?: DEFAULT_LOG_BYTES
        val offset = params?.get("offset")?.asLong()
        // Flink always sends the complete file, so a file without new lines is not read again.
        val size = logFiles(params).find { it.name == file }?.size
        if (offset != null && size != null && offset >= size) return LogChunk(size, size, size, "")
        return readStream(params.requireText("baseUrl"), "${logsPath(params)}/${encodeSegment(file)}",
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
            body.path("history").map(::checkpoint))
    }
}

private fun encodeSegment(text: String) = URLEncoder.encode(text, Charsets.UTF_8).replace("+", "%20")

internal fun JsonNode.text(name: String): String? = path(name).textValue()?.ifBlank { null }
internal fun JsonNode.int(name: String): Int? = path(name).takeIf { it.isNumber }?.asInt()

// Flink gives a negative number for a time that it does not know.
private fun JsonNode.long(name: String): Long? = path(name).takeIf { it.isNumber }?.asLong()?.takeIf { it >= 0 }

private fun overview(body: JsonNode) = FlinkOverview(
    body.text("flink-version") ?: throw UnreadableAnswerException(), body.path("taskmanagers").asInt(), body.path("slots-total").asInt(),
    body.path("slots-available").asInt(), body.path("jobs-running").asInt(), body.path("jobs-finished").asInt(),
    body.path("jobs-cancelled").asInt(), body.path("jobs-failed").asInt())

private fun job(body: JsonNode) = FlinkJob(
    body.path("jid").asText(), body.text("name"), body.text("state"), body.long("start-time"), body.long("end-time"),
    body.long("duration"), body.path("tasks").path("running").asInt(), body.path("tasks").path("total").asInt())

/** Flink gives 0 for a metric until all tasks have reported it. */
private fun isComplete(metrics: JsonNode, name: String) = metrics.path("$name-complete").asBoolean(true)

private fun waitsForMetrics(vertex: JsonNode) =
    vertex.text("status") == RUNNING && METRICS.any { !isComplete(vertex.path("metrics"), it) }

private fun vertex(body: JsonNode, load: VertexLoad?): FlinkVertex {
    val metrics = body.path("metrics")
    fun metric(name: String) = if (isComplete(metrics, name)) metrics.long(name) else null
    return FlinkVertex(body.path("id").asText(), body.text("name"), body.text("status"), body.int("parallelism"),
        body.long("start-time"), body.long("duration"), metric("read-records"), metric("read-bytes"),
        metric("write-records"), metric("write-bytes"),
        load?.busyPercent, load?.backpressurePercent)
}

private fun exceptions(body: JsonNode): List<FlinkException> {
    val history = body.path("exceptionHistory").path("entries").map {
        FlinkException(it.text("exceptionName"), it.long("timestamp"), it.text("taskName"), it.text("stacktrace"))
    }
    if (history.isNotEmpty()) return history
    // Flink before 1.13 has no history.
    val root = body.text("root-exception") ?: return emptyList()
    return listOf(FlinkException(root.lineSequence().first().substringBefore(':'), body.long("timestamp"), null, root))
}

private fun checkpoint(body: JsonNode) = FlinkCheckpoint(
    body.path("id").asLong(), body.text("status"), if (body.path("is_savepoint").asBoolean()) "Savepoint" else "Checkpoint",
    body.long("trigger_timestamp"), body.long("end_to_end_duration"), body.long("state_size"),
    body.text("external_path")?.takeIf { it != NO_EXTERNAL_PATH }, body.text("failure_message"))

private fun savepointStatus(body: JsonNode): FlinkSavepointStatus {
    val operation = body.path("operation")
    val failure = operation.path("failure-cause").takeIf { it.isObject }?.let(::failureCause)
    return FlinkSavepointStatus(body.path("status").text("id") == COMPLETED, operation.text("location"), failure)
}

private fun failureCause(cause: JsonNode): String =
    cause.text("stack-trace")?.let(::rootCause) ?: cause.text("class") ?: "Flink gave no cause"

private fun rootCause(stackTrace: String): String {
    val lines = stackTrace.trim().lines()
    val cause = lines.lastOrNull { it.startsWith(CAUSE_PREFIX) }?.removePrefix(CAUSE_PREFIX)?.trim() ?: lines.first()
    return withoutFlinkClass(cause)
}

/** Only the text after the name of a Flink class helps the user. Other names, as UnknownHostException, are a part of the reason. */
private fun withoutFlinkClass(reason: String): String = reason.replace(FLINK_CLASS, "")

/** The first error is often only "Internal server error.", and a later one has the stack trace of the server. */
internal fun flinkErrorReason(errors: JsonNode): String? {
    val messages = errors.map { it.asText() }.filter { it.isNotBlank() }
    if (messages.any(NO_TARGET_DIRECTORY::containsMatchIn)) return NO_DEFAULT_FOLDER
    val trace = messages.find { it.startsWith(SERVER_EXCEPTION) } ?: return messages.firstOrNull()?.let(::withoutFlinkClass)
    return rootCause(trace.removePrefix(SERVER_EXCEPTION))
}

private fun taskManager(body: JsonNode): FlinkTaskManager {
    val hardware = body.path("hardware")
    return FlinkTaskManager(body.path("id").asText(), body.int("slotsNumber"), body.int("freeSlots"), hardware.int("cpuCores"),
        hardware.long("physicalMemory"), hardware.long("managedMemory"), body.long("timeSinceLastHeartbeat"))
}
