package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request
import java.net.URI

internal fun registerS3(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("s3.list", S3ListHandler(mapper))
}

class S3ListHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        val bucket = params.requireText("bucket")
        val region = params.requireText("region")
        val prefix = params?.get("prefix")?.takeIf { it.isTextual }?.asText()
        val endpoint = params?.get("endpoint")?.takeIf { it.isTextual }?.asText()

        val builder = S3Client.builder().region(Region.of(region))
        if (endpoint != null) builder.endpointOverride(URI.create(endpoint)).forcePathStyle(true)
        builder.build().use { s3 ->
            val request = ListObjectsV2Request.builder()
                .bucket(bucket)
                .prefix(prefix)
                .maxKeys(MAX_KEYS)
                .build()
            val response = s3.listObjectsV2(request)
            val objects = response.contents().map {
                mapOf("key" to it.key(), "size" to it.size(), "lastModified" to it.lastModified().toString())
            }
            return mapper.valueToTree(objects)
        }
    }

    companion object {
        const val MAX_KEYS = 1000
    }
}
