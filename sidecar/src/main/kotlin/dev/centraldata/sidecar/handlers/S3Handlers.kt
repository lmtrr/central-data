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
    dispatcher.register("s3.folderSize", S3FolderSizeHandler(mapper))
    dispatcher.register("s3.read", S3ReadHandler(mapper))
    dispatcher.register("s3.preview", S3PreviewHandler(mapper))
    dispatcher.register("s3.download", S3DownloadHandler(mapper))
    dispatcher.register("s3.link", S3LinkHandler(mapper))
    dispatcher.register("s3.upload", S3UploadHandler(mapper))
    dispatcher.register("s3.mkdir", S3MkdirHandler(mapper))
    dispatcher.register("s3.rename", S3RenameHandler(mapper))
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

    protected fun folderPrefix(params: JsonNode): String {
        val prefix = params.requireText("prefix")
        // An empty prefix selects the full bucket, and "data" also selects "database/".
        if (!prefix.endsWith(DELIMITER)) throw InvalidParamsException("prefix must not be empty and must end with $DELIMITER")
        return prefix
    }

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

    protected fun readRange(s3: S3Client, params: JsonNode, key: String, offset: Long, length: Long): ByteArray {
        val request = objectRequest(params, key).range("bytes=$offset-${offset + length - 1}").build()
        return s3.getObjectAsBytes(request).asByteArray()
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

data class S3FolderSize(val objects: Int, val bytes: Long, val lastModified: String?, val nextToken: String?)

/** Adds up the objects of a limited number of pages. The caller continues with the token and adds the parts. */
class S3FolderSizeHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val prefix = folderPrefix(params)
        val pages = withS3(params, metadataLimit(params)) { s3 ->
            s3.listObjectsV2Paginator {
                it.bucket(bucket).prefix(prefix).maxKeys(S3ListHandler.MAX_KEYS)
                    .continuationToken(optionalText(params, "continuationToken"))
            }.take(PAGES_PER_CALL)
        }
        val objects = pages.flatMap { it.contents() }.filter { it.key() != prefix }
        return mapper.valueToTree(S3FolderSize(objects.size, objects.sumOf { it.size() ?: 0L },
            objects.mapNotNull { it.lastModified() }.maxOrNull()?.toString(), pages.last().nextContinuationToken()))
    }

    companion object {
        const val PAGES_PER_CALL = 20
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
        val gzip = params.get("gzip")?.asBoolean() == true
        if (gzip && offset != 0L) throw InvalidParamsException("offset must be 0 for a gzip file")
        val content = readText(params, key, offset, length)
        if (gzip) return mapper.valueToTree(gzipChunk(content, length))
        // A shorter answer ends at the end of the object, so the limit did not cut a character.
        return mapper.valueToTree(textChunk(offset, content, content.size >= length))
    }

    private fun readText(params: JsonNode, key: String, offset: Long, length: Long): ByteArray =
        withS3(params, metadataLimit(params)) { s3 ->
            try {
                readRange(s3, params, key, offset, length)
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

class S3PreviewHandler(mapper: ObjectMapper, private val limits: PreviewLimits = PreviewLimits()) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = params.requireText("key")
        val name = key.substringAfterLast('/')
        val format = previewFormat(name)
        val limit = params.get("limit")?.takeIf { it.isInt }?.asInt() ?: FilePreviewHandler.DEFAULT_LIMIT
        val size = withS3(params, metadataLimit(params)) { s3 ->
            s3.headObject { it.bucket(bucket).key(key) }.contentLength() ?: 0L
        }
        if (size > limits.fileBytes) {
            return withS3(params, limits.time) { s3 ->
                val file = RemoteFile(name, size, limits) { offset, length -> readRange(s3, params, key, offset, length.toLong()) }
                previewRemoteFile(format, file, limit, mapper)
            }
        }
        val local = File.createTempFile("central-data-s3", ".${name.substringAfterLast('.')}")
        try {
            download(params, key, local.toPath(), limits.time)
            return format.preview(local, limit, mapper)
        } finally {
            local.delete()
        }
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
