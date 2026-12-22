package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.S3Configuration
import software.amazon.awssdk.services.s3.model.GetObjectRequest
import software.amazon.awssdk.services.s3.presigner.S3Presigner
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.time.Duration
import java.util.UUID

internal const val DELIMITER = "/"

internal fun registerS3(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("s3.list", S3ListHandler(mapper))
    dispatcher.register("s3.read", S3ReadHandler(mapper))
    dispatcher.register("s3.preview", S3PreviewHandler(mapper))
    dispatcher.register("s3.download", S3DownloadHandler(mapper))
    dispatcher.register("s3.link", S3LinkHandler(mapper))
    dispatcher.register("s3.upload", S3UploadHandler(mapper))
    dispatcher.register("s3.mkdir", S3MkdirHandler(mapper))
    dispatcher.register("s3.delete", S3DeleteHandler(mapper))
    dispatcher.register("s3.deleteFolder", S3DeleteFolderHandler(mapper))
}

abstract class S3Handler(protected val mapper: ObjectMapper) : RpcHandler {
    protected fun metadataLimit(params: JsonNode): Duration = Duration.ofSeconds(HttpGetHandler.timeoutSec(params))

    protected fun <T> withS3(params: JsonNode, limit: Duration?, action: (S3Client) -> T): T =
        withAws(params, "S3", limit) { aws ->
            val builder = S3Client.builder().region(aws.region).credentialsProvider(aws.credentials)
                .overrideConfiguration { it.apiCallTimeout(limit) }
                // Some S3-compatible servers, for example GCS, refuse the aws-chunked encoding.
                .serviceConfiguration(S3Configuration.builder().chunkedEncodingEnabled(false).build())
            aws.endpoint?.let { builder.endpointOverride(it).forcePathStyle(pathStyle(params)) }
            aws.proxyHttpClient()?.let { builder.httpClientBuilder(it) }
            builder.build().use(action)
        }

    // A private server often has no DNS name for each bucket, so the path is the default place for the bucket name.
    protected fun pathStyle(params: JsonNode): Boolean = params.get("bucketInHost")?.asBoolean() != true

    protected fun download(params: JsonNode, key: String, dest: Path, limit: Duration?): Long {
        // Keep the old file until S3 has sent the complete object.
        val temp = dest.toAbsolutePath().resolveSibling(".central-data-${UUID.randomUUID()}.part")
        try {
            withS3(params, limit) { it.getObject(objectRequest(params, key).build(), temp) }
            val size = Files.size(temp)
            Files.move(temp, dest, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            return size
        } finally {
            Files.deleteIfExists(temp)
        }
    }

    protected fun objectRequest(params: JsonNode, key: String): GetObjectRequest.Builder =
        GetObjectRequest.builder().bucket(params.requireText("bucket")).key(key)
}

data class S3Folder(val name: String, val path: String)
data class S3ObjectEntry(val name: String, val key: String, val size: Long, val lastModified: String?, val storageClass: String?)
data class S3Page(val folders: List<S3Folder>, val objects: List<S3ObjectEntry>, val nextToken: String?)

class S3ListHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val prefix = params.get("prefix")?.takeIf { it.isTextual }?.asText().orEmpty()
        val search = prefix + params.get("startsWith")?.takeIf { it.isTextual }?.asText().orEmpty()
        val response = withS3(params, metadataLimit(params)) { s3 ->
            s3.listObjectsV2 {
                it.bucket(bucket).prefix(search.ifEmpty { null }).delimiter(DELIMITER).maxKeys(MAX_KEYS)
                    .continuationToken(optionalText(params, "continuationToken"))
            }
        }
        val folders = response.commonPrefixes().map {
            // Two slashes in sequence give a folder with an empty name.
            S3Folder(it.prefix().removePrefix(prefix).removeSuffix(DELIMITER).ifEmpty { DELIMITER }, it.prefix())
        }
        val objects = response.contents().filter { it.key() != prefix }.map {
            S3ObjectEntry(it.key().removePrefix(prefix), it.key(), it.size() ?: 0L,
                it.lastModified()?.toString(), it.storageClassAsString())
        }
        return mapper.valueToTree(S3Page(folders, objects, response.nextContinuationToken()))
    }

    companion object {
        const val MAX_KEYS = 1000
    }
}

class S3ReadHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        val offset = params.get("offset")?.takeIf { it.isIntegralNumber }?.asLong() ?: 0L
        val length = params.get("length")?.takeIf { it.isIntegralNumber }?.asLong() ?: HdfsReadHandler.DEFAULT_READ_BYTES
        if (offset < 0) throw InvalidParamsException("offset must be 0 or more")
        if (length !in 1..MAX_READ_BYTES) throw InvalidParamsException("length must be from 1 to $MAX_READ_BYTES")
        val content = readRange(params, key, offset, length)
        val binary = content.any { it == HdfsReadHandler.ZERO_BYTE }
        if (binary) return mapper.valueToTree(HdfsChunk(offset, content.size, true, ""))
        // A shorter answer ends at the end of the object, so the limit did not cut a character.
        val cut = if (content.size < length) 0 else incompleteUtf8Tail(content)
        val size = content.size - cut
        return mapper.valueToTree(HdfsChunk(offset, size, false, String(content, 0, size, Charsets.UTF_8)))
    }

    private fun readRange(params: JsonNode, key: String, offset: Long, length: Long): ByteArray =
        withS3(params, metadataLimit(params)) { s3 ->
            val request = objectRequest(params, key).range("bytes=$offset-${offset + length - 1}").build()
            try {
                s3.getObjectAsBytes(request).asByteArray()
            } catch (e: AwsServiceException) {
                // S3 gives this status when no byte exists at the offset, for example in an empty object.
                if (e.statusCode() != RANGE_NOT_SATISFIABLE) throw e
                ByteArray(0)
            }
        }

    companion object {
        const val RANGE_NOT_SATISFIABLE = 416
        const val MAX_READ_BYTES = 8L * HdfsPreviewHandler.BYTES_PER_MB
    }
}

class S3PreviewHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = params.requireText("key")
        val extension = key.substringAfterLast('/').substringAfterLast('.', "")
        val format = previewFormat(extension)
        val limit = params.get("limit")?.takeIf { it.isInt }?.asInt() ?: FilePreviewHandler.DEFAULT_LIMIT
        val size = withS3(params, metadataLimit(params)) { s3 ->
            s3.headObject { it.bucket(bucket).key(key) }.contentLength() ?: 0L
        }
        if (size > HdfsPreviewHandler.MAX_PREVIEW_BYTES) {
            val maxMb = HdfsPreviewHandler.MAX_PREVIEW_BYTES / HdfsPreviewHandler.BYTES_PER_MB
            throw RuntimeException("The file is larger than $maxMb MB. Download it to see its content.")
        }
        val local = File.createTempFile("central-data-s3", ".$extension")
        try {
            download(params, key, local.toPath(), PREVIEW_TRANSFER_LIMIT)
            return format.preview(local, limit, mapper)
        } finally {
            local.delete()
        }
    }

    companion object {
        // The Rust shell stops the call at 120 s plus timeoutSec. This limit ends the transfer before that.
        private val PREVIEW_TRANSFER_LIMIT: Duration = Duration.ofSeconds(110)
    }
}

class S3DownloadHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        val dest = Path.of(params.requireText("dest")).toAbsolutePath()
        if (Files.isDirectory(dest)) throw InvalidParamsException("The destination is a folder: $dest")
        if (!Files.isDirectory(dest.parent)) throw InvalidParamsException("The destination folder does not exist: ${dest.parent}")
        return mapper.createObjectNode().put("bytes", download(params, key, dest, limit = null))
    }
}

private val LINK_TIME = Duration.ofHours(1)

/** Makes a link that gives read access to one object for one hour, without a request to S3. */
class S3LinkHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val request = objectRequest(params, params.requireText("key")).build()
        val url = withAws(params, "S3", null) { aws ->
            val builder = S3Presigner.builder().region(aws.region).credentialsProvider(aws.credentials)
            aws.endpoint?.let {
                builder.endpointOverride(it)
                    .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(pathStyle(params)).build())
            }
            builder.build().use { signer -> signer.presignGetObject { it.signatureDuration(LINK_TIME).getObjectRequest(request) }.url() }
        }
        return mapper.createObjectNode().put("url", url.toString())
    }
}
