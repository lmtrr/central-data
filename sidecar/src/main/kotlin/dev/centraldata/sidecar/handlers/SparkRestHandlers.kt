package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.jetbrains.spark.monitoring.data.ApplicationEnvironmentInfo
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
import java.net.URI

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
        val version = modelMapper.treeToValue(body, VersionInfo::class.java)
        return mapper.valueToTree(version)
    }
}

class SparkJobsHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/jobs"
    override fun read(body: JsonNode) =
        modelMapper.readValue(body.traverse(), object : TypeReference<List<JobData>>() {})
}

class SparkStagesHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/stages"
    override fun read(body: JsonNode) =
        modelMapper.readValue(body.traverse(), object : TypeReference<List<StageData>>() {})
}

class SparkStageTasksHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode): String {
        val stageId = params.requireText("stageId")
        val stageAttemptId = params.requireText("stageAttemptId")
        return "/stages/$stageId/$stageAttemptId/taskList?length=$TASK_LIST_LENGTH"
    }
    override fun read(body: JsonNode) =
        modelMapper.readValue(body.traverse(), object : TypeReference<List<TaskData>>() {})
    companion object { const val TASK_LIST_LENGTH = 500 }
}

class SparkExecutorsHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/allexecutors"
    override fun read(body: JsonNode) =
        modelMapper.readValue(body.traverse(), object : TypeReference<List<ExecutorSummary>>() {})
}

class SparkEnvironmentHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/environment"
    override fun read(body: JsonNode) =
        modelMapper.treeToValue(body, ApplicationEnvironmentInfo::class.java)!!
}

class SparkStorageHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun pathSuffix(params: JsonNode) = "/storage/rdd"
    override fun read(body: JsonNode) =
        modelMapper.readValue(body.traverse(), object : TypeReference<List<RDDStorageInfo>>() {})
}

class SparkSqlHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    // Spark returns only 20 executions when the request has no length.
    override fun pathSuffix(params: JsonNode) = "/sql?details=false&length=$SQL_LIST_LENGTH"
    override fun read(body: JsonNode) =
        modelMapper.readValue(body.traverse(), object : TypeReference<List<SqlExecutionInfo>>() {})
    companion object { const val SQL_LIST_LENGTH = 1000 }
}

class YarnInfoHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val body = get(params.requireText("baseUrl"), "/ws/v1/cluster/info", basicCredentials(params), params)
        return body.get("clusterInfo") ?: mapper.createObjectNode()
    }
}

data class DagStage(val stageId: Int, val skipped: Boolean, val dot: String)
data class DagEdge(val from: Long, val to: Long)
data class DagResult(val stages: List<DagStage>, val edges: List<DagEdge>)

internal fun parseDag(html: String): DagResult {
    val document = org.jsoup.Jsoup.parse(html)
    val metadata = document.getElementById("dag-viz-metadata")
        ?: throw RuntimeException("DAG metadata not found in the page")
    val stages = metadata.getElementsByClass("stage-metadata").map { element ->
        val dot = element.getElementsByClass("dot-file").first()?.text()
            ?: throw RuntimeException("DAG stage without dot content")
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
data class YarnLog(val total: Long, val text: String)

private val YARN_LOG_LENGTH = Regex("LogLength:(\\d+)")

internal fun parseYarnLog(body: String): YarnLog {
    val total = YARN_LOG_LENGTH.find(body)?.groupValues?.get(1)?.toLong()
        ?: throw RuntimeException("Unexpected YARN log response format")
    val contents = body.indexOf("LogContents:")
    if (contents < 0) throw RuntimeException("Unexpected YARN log response format")
    var text = body.substring(contents + "LogContents:".length)
    if (text.startsWith("\r\n")) text = text.substring(2)
    else if (text.startsWith("\n")) text = text.substring(1)
    val trailer = text.lastIndexOf("\nEnd of LogType:")
    if (trailer >= 0) text = text.substring(0, trailer)
    else if (text.startsWith("End of LogType:")) text = ""
    return YarnLog(total, text)
}

private val LOG_HEADER = Regex("==== Bytes (\\d+)-(\\d+) of (\\d+) of .* ====")

internal fun parseLogChunk(body: String): LogChunk {
    val match = LOG_HEADER.find(body) ?: throw RuntimeException("Unexpected log response format")
    val (start, end, total) = match.destructured
    return LogChunk(start.toLong(), end.toLong(), total.toLong(), body.substring(match.range.last + 1))
}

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

        val cacheKey = "$baseUrl|${appPath(params)}"
        val now = System.currentTimeMillis()
        var executors = executorsCache[cacheKey]
            ?.takeIf { now - it.first < EXECUTORS_CACHE_MS }?.second
        if (executors == null || executors.none { it.id == executorId }) {
            val body = get(baseUrl, appPath(params) + "/allexecutors", credentials, params)
            executors = modelMapper.readValue(
                body.traverse(), object : TypeReference<List<ExecutorSummary>>() {})
            executorsCache[cacheKey] = now to executors
        }
        val executor = executors.firstOrNull { it.id == executorId }
        val logUrl = executor?.executorLogs?.get(logType)
            ?: throw RuntimeException("No $logType log for executor $executorId")
        val logUri = URI.create(logUrl)
        val yarn = YARN_CONTAINERLOGS.find(logUri.rawPath)
        if (yarn != null) {
            return mapper.valueToTree(
                yarnLogChunk(params, executor.active, yarn, byteLength, offset, credentials))
        }

        val range = if (offset == null) "byteLength=$byteLength"
            else "offset=$offset&byteLength=$byteLength"
        val query = "appId=${encode(appId)}&executorId=${encode(executorId)}&logType=${encode(logType)}&$range"
        var logBase = "${logUri.scheme}://${logUri.authority}"
        var logPath = "${logUri.rawPath.replace(LOG_PAGE_SEGMENT, "log/")}?$query"
        val masterUrl = params.get("masterUrl")?.takeIf { it.isTextual }?.asText().orEmpty()
        if (masterUrl.isNotEmpty()) {
            workerIdFor(masterUrl, logUri, credentials, params)?.let { workerId ->
                logBase = masterUrl.trimEnd('/') + "/proxy/$workerId"
                logPath = "/log/?$query"
            }
        }
        val text = getText(logBase, logPath, credentials, params)
        return mapper.valueToTree(parseLogChunk(text))
    }

    private fun yarnLogChunk(
        params: JsonNode,
        executorActive: Boolean,
        match: MatchResult,
        byteLength: Long,
        offset: Long?,
        credentials: BasicCredentials?,
    ): LogChunk {
        val nodeManager = params.get("nodeManagerUrl")?.takeIf { it.isTextual }?.asText()?.trimEnd('/').orEmpty()
        val jobHistory = params.get("jobHistoryUrl")?.takeIf { it.isTextual }?.asText()?.trimEnd('/').orEmpty()
        if (nodeManager.isEmpty() || jobHistory.isEmpty()) {
            throw RpcException(RpcErrorCodes.YARN_LOGS_UNAVAILABLE,
                "Set the NodeManager and JobHistory URLs on this connection to read YARN executor logs.")
        }
        val (containerId, file) = match.destructured
        val jhsPath = "/ws/v1/history/containerlogs/$containerId/$file"
        val nmPath = "/ws/v1/node/containerlogs/$containerId/$file"
        val fetch = { size: Long ->
            val q = "?size=-$size"
            if (executorActive) {
                try {
                    getText(nodeManager, nmPath + q, credentials, params)
                } catch (e: Exception) {
                    getText(jobHistory, jhsPath + q, credentials, params)
                }
            } else {
                getText(jobHistory, jhsPath + q, credentials, params)
            }
        }
        if (offset == null) {
            val parsed = parseYarnLog(fetch(byteLength))
            return LogChunk(parsed.total - parsed.text.length, parsed.total, parsed.total, parsed.text)
        }
        val parsed = parseYarnLog(fetch(byteLength))
        val total = parsed.total
        val newBytes = total - offset
        if (newBytes <= 0) return LogChunk(total, total, total, "")
        if (newBytes <= parsed.text.length) {
            val text = parsed.text.takeLast(newBytes.toInt())
            return LogChunk(offset, total, total, text)
        }
        val wide = parseYarnLog(fetch(newBytes))
        val text = wide.text.take(byteLength.toInt())
        return LogChunk(offset, offset + text.length, wide.total, text)
    }

    private fun workerIdFor(masterUrl: String, logUri: URI, credentials: BasicCredentials?, params: JsonNode): String? {
        val now = System.currentTimeMillis()
        val cached = workersCache[masterUrl]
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
        workersCache[masterUrl] = now to map
        return map[logUri.authority]
    }

    private fun encode(value: String) = java.net.URLEncoder.encode(value, Charsets.UTF_8)

    companion object {
        const val DEFAULT_LOG_BYTES = 65536L
        const val WORKER_CACHE_MS = 60_000L
        const val EXECUTORS_CACHE_MS = 30_000L
        val LOG_PAGE_SEGMENT = Regex("logPage/?$")
        val YARN_CONTAINERLOGS = Regex("/node/containerlogs/([^/]+)/[^/]+/([^/?]+)")
    }
}
