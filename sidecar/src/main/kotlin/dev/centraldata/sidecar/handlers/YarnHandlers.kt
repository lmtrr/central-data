package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.net.URI

// Hadoop uses only this status, also when no ResourceManager is active (RMWebAppFilter).
private const val STANDBY_REDIRECT = 307

abstract class ResourceManagerHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    protected fun cluster(params: JsonNode?, path: String, method: String = "GET", body: JsonNode? = null): JsonNode {
        val baseUrl = params.requireText("baseUrl")
        try {
            return sendJson(method, baseUrl, "/ws/v1/cluster$path", basicCredentials(params), body, params)
        } catch (e: HttpStatusException) {
            if (e.status == STANDBY_REDIRECT) throw standbyServer(RESOURCE_MANAGER, params)
            val uri = URI.create(baseUrl)
            if (isProxyFailure(e.status, method, uri, params)) throw UnreachableServerException(uri, e.message.orEmpty(), e)
            throw e
        }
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

class YarnApplicationKillHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val appId = requireApplicationId(params)
        val body = mapper.createObjectNode().put("state", "KILLED")
        return try {
            cluster(params, "/apps/$appId/state${userQuery(params)}", "PUT", body)
        } catch (e: HttpStatusException) {
            if (e.status != 401 && e.status != 403) throw e
            throw RuntimeException("YARN refused the request (HTTP ${e.status}). " +
                "The cluster must allow your user to stop this application.")
        }
    }

    private fun userQuery(params: JsonNode?): String {
        val user = params?.get("username")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() } ?: return ""
        return "?user.name=" + java.net.URLEncoder.encode(user, Charsets.UTF_8)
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
    fun visit(queue: JsonNode, depth: Int) {
        rows.add(queueRow(queue, depth))
        childQueues(queue).forEach { visit(it, depth + 1) }
    }
    visit(info.get("rootQueue") ?: info, 0)
    return rows
}

// Hadoop 2.7 gives "childQueues" as a plain array. Newer versions put the queues in "queue".
private fun childQueues(queue: JsonNode): List<JsonNode> {
    val children = queue.get("queues") ?: queue.get("childQueues") ?: return emptyList()
    val list = children.get("queue") ?: children
    return (if (list.isArray) list.toList() else listOf(list)).filter { it.has("queueName") }
}

private fun queueRow(queue: JsonNode, depth: Int): YarnQueue {
    val name = queue.get("queueName")?.asText() ?: DEFAULT_QUEUE
    val used = queue.get("resourcesUsed") ?: queue.get("usedResources")
    val applications = queue.get("numApplications") ?: queue.get("numActiveApps")
    return YarnQueue(
        name = name,
        path = queue.get("queuePath")?.asText() ?: name,
        depth = depth,
        state = (queue.get("state") ?: queue.get("qstate"))?.asText(),
        capacity = queue.get("capacity")?.asDouble(),
        usedCapacity = queue.get("usedCapacity")?.asDouble(),
        maxCapacity = queue.get("maxCapacity")?.asDouble(),
        numApplications = applications?.asInt(),
        usedMemoryMB = used?.get("memory")?.asLong(),
        usedVCores = used?.get("vCores")?.asLong(),
    )
}

private const val DEFAULT_QUEUE = "default"

class YarnSchedulerHandler(mapper: ObjectMapper) : ResourceManagerHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val body = cluster(params, "/scheduler")
        val info = body.get("scheduler")?.get("schedulerInfo")
            ?: throw RuntimeException("Unexpected scheduler response format")
        return mapper.valueToTree(YarnScheduler(info.get("type")?.asText().orEmpty(), flattenQueues(info)))
    }
}
