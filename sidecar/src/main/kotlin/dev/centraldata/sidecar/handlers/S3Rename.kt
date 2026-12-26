package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.HeadObjectResponse
import java.net.HttpURLConnection

/** S3 has no rename. The server copies the object, and then the app deletes the old one. */
class S3RenameHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = objectKey(params)
        val destination = renameDestination(params, key)
        // The server can need a long time to copy a large object.
        withS3(params, limit = null) { s3 ->
            refuseExisting(s3, bucket, destination)
            val source = s3.headObject { it.bucket(bucket).key(key) }
            if ((source.contentLength() ?: 0L) > MAX_COPY_BYTES) throw RuntimeException("S3 cannot rename an object that is larger than 5 GB.")
            val conditional = supportsConditions(params)
            copy(s3, bucket, key, destination, source, conditional)
            deleteSource(s3, bucket, key, destination, source.eTag(), conditional)
        }
        return mapper.createObjectNode()
    }

    private fun copy(s3: S3Client, bucket: String, key: String, destination: String, source: HeadObjectResponse,
                     conditional: Boolean) {
        try {
            s3.copyObject { request ->
                request.sourceBucket(bucket).sourceKey(key).destinationBucket(bucket).destinationKey(destination)
                    .copySourceIfMatch(source.eTag())
                    // S3 does not copy these two settings from the old object.
                    .storageClass(source.storageClassAsString())
                    .serverSideEncryption(source.serverSideEncryptionAsString()).ssekmsKeyId(source.ssekmsKeyId())
                // This version of the SDK has no setter for this condition of a copy.
                if (conditional) request.overrideConfiguration { it.putHeader("If-None-Match", "*") }
            }
        } catch (e: AwsServiceException) {
            if (e.statusCode() !in CONDITION_FAILURES) throw e
            // The status is the same for the condition of the old object and of the new one.
            refuseCopy(s3, bucket, key, destination, source, e)
            throw RuntimeException("A different program changed $key or $destination during the rename. The old object stays. Try again.", e)
        }
    }

    /**
     * After a lost answer, [destination] can be the copy of this rename. But a different program can also make the same
     * copy, and nothing shows the difference. So the rename must not continue and delete the old object.
     */
    private fun refuseCopy(s3: S3Client, bucket: String, key: String, destination: String, source: HeadObjectResponse,
                           conflict: AwsServiceException) {
        val target = try {
            s3.headObject { it.bucket(bucket).key(destination) }
        } catch (e: AwsServiceException) {
            if (e.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return
            throw e
        }
        val isSame = target.eTag() != null && target.eTag() == source.eTag() && target.contentLength() == source.contentLength()
        throw if (isSame) possibleOwnRename(key, destination, conflict) else alreadyExists(destination, conflict)
    }

    /** Deletes the old object only when it is still the version with [etag], which the copy has. */
    private fun deleteSource(s3: S3Client, bucket: String, key: String, destination: String, etag: String?, conditional: Boolean) {
        val stays = oldObjectStays(key, destination)
        val changed = "$stays changed in that time and stays."
        try {
            if (!conditional && s3.headObject { it.bucket(bucket).key(key) }.eTag() != etag) throw RuntimeException(changed)
            s3.deleteObject { it.bucket(bucket).key(key).ifMatch(etag.takeIf { conditional }) }
        } catch (e: AwsServiceException) {
            // The old object is gone already, for example because of a retry of the SDK.
            if (e.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return
            if (e.statusCode() in CONDITION_FAILURES) throw RuntimeException(changed, e)
            throw RuntimeException("$stays stays. ${e.awsErrorDetails()?.errorMessage() ?: e.message}", e)
        }
    }

    companion object {
        const val MAX_COPY_BYTES = 5L * 1024L * HdfsPreviewHandler.BYTES_PER_MB
    }
}
