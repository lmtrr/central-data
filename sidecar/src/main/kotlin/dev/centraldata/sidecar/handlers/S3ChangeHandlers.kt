package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.optionalName
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.services.s3.S3Client
import java.net.HttpURLConnection

internal val CONDITION_FAILURES = setOf(HttpURLConnection.HTTP_PRECON_FAILED, HttpURLConnection.HTTP_CONFLICT)

abstract class S3ChangeHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    // Not each S3-compatible server supports a conditional write. A connection to AWS has no endpoint.
    protected fun supportsConditions(params: JsonNode): Boolean = params.optionalName("endpoint") == null

    protected fun refuseExisting(s3: S3Client, bucket: String, key: String) {
        try {
            s3.headObject { it.bucket(bucket).key(key) }
        } catch (e: AwsServiceException) {
            if (e.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return
            throw e
        }
        throw alreadyExists(key)
    }
}

class S3MkdirHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = newFolderKey(params)
        withS3(params, metadataLimit(params)) { s3 ->
            refuseExisting(s3, bucket, key)
            s3.putObject({ it.bucket(bucket).key(key) }, RequestBody.empty())
        }
        return mapper.createObjectNode()
    }
}
