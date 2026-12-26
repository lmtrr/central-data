package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.requireText
import org.apache.commons.io.input.BoundedInputStream
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.core.exception.SdkException
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.http.ContentStreamProvider
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.CompletedPart
import java.io.FileInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.HexFormat

private const val ETAG_QUOTE = '"'
private val MD5_HEX = Regex("[0-9a-fA-F]{32}")
// With a different encryption, for example aws:kms, the ETag is not an MD5.
private val ENCRYPTIONS_WITH_MD5 = setOf(null, "AES256")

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
