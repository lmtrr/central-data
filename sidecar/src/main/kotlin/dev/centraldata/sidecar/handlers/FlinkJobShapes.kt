package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode

internal const val FLINK_RUNNING = "RUNNING"
private val METRICS = listOf("read-records", "read-bytes", "write-records", "write-bytes")
private const val NO_EXTERNAL_PATH = "<checkpoint-not-externally-addressable>"

data class FlinkOverview(val version: String, val taskManagers: Int, val slots: Int, val freeSlots: Int,
    val running: Int, val finished: Int, val cancelled: Int, val failed: Int)

data class FlinkJob(val id: String, val name: String?, val state: String?, val startTime: Long?, val endTime: Long?,
    val duration: Long?, val runningTasks: Int, val totalTasks: Int)

data class FlinkVertex(val id: String, val name: String?, val status: String?, val parallelism: Int?, val startTime: Long?,
    val duration: Long?, val recordsIn: Long?, val bytesIn: Long?, val recordsOut: Long?, val bytesOut: Long?,
    val busyPercent: Int?, val backpressurePercent: Int?)

/** The highest values of all subtasks. */
internal class VertexLoad(val busyPercent: Int?, val backpressurePercent: Int?)

data class FlinkException(val name: String?, val time: Long?, val task: String?, val stackTrace: String?)

data class FlinkCheckpoint(val id: Long, val status: String?, val kind: String, val time: Long?, val duration: Long?,
    val stateSize: Long?, val path: String?, val failure: String?)

data class FlinkCheckpoints(val enabled: Boolean, val completed: Int, val failed: Int, val history: List<FlinkCheckpoint>)

data class FlinkTaskManager(val id: String, val slots: Int?, val freeSlots: Int?, val cpuCores: Int?, val memory: Long?,
    val managedMemory: Long?, val lastHeartbeat: Long?)

internal fun JsonNode.text(name: String): String? = path(name).textValue()?.ifBlank { null }
internal fun JsonNode.int(name: String): Int? = path(name).takeIf { it.isNumber }?.asInt()

// Flink gives a negative number for a time that it does not know.
internal fun JsonNode.knownNumber(name: String): Long? = path(name).takeIf { it.isNumber }?.asLong()?.takeIf { it >= 0 }

internal fun flinkOverview(body: JsonNode) = FlinkOverview(
    body.text("flink-version") ?: throw UnreadableAnswerException(), body.path("taskmanagers").asInt(), body.path("slots-total").asInt(),
    body.path("slots-available").asInt(), body.path("jobs-running").asInt(), body.path("jobs-finished").asInt(),
    body.path("jobs-cancelled").asInt(), body.path("jobs-failed").asInt())

internal fun flinkJob(body: JsonNode) = FlinkJob(
    body.path("jid").asText(), body.text("name"), body.text("state"), body.knownNumber("start-time"), body.knownNumber("end-time"),
    body.knownNumber("duration"), body.path("tasks").path("running").asInt(), body.path("tasks").path("total").asInt())

/** Flink gives 0 for a metric until all tasks have reported it. */
private fun isComplete(metrics: JsonNode, name: String) = metrics.path("$name-complete").asBoolean(true)

internal fun waitsForMetrics(vertex: JsonNode) =
    vertex.text("status") == FLINK_RUNNING && METRICS.any { !isComplete(vertex.path("metrics"), it) }

internal fun flinkVertex(body: JsonNode, load: VertexLoad?): FlinkVertex {
    val metrics = body.path("metrics")
    fun metric(name: String) = if (isComplete(metrics, name)) metrics.knownNumber(name) else null
    return FlinkVertex(body.path("id").asText(), body.text("name"), body.text("status"), body.int("parallelism"),
        body.knownNumber("start-time"), body.knownNumber("duration"), metric("read-records"), metric("read-bytes"),
        metric("write-records"), metric("write-bytes"),
        load?.busyPercent, load?.backpressurePercent)
}

internal fun flinkExceptions(body: JsonNode): List<FlinkException> {
    val history = body.path("exceptionHistory").path("entries").map {
        FlinkException(it.text("exceptionName"), it.knownNumber("timestamp"), it.text("taskName"), it.text("stacktrace"))
    }
    if (history.isNotEmpty()) return history
    // Flink before 1.13 has no history.
    val root = body.text("root-exception") ?: return emptyList()
    return listOf(FlinkException(root.lineSequence().first().substringBefore(':'), body.knownNumber("timestamp"), null, root))
}

internal fun flinkCheckpoint(body: JsonNode) = FlinkCheckpoint(
    body.path("id").asLong(), body.text("status"), if (body.path("is_savepoint").asBoolean()) "Savepoint" else "Checkpoint",
    body.knownNumber("trigger_timestamp"), body.knownNumber("end_to_end_duration"), body.knownNumber("state_size"),
    body.text("external_path")?.takeIf { it != NO_EXTERNAL_PATH }, body.text("failure_message"))

internal fun flinkTaskManager(body: JsonNode): FlinkTaskManager {
    val hardware = body.path("hardware")
    return FlinkTaskManager(body.path("id").asText(), body.int("slotsNumber"), body.int("freeSlots"), hardware.int("cpuCores"),
        hardware.knownNumber("physicalMemory"), hardware.knownNumber("managedMemory"), body.knownNumber("timeSinceLastHeartbeat"))
}
