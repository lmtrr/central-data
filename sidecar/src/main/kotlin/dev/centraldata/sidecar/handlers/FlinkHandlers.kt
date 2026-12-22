package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection

private val FLINK_ID = Regex("[0-9a-f]{32}")
private const val MAX_EXCEPTIONS = 20
private const val COMPLETED = "COMPLETED"
private const val CAUSE_PREFIX = "Caused by:"

internal fun registerFlink(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, read: FlinkHandler.(JsonNode?) -> Any) =
        dispatcher.register(method, FlinkHandler(mapper, read))

    register("flink.overview") { params -> overview(get(params, "/overview")) }
    register("flink.jobs") { params -> get(params, "/jobs/overview").path("jobs").map(::job) }
    register("flink.job.vertices") { params -> get(params, jobPath(params)).path("vertices").map(::vertex) }
    register("flink.job.exceptions") { params ->
        exceptions(get(params, "${jobPath(params)}/exceptions?maxExceptions=$MAX_EXCEPTIONS"))
    }
    register("flink.job.checkpoints") { params -> checkpoints(params) }
    register("flink.job.cancel") { params -> cancel(params) }
    register("flink.job.savepoint") { params -> startSavepoint(params) }
    register("flink.job.savepoint.status") { params -> savepointStatus(get(params, savepointPath(params))) }
    register("flink.taskmanagers") { params -> get(params, "/taskmanagers").path("taskmanagers").map(::taskManager) }
}

data class FlinkOverview(val version: String?, val taskManagers: Int, val slots: Int, val freeSlots: Int,
    val running: Int, val finished: Int, val cancelled: Int, val failed: Int)

data class FlinkJob(val id: String, val name: String?, val state: String?, val startTime: Long?, val endTime: Long?,
    val duration: Long?, val runningTasks: Int, val totalTasks: Int)

data class FlinkVertex(val id: String, val name: String?, val status: String?, val parallelism: Int?, val startTime: Long?,
    val duration: Long?, val recordsIn: Long?, val bytesIn: Long?, val recordsOut: Long?, val bytesOut: Long?)

data class FlinkException(val name: String?, val time: Long?, val task: String?, val stackTrace: String?)

data class FlinkCheckpoint(val id: Long, val status: String?, val kind: String, val time: Long?, val duration: Long?,
    val stateSize: Long?, val path: String?, val failure: String?)

data class FlinkCheckpoints(val enabled: Boolean, val completed: Int, val failed: Int, val history: List<FlinkCheckpoint>)

data class FlinkSavepointRequest(val requestId: String)

data class FlinkSavepointStatus(val completed: Boolean, val location: String?, val failure: String?)

data class FlinkTaskManager(val id: String, val slots: Int?, val freeSlots: Int?, val cpuCores: Int?, val memory: Long?,
    val managedMemory: Long?, val lastHeartbeat: Long?)

/** Reads the REST API of a JobManager. */
internal class FlinkHandler(mapper: ObjectMapper, private val read: FlinkHandler.(JsonNode?) -> Any) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode = mapper.valueToTree(read(params))

    fun get(params: JsonNode?, path: String): JsonNode = get(params.requireText("baseUrl"), path, basicCredentials(params), params)

    fun jobPath(params: JsonNode?): String {
        val jobId = params.requireText("jobId")
        if (!FLINK_ID.matches(jobId)) throw InvalidParamsException("Invalid job ID: $jobId")
        return "/jobs/$jobId"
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

private fun JsonNode.text(name: String): String? = path(name).textValue()?.ifBlank { null }
private fun JsonNode.int(name: String): Int? = path(name).takeIf { it.isNumber }?.asInt()

// Flink gives a negative number for a time that it does not know.
private fun JsonNode.long(name: String): Long? = path(name).takeIf { it.isNumber }?.asLong()?.takeIf { it >= 0 }

private fun overview(body: JsonNode) = FlinkOverview(
    body.text("flink-version"), body.path("taskmanagers").asInt(), body.path("slots-total").asInt(),
    body.path("slots-available").asInt(), body.path("jobs-running").asInt(), body.path("jobs-finished").asInt(),
    body.path("jobs-cancelled").asInt(), body.path("jobs-failed").asInt())

private fun job(body: JsonNode) = FlinkJob(
    body.path("jid").asText(), body.text("name"), body.text("state"), body.long("start-time"), body.long("end-time"),
    body.long("duration"), body.path("tasks").path("running").asInt(), body.path("tasks").path("total").asInt())

private fun vertex(body: JsonNode): FlinkVertex {
    val metrics = body.path("metrics")
    // Flink gives 0 for a metric until all tasks have reported it.
    fun metric(name: String) = if (metrics.path("$name-complete").asBoolean(true)) metrics.long(name) else null
    return FlinkVertex(body.path("id").asText(), body.text("name"), body.text("status"), body.int("parallelism"),
        body.long("start-time"), body.long("duration"), metric("read-records"), metric("read-bytes"),
        metric("write-records"), metric("write-bytes"))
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
    body.text("external_path"), body.text("failure_message"))

private fun savepointStatus(body: JsonNode): FlinkSavepointStatus {
    val operation = body.path("operation")
    val failure = operation.path("failure-cause").takeIf { it.isObject }?.let(::failureCause)
    return FlinkSavepointStatus(body.path("status").text("id") == COMPLETED, operation.text("location"), failure)
}

private fun failureCause(cause: JsonNode): String {
    val lines = cause.text("stack-trace")?.trim()?.lines().orEmpty()
    val rootCause = lines.lastOrNull { it.startsWith(CAUSE_PREFIX) }?.removePrefix(CAUSE_PREFIX)?.trim()
    return rootCause ?: lines.firstOrNull() ?: cause.text("class") ?: "Flink gave no cause"
}

private fun taskManager(body: JsonNode): FlinkTaskManager {
    val hardware = body.path("hardware")
    return FlinkTaskManager(body.path("id").asText(), body.int("slotsNumber"), body.int("freeSlots"), hardware.int("cpuCores"),
        hardware.long("physicalMemory"), hardware.long("managedMemory"), body.long("timeSinceLastHeartbeat"))
}
