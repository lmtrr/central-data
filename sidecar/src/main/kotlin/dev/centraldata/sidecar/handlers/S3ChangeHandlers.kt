package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import org.apache.commons.io.input.BoundedInputStream
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.http.ContentStreamProvider
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.CompletedPart
import software.amazon.awssdk.services.s3.model.ObjectIdentifier
import java.io.FileInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.nio.file.Files
import java.nio.file.Path

abstract class S3ChangeHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    // Without a key, the path of a request is the path of the bucket itself.
    protected fun objectKey(params: JsonNode): String =
        params.requireText("key").ifEmpty { throw InvalidParamsException("key must not be empty") }

    protected fun refuseExisting(s3: S3Client, bucket: String, key: String) {
        try {
            s3.headObject { it.bucket(bucket).key(key) }
        } catch (e: AwsServiceException) {
            if (e.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return
            throw e
        }
        throw RuntimeException("$key already exists.")
    }
}

private class ObjectTarget(val bucket: String, val key: String, val overwrite: Boolean, conditional: Boolean) {
    /** The server itself refuses an object that exists. */
    val ifNoneMatch: String? = if (conditional && !overwrite) "*" else null
}

private class LocalFile(val path: Path) {
    val size: Long = Files.size(path)
}

class S3UploadHandler(
    mapper: ObjectMapper,
    private val transfers: Transfers = Transfers(mapper),
    private val multipartThreshold: Long = MULTIPART_THRESHOLD,
    private val minPartBytes: Long = MIN_PART_BYTES,
) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val overwrite = params.get("overwrite")?.asBoolean() == true
        // Not each S3-compatible server supports a conditional write. A connection to AWS has no endpoint.
        val conditional = optionalText(params, "endpoint") == null
        val target = ObjectTarget(params.requireText("bucket"), objectKey(params), overwrite, conditional)
        val source = LocalFile(uploadSource(params))
        transfers.run(params) { transfer ->
            transfer.total = source.size
            upload(params, target, source, transfer)
        }
        return mapper.createObjectNode().put("bytes", source.size)
    }

    private fun upload(params: JsonNode, target: ObjectTarget, source: LocalFile, transfer: Transfer) =
        withS3(params, limit = null) { s3 ->
            if (!target.overwrite) transfer.interruptible(s3::close) { refuseExisting(s3, target.bucket, target.key) }
            try {
                if (source.size > multipartThreshold) uploadInParts(s3, params, target, source, transfer)
                else transfer.interruptible(s3::close) { uploadAtOnce(s3, target, source.path) }
            } catch (e: AwsServiceException) {
                if (target.ifNoneMatch == null || e.statusCode() !in CONDITION_FAILURES) throw e
                throw RuntimeException("${target.key} already exists.", e)
            }
        }

    private fun uploadAtOnce(s3: S3Client, target: ObjectTarget, source: Path) {
        val body = RequestBody.fromFile(source)
        s3.putObject({ it.bucket(target.bucket).key(target.key).ifNoneMatch(target.ifNoneMatch).contentType(body.contentType()) }, body)
    }

    private fun uploadInParts(s3: S3Client, params: JsonNode, target: ObjectTarget, source: LocalFile, transfer: Transfer) {
        val contentType = RequestBody.fromFile(source.path).contentType()
        val uploadId = transfer.interruptible(s3::close) {
            s3.createMultipartUpload { it.bucket(target.bucket).key(target.key).contentType(contentType) }.uploadId()
        }
        try {
            val parts = transfer.interruptible(s3::close) {
                val parts = sendParts(s3, target, uploadId, source, transfer)
                // The parts of a large file can take hours, and a different program can make the object in that time.
                if (!target.overwrite) refuseExisting(s3, target.bucket, target.key)
                parts
            }
            transfer.checkStop()
            // A stop does not interrupt this request, because the server can make the object before its answer arrives.
            s3.completeMultipartUpload { request ->
                request.bucket(target.bucket).key(target.key).uploadId(uploadId).ifNoneMatch(target.ifNoneMatch)
                    .multipartUpload { it.parts(parts) }
            }
        } catch (e: Throwable) {
            abort(params, target, uploadId, e)
            throw e
        }
    }

    private fun sendParts(s3: S3Client, target: ObjectTarget, uploadId: String, source: LocalFile,
                          transfer: Transfer): List<CompletedPart> {
        val size = source.size
        val partBytes = maxOf(minPartBytes, Math.ceilDiv(size, MAX_PARTS))
        return (0 until size step partBytes).mapIndexed { index, offset ->
            val number = index + 1
            val length = minOf(partBytes, size - offset)
            val etag = FilePart(source.path, offset, length).use { part ->
                s3.uploadPart(
                    { it.bucket(target.bucket).key(target.key).uploadId(uploadId).partNumber(number) },
                    RequestBody.fromContentProvider(part, length, PART_CONTENT_TYPE),
                ).eTag()
            }
            transfer.progress(offset + length)
            CompletedPart.builder().partNumber(number).eTag(etag).build()
        }
    }

    // The server keeps, and bills, the parts of an upload that has no end. A stop closes the client of the upload.
    private fun abort(params: JsonNode, target: ObjectTarget, uploadId: String, cause: Throwable) {
        try {
            withS3(params, metadataLimit(params)) { s3 ->
                s3.abortMultipartUpload { it.bucket(target.bucket).key(target.key).uploadId(uploadId) }
            }
        } catch (e: Exception) {
            cause.addSuppressed(e)
        }
    }

    companion object {
        const val MULTIPART_THRESHOLD = 64L * HdfsPreviewHandler.BYTES_PER_MB
        const val MIN_PART_BYTES = 16L * HdfsPreviewHandler.BYTES_PER_MB
        const val MAX_PARTS = 10_000L
        private val CONDITION_FAILURES = setOf(HttpURLConnection.HTTP_PRECON_FAILED, HttpURLConnection.HTTP_CONFLICT)
        private const val PART_CONTENT_TYPE = "application/octet-stream"
    }
}

/** Opens one part of a file again for the signature and for each retry. */
private class FilePart(private val file: Path, private val offset: Long, private val length: Long) :
    ContentStreamProvider, AutoCloseable {
    private var current: InputStream? = null

    override fun newStream(): InputStream {
        close()
        val input = FileInputStream(file.toFile())
        current = input
        input.channel.position(offset)
        return BoundedInputStream.builder().setInputStream(input).setMaxCount(length).get()
    }

    override fun close() {
        current?.close()
        current = null
    }
}

class S3MkdirHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = objectKey(params)
        if (!key.endsWith(DELIMITER)) throw InvalidParamsException("key must end with $DELIMITER")
        withS3(params, metadataLimit(params)) { s3 ->
            refuseExisting(s3, bucket, key)
            s3.putObject({ it.bucket(bucket).key(key) }, RequestBody.empty())
        }
        return mapper.createObjectNode()
    }
}

/** S3 has no rename. The server copies the object, and then the app deletes the old one. */
class S3RenameHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = objectKey(params)
        val destination = params.requireText("destination")
        if (destination.isEmpty() || destination == key) throw InvalidParamsException("destination must be a new key")
        // The server can need a long time to copy a large object.
        withS3(params, limit = null) { s3 ->
            refuseExisting(s3, bucket, destination)
            copy(s3, bucket, key, destination)
            try {
                s3.deleteObject { it.bucket(bucket).key(key) }
            } catch (e: AwsServiceException) {
                throw RuntimeException("The copy $destination is complete, but the old object $key stays. ${e.awsErrorDetails()?.errorMessage() ?: e.message}", e)
            }
        }
        return mapper.createObjectNode()
    }

    private fun copy(s3: S3Client, bucket: String, key: String, destination: String) {
        val source = s3.headObject { it.bucket(bucket).key(key) }
        if ((source.contentLength() ?: 0L) > MAX_COPY_BYTES) throw RuntimeException("S3 cannot rename an object that is larger than 5 GB.")
        s3.copyObject {
            it.sourceBucket(bucket).sourceKey(key).destinationBucket(bucket).destinationKey(destination)
                .copySourceIfMatch(source.eTag())
                // S3 does not copy these two settings from the old object.
                .storageClass(source.storageClassAsString())
                .serverSideEncryption(source.serverSideEncryptionAsString()).ssekmsKeyId(source.ssekmsKeyId())
        }
    }

    companion object {
        const val MAX_COPY_BYTES = 5L * 1024L * HdfsPreviewHandler.BYTES_PER_MB
    }
}

class S3DeleteHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = objectKey(params)
        withS3(params, metadataLimit(params)) { s3 -> s3.deleteObject { it.bucket(bucket).key(key) } }
        return mapper.createObjectNode()
    }
}

class S3DeleteFolderHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val prefix = folderPrefix(params)
        // The SDK applies the limit to each request, not to the full operation.
        val deleted = withS3(params, metadataLimit(params)) { deleteAll(it, bucket, prefix) }
        return mapper.createObjectNode().put("deleted", deleted)
    }

    private fun deleteAll(s3: S3Client, bucket: String, prefix: String): Long {
        val pages = s3.listObjectsV2Paginator { it.bucket(bucket).prefix(prefix).maxKeys(S3ListHandler.MAX_KEYS) }
        return pages.fold(0L) { deleted, page -> deleted + deletePage(s3, bucket, page.contents().map { it.key() }, deleted) }
    }

    private fun deletePage(s3: S3Client, bucket: String, keys: List<String>, deletedBefore: Long): Int {
        if (keys.isEmpty()) return 0
        val objects = keys.map { ObjectIdentifier.builder().key(it).build() }
        val errors = s3.deleteObjects { request -> request.bucket(bucket).delete { it.objects(objects).quiet(true) } }.errors()
        val first = errors.firstOrNull() ?: return keys.size
        val deleted = deletedBefore + keys.size - errors.size
        throw RuntimeException("The delete stopped after $deleted objects. ${first.key()}: ${first.code()}: ${first.message()}")
    }
}
