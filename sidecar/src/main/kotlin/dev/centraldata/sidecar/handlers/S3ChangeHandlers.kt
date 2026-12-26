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
        if (exists(s3, bucket, key)) throw alreadyExists(key)
    }

    private fun exists(s3: S3Client, bucket: String, key: String): Boolean = try {
        s3.headObject { it.bucket(bucket).key(key) }
        true
    } catch (e: AwsServiceException) {
        when (e.statusCode()) {
            HttpURLConnection.HTTP_NOT_FOUND -> false
            // AWS also gives this status for a missing object when a policy lets the user list only one folder.
            HttpURLConnection.HTTP_FORBIDDEN -> isListed(s3, bucket, key)
            else -> throw e
        }
    }

    // The list is in the order of the keys, so the key itself comes before the longer keys.
    private fun isListed(s3: S3Client, bucket: String, key: String): Boolean =
        s3.listObjectsV2(listRequest(bucket, key).maxKeys(1).build()).contents().firstOrNull()?.key() == key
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
