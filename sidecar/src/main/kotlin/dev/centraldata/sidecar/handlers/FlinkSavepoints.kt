package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode

private const val COMPLETED = "COMPLETED"
private const val CAUSE_PREFIX = "Caused by:"
private const val SERVER_EXCEPTION = "<Exception on server side:"
// The name is different for a savepoint and for a stop with a savepoint.
private val NO_TARGET_DIRECTORY = Regex("""Property \[target(Directory|-directory)] must be provided""")
private val FLINK_CLASS = Regex("""^(?:org\.apache\.flink\.[\w.$]+: )+""")
private const val NO_DEFAULT_FOLDER = "The cluster has no default folder for savepoints. Enter a folder."

data class FlinkSavepointRequest(val requestId: String)

data class FlinkSavepointStatus(val completed: Boolean, val location: String?, val failure: String?)

internal fun savepointStatus(body: JsonNode): FlinkSavepointStatus {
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
