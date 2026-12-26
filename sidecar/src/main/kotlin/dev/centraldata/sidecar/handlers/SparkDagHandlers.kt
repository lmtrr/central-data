package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import org.jsoup.Jsoup

data class DagStage(val stageId: Int, val skipped: Boolean, val dot: String)
data class DagEdge(val from: Long, val to: Long)
data class DagResult(val stages: List<DagStage>, val edges: List<DagEdge>)

private const val MISSING_GRAPH =
    "The page of the Spark server has no graph. A proxy can need a login, or the server has removed the data."

internal fun parseDag(html: String): DagResult {
    val document = Jsoup.parse(html)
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
    val attemptId = params.optionalText("attemptId").orEmpty()
    if (attemptId.isEmpty()) return "/history/$appId/"
    return "/history/$appId/$attemptId/"
}
