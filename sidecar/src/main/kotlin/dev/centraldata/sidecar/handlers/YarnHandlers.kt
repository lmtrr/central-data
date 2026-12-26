package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.jetbrains.hadoop.monitoring.rest.resourcemanager.dao.AppsInfo
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection.HTTP_INTERNAL_ERROR
import java.net.URI
import java.net.URLEncoder

// Hadoop uses only this status, also when no ResourceManager is active (RMWebAppFilter).
private const val STANDBY_REDIRECT = 307

abstract class ResourceManagerHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override val userField = "YARN user"

    protected fun yarnUser(params: JsonNode?): String? = params.optionalText("yarnUser")

    // A cluster without a login takes the name in the address as the user. It can refuse a request without a name.
    protected fun withUser(path: String, user: String?): String {
        if (user == null) return path
        val separator = if ('?' in path) "&" else "?"
        return "$path${separator}user.name=${URLEncoder.encode(user, Charsets.UTF_8)}"
    }

    protected fun cluster(params: JsonNode?, path: String, method: String = "GET", body: JsonNode? = null): JsonNode {
        val baseUrl = params.requireText("baseUrl")
        try {
            return sendJson(method, baseUrl, "/ws/v1/cluster${withUser(path, yarnUser(params))}", basicCredentials(params), body, params)
        } catch (e: HttpStatusException) {
            if (e.status == STANDBY_REDIRECT) throw standbyServer(RESOURCE_MANAGER, params)
            val uri = URI.create(baseUrl)
            if (isProxyFailure(e.status, method, uri, params)) throw UnreachableServerException(uri, e.message.orEmpty(), e)
            throw e
        }
    }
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

class YarnMetricsHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val body = cluster(params, "/metrics")
        return body.get("clusterMetrics") ?: mapper.createObjectNode()
    }
}

private val YARN_APPLICATION_ID = Regex("application_\\d+_\\d+")

private fun requireApplicationId(params: JsonNode?): String {
    val appId = params.requireText("appId")
    if (!YARN_APPLICATION_ID.matches(appId)) throw InvalidParamsException("Invalid application ID: $appId")
    return appId
}

class YarnAttemptsHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val path = "/apps/${requireApplicationId(params)}/appattempts"
        val body = cluster(params, path)
        // YARN gives null in place of an empty list.
        return body.path("appAttempts").get("appAttempt")?.takeIf { it.isArray } ?: mapper.createArrayNode()
    }
}

abstract class YarnChangeHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    protected fun change(params: JsonNode?, item: String, value: String, action: String): JsonNode {
        val loginName = params.optionalText("username").takeIf { yarnUser(params) == null }
        val path = withUser("/apps/${requireApplicationId(params)}/$item", loginName)
        return try {
            cluster(params, path, "PUT", mapper.createObjectNode().put(item, value))
        } catch (e: HttpStatusException) {
            if (e.status != 401 && e.status != 403) throw e
            throw RuntimeException("YARN refused the request (HTTP ${e.status}). " +
                "The cluster must allow your user to $action this application." +
                if (yarnUser(params) == null && loginName == null) " If the cluster has no login, enter a YARN user in the connection." else "")
        }
    }
}

class YarnApplicationKillHandler(mapper: ObjectMapper) : YarnChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode = change(params, "state", "KILLED", "stop")
}

class YarnApplicationMoveHandler(mapper: ObjectMapper) : YarnChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val queue = params.requireText("queue")
        return try {
            change(params, "queue", queue, "move")
        } catch (e: HttpStatusException) {
            // YARN gives an error of the server without a reason when the scheduler refuses the move.
            if (e.status < HTTP_INTERNAL_ERROR || e.reason != null) throw e
            throw RuntimeException("YARN did not move the application to $queue (HTTP ${e.status}) and gave no reason. " +
                "The queue can be full or stopped, or your user has no permission for it.")
        }
    }
}

class YarnNodesHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val body = cluster(params, "/nodes")
        return body.get("nodes")?.get("node") ?: mapper.createArrayNode()
    }
}

data class YarnQueue(
    val name: String,
    val path: String,
    val depth: Int,
    val state: String?,
    val capacity: Double?,
    val usedCapacity: Double?,
    val maxCapacity: Double?,
    val numApplications: Int?,
    val usedMemoryMB: Long?,
    val usedVCores: Long?,
)

data class YarnScheduler(val type: String, val queues: List<YarnQueue>)

// Capacity queues nest under "queues", fair queues under "childQueues". The FIFO scheduler has one queue without a name.
internal fun flattenQueues(info: JsonNode): List<YarnQueue> {
    val rows = mutableListOf<YarnQueue>()
    fun visit(queue: JsonNode, depth: Int, parentPath: String?) {
        val row = queueRow(queue, depth, parentPath)
        rows.add(row)
        childQueues(queue).forEach { visit(it, depth + 1, row.path) }
    }
    visit(info.get("rootQueue") ?: info, 0, null)
    return rows
}

// Hadoop 2.7 gives "childQueues" as a plain array. Newer versions put the queues in "queue".
private fun childQueues(queue: JsonNode): List<JsonNode> {
    val children = queue.get("queues") ?: queue.get("childQueues") ?: return emptyList()
    val list = children.get("queue") ?: children
    return (if (list.isArray) list.toList() else listOf(list)).filter { it.has("queueName") }
}

// The name of a fair queue is its full path. In Hadoop 3.2 and older, a capacity queue gives only the last part of its path.
private fun pathFromName(name: String, parentPath: String?): String =
    if (parentPath == null || name.startsWith("$parentPath.")) name else "$parentPath.$name"

private fun queueRow(queue: JsonNode, depth: Int, parentPath: String?): YarnQueue {
    val name = queue.get("queueName")?.asText() ?: DEFAULT_QUEUE
    val used = queue.get("resourcesUsed") ?: queue.get("usedResources")
    // The FIFO scheduler gives a part of 1, and the other schedulers give percent.
    val scale = if (queue.path("type").asText() == FIFO_SCHEDULER) FULL_PERCENT else 1.0
    return YarnQueue(
        name = name,
        path = queue.get("queuePath")?.asText() ?: pathFromName(name, parentPath),
        depth = depth,
        state = (queue.get("state") ?: queue.get("qstate"))?.asText(),
        capacity = queue.get("capacity")?.asDouble()?.times(scale) ?: memoryPercent(queue, FAIR_SHARE, "clusterResources"),
        usedCapacity = queue.get("usedCapacity")?.asDouble()?.times(scale) ?: memoryPercent(queue, "usedResources", FAIR_SHARE),
        maxCapacity = queue.get("maxCapacity")?.asDouble() ?: memoryPercent(queue, "maxResources", "clusterResources"),
        numApplications = queue.int("numApplications") ?: fairApplications(queue),
        usedMemoryMB = (used?.get("memory") ?: queue.get("usedNodeCapacity"))?.asLong(),
        usedVCores = used?.get("vCores")?.asLong(),
    )
}

private fun fairApplications(queue: JsonNode): Int? =
    queue.int("numActiveApps")?.let { it + (queue.int("numPendingApps") ?: 0) }

/** A fair queue gives amounts of memory, and the other schedulers give percent. */
private fun memoryPercent(queue: JsonNode, part: String, whole: String): Double? {
    fun memory(name: String) = queue.path(name).path("memory").takeIf { it.isNumber }?.asDouble()
    val total = memory(whole)?.takeIf { it > 0 } ?: return null
    return memory(part)?.let { it / total * FULL_PERCENT }
}

private const val DEFAULT_QUEUE = "default"
private const val FAIR_SHARE = "steadyFairResources"
private const val FIFO_SCHEDULER = "fifoScheduler"
private const val FULL_PERCENT = 100.0

class YarnSchedulerHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val body = cluster(params, "/scheduler")
        val info = body.get("scheduler")?.get("schedulerInfo") ?: throw UnreadableAnswerException()
        return mapper.valueToTree(YarnScheduler(info.get("type")?.asText().orEmpty(), flattenQueues(info)))
    }
}

private val YARN_STATES = Regex("[A-Z_]+(,[A-Z_]+)*")

class YarnApplicationsHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val states = params?.get("states")?.takeIf { it.isTextual }?.asText()?.takeIf { YARN_STATES.matches(it) }
        // The app does not show the resource requests. On a busy cluster they are most of the answer.
        val query = "?deSelects=resourceRequests" + states?.let { "&states=$it" }.orEmpty()
        val body = cluster(params, "/apps$query")
        val apps = body.get("apps")
        if (apps == null || apps.isNull) return mapper.createArrayNode()
        val appsInfo = readModel<AppsInfo>(apps)
        return mapper.valueToTree(appsInfo.app)
    }
}
