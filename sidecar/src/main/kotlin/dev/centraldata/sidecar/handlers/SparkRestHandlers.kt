package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.jetbrains.spark.monitoring.data.ApplicationEnvironmentInfo
import com.jetbrains.spark.monitoring.data.ApplicationInfo
import com.jetbrains.spark.monitoring.data.ExecutorSummary
import com.jetbrains.spark.monitoring.data.JobData
import com.jetbrains.spark.monitoring.data.RDDStorageInfo
import com.jetbrains.spark.monitoring.data.StageData
import com.jetbrains.spark.monitoring.data.TaskData
import com.jetbrains.spark.monitoring.data.VersionInfo
import dev.centraldata.sidecar.RpcErrorCodes
import dev.centraldata.sidecar.RpcException
import dev.centraldata.sidecar.model.SqlExecutionInfo
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

internal fun appPath(params: JsonNode): String {
    val appId = params.requireText("appId")
    val attemptId = params.get("attemptId")?.takeIf { it.isTextual }?.asText().orEmpty()
    if (attemptId.isEmpty()) return "/api/v1/applications/$appId"
    return "/api/v1/applications/$appId/$attemptId"
}

abstract class SparkAppHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = get(params.requireText("baseUrl"), appPath(params) + pathSuffix(params), basicCredentials(params), params)
        return mapper.valueToTree<JsonNode>(read(body))
    }

    protected open fun pathSuffix(params: JsonNode): String = ""
    protected abstract fun read(body: JsonNode): Any
}

class SparkVersionHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val body = get(params.requireText("baseUrl"), "/api/v1/version", basicCredentials(params), params)
        val version = readModel<VersionInfo>(body)
        return mapper.valueToTree(version)
    }
}

/** The result is null when the server does not have the application. */
class SparkApplicationHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode =
        try {
            super.handle(params)
        } catch (e: HttpStatusException) {
            if (e.status != HttpURLConnection.HTTP_NOT_FOUND) throw e
            mapper.nullNode()
        }

    override fun read(body: JsonNode) = readModel<ApplicationInfo>(body).withKnownTimes()
}

/** For a running application, Spark gives the end time -1 and the duration 0. */
internal fun ApplicationInfo.withKnownTimes() =
    copy(attempts = attempts.map { if (it.endTimeEpoch < 0) it.copy(endTime = null, duration = null) else it })

class SparkJobsHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/jobs"
    override fun read(body: JsonNode) = readModel<List<JobData>>(body)
}

class SparkStagesHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/stages"
    override fun read(body: JsonNode) = readModel<List<StageData>>(body)
}

class SparkStageTasksHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode): String {
        val stageId = params.requireText("stageId")
        val stageAttemptId = params.requireText("stageAttemptId")
        val choice = when (params.get("tasks")?.asText()) {
            "failed" -> "&status=failed"
            "slowest" -> "&sortBy=-runtime"
            else -> ""
        }
        return "/stages/$stageId/$stageAttemptId/taskList?length=$TASK_LIST_LENGTH$choice"
    }
    override fun read(body: JsonNode) = readModel<List<TaskData>>(body)
    companion object { const val TASK_LIST_LENGTH = 500 }
}

class SparkStageSummaryHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) =
        "/stages/${params.requireText("stageId")}/${params.requireText("stageAttemptId")}/taskSummary?quantiles=0,0.25,0.5,0.75,1"
    override fun read(body: JsonNode) = body
}

class SparkExecutorsHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/allexecutors"
    override fun read(body: JsonNode) = readModel<List<ExecutorSummary>>(body)
}

class SparkEnvironmentHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/environment"
    override fun read(body: JsonNode) = readModel<ApplicationEnvironmentInfo>(body)
}

class SparkStorageHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/storage/rdd"
    override fun read(body: JsonNode) = readModel<List<RDDStorageInfo>>(body)
}

class SparkSqlHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    // Spark returns only 20 executions when the request has no length.
    override fun pathSuffix(params: JsonNode) = "/sql?details=false&length=$SQL_LIST_LENGTH"
    override fun read(body: JsonNode) = readModel<List<SqlExecutionInfo>>(body)
    companion object { const val SQL_LIST_LENGTH = 1000 }
}

class SparkSqlExecutionHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) =
        "/sql/${params.requireText("executionId")}?details=true&planDescription=true"
    override fun read(body: JsonNode) = body
}

class YarnInfoHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val answer = cluster(params, "/info")
        // A YARN Router gives a list of its clusters.
        if (answer.has("subCluster")) return mapper.createObjectNode()
        val info = answer.get("clusterInfo") ?: throw UnreadableAnswerException()
        // A ResourceManager in standby redirects the other requests, but it answers this one.
        if (info.path("haState").asText() == STANDBY_STATE) throw standbyServer(RESOURCE_MANAGER, params)
        return info
    }

    private companion object {
        const val STANDBY_STATE = "STANDBY"
    }
}

data class DagStage(val stageId: Int, val skipped: Boolean, val dot: String)
data class DagEdge(val from: Long, val to: Long)
data class DagResult(val stages: List<DagStage>, val edges: List<DagEdge>)

private const val MISSING_GRAPH =
    "The page of the Spark server has no graph. A proxy can need a login, or the server has removed the data."

internal fun parseDag(html: String): DagResult {
    val document = org.jsoup.Jsoup.parse(html)
    val metadata = document.getElementById("dag-viz-metadata")
        ?: throw RuntimeException(MISSING_GRAPH)
    val stages = metadata.getElementsByClass("stage-metadata").map { element ->
        val dot = element.getElementsByClass("dot-file").first()?.text()
            ?: throw RuntimeException(MISSING_GRAPH)
        DagStage(
            stageId = element.attr("stage-id").toInt(),
            skipped = element.attr("skipped") == "true",
            dot = dot,
        )
    }
    val edges = metadata.getElementsByClass("incoming-edge").flatMap { element ->
        element.text().split(",").mapNotNull { part ->
            val trimmed = part.trim()
            if (trimmed.isEmpty()) null else trimmed.toLongOrNull()
        }.chunked(2).mapNotNull { pair ->
            if (pair.size == 2) DagEdge(pair[0], pair[1]) else null
        }
    }
    return DagResult(stages, edges)
}

class SparkDagJobHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val jobId = params.requireText("jobId")
        val html = getText(dagBaseUrl(params),
            dagAppPath(params) + "jobs/job/?id=$jobId", basicCredentials(params), params)
        return mapper.valueToTree(parseDag(html))
    }
}

class SparkDagStageHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val stageId = params.requireText("stageId")
        val attempt = params.requireText("stageAttemptId")
        val html = getText(dagBaseUrl(params),
            dagAppPath(params) + "stages/stage/?id=$stageId&attempt=$attempt", basicCredentials(params), params)
        return mapper.valueToTree(parseDag(html))
    }
}

private fun dagBaseUrl(params: JsonNode): String = params.requireText("baseUrl")

private fun dagAppPath(params: JsonNode): String {
    val appId = params.requireText("appId")
    val attemptId = params.get("attemptId")?.takeIf { it.isTextual }?.asText().orEmpty()
    if (attemptId.isEmpty()) return "/history/$appId/"
    return "/history/$appId/$attemptId/"
}

data class LogChunk(val start: Long, val end: Long, val total: Long, val text: String)

private val LOG_HEADER = Regex("==== Bytes (\\d+)-(\\d+) of (\\d+) of .* ====(\\r?\\n)?")

internal fun parseLogChunk(body: String): LogChunk {
    val match = LOG_HEADER.find(body) ?: throw UnreadableAnswerException()
    val (start, end, total) = match.destructured
    return LogChunk(start.toLong(), end.toLong(), total.toLong(), body.substring(match.range.last + 1))
}

internal const val DEFAULT_LOG_BYTES = 65536L

class SparkLogsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    private val workersCache = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, Map<String, String>>>()
    private val executorsCache = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, List<ExecutorSummary>>>()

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

        val cacheKey = "${serverKey(baseUrl, params)}|${appPath(params)}"
        val now = System.currentTimeMillis()
        var executors = executorsCache[cacheKey]
            ?.takeIf { now - it.first < EXECUTORS_CACHE_MS }?.second
        if (executors == null || executors.none { it.id == executorId }) {
            val body = get(baseUrl, appPath(params) + "/allexecutors", credentials, params)
            executors = readModel<List<ExecutorSummary>>(body)
            executorsCache[cacheKey] = now to executors
        }
        val executor = executors.firstOrNull { it.id == executorId }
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
        return mapper.valueToTree(parseLogChunk(workerLog(params, logUri, query, credentials)))
    }

    private fun workerLog(params: JsonNode, logUri: URI, query: String, credentials: BasicCredentials?): String {
        val masterUrl = params.optionalText("masterUrl")
        val workerId = masterUrl?.let { workerIdFor(it, logUri, credentials, params) }
        if (workerId != null) {
            return getText(masterUrl.trimEnd('/') + "/proxy/$workerId", "/log/?$query", credentials, params)
        }
        val logPath = "${logUri.rawPath.replace(LOG_PAGE_SEGMENT, "log/")}?$query"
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
            "For a standalone cluster, set the Spark Master UI URL in the connection to read the log through the master.")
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
        return readYarnLog(byteLength, offset) { size -> firstAnswer(sources, "?size=-$size") }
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
        val now = System.currentTimeMillis()
        val cacheKey = serverKey(masterUrl, params)
        val cached = workersCache[cacheKey]
        if (cached != null && now - cached.first < WORKER_CACHE_MS) {
            return cached.second[logUri.authority]
        }
        val body = get(masterUrl.trimEnd('/'), "/json/", credentials, params)
        val map = mutableMapOf<String, String>()
        body.get("workers")?.forEach { worker ->
            val id = worker.get("id")?.asText() ?: return@forEach
            val address = worker.get("webuiaddress")?.asText() ?: return@forEach
            val authority = runCatching { URI.create(address).authority }.getOrNull() ?: return@forEach
            map[authority] = id
        }
        workersCache[cacheKey] = now to map
        return map[logUri.authority]
    }

    /** A later tunnel can have the same local port. An address such as localhost is a different server for each SSH host. */
    private fun serverKey(url: String, params: JsonNode): String =
        "${params.at("/tunnel/sshHost").asText()}|${realUrl(params, URI.create(url.trimEnd('/')))}"

    private fun encode(value: String) = java.net.URLEncoder.encode(value, Charsets.UTF_8)

    companion object {
        const val NO_PORT = -1
        const val WORKER_CACHE_MS = 60_000L
        const val EXECUTORS_CACHE_MS = 30_000L
        val LOG_PAGE_SEGMENT = Regex("logPage/?$")
        val STANDALONE_DRIVER = Regex("driverId=[^&]+")
        val YARN_CONTAINERLOGS = Regex("/node/containerlogs/([^/]+)/[^/]+/([^/?]+)")
    }
}
