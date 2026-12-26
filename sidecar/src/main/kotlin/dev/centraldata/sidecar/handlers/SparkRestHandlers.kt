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
import dev.centraldata.sidecar.model.SqlExecutionInfo
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection

internal fun appPath(params: JsonNode): String {
    val appId = params.requireText("appId")
    val attemptId = params.optionalText("attemptId").orEmpty()
    if (attemptId.isEmpty()) return "/api/v1/applications/$appId"
    return "/api/v1/applications/$appId/$attemptId"
}

abstract class SparkAppHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = get(params.requireText("baseUrl"), appPath(params) + pathSuffix(params), basicCredentials(params), params)
        return mapper.valueToTree<JsonNode>(read(body))
    }

    protected fun nullWhenMissing(read: () -> JsonNode): JsonNode =
        try {
            read()
        } catch (e: HttpStatusException) {
            if (e.status != HttpURLConnection.HTTP_NOT_FOUND) throw e
            mapper.nullNode()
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
    override fun handle(params: JsonNode?): JsonNode = nullWhenMissing { super.handle(params) }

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

/** The result is null when no task of the stage ended with success. */
class SparkStageSummaryHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode = nullWhenMissing { super.handle(params) }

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

abstract class SparkSqlServiceHandler(mapper: ObjectMapper) : SparkAppHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode =
        try {
            super.handle(params)
        } catch (e: HttpStatusException) {
            val version = if (e.status == HttpURLConnection.HTTP_NOT_FOUND) serverVersion(params) else null
            if (version == null || !isBeforeSqlService(version)) throw e
            throw RuntimeException("Spark $version does not give the SQL queries of an application. This needs Spark $FIRST_MAJOR.$FIRST_MINOR or later.", e)
        }

    private fun serverVersion(params: JsonNode?): String? =
        runCatching { SparkVersionHandler(mapper).handle(params).path("spark").textValue() }.getOrNull()

    private fun isBeforeSqlService(version: String): Boolean {
        val (major, minor) = MAJOR_MINOR.find(version)?.destructured?.toList()?.map(String::toInt) ?: return false
        return major < FIRST_MAJOR || (major == FIRST_MAJOR && minor < FIRST_MINOR)
    }

    private companion object {
        val MAJOR_MINOR = Regex("""^(\d+)\.(\d+)""")
        const val FIRST_MAJOR = 3
        const val FIRST_MINOR = 1
    }
}

class SparkSqlHandler(mapper: ObjectMapper) : SparkSqlServiceHandler(mapper) {
    // Spark returns only 20 executions when the request has no length.
    override fun pathSuffix(params: JsonNode) = "/sql?details=false&length=$SQL_LIST_LENGTH"
    override fun read(body: JsonNode) = readModel<List<SqlExecutionInfo>>(body)
    companion object { const val SQL_LIST_LENGTH = 1000 }
}

class SparkSqlExecutionHandler(mapper: ObjectMapper) : SparkSqlServiceHandler(mapper) {
    override fun pathSuffix(params: JsonNode) =
        "/sql/${params.requireText("executionId")}?details=true&planDescription=true"
    override fun read(body: JsonNode) = body
}
