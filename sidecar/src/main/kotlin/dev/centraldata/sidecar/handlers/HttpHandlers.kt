package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.module.SimpleModule
import com.jetbrains.hadoop.monitoring.rest.resourcemanager.dao.AppsInfo
import com.jetbrains.spark.monitoring.data.ApplicationInfo
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

abstract class HttpGetHandler(protected val mapper: ObjectMapper) : RpcHandler {
    protected val modelMapper: ObjectMapper = mapper.copy()
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
        .registerModule(SimpleModule().addDeserializer(java.util.Date::class.java, LenientDateDeserializer()))
    protected val client: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(CONNECT_TIMEOUT_SECONDS))
        .build()

    protected fun get(baseUrl: String, path: String): JsonNode {
        val request = HttpRequest.newBuilder(URI.create(baseUrl.trimEnd('/') + path))
            .timeout(Duration.ofSeconds(REQUEST_TIMEOUT_SECONDS))
            .GET()
            .build()
        val response = client.send(request, HttpResponse.BodyHandlers.ofString())
        if (response.statusCode() !in 200..299) {
            throw RuntimeException("HTTP ${response.statusCode()} from ${request.uri()}")
        }
        return mapper.readTree(response.body())
    }

    companion object {
        const val CONNECT_TIMEOUT_SECONDS = 10L
        const val REQUEST_TIMEOUT_SECONDS = 30L
    }
}

class SparkApplicationsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val baseUrl = params.requireText("baseUrl")
        val body = get(baseUrl, "/api/v1/applications")
        val applications: List<ApplicationInfo> = modelMapper.readValue(
            body.traverse(), object : TypeReference<List<ApplicationInfo>>() {})
        return mapper.valueToTree(applications)
    }
}

class YarnApplicationsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        val baseUrl = params.requireText("baseUrl")
        val body = get(baseUrl, "/ws/v1/cluster/apps")
        val apps = body.get("apps")
        if (apps == null || apps.isNull) return mapper.createArrayNode()
        val appsInfo = modelMapper.treeToValue(apps, AppsInfo::class.java)
        return mapper.valueToTree(appsInfo.app)
    }
}
