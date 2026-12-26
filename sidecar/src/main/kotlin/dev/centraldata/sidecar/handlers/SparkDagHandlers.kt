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

abstract class SparkDagHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return mapper.valueToTree(parseDag(graphPage(params, page(params))))
    }

    protected abstract fun page(params: JsonNode): String

    // The UI of a running application has the same pages without the path of the history server, and redirects that path.
    private fun graphPage(params: JsonNode, page: String): String {
        val baseUrl = params.requireText("baseUrl")
        val credentials = basicCredentials(params)
        return try {
            getText(baseUrl, historyPath(params) + page, credentials, params)
        } catch (e: HttpStatusException) {
            if (e.status !in REDIRECTS) throw e
            getText(baseUrl, "/$page", credentials, params)
        }
    }
}

class SparkDagJobHandler(mapper: ObjectMapper) : SparkDagHandler(mapper) {
    override fun page(params: JsonNode) = "jobs/job/?id=${params.requireText("jobId")}"
}

class SparkDagStageHandler(mapper: ObjectMapper) : SparkDagHandler(mapper) {
    override fun page(params: JsonNode) =
        "stages/stage/?id=${params.requireText("stageId")}&attempt=${params.requireText("stageAttemptId")}"
}

private fun historyPath(params: JsonNode): String {
    val appId = params.requireText("appId")
    val attemptId = params.optionalText("attemptId").orEmpty()
    if (attemptId.isEmpty()) return "/history/$appId/"
    return "/history/$appId/$attemptId/"
}
