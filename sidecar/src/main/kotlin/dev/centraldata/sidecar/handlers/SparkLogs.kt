package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.jetbrains.spark.monitoring.data.ExecutorSummary
import dev.centraldata.sidecar.RpcErrorCodes
import dev.centraldata.sidecar.RpcException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap

data class LogChunk(val start: Long, val end: Long, val total: Long, val text: String)

private val LOG_HEADER = Regex("==== Bytes (\\d+)-(\\d+) of (\\d+) of .* ====(\\r?\\n)?")

internal fun parseLogChunk(body: String): LogChunk {
    val match = LOG_HEADER.find(body) ?: throw UnreadableAnswerException()
    val (start, end, total) = match.destructured
    return LogChunk(start.toLong(), end.toLong(), total.toLong(), body.substring(match.range.last + 1))
}

internal const val DEFAULT_LOG_BYTES = 65536L

/** Keeps each answer for a short time. A list can grow, so it reads again when [isComplete] refuses the kept answer. */
private class ShortCache<T>(private val lifetimeMs: Long) {
    private class Entry<T>(val value: T, val readAt: Long)

    private val entries = ConcurrentHashMap<String, Entry<T>>()

    fun get(key: String, isComplete: (T) -> Boolean, read: () -> T): T {
        val now = System.currentTimeMillis()
        entries.values.removeIf { now - it.readAt >= lifetimeMs }
        entries[key]?.value?.takeIf(isComplete)?.let { return it }
        return read().also { entries[key] = Entry(it, now) }
    }
}

class SparkLogsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    /** The ID of each worker by the address of its web UI. */
    private val workers = ShortCache<Map<String, String>>(WORKERS_CACHE_MS)
    private val executors = ShortCache<List<ExecutorSummary>>(EXECUTORS_CACHE_MS)

    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val credentials = basicCredentials(params)
        val baseUrl = params.requireText("baseUrl")
        val appId = params.requireText("appId")
        val executorId = params.requireText("executorId")
        val logType = params.requireText("logType")
        val byteLength = params.get("byteLength")?.asLong() ?: DEFAULT_LOG_BYTES
        val offset = params.get("offset")?.let {
            if (it.isNumber) it.asLong() else it.asText().toLongOrNull()
        }

        val executor = executor(params, baseUrl, executorId, credentials)
        val logUrl = executor?.executorLogs?.get(logType)
            ?: throw RuntimeException("No $logType log for executor $executorId")
        val logUri = URI.create(logUrl)
        val yarn = YARN_CONTAINERLOGS.find(logUri.rawPath)
        if (yarn != null) {
            return mapper.valueToTree(
                yarnLogChunk(params, executor.active, logUri, yarn, byteLength, offset, credentials))
        }

        val range = if (offset == null) "byteLength=$byteLength"
            else "offset=$offset&byteLength=$byteLength"
        // A worker keeps the log of a driver below the ID of the driver, not below the application.
        val owner = STANDALONE_DRIVER.find(logUri.rawQuery.orEmpty())?.value
            ?: "appId=${encode(appId)}&executorId=${encode(executorId)}"
        val query = "$owner&logType=${encode(logType)}&$range"
        return mapper.valueToTree(workerLog(params, logUri, query, credentials))
    }

    private fun executor(params: JsonNode, baseUrl: String, id: String, credentials: BasicCredentials?): ExecutorSummary? {
        val key = "${serverKey(baseUrl, params)}|${appPath(params)}"
        val known = executors.get(key, { list -> list.any { it.id == id } }) {
            readModel(get(baseUrl, appPath(params) + "/allexecutors", credentials, params))
        }
        return known.firstOrNull { it.id == id }
    }

    private fun workerLog(params: JsonNode, logUri: URI, query: String, credentials: BasicCredentials?): LogChunk {
        val masterUrl = params.optionalText("masterUrl")
        val logPath = "${logUri.rawPath.replace(LOG_PAGE_SEGMENT, "log/")}?$query"
        if (logUri.host == null) {
            return parseLogChunk(getText(masterUrl ?: masterOf(params), logPath, credentials, params))
        }
        val workerId = masterUrl?.let { workerIdFor(it, logUri, credentials, params) }
            ?: return parseLogChunk(directLog(params, logUri, logPath, credentials))
        val throughMaster = getText(masterUrl.trimEnd('/') + "/proxy/$workerId", "/log/?$query", credentials, params)
        // A master without `spark.ui.reverseProxy` answers each unknown path with its own page.
        return try {
            parseLogChunk(throughMaster)
        } catch (_: UnreadableAnswerException) {
            parseLogChunk(directLog(params, logUri, logPath, credentials))
        }
    }

    /** The master, when the connection is an application behind the proxy of the master. */
    private fun masterOf(params: JsonNode): String {
        val baseUrl = params.requireText("baseUrl")
        if (PROXIED_APPLICATION in baseUrl) return baseUrl.substringBefore(PROXIED_APPLICATION)
        throw RuntimeException("The log is behind the proxy of the Spark master. " +
            "Set the Spark master URL in the connection to read the log.")
    }

    private fun directLog(params: JsonNode, logUri: URI, logPath: String, credentials: BasicCredentials?): String {
        val masterUrl = params.optionalText("masterUrl")
        // The address in the log link comes from the application, so only the user's own addresses get the login.
        val ownAddress = listOfNotNull(params.requireText("baseUrl"), masterUrl).map(URI::create)
            .find { isSameServer(it, logUri, params) }
        if (ownAddress != null) {
            return getText("${ownAddress.scheme}://${ownAddress.authority}", logPath, credentials, params)
        }
        return logWithoutLogin(params, logUri, logPath, hasLogin = credentials != null)
    }

    /** Compares the real address of [own], because its URL can have the local port of an SSH tunnel. */
    private fun isSameServer(own: URI, logUri: URI, params: JsonNode): Boolean {
        val real = URI.create("${own.scheme}://${tunneledAuthority(params, own) ?: own.authority}").toURL()
        val log = logUri.toURL()
        return real.protocol == log.protocol && real.host.equals(log.host, ignoreCase = true) && portOf(real) == portOf(log)
    }

    private fun portOf(url: URL): Int = if (url.port == NO_PORT) url.defaultPort else url.port

    private fun logWithoutLogin(params: JsonNode, logUri: URI, logPath: String, hasLogin: Boolean): String = try {
        getText("${logUri.scheme}://${logUri.authority}", logPath, params = params)
    } catch (e: HttpStatusException) {
        if (e.status != HttpURLConnection.HTTP_UNAUTHORIZED || !hasLogin) throw e
        throw RuntimeException("The log needs a login (HTTP ${e.status}). The app did not send your login to ${logUri.authority}, " +
            "because this address comes from the application and not from the connection. " +
            "For a standalone cluster, set the Spark master URL in the connection to read the log through the master.")
    }

    private fun yarnLogChunk(
        params: JsonNode,
        executorActive: Boolean,
        logUri: URI,
        match: MatchResult,
        byteLength: Long,
        offset: Long?,
        credentials: BasicCredentials?,
    ): LogChunk {
        val (containerId, file) = match.destructured
        val nodeManager = params.optionalText("nodeManagerUrl")
        val jobHistory = params.optionalText("jobHistoryUrl")
        val fromNode = { query: String ->
            // The address in the log link comes from Spark, so only the user's own address gets the login.
            getBytes(nodeManager ?: "${logUri.scheme}://${logUri.authority}",
                "/ws/v1/node/containerlogs/$containerId/$file$query", credentials.takeIf { nodeManager != null }, params)
        }
        val fromHistory = jobHistory?.let { url ->
            { query: String -> getBytes(url, "/ws/v1/history/containerlogs/$containerId/$file$query", credentials, params) }
        }
        // YARN can move the logs to the JobHistory server after the end of an application.
        val sources = listOfNotNull(fromNode, fromHistory).let { if (executorActive) it else it.reversed() }
        return readYarnLog(byteLength, offset) { size -> yarnLogTail(firstAnswer(sources, "?size=-$size"), size) }
    }

    private fun firstAnswer(sources: List<(String) -> ByteArray>, query: String): ByteArray {
        val failures = sources.map { read ->
            runCatching { read(query) }.onSuccess { return it }.exceptionOrNull()?.message
        }
        throw RpcException(RpcErrorCodes.YARN_LOGS_UNAVAILABLE, "YARN did not give the log. ${failures.joinToString(". ")}. " +
            "If the node is not reachable, set the NodeManager URL in the connection. " +
            "If YARN moved the log, set the JobHistory URL.")
    }

    private fun workerIdFor(masterUrl: String, logUri: URI, credentials: BasicCredentials?, params: JsonNode): String? {
        val known = workers.get(serverKey(masterUrl, params), { logUri.authority in it }) {
            workerIds(get(masterUrl.trimEnd('/'), "/json/", credentials, params))
        }
        return known[logUri.authority]
    }

    private fun workerIds(master: JsonNode): Map<String, String> = master.path("workers").mapNotNull { worker ->
        val id = worker.get("id")?.asText() ?: return@mapNotNull null
        val address = worker.get("webuiaddress")?.asText() ?: return@mapNotNull null
        val authority = runCatching { URI.create(address).authority }.getOrNull() ?: return@mapNotNull null
        authority to id
    }.toMap()

    /** A later tunnel can have the same local port. An address such as localhost is a different server for each SSH host. */
    private fun serverKey(url: String, params: JsonNode): String =
        "${params.at("/tunnel/sshHost").asText()}|${realUrl(params, URI.create(url.trimEnd('/')))}"

    private fun encode(value: String) = URLEncoder.encode(value, Charsets.UTF_8)

    companion object {
        const val NO_PORT = -1
        const val PROXIED_APPLICATION = "/proxy/app-"
        const val WORKERS_CACHE_MS = 60_000L
        const val EXECUTORS_CACHE_MS = 30_000L
        val LOG_PAGE_SEGMENT = Regex("logPage/?$")
        val STANDALONE_DRIVER = Regex("driverId=[^&]+")
        val YARN_CONTAINERLOGS = Regex("/node/containerlogs/([^/]+)/[^/]+/([^/?]+)")
    }
}
