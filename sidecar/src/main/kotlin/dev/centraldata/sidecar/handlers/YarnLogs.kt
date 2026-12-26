package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcErrorCodes
import dev.centraldata.sidecar.RpcException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection.HTTP_NOT_FOUND

private val CONTAINER_ID = Regex("container_(e\\d+_)?\\d+_\\d+_\\d+_\\d+")
private val NODE_ID = Regex("[\\w.\\-\\[\\]:]+")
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
                return YarnLogFiles(source.name, files(params, source, id))
            } catch (e: Exception) {
                if (source == LogSource.HISTORY) throw RuntimeException("The JobHistory server did not give the logs. ${e.message}")
                nodeFailure = e
            }
        }
        val reason = nodeFailure?.message ?: "YARN does not know the node of this container."
        throw RpcException(RpcErrorCodes.YARN_LOGS_UNAVAILABLE, "The node did not give the logs. " +
            "After the end of an application, YARN can move them. Set the JobHistory URL in the connection to read them. Reason: $reason")
    }

    private fun files(params: JsonNode?, source: LogSource, id: String): List<YarnLogFile> {
        val files = { logFiles(fetchJson(params, source, "/containers/$id/logs")) }
        if (source == LogSource.NODE) return files()
        return orFromPage(params, "", 1, files) { it.files() }
    }

    /** An old JobHistory server does not know the address of the REST service. */
    private fun <T> orFromPage(params: JsonNode?, file: String, size: Long, read: () -> T, readPage: (YarnLogPage) -> T): T {
        try {
            return read()
        } catch (e: HttpStatusException) {
            val folder = logPages(params)
            if (e.status != HTTP_NOT_FOUND || folder == null) throw e
            val html = getBytes(params.requireText(LogSource.HISTORY.urlParam), withUser("$folder/$file?start=-$size", yarnUser(params)),
                login(params, LogSource.HISTORY), params)
            val page = YarnLogPage(String(html, Charsets.UTF_8))
            page.problem?.let { throw RuntimeException(it) }
            return readPage(page)
        }
    }

    private fun logPages(params: JsonNode?): String? {
        val node = params.optionalText("nodeId")?.takeIf { NODE_ID.matches(it) } ?: return null
        val user = params.optionalText("logUser") ?: return null
        val id = containerId(params)
        return "/jobhistory/logs/$node/$id/$id/${encodeUrlPart(user)}"
    }

    fun log(params: JsonNode?): LogChunk {
        val source = LogSource.entries.find { it.name == params.requireText("source") }
            ?: throw InvalidParamsException("source must be NODE or HISTORY")
        val file = encodeUrlPart(params.requireText("file"))
        return readYarnLog(params?.get("byteLength")?.asLong() ?: DEFAULT_LOG_BYTES, params?.get("offset")?.asLong()) { size ->
            try {
                tail(params, source, file, size)
            } catch (e: Exception) {
                // YARN can move the log to the JobHistory server while the user follows it.
                if (source == LogSource.HISTORY || params.optionalText(LogSource.HISTORY.urlParam) == null) throw e
                tail(params, LogSource.HISTORY, file, size)
            }
        }
    }

    private fun tail(params: JsonNode?, source: LogSource, file: String, size: Long): YarnLogTail {
        val tail = { yarnLogTail(fetch(params, source, "/containerlogs/${containerId(params)}/$file?size=-$size"), size) }
        if (source == LogSource.NODE) return tail()
        return orFromPage(params, "$file/", size, tail) { it.tail() }
    }

    private fun fetch(params: JsonNode?, source: LogSource, path: String): ByteArray =
        getBytes(params.requireText(source.urlParam), source.path + withUser(path, yarnUser(params)), login(params, source), params)

    private fun fetchJson(params: JsonNode?, source: LogSource, path: String): JsonNode =
        get(params.requireText(source.urlParam), source.path + withUser(path, yarnUser(params)), login(params, source), params)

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
    // The JobHistory server of Hadoop 3.5 puts the answer in one more object.
    val answer = body.get("containerLogsInfoes") ?: body
    val info = if (answer.isArray) answer else answer.path("containerLogsInfo")
    return (if (info.isArray) info.toList() else listOf(info))
        .flatMap { it.path("containerLogInfo") }
        .map { YarnLogFile(it.path("fileName").asText(), it.path("fileSize").asLong()) }
        .distinctBy { it.name }
}

/** Reads a part of a log. YARN can only give the last bytes of a log, thus `readTail` gets a number of bytes. */
internal fun readYarnLog(byteLength: Long, offset: Long?, readTail: (Long) -> YarnLogTail): LogChunk {
    val tail = readTail(byteLength)
    if (offset == null) return tail.chunk(tail.start, tail.bytes.size.toLong())
    if (offset >= tail.total) return LogChunk(tail.total, tail.total, tail.total, "")
    if (offset >= tail.start) return tail.chunk(offset, byteLength)
    val size = tail.total - offset
    return readTail(size).chunk(offset, byteLength)
}

private data class YarnLog(val total: Long, val text: String)

private val YARN_LOG_LENGTH = Regex("LogLength:(\\d+)")

private const val YARN_LOG_END = "End of LogType:"

/** One character of the body is one byte. The server sends a maximum of `requested` bytes of the log. */
private fun parseYarnLog(body: String, requested: Long): YarnLog {
    val total = YARN_LOG_LENGTH.find(body)?.groupValues?.get(1)?.toLong()
        ?: throw UnreadableAnswerException()
    val contents = body.indexOf("LogContents:")
    if (contents < 0) throw UnreadableAnswerException()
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
internal class YarnLogTail(val total: Long, val bytes: ByteArray) {
    val start: Long = maxOf(0L, total - bytes.size)

    fun chunk(offset: Long, maxBytes: Long): LogChunk {
        val from = (offset - start).coerceIn(0L, bytes.size.toLong()).toInt()
        val slice = bytes.copyOfRange(from, minOf(bytes.size.toLong(), from + maxBytes).toInt())
        return logChunk(start + from, slice, total)
    }
}

// In ISO-8859-1 one character is one byte, so the text positions are byte positions.
internal fun yarnLogTail(body: ByteArray, requested: Long): YarnLogTail {
    val log = parseYarnLog(String(body, Charsets.ISO_8859_1), requested)
    return YarnLogTail(log.total, log.text.toByteArray(Charsets.ISO_8859_1))
}
