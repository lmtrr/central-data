package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.optionalName
import dev.centraldata.sidecar.requireText
import org.apache.commons.io.input.BoundedInputStream
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.core.exception.SdkException
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.http.ContentStreamProvider
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.CompletedPart
import software.amazon.awssdk.services.s3.model.HeadObjectResponse
import software.amazon.awssdk.services.s3.model.ObjectIdentifier
import java.io.FileInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.HexFormat

private val CONDITION_FAILURES = setOf(HttpURLConnection.HTTP_PRECON_FAILED, HttpURLConnection.HTTP_CONFLICT)

private const val ETAG_QUOTE = '"'
private val MD5_HEX = Regex("[0-9a-fA-F]{32}")
// With a different encryption, for example aws:kms, the ETag is not an MD5.
private val ENCRYPTIONS_WITH_MD5 = setOf(null, "AES256")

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
        val target = ObjectTarget(params.requireText("bucket"), objectKey(params), overwrite, supportsConditions(params))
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
            if (source.size > multipartThreshold) uploadInParts(s3, params, target, source, transfer)
            else transfer.interruptible(s3::close) { uploadAtOnce(s3, target, source) }
        }

    private fun uploadAtOnce(s3: S3Client, target: ObjectTarget, source: LocalFile) {
        val body = RequestBody.fromFile(source.path)
        create(s3, target, source, ownETag = { HexFormat.of().formatHex(md5(source.path)) }) {
            s3.putObject({ it.bucket(target.bucket).key(target.key).ifNoneMatch(target.ifNoneMatch).contentType(body.contentType()) }, body)
        }
    }

    /** After a lost answer the SDK sends the request again, and then AWS refuses the object of the first request. */
    private fun create(s3: S3Client, target: ObjectTarget, source: LocalFile, ownETag: () -> String?, change: () -> Unit) {
        try {
            change()
        } catch (e: AwsServiceException) {
            if (target.ifNoneMatch == null || e.statusCode() !in CONDITION_FAILURES) throw e
            if (!hasContent(s3, target, source.size, ownETag, e)) throw alreadyExists(target.key, e)
        }
    }

    // An object of a different program with the same content is the same result for the user.
    private fun hasContent(s3: S3Client, target: ObjectTarget, size: Long, ownETag: () -> String?, conflict: Exception): Boolean {
        val stored = try {
            s3.headObject { it.bucket(target.bucket).key(target.key) }
        } catch (e: SdkException) {
            if ((e as? AwsServiceException)?.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return false
            throw possibleOwnUpload(target.key, e)
        }
        if (stored.contentLength() != size) return false
        val etag = stored.eTag()?.trim(ETAG_QUOTE)
        if (etag != null && etag == ownETag()) return true
        if (stored.serverSideEncryptionAsString() in ENCRYPTIONS_WITH_MD5) return false
        throw possibleOwnUpload(target.key, conflict)
    }

    /** The MD5 of the MD5 values of the parts. Gives null when the server uses a different value for a part. */
    private fun multipartETag(parts: List<CompletedPart>): String? {
        val digest = MessageDigest.getInstance("MD5")
        for (part in parts) {
            val etag = part.eTag()?.trim(ETAG_QUOTE)?.takeIf(MD5_HEX::matches) ?: return null
            digest.update(HexFormat.of().parseHex(etag))
        }
        return "${HexFormat.of().formatHex(digest.digest())}-${parts.size}"
    }

    private fun uploadInParts(s3: S3Client, params: JsonNode, target: ObjectTarget, source: LocalFile, transfer: Transfer) {
        val contentType = contentType(source.path)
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
            create(s3, target, source, ownETag = { multipartETag(parts) }) {
                s3.completeMultipartUpload { request ->
                    request.bucket(target.bucket).key(target.key).uploadId(uploadId).ifNoneMatch(target.ifNoneMatch)
                        .multipartUpload { it.parts(parts) }
                }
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
        val key = newFolderKey(params)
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

class S3DeleteHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = objectKey(params)
        withS3(params, metadataLimit(params)) { s3 -> s3.deleteObject { it.bucket(bucket).key(key) } }
        return mapper.createObjectNode()
    }
}

class S3DeleteFolderHandler(mapper: ObjectMapper, private val transfers: Transfers = Transfers(mapper)) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val prefix = folderPrefix(params)
        // The SDK applies the limit to each request, not to the full operation.
        val deleted = transfers.runDelete(params) { transfer ->
            withS3(params, metadataLimit(params)) { deleteAll(it, bucket, prefix, transfer) }
        }
        return mapper.createObjectNode().put("deleted", deleted)
    }

    private fun deleteAll(s3: S3Client, bucket: String, prefix: String, transfer: Transfer): Long {
        val pages = s3.listObjectsV2Paginator { it.bucket(bucket).prefix(prefix).maxKeys(MAX_KEYS) }
        var deleted = 0L
        for (page in pages) {
            val keys = page.contents().map { it.key() }
            // Without more objects the delete is complete, so a stop has no effect.
            if (keys.isEmpty()) continue
            if (transfer.isStopped) throw deleteStopped(deleted)
            deleted += deletePage(s3, bucket, keys, deleted)
            transfer.progress(deleted)
        }
        return deleted
    }

    private fun deletePage(s3: S3Client, bucket: String, keys: List<String>, deletedBefore: Long): Int {
        val objects = keys.map { ObjectIdentifier.builder().key(it).build() }
        val errors = s3.deleteObjects { request -> request.bucket(bucket).delete { it.objects(objects).quiet(true) } }.errors()
        val first = errors.firstOrNull() ?: return keys.size
        val deleted = deletedBefore + keys.size - errors.size
        throw RuntimeException("The delete stopped after $deleted objects. ${first.key()}: ${first.code()}: ${first.message()}")
    }
}
