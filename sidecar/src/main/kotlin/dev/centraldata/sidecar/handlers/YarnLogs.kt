package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcErrorCodes
import dev.centraldata.sidecar.RpcException
import dev.centraldata.sidecar.requireText
import java.net.URLEncoder

private val CONTAINER_ID = Regex("container_(e\\d+_)?\\d+_\\d+_\\d+_\\d+")
private val ATTEMPT_ID = Regex("appattempt_\\d+_\\d+_\\d+")

internal fun registerYarnLogs(dispatcher: Dispatcher, mapper: ObjectMapper, failover: StandbyFailover) {
    dispatcher.register("yarn.containers", failover.wrap(YarnLogHandler(mapper) { params -> containers(params) }))
    // The logs do not come from the ResourceManager, so these methods have no base URL.
    dispatcher.register("yarn.log.files", YarnLogHandler(mapper) { params -> files(params) })
    dispatcher.register("yarn.log", YarnLogHandler(mapper) { params -> log(params) })
}

data class YarnContainer(val id: String, val nodeId: String?, val logUrl: String?, val startedTime: Long)

data class YarnLogFile(val name: String, val size: Long)

/** A NodeManager has the logs of a running container. The JobHistory server has them after the end of the application. */
internal enum class LogSource(val urlParam: String, val path: String) {
    NODE("nodeUrl", "/ws/v1/node"),
    HISTORY("historyUrl", "/ws/v1/history"),
}

data class YarnLogFiles(val source: String, val files: List<YarnLogFile>)

internal class YarnLogHandler(mapper: ObjectMapper, private val read: YarnLogHandler.(JsonNode?) -> Any) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode = mapper.valueToTree(read(params))

    /** YARN gives only the containers that run now. */
    fun containers(params: JsonNode?): List<YarnContainer> {
        val attemptId = params.requireText("attemptId")
        if (!ATTEMPT_ID.matches(attemptId)) throw InvalidParamsException("Invalid attempt ID: $attemptId")
        val appId = "application_" + attemptId.removePrefix("appattempt_").substringBeforeLast('_')
        val body = cluster(params, "/apps/$appId/appattempts/$attemptId/containers")
        return (body.get("containers") ?: body).path("container").map {
            YarnContainer(it.path("containerId").asText(), it.path("nodeId").textValue(), it.path("logUrl").textValue(),
                it.path("startedTime").asLong())
        }
    }

    fun files(params: JsonNode?): YarnLogFiles {
        val id = containerId(params)
        var nodeFailure: Exception? = null
        for (source in LogSource.entries.filter { params.optionalText(it.urlParam) != null }) {
            try {
                return YarnLogFiles(source.name, logFiles(fetchJson(params, source, "/containers/$id/logs")))
            } catch (e: Exception) {
                if (source == LogSource.HISTORY) throw RuntimeException("The JobHistory server did not give the logs. ${e.message}")
                nodeFailure = e
            }
        }
        val reason = nodeFailure?.message ?: "YARN does not know the node of this container."
        throw RpcException(RpcErrorCodes.YARN_LOGS_UNAVAILABLE, "The node did not give the logs. " +
            "After the end of an application, YARN can move them. Set the JobHistory URL in the connection to read them. Reason: $reason")
    }

    fun log(params: JsonNode?): LogChunk {
        val source = LogSource.entries.find { it.name == params.requireText("source") }
            ?: throw InvalidParamsException("source must be NODE or HISTORY")
        val file = URLEncoder.encode(params.requireText("file"), Charsets.UTF_8).replace("+", "%20")
        val path = "/containerlogs/${containerId(params)}/$file"
        return readYarnLog(params?.get("byteLength")?.asLong() ?: DEFAULT_LOG_BYTES, params?.get("offset")?.asLong()) { size ->
            try {
                fetch(params, source, "$path?size=-$size")
            } catch (e: Exception) {
                // YARN can move the log to the JobHistory server while the user follows it.
                if (source == LogSource.HISTORY || params.optionalText(LogSource.HISTORY.urlParam) == null) throw e
                fetch(params, LogSource.HISTORY, "$path?size=-$size")
            }
        }
    }

    private fun fetch(params: JsonNode?, source: LogSource, path: String): ByteArray =
        getBytes(params.requireText(source.urlParam), source.path + path, login(params, source), params)

    private fun fetchJson(params: JsonNode?, source: LogSource, path: String): JsonNode =
        get(params.requireText(source.urlParam), source.path + path, login(params, source), params)

    // YARN tells the address of the node, so only the user's own JobHistory server gets the login.
    private fun login(params: JsonNode?, source: LogSource): BasicCredentials? =
        if (source == LogSource.HISTORY) basicCredentials(params) else null

    private fun containerId(params: JsonNode?): String {
        val id = params.requireText("containerId")
        if (!CONTAINER_ID.matches(id)) throw InvalidParamsException("Invalid container ID: $id")
        return id
    }
}

// A container can have logs in more than one place, and then the answer is a list.
private fun logFiles(body: JsonNode): List<YarnLogFile> {
    val info = if (body.isArray) body else body.path("containerLogsInfo")
    return (if (info.isArray) info.toList() else listOf(info))
        .flatMap { it.path("containerLogInfo") }
        .map { YarnLogFile(it.path("fileName").asText(), it.path("fileSize").asLong()) }
        .distinctBy { it.name }
}

/** Reads a part of a log. YARN can only give the last bytes of a log, thus `fetch` gets a number of bytes. */
internal fun readYarnLog(byteLength: Long, offset: Long?, fetch: (Long) -> ByteArray): LogChunk {
    val tail = yarnLogTail(fetch(byteLength), byteLength)
    if (offset == null) return tail.chunk(tail.start, tail.bytes.size.toLong())
    if (offset >= tail.total) return LogChunk(tail.total, tail.total, tail.total, "")
    if (offset >= tail.start) return tail.chunk(offset, byteLength)
    val size = tail.total - offset
    return yarnLogTail(fetch(size), size).chunk(offset, byteLength)
}

private data class YarnLog(val total: Long, val text: String)

private val YARN_LOG_LENGTH = Regex("LogLength:(\\d+)")

private const val YARN_LOG_END = "End of LogType:"

/** One character of the body is one byte. The server sends a maximum of `requested` bytes of the log. */
private fun parseYarnLog(body: String, requested: Long): YarnLog {
    val total = YARN_LOG_LENGTH.find(body)?.groupValues?.get(1)?.toLong()
        ?: throw RuntimeException("Unexpected YARN log response format")
    val contents = body.indexOf("LogContents:")
    if (contents < 0) throw RuntimeException("Unexpected YARN log response format")
    var text = body.substring(contents + "LogContents:".length)
    if (text.startsWith("\r\n")) text = text.substring(2)
    else if (text.startsWith("\n")) text = text.substring(1)
    // Only some versions start a new line for the end mark, so the length tells where the log ends.
    val length = minOf(requested, total, text.length.toLong()).toInt()
    if (text.substring(length).trimStart().startsWith(YARN_LOG_END)) return YarnLog(total, text.substring(0, length))
    // The log can have a different length when it grows during the request.
    val trailer = text.lastIndexOf("\n$YARN_LOG_END")
    if (trailer >= 0) text = text.substring(0, trailer)
    return YarnLog(total, text)
}

/** Makes a chunk from the bytes at `start`. It does not cut a character in two parts. */
internal fun logChunk(start: Long, bytes: ByteArray, total: Long): LogChunk {
    fun chunk(from: Long, content: ByteArray) = LogChunk(from, from + content.size, total, String(content, Charsets.UTF_8))
    val head = if (start == 0L) 0 else partialUtf8Head(bytes)
    val size = bytes.size - head - incompleteUtf8Tail(bytes)
    // An empty chunk before the end of the log would make the client ask for the same offset again.
    if (size == 0 && start + bytes.size < total) return chunk(start, bytes)
    return chunk(start + head, bytes.copyOfRange(head, head + size))
}

// The last bytes of a YARN log. The log can grow between two requests, so the start comes from the answer.
private class YarnLogTail(val total: Long, val bytes: ByteArray) {
    val start: Long = maxOf(0L, total - bytes.size)

    fun chunk(offset: Long, maxBytes: Long): LogChunk {
        val from = (offset - start).coerceIn(0L, bytes.size.toLong()).toInt()
        val slice = bytes.copyOfRange(from, minOf(bytes.size.toLong(), from + maxBytes).toInt())
        return logChunk(start + from, slice, total)
    }
}

// In ISO-8859-1 one character is one byte, so the text positions are byte positions.
private fun yarnLogTail(body: ByteArray, requested: Long): YarnLogTail {
    val log = parseYarnLog(String(body, Charsets.ISO_8859_1), requested)
    return YarnLogTail(log.total, log.text.toByteArray(Charsets.ISO_8859_1))
}
