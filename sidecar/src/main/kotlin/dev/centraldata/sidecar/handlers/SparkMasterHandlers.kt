package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection.HTTP_MOVED_TEMP
import java.net.URLEncoder

private const val ALIVE = "ALIVE"
private const val NO_WORKER = "None"
private const val STOP_CHECKS = 7
private const val STOP_CHECK_INTERVAL_MS = 500L
private const val NOT_A_MASTER = "This URL does not give the data of a Spark master. " +
    "Use the URL of the master web UI, for example http://master:8080."

internal fun registerSparkMaster(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, read: SparkMasterHandler.(JsonNode?) -> Any) =
        dispatcher.register(method, SparkMasterHandler(mapper, read))

    register("sparkMaster.state") { params -> state(params) }
    register("sparkMaster.application.kill") { params -> killApplication(params) }
    register("sparkMaster.driver.kill") { params -> killDriver(params) }
}

data class SparkMasterState(val url: String?, val status: String?, val aliveWorkers: Int?, val cores: Int?, val coresUsed: Int?,
    val memoryMB: Long?, val memoryUsedMB: Long?, val workers: List<SparkWorker>,
    val applications: List<SparkMasterApplication>, val drivers: List<SparkMasterDriver>)

data class SparkWorker(val id: String, val host: String?, val port: Int?, val webUiAddress: String?, val state: String?,
    val cores: Int?, val coresUsed: Int?, val memoryMB: Long?, val memoryUsedMB: Long?, val lastHeartbeat: Long?)

/** Something that the master can stop. */
interface Stoppable {
    val id: String
    val active: Boolean
    val state: String?
}

data class SparkMasterApplication(override val id: String, override val active: Boolean, val name: String?, val user: String?,
    override val state: String?, val cores: Int?, val memoryPerExecutorMB: Long?, val startTime: Long?, val duration: Long?) : Stoppable

data class SparkMasterDriver(override val id: String, override val active: Boolean, val mainClass: String?, override val state: String?,
    val cores: Int?, val memoryMB: Long?, val worker: String?, val startTime: Long?) : Stoppable

/** Reads the JSON page of the web UI of a Spark standalone master. */
internal class SparkMasterHandler(
    mapper: ObjectMapper, private val read: SparkMasterHandler.(JsonNode?) -> Any,
) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode = mapper.valueToTree(read(params))

    fun state(params: JsonNode?): SparkMasterState {
        val body = masterJson(params)
        if (body.path("workers").isArray) return masterState(body)
        val masterUrl = body.text("masterwebuiurl") ?: throw IllegalStateException(NOT_A_MASTER)
        throw IllegalStateException("This URL is the web UI of a Spark worker. Use the URL of its master: $masterUrl")
    }

    private fun masterJson(params: JsonNode?): JsonNode = try {
        get(params.requireText("baseUrl"), "/json/", basicCredentials(params), params)
    } catch (_: InvalidJsonException) {
        throw IllegalStateException(NOT_A_MASTER)
    } catch (e: HttpStatusException) {
        // The web UI of an application redirects each unknown path to its jobs page.
        if (e.status != HTTP_MOVED_TEMP) throw e
        throw IllegalStateException(NOT_A_MASTER)
    }

    fun killApplication(params: JsonNode?): Any = stop(params, "app", requireId(params, "appId")) { it.applications }

    fun killDriver(params: JsonNode?): Any = stop(params, "driver", requireId(params, "driverId")) { it.drivers }

    // The settings of the master can change the format of the IDs.
    private fun requireId(params: JsonNode?, name: String): String =
        params.requireText(name).ifBlank { throw InvalidParamsException("Invalid $name: the ID is empty") }

    private fun stop(params: JsonNode?, kind: String, id: String, items: (SparkMasterState) -> List<Stoppable>): Any {
        fun find() = items(aliveState(params)).find { it.id == id }
        // The master gives the same answer to a stop of an ID that it does not know.
        val before = find() ?: throw IllegalStateException("The master does not know $id. Refresh to see the present list.")
        check(before.active) { "$id ended already with the state ${before.state}." }
        requestStop(params, "/$kind/kill/?id=${URLEncoder.encode(id, Charsets.UTF_8)}&terminate=true")
        repeat(STOP_CHECKS) { attempt ->
            if (attempt > 0) Thread.sleep(STOP_CHECK_INTERVAL_MS)
            val now = find()
            if (now?.active != true) return mapOf("state" to now?.state)
        }
        throw IllegalStateException("$id is still active. A driver can need more time to end. If it stays active, " +
            "the setting spark.ui.killEnabled of the master or the permissions of your user can be the reason.")
    }

    // The master redirects to its start page also when it refuses the request. The redirect can name a host
    // that this Mac cannot reach, so the client must not follow it.
    private fun requestStop(params: JsonNode?, path: String) {
        try {
            send("POST", params.requireText("baseUrl"), path, basicCredentials(params), params = params)
        } catch (e: HttpStatusException) {
            if (e.status != HTTP_MOVED_TEMP) throw e
        }
    }

    // A standby master has empty lists, so these lists do not show that something stopped.
    private fun aliveState(params: JsonNode?): SparkMasterState = state(params).also {
        check(it.status == ALIVE) { "The master cannot stop this now, because its status is ${it.status}." }
    }
}

private fun JsonNode.long(name: String): Long? = path(name).takeIf { it.isNumber }?.asLong()

private fun masterState(body: JsonNode) = SparkMasterState(
    body.text("url"), body.text("status"), body.int("aliveworkers"), body.int("cores"), body.int("coresused"),
    body.long("memory"), body.long("memoryused"), body.path("workers").map(::worker),
    body.path("activeapps").map { application(it, true) } + body.path("completedapps").map { application(it, false) },
    body.path("activedrivers").map { driver(it, true) } + body.path("completeddrivers").map { driver(it, false) })

private fun worker(body: JsonNode) = SparkWorker(
    body.path("id").asText(), body.text("host"), body.int("port"), body.text("webuiaddress"), body.text("state"),
    body.int("cores"), body.int("coresused"), body.long("memory"), body.long("memoryused"), body.long("lastheartbeat"))

// Spark 2.4 gives the memory of an executor as "memoryperslave".
private fun application(body: JsonNode, active: Boolean) = SparkMasterApplication(
    body.path("id").asText(), active, body.text("name"), body.text("user"), body.text("state"), body.int("cores"),
    body.long("memoryperexecutor") ?: body.long("memoryperslave"), body.long("starttime"), body.long("duration"))

// The start time of a driver is a text, but the start time of an application is a number.
private fun driver(body: JsonNode, active: Boolean) = SparkMasterDriver(
    body.path("id").asText(), active, body.text("mainclass"), body.text("state"), body.int("cores"), body.long("memory"),
    body.text("worker")?.takeIf { it != NO_WORKER }, body.path("starttime").asText().toLongOrNull())
