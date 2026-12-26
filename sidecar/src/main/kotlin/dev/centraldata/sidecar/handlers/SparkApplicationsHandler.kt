package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.jetbrains.spark.monitoring.data.ApplicationInfo
import dev.centraldata.sidecar.requireText

private val SPARK_DATE_FORMAT = java.time.format.DateTimeFormatter
    .ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'GMT'")
    .withZone(java.time.ZoneOffset.UTC)

private fun sparkDate(params: JsonNode, key: String): String? =
    params.get(key)?.takeIf { it.isNumber || it.isTextual }?.asLong()
        ?.let { SPARK_DATE_FORMAT.format(java.time.Instant.ofEpochMilli(it)) }

class SparkApplicationsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val baseUrl = params.requireText("baseUrl")
        val body = get(baseUrl, "/api/v1/applications" + applicationsQuery(params), basicCredentials(params), params)
        return mapper.valueToTree(readModel<List<ApplicationInfo>>(body).map { it.withKnownTimes() })
    }

    private fun applicationsQuery(params: JsonNode): String {
        val query = mutableListOf<String>()
        listOf("minDate", "maxDate", "minEndDate", "maxEndDate").forEach { key ->
            sparkDate(params, key)?.let { query.add("$key=" + java.net.URLEncoder.encode(it, Charsets.UTF_8)) }
        }
        params.get("status")?.takeIf { it.isTextual }?.asText()
            ?.takeIf { it == "running" || it == "completed" }
            ?.let { query.add("status=$it") }
        params.get("limit")?.takeIf { it.isNumber || it.isTextual }?.asText()
            ?.let { query.add("limit=$it") }
        if (query.isEmpty()) return ""
        return "?" + query.joinToString("&")
    }
}
