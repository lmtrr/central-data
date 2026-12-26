package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import org.jsoup.Jsoup

data class DagStage(val dot: String)
data class DagEdge(val from: Long, val to: Long)
data class DagResult(val stages: List<DagStage>, val edges: List<DagEdge>)

private const val GRAPH_ID = "dag-viz-metadata"
private const val MISSING_GRAPH =
    "The page of the Spark server has no graph. A proxy can need a login, or the server has removed the data."

internal fun parseDag(html: String): DagResult {
    val document = Jsoup.parse(html)
    val metadata = document.getElementById(GRAPH_ID)
        ?: throw RuntimeException(MISSING_GRAPH)
    val stages = metadata.getElementsByClass("stage-metadata").map { element ->
        val dot = element.getElementsByClass("dot-file").first()?.text()
            ?: throw RuntimeException(MISSING_GRAPH)
        DagStage(dot)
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

    // The UI of a running application has the same pages without the path of the history server. It redirects that path
    // to its list of jobs, and the YARN proxy follows this redirect.
    private fun graphPage(params: JsonNode, page: String): String {
        // The history server redirects to the same address after it loaded the application.
        val historyPage = historyPage(params, page) ?: historyPage(params, page)
        if (historyPage != null && GRAPH_ID in historyPage) return historyPage
        return try {
            getText(params.requireText("baseUrl"), "/$page", basicCredentials(params), params)
        } catch (e: HttpStatusException) {
            historyPage ?: throw e
        }
    }

    private fun historyPage(params: JsonNode, page: String): String? = try {
        getText(params.requireText("baseUrl"), historyPath(params) + page, basicCredentials(params), params)
    } catch (e: HttpStatusException) {
        if (e.status !in REDIRECTS) throw e
        null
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
